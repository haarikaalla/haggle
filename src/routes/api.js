import { Router } from 'express';
import {
  Merchants,
  Catalog,
  Mandates,
  Negotiations,
  Offers,
  Deals,
  Proofs,
  Settlements,
  AuditLog,
  MoneyActions,
} from '../db/index.js';
import { runNegotiation } from '../agents/negotiationEngine.js';
import { toPaise } from '../core/money.js';
import { verifyChain } from '../core/hashchain.js';
import { verifyProofSignature } from '../core/proofOfDeal.js';
import {
  settlementMode,
  verifyWebhookSignature,
  paymentRequirements,
} from '../services/razorpay.js';
import { config } from '../config.js';

export const api = Router();

api.get('/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'haggle',
    settlement_mode: settlementMode,
    llm: config.llm.enabled ? 'enabled' : 'deterministic',
  });
});

// Agent-readable catalog (ACP-style).
api.get('/merchants', (_req, res) => {
  const merchants = Merchants.all().map((m) => ({
    ...m,
    catalog: Catalog.byMerchant(m.id),
  }));
  res.json({ merchants });
});

api.get('/catalog', (_req, res) => {
  res.json({ items: Catalog.all() });
});

/**
 * Create a purchase intent + spending mandate and launch an autonomous
 * negotiation. Amounts arrive in rupees for ergonomics; stored in paise.
 */
