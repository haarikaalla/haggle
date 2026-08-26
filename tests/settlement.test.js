import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { config } from '../src/config.js';
// Keep the resilience demo fast in tests.
config.negotiation.roundDelayMs = 0;
config.resilience.backoffBaseMs = 1;

import { store, Merchants, Catalog, Mandates, Negotiations, Deals, MoneyActions, Proofs } from '../src/db/index.js';
import { seed } from '../src/db/seed.js';
import { AuditorAgent } from '../src/agents/auditorAgent.js';
import { SettlementAgent } from '../src/agents/settlementAgent.js';
import { createOrder } from '../src/services/razorpay.js';

function makeDeal() {
  const merchant = Merchants.all()[0];
  const item = Catalog.byMerchant(merchant.id)[0];
  const mandate = Mandates.create({
    user_ref: 'test',
    intent: 'settlement test',
    category: 'electronics',
    max_unit_price_paise: 750000,
    budget_paise: 800000,
    max_quantity: 1,
    min_reputation: 0.5,
    velocity_cap_paise: 2400000,
    velocity_window_sec: 3600,
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
  });
  const negotiation = Negotiations.create({ mandate_id: mandate.id, status: 'closed', rounds: 3 });
  const deal = Deals.create({
    negotiation_id: negotiation.id,
    mandate_id: mandate.id,
    merchant_id: merchant.id,
    item_id: item.id,
    unit_price_paise: 663000,
    quantity: 1,
    total_paise: 663000,
    list_total_paise: item.list_price_paise,
    savings_paise: item.list_price_paise - 663000,
    status: 'closed',
  });
  return { merchant, item, mandate, negotiation, deal };
}

async function settle({ failUntilAttempt }) {
  const { merchant, item, mandate, negotiation, deal } = makeDeal();
  const auditor = new AuditorAgent(negotiation.id);
  const agent = new SettlementAgent(negotiation.id, auditor);
  const result = await agent.settle({
    deal,
    mandate,
    merchant,
    item,
    negotiation,
    transcript: [],
    guardianVerdict: { approved: true, checks: [] },
    failUntilAttempt,
  });
  return { result, deal, negotiation };
}

before(() => seed());
after(() => seed());

test('recovers from a transient failure and captures on retry', async () => {
  const { result, deal, negotiation } = await settle({ failUntilAttempt: 1 });

  assert.equal(result.ok, true);
  assert.equal(result.settlement.status, 'captured');

  const actions = MoneyActions.byNegotiation(negotiation.id);
  const retry = actions.find((a) => a.action === 'retry');
  const capture = actions.find((a) => a.action === 'capture' && a.status === 'ok');

  assert.ok(retry, 'a retry action should be recorded');
  assert.equal(retry.status, 'retrying');
  assert.ok(capture, 'a successful capture should be recorded');
  assert.ok(capture.attempt > 1, 'capture should succeed on a later attempt (recovered)');

  // The deal settled and a proof was minted.
  assert.equal(Deals.get(deal.id).status, 'settled');
  assert.ok(Proofs.byDeal(deal.id), 'a ProofOfDeal should be minted after recovery');
});

test('escalates under the stopping rule when all attempts are exhausted, charging nothing', async () => {
  const { result, deal, negotiation } = await settle({ failUntilAttempt: config.resilience.maxSettlementAttempts });

  assert.equal(result.ok, false);
  assert.equal(result.escalated, true);

  const actions = MoneyActions.byNegotiation(negotiation.id);
  const escalate = actions.find((a) => a.action === 'escalate');
  assert.ok(escalate, 'an escalation action should be recorded');
  assert.equal(escalate.status, 'escalated');

  // No capture, no proof — the customer was not charged.
  assert.equal(actions.some((a) => a.action === 'capture' && a.status === 'ok'), false);
  assert.equal(Deals.get(deal.id).status, 'failed');
  assert.equal(Proofs.byDeal(deal.id), null);
});

test('order creation is idempotent for the same deal (no double-charge)', async () => {
  const { deal } = makeDeal();
  const a = await createOrder({ dealId: deal.id, amountPaise: deal.total_paise, idempotencyKey: `haggle_${deal.id}` });
  const b = await createOrder({ dealId: deal.id, amountPaise: deal.total_paise, idempotencyKey: `haggle_${deal.id}` });
  assert.equal(a.order_id, b.order_id, 'same deal must map to the same order id across retries');
});
