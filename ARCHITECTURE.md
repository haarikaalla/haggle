# Haggle — Architecture

Haggle is the **trust, negotiation and settlement layer** for agent-to-agent
(A2A) commerce. A human delegates a bounded spending mandate to a BuyerAgent;
that agent discovers merchants, negotiates against competing MerchantAgents, and
every candidate money action is gated by a GuardianAgent, notarised by an
AuditorAgent into a hash-chained ledger, and (on approval) settled by a
SettlementAgent that mints a signed, offline-verifiable ProofOfDeal.

---

## Data flow

```
Human ── intent + mandate ──▶ POST /api/intents
                                     │
                                     ▼
                          NegotiationEngine (orchestrator)
                                     │
   1. Discovery         DiscoveryAgent.discover(intent)
                          → ranks catalog by reputation + price  ──▶ audit
                                     │
   2. Negotiation       for each round t:
                          BuyerAgent.bidAtRound(t)                ──▶ audit + Socket.IO
                          MerchantAgent.priceAtRound(t) × N       ──▶ audit + Socket.IO
                          LLM/templated rationale per move
                                     │
   3. Gating            GuardianAgent.gate(cheapest agreeable)
                          evaluateMandate() → per-rule verdict    ──▶ audit + MoneyActions(gate)
                          blocked → reputation penalty, drop merchant
                          approved → close
                                     │
   4. Close             Deals.create(...)                         ──▶ audit
                                     │
   5. Settle            SettlementAgent.settle():
                          createOrder (Razorpay test / simulated) ──▶ MoneyActions(authorize)
                          _resilientCapture: retry + backoff      ──▶ MoneyActions(retry/capture)
                            on exhaustion → escalate (no charge)  ──▶ MoneyActions(escalate)
                                     │
   6. Proof             buildProofOfDeal() HMAC-SHA256            ──▶ audit(proof.issued)
                          sealed against audit head hash
                                     │
   7. Reputation        recordReputationEvent(settled/fast_close) ──▶ audit + Socket.IO
                                     │
                                     ▼
        Portable ProofOfDeal  +  hash-chained audit  +  money-action ledger
```

Everything the agents do is emitted on an internal event bus
([`src/events/bus.js`](src/events/bus.js)) which the server bridges to Socket.IO
for the live Negotiation Theater, and (for money-critical events) mirrors to
stdout for operators.

Later, an out-of-band **Razorpay webhook** (`POST /api/webhooks/razorpay`) can
flip a settlement to `captured` after signature verification — itself recorded
in the money-action ledger.

---

## Component map

| Layer | Files | Responsibility |
| --- | --- | --- |
| Orchestration | [`agents/negotiationEngine.js`](src/agents/negotiationEngine.js) | Runs the full loop, streams events |
| Agents | [`agents/*.js`](src/agents) | Buyer, Merchant, Discovery, Guardian, Auditor, Settlement |
| Policy core | [`core/mandate.js`](src/core/mandate.js) | Deterministic per-rule mandate evaluation |
| Trust core | [`core/hashchain.js`](src/core/hashchain.js), [`core/proofOfDeal.js`](src/core/proofOfDeal.js), [`core/reputation.js`](src/core/reputation.js) | Hash chain, signed proof, reputation |
| Protocol | [`core/protocol.js`](src/core/protocol.js) | HNP message types |
| Settlement | [`services/razorpay.js`](src/services/razorpay.js) | Real test-mode / simulated provider, webhook verify, x402 |
| LLM | [`services/llm.js`](src/services/llm.js) | Optional natural-language rationales |
| Persistence | [`db/index.js`](src/db/index.js), [`db/schema.sql`](src/db/schema.sql) | Embedded JSON store, 1:1 with SQL schema |
| API/UI | [`routes/api.js`](src/routes/api.js), [`public/`](public) | REST + Socket.IO + Negotiation Theater |

---

## Key design decisions — and *why*

**Deterministic negotiation core, LLM only for narration.**
The price path is pure math — a monotonic time-based concession curve
(Faratin-style) for merchants and a patience-shaped concession for the buyer
(see [`merchantAgent.js`](src/agents/merchantAgent.js) /
[`buyerAgent.js`](src/agents/buyerAgent.js)). This keeps every money move
reproducible, explainable and testable; an LLM that hallucinates a price could
move real money. The optional LLM ([`services/llm.js`](src/services/llm.js))
only decorates each move with a one-line rationale, and silently falls back to a
template if it errors — so a flaky model can never break a deal.