api.post('/intents', async (req, res) => {
  try {
    const {
      userRef = 'demo-user',
      intent = 'Buy a product',
      category = null,
      keywords = [],
      quantity = 1,
      maxUnitPriceRupees,
      budgetRupees,
      minReputation = 0.6,
      velocityCapRupees,
      injectFailure = false,
    } = req.body || {};

    if (!maxUnitPriceRupees || !budgetRupees) {
      return res.status(400).json({ error: 'maxUnitPriceRupees and budgetRupees are required' });
    }

    const maxUnit = toPaise(maxUnitPriceRupees);
    const budget = toPaise(budgetRupees);
    const velocityCap = toPaise(velocityCapRupees ?? budgetRupees * 3);

    const mandate = Mandates.create({
      user_ref: userRef,
      intent,
      category,
      max_unit_price_paise: maxUnit,
      budget_paise: budget,
      max_quantity: Math.max(1, Number(quantity)),
      min_reputation: Number(minReputation),
      velocity_cap_paise: velocityCap,
      velocity_window_sec: 3600,
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    });

    const discoverIntent = {
      category,
      keywords,
      maxUnitPricePaise: maxUnit,
      minReputation: Number(minReputation),
    };

    // Fire-and-stream: the negotiation runs async, events flow over Socket.IO.
    runNegotiation({
      mandate,
      intent: discoverIntent,
      quantity: Math.max(1, Number(quantity)),
      injectFailure: Boolean(injectFailure),
    }).catch((err) => console.error('[negotiation] fatal:', err));

    res.status(202).json({ mandate_id: mandate.id, status: 'negotiating' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Full negotiation state (for reload / API consumers).
api.get('/negotiations/:id', (req, res) => {
  const negotiation = Negotiations.get(req.params.id);
  if (!negotiation) return res.status(404).json({ error: 'not found' });
  const offers = Offers.byNegotiation(negotiation.id);
  const deal = Deals.byNegotiation(negotiation.id);
  res.json({ negotiation, offers, deal, audit: AuditLog.byNegotiation(negotiation.id) });
});

api.get('/deals/:id', (req, res) => {
  const deal = Deals.get(req.params.id);
  if (!deal) return res.status(404).json({ error: 'not found' });
  res.json({ deal, settlement: Settlements.byDeal(deal.id), proof: Proofs.byDeal(deal.id) });
});

/**
 * Plain-English narration of a deal's whole life: mandate → negotiation →
 * guardian decision → settlement → proof. Reconstructed from the persisted
 * audit chain + money-action ledger so it is grounded in what actually happened,
 * not a canned script.
 */
api.get('/deals/:id/explain', (req, res) => {
  const deal = Deals.get(req.params.id);
  if (!deal) return res.status(404).json({ error: 'not found' });

  const mandate = Mandates.get(deal.mandate_id);
  const merchant = Merchants.get(deal.merchant_id);
  const item = Catalog.get(deal.item_id);
  const offers = Offers.byNegotiation(deal.negotiation_id);
  const audit = AuditLog.byNegotiation(deal.negotiation_id);
  const actions = MoneyActions.byNegotiation(deal.negotiation_id);
  const settlement = Settlements.byDeal(deal.id);
  const proof = Proofs.byDeal(deal.id);

  const rupees = (p) => `₹${(Number(p || 0) / 100).toLocaleString('en-IN')}`;
  const rounds = offers.filter((o) => o.from_role === 'buyer').length;
  const blocks = actions.filter((a) => a.action === 'gate' && a.gate_result === 'blocked');
  const approve = actions.find((a) => a.action === 'gate' && a.gate_result === 'approved');
  const retries = actions.filter((a) => a.action === 'retry');
  const capture = actions.find((a) => a.action === 'capture' && a.status === 'ok');

  const steps = [];

  steps.push({
    stage: 'mandate',
    text:
      `The human authorised the BuyerAgent to spend up to ${rupees(mandate?.max_unit_price_paise)} per unit ` +
      `(budget ${rupees(mandate?.budget_paise)}, min reputation ${mandate?.min_reputation}) for "${mandate?.intent}".`,
  });

  steps.push({
    stage: 'negotiation',
    text:
      `The BuyerAgent ran ${rounds} competitive round(s) against ${new Set(offers.filter((o) => o.merchant_id).map((o) => o.merchant_id)).size} merchant agent(s). ` +
      `It won ${item?.title || 'the item'} from ${merchant?.name} at ${rupees(deal.unit_price_paise)} ` +
      `(list ${rupees(deal.list_total_paise)}), saving ${rupees(deal.savings_paise)}.`,
  });

  steps.push({
    stage: 'guardian',
    text: blocks.length
      ? `The GuardianAgent blocked ${blocks.length} cheaper-looking offer(s) that violated the mandate (${blocks
          .map((b) => b.bounded_by)
          .join('; ')}), then approved ${merchant?.name} because ${approve?.bounded_by || 'it sat within all mandate bounds'}.`
      : `The GuardianAgent approved ${merchant?.name} because ${approve?.bounded_by || 'it sat within all mandate bounds'}; no offers had to be blocked.`,
  });

  steps.push({
    stage: 'settlement',
    text: settlement
      ? `Settlement ran via the ${settlement.provider} provider (order ${settlement.order_id}). ` +
        (retries.length
          ? `The first attempt hit a transient gateway failure; the SettlementAgent retried with exponential backoff and recovered on attempt ${capture?.attempt || 2}. An idempotency key (haggle_${deal.id}) guaranteed no double-charge.`
          : `Payment captured on the first attempt.`) +
        ` Final status: ${settlement.status}.`
      : `No settlement was recorded for this deal.`,
  });

  steps.push({
    stage: 'proof',
    text: proof
      ? `A ProofOfDeal (${proof.artifact_json?.proof_id}) was minted: HMAC-SHA256 signed over canonical JSON and sealed against audit head ${String(proof.audit_head_hash).slice(0, 12)}…. Anyone can verify it offline via POST /api/verify.`
      : `No ProofOfDeal was minted (the deal did not settle).`,
  });

  res.json({
    deal_id: deal.id,
    headline: `${merchant?.name} won a ${rupees(deal.unit_price_paise)} deal, gated by the mandate, settled${retries.length ? ' after one recovered failure' : ''}, and notarised in ${audit.length} audit entries.`,
    narrative: steps.map((s) => s.text).join(' '),
    steps,
  });
});

// The portable ProofOfDeal artifact.
api.get('/proofs/:dealId', (req, res) => {
  const proof = Proofs.byDeal(req.params.dealId);
  if (!proof) return res.status(404).json({ error: 'not found' });
  res.json(proof);
});

// Tamper-evident audit chain for a negotiation.
api.get('/audit/:negotiationId', (req, res) => {
  const entries = AuditLog.byNegotiation(req.params.negotiationId);
  res.json({ entries, integrity: verifyChain(entries) });
});

/**
 * Money-Action Ledger for a negotiation — the "every money action explainable,
 * bounded and gated" artifact. One row per attempted movement of money.
 */
api.get('/money-actions/:negotiationId', (req, res) => {
  res.json({ actions: MoneyActions.byNegotiation(req.params.negotiationId) });
});

/**
 * Independent verification endpoint. Recomputes the audit hash-chain AND the
 * ProofOfDeal HMAC signature — proving the deal is authentic and untampered.
 */
api.post('/verify', (req, res) => {
  const { dealId } = req.body || {};
  const proof = Proofs.byDeal(dealId);
  if (!proof) return res.status(404).json({ error: 'proof not found' });

  const entries = AuditLog.byNegotiation(proof.negotiation_id);
  const chain = verifyChain(entries);
  const sig = verifyProofSignature(proof.artifact_json, proof.signature);
  // The proof seals a checkpoint: its head hash must be a real, valid entry in
  // the chain (subsequent proof/reputation events legitimately extend it).
  const headSealed = chain.valid && entries.some((e) => e.hash === proof.audit_head_hash);

  res.json({
    deal_id: dealId,
    proof_id: proof.id,
    signature_valid: sig.valid,
    audit_chain_valid: chain.valid,
    audit_head_matches: headSealed,
    verdict:
      sig.valid && chain.valid && headSealed
        ? 'AUTHENTIC — deal integrity fully verified'
        : 'TAMPERED — verification failed',
    details: { chain, signature: { valid: sig.valid } },
  });
});

/**
 * x402 discovery endpoint. An AI buyer hitting this deal resource with no proof
 * of payment receives HTTP 402 + a machine-readable payment-requirements body,
 * telling it exactly how to settle. Haggle's alignment with the x402 protocol.
 */
api.get('/x402/deals/:dealId', (req, res) => {
  const deal = Deals.get(req.params.dealId);
  if (!deal) return res.status(404).json({ error: 'not found' });
  const settled = Settlements.byDeal(deal.id);
  if (settled && settled.status === 'captured') {
    return res.json({ status: 'settled', settlement: settled, proof: Proofs.byDeal(deal.id) });
  }
  res
    .status(402)
    .set('Accept-Payment', 'razorpay')
    .json({
      error: 'payment required',
      payment_requirements: paymentRequirements({ dealId: deal.id, amountPaise: deal.total_paise }),
    });
});

/**
 * Razorpay webhook receiver — verifies the HMAC signature before trusting any
 * payment state transition. Rejects forged callbacks. On a verified
 * `payment.captured`, it marks the settlement captured AND records an
 * explainable entry in the Money-Action Ledger so the webhook-driven state
 * change is itself audited.
 */
api.post('/webhooks/razorpay', (req, res) => {
  const signature = req.headers['x-razorpay-signature'];
  // Verify against the exact bytes received (captured in server.js), not a
  // re-serialised copy of the parsed body.
  const rawBody = req.rawBody ?? JSON.stringify(req.body || {});
  if (!verifyWebhookSignature(rawBody, signature)) {
    console.warn('[webhook] REJECTED — invalid signature');
    return res.status(400).json({ error: 'invalid webhook signature' });
  }
  const event = req.body?.event;
  const orderId = req.body?.payload?.payment?.entity?.order_id;
  console.log(`[webhook] verified signature OK — event=${event || 'unknown'} order=${orderId || 'n/a'}`);

  let ledgerUpdated = false;
  if (event === 'payment.captured' && orderId) {
    const settlement = Settlements.byOrderId(orderId);
    if (settlement) {
      Settlements.update(settlement.id, { status: 'captured' });
      const amount = req.body?.payload?.payment?.entity?.amount ?? settlement.amount_paise;
      MoneyActions.create({
        negotiation_id: Deals.get(settlement.deal_id)?.negotiation_id || null,
        deal_id: settlement.deal_id,
        action: 'webhook_capture',
        amount_paise: amount,
        explanation: `Razorpay webhook '${event}' verified (HMAC-SHA256) — settlement ${settlement.id} marked captured for order ${orderId}.`,
        bounded_by: 'signature-verified webhook',
        gate_result: 'n/a',
        status: 'ok',
        attempt: 1,
      });
      ledgerUpdated = true;
      console.log(`[webhook] ledger updated — settlement ${settlement.id} captured (${amount}p)`);
    }
  }
  res.json({ ok: true, received: event || 'unknown', ledger_updated: ledgerUpdated });
});;

/**
 * Aggregate business-impact metrics across all negotiations. Turns "one run"
 * into "measured impact" — savings, block rate, settle rate, recovery rate.
 */
api.get('/metrics', (_req, res) => {
  const negotiations = Negotiations.all();
  const deals = negotiations.map((n) => Deals.byNegotiation(n.id)).filter(Boolean);
  const settled = deals.filter((d) => d.status === 'settled');
  const totalSavings = settled.reduce((s, d) => s + (d.savings_paise || 0), 0);
  const totalList = settled.reduce((s, d) => s + (d.list_total_paise || 0), 0);
  const totalSpent = settled.reduce((s, d) => s + (d.total_paise || 0), 0);

  const allActions = MoneyActions.all();
  const gates = allActions.filter((a) => a.action === 'gate');
  const blocks = gates.filter((a) => a.gate_result === 'blocked');
  const recoveries = allActions.filter((a) => a.action === 'capture' && a.attempt > 1);

  res.json({
    negotiations: negotiations.length,
    deals_closed: deals.length,
    deals_settled: settled.length,
    settle_rate: deals.length ? Number((settled.length / deals.length).toFixed(3)) : 0,
    guardian_gate_count: gates.length,
    guardian_block_count: blocks.length,
    block_rate: gates.length ? Number((blocks.length / gates.length).toFixed(3)) : 0,
    settlement_recoveries: recoveries.length,
    total_list_paise: totalList,
    total_spent_paise: totalSpent,
    total_savings_paise: totalSavings,
    avg_discount_pct: totalList ? Number(((totalSavings / totalList) * 100).toFixed(1)) : 0,
  });
});
