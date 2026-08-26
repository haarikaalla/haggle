# 🤝 Haggle

> **The trust, negotiation and settlement layer for agent-to-agent commerce.**
> Two AIs negotiate. One deal closes. Money settles — via real Razorpay
> test-mode orders or a built-in simulator. Every step is gated and audited.

[![CI](https://github.com/haarikaalla/haggle/actions/workflows/ci.yml/badge.svg)](https://github.com/haarikaalla/haggle/actions/workflows/ci.yml)
&nbsp;·&nbsp; Razorpay Buildathon — **Track 01 (AI Growth & Agentic Commerce)**

**▶ Live demo: https://haggle-alx4.onrender.com** &nbsp;(free Render instance —
first load may take ~30s to wake)

A human issues a *purchase intent + spending mandate*. A **BuyerAgent** discovers
merchants and negotiates autonomously against competing **MerchantAgents**; a
**GuardianAgent** gates every money action against the mandate; an
**AuditorAgent** notarises everything into a tamper-evident hash chain; and a
**SettlementAgent** closes the loop with Razorpay, minting a portable,
independently-verifiable **ProofOfDeal**.

📄 Depth lives in **[ARCHITECTURE.md](ARCHITECTURE.md)** (data flow + design
rationale + AP2/ACP/x402/UAP mapping) and **[POSTMORTEM.md](POSTMORTEM.md)**
(what broke and how it was fixed).

---

## Meets the Track 01 bar

> *Every money action explainable, bounded and gated. Show the audit trail and
> one failure handled gracefully.*

| Requirement | Where it lives | Proof you can run |
| --- | --- | --- |
| **Explainable** | Money-Action Ledger — every action carries a plain-English reason | `GET /api/money-actions/:negotiationId`, `GET /api/deals/:id/explain` |
| **Bounded** | Spending mandate (unit, budget, qty, category, reputation, velocity, expiry) | [`core/mandate.js`](src/core/mandate.js) · `npm test` |
| **Gated** | GuardianAgent approves/blocks *before* settlement | Blocks the cheapest low-rep merchant live |
| **Audit trail** | Hash-chained, tamper-evident ledger | `GET /api/audit/:id`, `npm run verify` |
| **One failure handled gracefully** | SettlementAgent retries a transient failure with backoff, recovers, and an idempotency key blocks any double-charge; escalates (no charge) if exhausted | Tick **💥 Inject a payment failure** in the UI · [`tests/settlement.test.js`](tests/settlement.test.js) |

---

## Quick start

Try the **[hosted demo](https://haggle-alx4.onrender.com)** directly, or run it
locally:

```bash
npm install
npm start                       # → http://localhost:4000
```

Open the app and click **▶ Launch Autonomous Negotiation**.

> Runs fully **offline** with a **SIMULATED** settlement provider — zero keys,
> zero native builds. The header pill shows the live mode (`🧪 SIMULATED` vs
> `💳 RAZORPAY TEST`). Add real **test-mode** keys to create live Razorpay
> orders:

```bash
cp .env.example .env            # fill RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET (test mode)
```

### Scripts

| Command | What it does |
| --- | --- |
| `npm start` | Server + Negotiation Theater |
| `npm run seed` | Re-seed the merchant marketplace |
| `npm run verify` | Verify a ProofOfDeal, then prove tamper-evidence (self-seeds if needed) |
| `npm run benchmark` | Run N negotiations headless → measured impact |
| `npm test` | 19 tests: mandate rules, hash-chain, settlement resilience, signed webhook |

Docker: `docker compose up --build` → http://localhost:4000.
Deploy: [`render.yaml`](render.yaml) is a one-click Render blueprint
(`healthCheckPath: /api/health`).

---

## Measured impact

Live snapshot from `npm run benchmark` (20 negotiations, deterministic core):

```
negotiations run     : 20
deals closed         : 20
deals settled        : 20 (100.0%)
guardian gates       : 40
guardian blocks      : 20 (50.0% of gates)   ← cheapest low-rep seller blocked every time
settlement recoveries: 6  (transient failures auto-recovered)
escalations          : 0  (stopping rule reached, no funds moved)
total money saved    : ₹37,268 (avg 21.9% vs list)
```

Aggregates across all runs are also served live at `GET /api/metrics`.

---

## Demo walk-through (5 minutes)

1. **Human** enters intent + mandate (max unit price, budget, min reputation).
   Optionally tick **💥 Inject a payment failure**.
2. **DiscoveryAgent** ranks 5 merchant agents by reputation × price.
3. **BuyerAgent ⇄ MerchantAgents** negotiate live, round by round, each move
   carrying a rationale (LLM if configured, otherwise a deterministic template).
4. **GuardianAgent blocks** the *cheapest* offer — a low-reputation "GreyMarket"
   seller below the mandate's trust floor. Price looked best; Haggle protected
   the user anyway.
5. **Deal closes** with a trustworthy merchant, **order created** (test-mode or
   simulated).
6. **Settlement fails once** (injected) → **retries with backoff and recovers**;
   the idempotency key prevents a double-charge. If exhausted it escalates with
   **no funds captured**.
7. **ProofOfDeal** is minted — signed, sealed against the audit head hash.
8. Click **🔍 Verify** (recompute signature + chain) or **💬 Explain**
   (plain-English narration of the whole deal). Run `npm run verify` to watch a
   mutated audit record break the chain.

### Screenshots

> Capture these from a live run and drop them in `docs/media/` (filenames below).
> They are not committed to keep the repo lightweight.

| Moment | File |
| --- | --- |
| Live negotiation (rounds streaming) | `docs/media/negotiation.gif` |
| GuardianAgent blocking GreyMarket | `docs/media/guardian-block.png` |
| Failure injection → retry → recovery | `docs/media/settlement-recovery.gif` |
| ProofOfDeal verify ✅ then tamper ❌ | `docs/media/proof-verify.gif` |

---

## API

| Method | Route | Purpose |
| --- | --- | --- |
| `POST` | `/api/intents` | Create mandate + launch negotiation (`injectFailure` to demo recovery) |
| `GET` | `/api/merchants` | Agent-readable catalog |
| `GET` | `/api/negotiations/:id` | Full negotiation state + audit |
| `GET` | `/api/deals/:id` | Deal + settlement + proof |
| `GET` | `/api/deals/:id/explain` | Plain-English narration: mandate → negotiation → guardian → settlement → proof |
| `GET` | `/api/proofs/:dealId` | Portable ProofOfDeal artifact |
| `GET` | `/api/audit/:negotiationId` | Hash-chained audit + integrity |
| `GET` | `/api/money-actions/:negotiationId` | Explainable money-action ledger |
| `GET` | `/api/metrics` | Aggregate impact (savings, block/settle/recovery rates) |
| `GET` | `/api/x402/deals/:dealId` | x402: HTTP 402 + machine-readable payment requirements |
| `POST` | `/api/webhooks/razorpay` | Signature-verified payment webhook → ledger update |
| `POST` | `/api/verify` | Independently verify a deal (signature + chain) |

Live events stream over **Socket.IO** (`haggle` channel).

---

## Security & trust

- Spending is **bounded** by the mandate; the Guardian enforces per-unit,
  budget, quantity, category, reputation, velocity and expiry rules — each check
  independently pass/fail and logged.
- The audit ledger is **tamper-evident**: `hash = sha256(prev_hash + entry)`.
- ProofOfDeal is **HMAC-SHA256** signed over canonical JSON; verifiable offline.
- Razorpay webhooks are verified against the **raw** signed bytes.
- Defense-only. No customer PII; synthetic marketplace data.

## License

MIT

