# 🤝 Haggle

> **The Trust, Negotiation and Settlement Layer for Agent-to-Agent Commerce.**
> Two AIs negotiate. One deal closes. Real money settles. Fully audited.

Haggle is an **agent-native marketplace protocol**. A human issues a *purchase
intent + spending mandate*; a **BuyerAgent** discovers merchants, negotiates
autonomously against competing **MerchantAgents**, a **GuardianAgent** gates
every money action against the mandate, an **AuditorAgent** notarises everything
into a tamper-evident hash chain, and a **SettlementAgent** closes the loop with
**Razorpay** — minting a portable, independently-verifiable **ProofOfDeal**.

Built for the **Razorpay Buildathon** — Track 01 (AI Growth & Agentic Commerce),
with primitives that also land Track 03 (Revenue Recovery) and Track 02 (Risk).

---

## Why this is different

Most agentic-commerce demos are a chatbot that calls a checkout API. Haggle is
the **missing trust + settlement substrate** underneath agent commerce:

| Problem in A2A commerce | Haggle primitive |
| --- | --- |
| "Can I trust the other agent?" | **Reputation scoring** + Discovery ranking |
| "Did the agent overspend?" | **Spending Mandate** + **GuardianAgent** gating |
| "What actually happened?" | **Hash-chained audit ledger** (tamper-evident) |
| "Prove this deal is real." | **ProofOfDeal** (HMAC-signed, offline-verifiable) |
| "Where's the money?" | **SettlementAgent** → Razorpay Orders API |
| "What if the gateway fails?" | **Resilient settlement** (retry, backoff, escalation) |

Every money action is **explainable, bounded, gated and audited** — the exact
bar in the Razorpay brief.

---

## How Haggle meets the Track 01 bar

> **The bar:** *Every money action explainable, bounded and gated. Show the audit
> trail and one failure handled gracefully.*

| Requirement | Where it lives | Proof |
| --- | --- | --- |
| **Explainable** | Money-Action Ledger — every action carries a plain-English reason | `GET /api/money-actions/:id` |
| **Bounded** | Spending Mandate envelope (unit, budget, qty, category, reputation, velocity, expiry) | [`core/mandate.js`](src/core/mandate.js) |
| **Gated** | GuardianAgent approves/blocks *before* any settlement | Blocks the cheapest low-rep merchant live |
| **Audit trail** | Hash-chained, tamper-evident ledger, streamed live | `GET /api/audit/:id`, `npm run verify` |
| **One failure handled gracefully** | SettlementAgent retries a transient gateway failure with exponential backoff, recovers, and escalates under a stopping rule if exhausted | Tick **💥 Inject a payment failure** in the UI |

---

## Architecture

```
 Human ── intent + mandate ─▶ BuyerAgent
                                  │
              ┌───────────────────┼───────────────────┐
              ▼                   ▼                   ▼
       DiscoveryAgent      Negotiation loop     GuardianAgent
       (agent catalog)   (Buyer ⇄ Merchants)   (mandate gating)
              │                   │                   │
              └─────────▶ NegotiationEngine ◀─────────┘
                                  │
                    ┌─────────────┼─────────────┐
                    ▼             ▼             ▼
             SettlementAgent  AuditorAgent   ProofOfDeal
             (Razorpay)      (hash chain)   (signed artifact)
```

- **HNP — Haggle Negotiation Protocol**: a thin, auditable envelope aligned with
  **AP2** (mandate-scoped authority), **ACP** (agent-readable catalog), **x402**
  (machine-native settlement trigger) and **NPCI UAP** (India rails).
- **Deterministic negotiation brain** (monotonic time-based concession) so every
  price move is reproducible and explainable; an **optional LLM** only decorates
  moves with natural-language rationales.

---

## Quick start

```bash
npm install
npm start
```

Open **http://localhost:4000** and click **▶ Launch Autonomous Negotiation**.

> Runs fully **offline** with a **SIMULATED** Razorpay provider — zero keys, zero
> native builds. Add real **test-mode** keys in `.env` to create live Razorpay orders.

