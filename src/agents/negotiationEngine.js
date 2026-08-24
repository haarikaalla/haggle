import { Negotiations, Offers, Deals, Merchants } from '../db/index.js';
import { config } from '../config.js';
import { emit } from '../events/bus.js';
import { HNP } from '../core/protocol.js';
import { AuditorAgent } from './auditorAgent.js';
import { GuardianAgent } from './guardianAgent.js';
import { DiscoveryAgent } from './discoveryAgent.js';
import { MerchantAgent } from './merchantAgent.js';
import { BuyerAgent } from './buyerAgent.js';
import { SettlementAgent } from './settlementAgent.js';
import { recordReputationEvent } from '../core/reputation.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * NegotiationEngine — orchestrates the full agent-to-agent commerce loop:
 *   Discovery -> competitive multi-merchant negotiation -> Guardian gating ->
 *   deal close -> Razorpay settlement -> ProofOfDeal -> audit + reputation.
 *
 * Runs asynchronously, streaming every HNP event to the Negotiation Theater.
 */
export async function runNegotiation({ mandate, intent, quantity = 1, injectFailure = false }) {
  const negotiation = Negotiations.create({
    mandate_id: mandate.id,
    status: 'discovering',
    rounds: 0,
    started_at: new Date().toISOString(),
  });

  const auditor = new AuditorAgent(negotiation.id);
  const guardian = new GuardianAgent(negotiation.id, mandate, auditor);
  const discovery = new DiscoveryAgent(negotiation.id, auditor);
  const buyer = new BuyerAgent(mandate);
  const settlement = new SettlementAgent(negotiation.id, auditor);

  auditor.record('BuyerAgent', 'negotiation.opened', { mandate_id: mandate.id, intent });
  emit(negotiation.id, 'negotiation:started', { negotiation_id: negotiation.id, intent, mandate });

  // ── 1. Discovery ─────────────────────────────────────────────────────
  const shortlist = discovery.discover(intent);
  if (!shortlist.length) {
    Negotiations.update(negotiation.id, { status: 'failed', ended_at: new Date().toISOString() });
    emit(negotiation.id, 'negotiation:completed', { status: 'failed', reason: 'no merchants found' });
    return negotiation.id;
  }

  // ── 2. Spin up a MerchantAgent per shortlisted merchant ──────────────
  let active = shortlist.map((r) => ({
    agent: new MerchantAgent(r.merchant, r.item),
    merchant: r.merchant,
    item: r.item,
    lastAsk: null,
  }));

  Negotiations.update(negotiation.id, { status: 'negotiating' });
  const maxRounds = config.negotiation.maxRounds;
  let closed = null;
  let prevBuyerBid = null;

  // ── 3. Competitive negotiation rounds ────────────────────────────────
  for (let t = 1; t <= maxRounds && !closed; t++) {
    Negotiations.update(negotiation.id, { rounds: t });

    // Buyer posts a bid to the room.
    const buyerBid = buyer.bidAtRound(t, maxRounds);
    const buyerReason = await buyer.explain(t, maxRounds, prevBuyerBid);
    persistOffer(negotiation.id, t, 'buyer', null, null, buyerBid, quantity, buyerReason);
    auditor.record('BuyerAgent', HNP.OFFER, { round: t, bid_paise: buyerBid });
    emit(negotiation.id, 'offer:new', {
      round: t,
      from_role: 'buyer',
      unit_price_paise: buyerBid,
      rationale: buyerReason,
    });
    prevBuyerBid = buyerBid;
    await sleep(config.negotiation.roundDelayMs);

    // Each merchant answers with an ask.
    const asks = [];
    for (const m of active) {
      const ask = m.agent.priceAtRound(t, maxRounds);
      const reason = await m.agent.explain(t, maxRounds, m.lastAsk);
      m.lastAsk = ask;
      persistOffer(negotiation.id, t, 'merchant', m.merchant.id, m.item.id, ask, quantity, reason);
      auditor.record('MerchantAgent', HNP.COUNTER, {
        round: t,
        merchant: m.merchant.name,
        ask_paise: ask,
      });
      emit(negotiation.id, 'offer:new', {
        round: t,
        from_role: 'merchant',
        merchant_id: m.merchant.id,
        merchant_name: m.merchant.name,
        reputation: m.merchant.reputation,
        unit_price_paise: ask,
        rationale: reason,
      });
      asks.push({ ...m, ask });
      await sleep(Math.round(config.negotiation.roundDelayMs * 0.5));
    }

    // Which merchants have reached agreement (ask <= buyer's bid)?
    const agreeable = asks.filter((a) => a.ask <= buyerBid).sort((a, b) => a.ask - b.ask);
    if (!agreeable.length) continue;

    // Buyer intends to accept the CHEAPEST agreeable ask — but Guardian gates it.
    for (const candidate of agreeable) {
      auditor.record('BuyerAgent', HNP.ACCEPT_INTENT, {
        merchant: candidate.merchant.name,
        price_paise: candidate.ask,
      });
      const verdict = guardian.gate({
        merchant: Merchants.get(candidate.merchant.id), // fresh reputation
        item: candidate.item,
        unitPricePaise: candidate.ask,
        quantity,
        spentSoFarPaise: 0,
      });

      if (verdict.approved) {
        closed = { ...candidate, price: candidate.ask, guardianVerdict: verdict };
        break;
      }

      // Blocked: penalise the merchant's reputation and drop it from the room.
      const rep = recordReputationEvent(candidate.merchant.id, 'guardian_block');
      if (rep) emit(negotiation.id, 'reputation:update', rep);
      active = active.filter((x) => x.merchant.id !== candidate.merchant.id);
    }
  }

  // ── 4. No deal ───────────────────────────────────────────────────────
  if (!closed) {
    Negotiations.update(negotiation.id, { status: 'failed', ended_at: new Date().toISOString() });
    auditor.record('BuyerAgent', 'negotiation.failed', { reason: 'no compliant agreement within rounds' });
    emit(negotiation.id, 'negotiation:completed', { status: 'failed', reason: 'no compliant agreement' });
    return negotiation.id;
  }

  // ── 5. Close the deal ────────────────────────────────────────────────
  const total = closed.price * quantity;
  const listTotal = closed.item.list_price_paise * quantity;
  const deal = Deals.create({
    negotiation_id: negotiation.id,
    mandate_id: mandate.id,
    merchant_id: closed.merchant.id,
    item_id: closed.item.id,
    unit_price_paise: closed.price,
    quantity,
    total_paise: total,
    list_total_paise: listTotal,
    savings_paise: listTotal - total,
    status: 'closed',
  });

  Negotiations.update(negotiation.id, {
    status: 'closed',
    winner_id: closed.merchant.id,
    final_price_paise: closed.price,
    ended_at: new Date().toISOString(),
  });
  auditor.record('BuyerAgent', HNP.DEAL_CLOSED, {
    deal_id: deal.id,
    merchant: closed.merchant.name,
    unit_price_paise: closed.price,
    total_paise: total,
    savings_paise: listTotal - total,
  });
  emit(negotiation.id, 'deal:closed', {
    deal_id: deal.id,
    merchant_id: closed.merchant.id,
    merchant_name: closed.merchant.name,
    unit_price_paise: closed.price,
    quantity,
    total_paise: total,
    list_total_paise: listTotal,
    savings_paise: listTotal - total,
  });

  // ── 6. Settle + ProofOfDeal ──────────────────────────────────────────
  const transcript = Offers.byNegotiation(negotiation.id);
  const negFresh = Negotiations.get(negotiation.id);
  // When the resilience demo is requested, inject ONE transient gateway failure
  // so the SettlementAgent visibly retries and recovers (the "one failure
  // handled gracefully" bar). It recovers before exhausting the attempt bound.
  const settleResult = await settlement.settle({
    deal,
    mandate,
    merchant: Merchants.get(closed.merchant.id),
    item: closed.item,
    negotiation: negFresh,
    transcript,
    guardianVerdict: closed.guardianVerdict,
    failUntilAttempt: injectFailure ? 1 : 0,
  });

  if (settleResult?.ok) {
    emit(negotiation.id, 'negotiation:completed', { status: 'settled', deal_id: deal.id });
  }
  return negotiation.id;
}

function persistOffer(negotiationId, round, role, merchantId, itemId, unitPricePaise, quantity, rationale) {
  Offers.create({
    negotiation_id: negotiationId,
    round,
    from_role: role,
    merchant_id: merchantId,
    item_id: itemId,
    unit_price_paise: unitPricePaise,
    quantity,
    rationale,
  });
}