**HMAC-SHA256 for ProofOfDeal (not a full PKI).**
The proof must be verifiable offline by anyone who can recompute a digest, with
zero external dependencies and no key-distribution ceremony for a hackathon
demo. HMAC over canonical JSON ([`hashchain.js`](src/core/hashchain.js)
`canonicalize`) gives deterministic, cross-machine signatures. The signing
boundary is a single secret today; the artifact shape is designed so the same
field can later carry an asymmetric signature (swap `hmac()` for a private-key
sign, publish a verify key) without changing the proof schema.

**Hash-chained audit ledger.**
Each entry's hash covers `sha256(prev_hash + canonical(entry))`, so mutating or
reordering any historical record invalidates every downstream link — tamper is
*evident*, not merely discouraged. The ProofOfDeal seals the chain head at close
time, binding the receipt to the exact audit state that produced it. This is the
"show the audit trail" half of the Track 01 bar, and it is independently
checkable via `npm run verify` and `POST /api/verify`.

**Embedded JSON store instead of Postgres/SQLite.**
The store ([`db/index.js`](src/db/index.js)) implements the canonical schema in
[`schema.sql`](src/db/schema.sql) with one repository per table, but persists to
a single JSON file. This means **zero native build steps and zero services** —
`npm install && npm start` runs anywhere, which matters more than scale for a
judged demo on conference wifi. Because each repository maps 1:1 to a table,
swapping to Postgres is mechanical: reimplement the repository methods against a
driver, keep the call sites unchanged.

**Resilient settlement with an explicit stopping rule.**
`SettlementAgent._resilientCapture`
([`settlementAgent.js`](src/agents/settlementAgent.js)) retries only *transient*
gateway errors, with exponential backoff, up to a bound
(`config.resilience.maxSettlementAttempts`). Real declines are not blindly
retried. On exhaustion it escalates under a stopping rule and captures **no
funds** — "one failure handled gracefully" with a safe, auditable outcome. The
order is created once with an idempotency key (`haggle_<dealId>`) so retries can
never double-charge.

---

## How HNP maps to the emerging agent-commerce stack

The **Haggle Negotiation Protocol (HNP)**
([`core/protocol.js`](src/core/protocol.js)) is a thin, auditable envelope. Each
message that crosses an agent boundary is one HNP type, is appended to the
hash-chained ledger, and — for money actions — must pass the Guardian.

| Standard | What it governs | Concrete mapping in Haggle |
| --- | --- | --- |
| **AP2** (Agent Payments Protocol) | Mandate-scoped delegated authority | The spending **mandate** *is* the AP2-style authorisation envelope; `evaluateMandate` enforces its unit/budget/qty/category/reputation/velocity/expiry bounds on every action, and the ProofOfDeal embeds the mandate envelope it was authorised under. |
| **ACP** (Agentic Commerce Protocol) | Agent-readable catalog + checkout | `GET /api/merchants` and the DiscoveryAgent consume an agent-readable catalog ([`db/seed.js`](src/db/seed.js)); negotiation + `Deals.create` is the checkout. |
| **x402** (HTTP 402 payments) | Machine-native settlement trigger | `GET /api/x402/deals/:dealId` returns **HTTP 402** + a machine-readable `payment_requirements` descriptor for an unsettled deal, and `200` + settlement once paid — the standard x402 challenge/re-request loop. |
| **NPCI UAP** (Unified Agent stack) | India rails alignment | Settlement targets **Razorpay** (INR, amounts in paise end-to-end via [`core/money.js`](src/core/money.js)); the provider abstraction in [`services/razorpay.js`](src/services/razorpay.js) is where a UAP/UPI-agent rail would slot in behind the same `createOrder`/`capturePayment` interface. |

> Scope note: these are **alignments**, not certified integrations. Haggle
> implements the shapes (mandate envelope, agent catalog, HTTP 402 challenge,
> Razorpay INR settlement) that these standards define, so it can adopt the
> formal wire formats without re-architecting.
