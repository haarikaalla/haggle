import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';

import { config } from '../src/config.js';
import { api } from '../src/routes/api.js';
import { store, Merchants, Catalog, Mandates, Negotiations, Deals, Settlements, MoneyActions } from '../src/db/index.js';
import { seed } from '../src/db/seed.js';

let server;
let baseUrl;

function buildApp() {
  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    }),
  );
  app.use('/api', api);
  return app;
}

/** Seed a settled deal + settlement with a known order id. */
function seedSettlement(orderId) {
  const merchant = Merchants.all()[0];
  const item = Catalog.byMerchant(merchant.id)[0];
  const mandate = Mandates.create({
    user_ref: 'wh',
    intent: 'webhook test',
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
    status: 'settled',
  });
  Settlements.create({
    deal_id: deal.id,
    provider: 'razorpay',
    order_id: orderId,
    payment_id: null,
    amount_paise: deal.total_paise,
    currency: 'INR',
    status: 'created',
  });
  return { deal, negotiation };
}

function sign(rawBody) {
  return crypto.createHmac('sha256', config.webhookSecret).update(rawBody).digest('hex');
}

before(async () => {
  seed();
  const app = buildApp();
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  seed();
});

test('a validly-signed payment.captured webhook updates the ledger and settlement', async () => {
  const orderId = 'order_TESTWEBHOOK01';
  const { deal, negotiation } = seedSettlement(orderId);

  const payload = {
    event: 'payment.captured',
    payload: { payment: { entity: { order_id: orderId, amount: deal.total_paise } } },
  };
  const rawBody = JSON.stringify(payload);

  const res = await fetch(`${baseUrl}/api/webhooks/razorpay`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-razorpay-signature': sign(rawBody) },
    body: rawBody,
  });
  const json = await res.json();

  assert.equal(res.status, 200);
  assert.equal(json.ledger_updated, true);

  // Ledger got a webhook_capture entry for this deal.
  const actions = MoneyActions.byNegotiation(negotiation.id);
  const wh = actions.find((a) => a.action === 'webhook_capture');
  assert.ok(wh, 'a webhook_capture money-action should be recorded');
  assert.equal(wh.deal_id, deal.id);
  assert.equal(wh.amount_paise, deal.total_paise);

  // Settlement flipped to captured.
  assert.equal(Settlements.byOrderId(orderId).status, 'captured');
});

test('a forged signature is rejected and does not touch the ledger', async () => {
  const orderId = 'order_TESTWEBHOOK02';
  const { negotiation } = seedSettlement(orderId);

  const payload = {
    event: 'payment.captured',
    payload: { payment: { entity: { order_id: orderId, amount: 663000 } } },
  };
  const rawBody = JSON.stringify(payload);

  const res = await fetch(`${baseUrl}/api/webhooks/razorpay`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-razorpay-signature': 'deadbeef' },
    body: rawBody,
  });

  assert.equal(res.status, 400);
  const actions = MoneyActions.byNegotiation(negotiation.id);
  assert.equal(actions.some((a) => a.action === 'webhook_capture'), false);
  assert.equal(Settlements.byOrderId(orderId).status, 'created');
});