```bash
cp .env.example .env   # then fill RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET (test mode)
```

### Scripts

| Command | What it does |
| --- | --- |
| `npm start` | Run the server + Negotiation Theater |
| `npm run seed` | Re-seed the merchant marketplace |
| `npm run verify` | Verify the latest ProofOfDeal + prove tamper-evidence |
| `npm run benchmark` | Run N negotiations headless → measured business impact |
| `npm test` | Unit tests: mandate rules + hash-chain tamper detection |

### Run with Docker

```bash
docker compose up --build      # → http://localhost:4000
```

### Deploy a live URL

`render.yaml` is a one-click [Render](https://render.com) blueprint
(`healthCheckPath: /api/health`). Any Node host works — start command is
`node src/server.js`.

---

## The 5-minute demo (built-in)

1. **Human** enters intent + mandate (max unit price, budget, min reputation).
   Optionally tick **💥 Inject a payment failure** to showcase graceful recovery.
2. **DiscoveryAgent** finds 5 merchant agents from the agent-readable catalog.
3. **BuyerAgent ⇄ MerchantAgents** negotiate live, round by round.
4. **GuardianAgent blocks** the *cheapest* offer — it comes from a low-reputation
   "GreyMarket" seller below the mandate's trust floor. Price looked best; Haggle
   protected the user anyway.
5. **Deal closes** with a trustworthy merchant within the mandate.
6. **Razorpay order created** (test-mode or simulated).
7. **Settlement fails once** (injected gateway timeout) → SettlementAgent **retries
   with backoff and recovers** on the next attempt; an idempotency key prevents any
   double-charge. If retries were exhausted it escalates under a stopping rule with
   **no funds captured**.
8. **ProofOfDeal generated** — signed, sealed against the audit head hash.
9. **Money-Action Ledger + Audit trail** stream every action, hash-chained.
10. **Business value**: money saved, % vs list, rounds-to-close, time-to-settle
    (and `GET /api/metrics` across all runs).

Click **🔍 Verify** on the ProofOfDeal to recompute the signature + chain, or run
`npm run verify` to see a mutated audit record break the chain. Run
`npm run benchmark` for aggregate measured impact across many negotiations.

---

## API

| Method | Route | Purpose |
| --- | --- | --- |
| `POST` | `/api/intents` | Create mandate + launch negotiation (`injectFailure` to demo recovery) |
| `GET` | `/api/merchants` | Agent-readable catalog |
| `GET` | `/api/negotiations/:id` | Full negotiation state + audit |
| `GET` | `/api/deals/:id` | Deal + settlement + proof |
| `GET` | `/api/proofs/:dealId` | Portable ProofOfDeal artifact |
| `GET` | `/api/audit/:negotiationId` | Hash-chained audit + integrity |
| `GET` | `/api/money-actions/:negotiationId` | Explainable money-action ledger |
| `GET` | `/api/metrics` | Aggregate business impact (savings, block/settle/recovery rates) |
| `GET` | `/api/x402/deals/:dealId` | x402: HTTP 402 + machine-readable payment requirements |
| `POST` | `/api/webhooks/razorpay` | Signature-verified payment webhook |
| `POST` | `/api/verify` | Independently verify a deal |

Live events stream over **Socket.IO** (`haggle` channel).

---

## Data model

Canonical schema in [`src/db/schema.sql`](src/db/schema.sql). The runtime uses an
embedded JSON store implementing the same collections 1:1, so it installs with no
native build steps — swap to Postgres/SQLite by mapping each repository to a table.

---

## Security & trust

- Spending is **bounded** by a mandate envelope; the Guardian enforces per-unit,
  budget, quantity, category, reputation, velocity and expiry rules — each check
  independently pass/fail and logged.
- The audit ledger is **tamper-evident**: `hash = sha256(prev_hash + entry)`.
- ProofOfDeal is **HMAC-SHA256 signed** over canonical JSON; verifiable offline.
- Defense-only. No customer PII; synthetic marketplace data.

## License

MIT
