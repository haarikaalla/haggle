# Haggle — Postmortem

Honest account of what actually broke and how it was fixed.

> Note on sourcing: this repository's git history is a single squashed commit,
> so these incidents were not reconstructed from commit archaeology — they were
> surfaced by a systematic "does it actually run?" verification pass
> (`npm install` → `start` → `verify` → `benchmark` → live negotiation →
> webhook → `test`). Each item below is a real defect that was observed, then
> fixed, with the fix covered by a test or a captured run.

---

## 1. Webhook signature verified against the wrong bytes

**Symptom.** `POST /api/webhooks/razorpay` verified the HMAC over
`JSON.stringify(req.body)` — a *re-serialised* copy of the already-parsed JSON.
Razorpay signs the **raw request bytes**. Any difference in key order or
whitespace between what the sender signed and what Express reproduced would make
a genuinely-valid webhook fail verification (a false "invalid signature"), while
the code path had never been exercised end-to-end.

**Root cause.** The handler had no access to the raw body because
`express.json()` was mounted without a `verify` hook, so the original bytes were
discarded during parsing.

**Fix.** Capture the raw bytes at parse time and verify against them:

```js
app.use(express.json({
  verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); },
}));
// handler:
const rawBody = req.rawBody ?? JSON.stringify(req.body || {});
if (!verifyWebhookSignature(rawBody, signature)) return res.status(400)...
```

The verified `payment.captured` path now also writes an explainable
`webhook_capture` entry to the money-action ledger, so the out-of-band state
change is itself audited.

**Prevention.** Added [`tests/webhook.test.js`](tests/webhook.test.js): it boots
the real Express app, posts a correctly-signed payload and asserts the ledger +
settlement update, then posts a forged signature and asserts a `400` with **no**
ledger mutation.

---

## 2. The headline `npm run verify` demo silently did nothing

**Symptom.** Running the documented verification command right after
`npm run benchmark` printed:

```
No proofs yet. Run a negotiation first (start the server and create an intent).
```

The single most important "prove the trust primitive" command produced no
proof and no tamper demonstration.

**Root cause.** `benchmark` intentionally calls `store.reset()` at the end to
leave a clean marketplace for the next live demo — which also wipes all proofs.
`verify` assumed a proof already existed in the store and bailed out otherwise.
Two individually-reasonable behaviours combined into a dead command.

**Fix.** [`src/tools/verifyProof.js`](src/tools/verifyProof.js) is now
self-contained: if the store holds no proof it runs one real negotiation
headlessly (with failure injection, so it also exercises retry/recovery), then
verifies the resulting ProofOfDeal and demonstrates tamper-evidence by mutating
a historical audit entry and re-checking the chain. It exits non-zero if the
proof is not authentic, so it doubles as a CI-grade check.

**Prevention.** The command is now part of the standard verification run and was
executed from a reset store to confirm the self-seeding path.

---

## 3. Negotiation state drifted after settlement, and the resilience path was untested

**Symptom.** After a successful settlement the `deals` record flipped to
`settled`, but the parent `negotiations` record stayed `closed`. Anything
reading negotiation status (dashboards, future queries) would under-report
settled business. Separately, the settlement retry/backoff/idempotency and
escalation logic — the "one failure handled gracefully" centrepiece — had **no
automated test**, so this kind of drift could regress silently.

**Root cause.** The settlement success path updated the deal but not the
negotiation, and test coverage stopped at the mandate policy + hash chain, never
reaching the SettlementAgent.

**Fix.** The success path now also sets the negotiation to `settled`
([`settlementAgent.js`](src/agents/settlementAgent.js)). Added
[`tests/settlement.test.js`](tests/settlement.test.js) covering three real
behaviours: (a) a transient failure is retried and *recovered* (capture succeeds
on a later attempt, proof minted); (b) exhausting the attempt bound *escalates*
under the stopping rule with **no capture and no proof** (customer not charged);
(c) order creation is **idempotent** for the same deal, so retries cannot
double-charge.

**Prevention.** Mandate coverage was also expanded so every rule — unit price,
budget, quantity, category, reputation, velocity, expiry — is asserted
*independently*, and CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml))
runs the whole suite on every push.

---

## What this hardened

- Webhook verification now matches how Razorpay actually signs, and is tested.
- The primary verification demo works from any starting state.
- The resilience story (retry → recover → idempotent, or escalate → no charge)
  is enforced by tests, not just claimed in a README.
- Test count went from 10 → 19, covering each mandate rule independently, the
  settlement lifecycle, and the signed webhook path.
