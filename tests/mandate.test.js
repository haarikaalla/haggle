import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMandate } from '../src/core/mandate.js';

const baseMandate = {
  max_unit_price_paise: 750000,
  budget_paise: 800000,
  max_quantity: 2,
  category: 'electronics',
  min_reputation: 0.6,
  velocity_cap_paise: 2400000,
  expires_at: new Date(Date.now() + 3600_000).toISOString(),
};

const okCtx = {
  unitPricePaise: 700000,
  quantity: 1,
  category: 'electronics',
  merchantReputation: 0.8,
  spentSoFarPaise: 0,
};

test('approves a compliant offer', () => {
  const v = evaluateMandate(baseMandate, okCtx);
  assert.equal(v.approved, true);
  assert.equal(v.violations.length, 0);
});

test('blocks when unit price exceeds cap', () => {
  const v = evaluateMandate(baseMandate, { ...okCtx, unitPricePaise: 800000 });
  assert.equal(v.approved, false);
  assert.ok(v.violations.includes('unit_price_cap'));
});

test('blocks a low-reputation merchant', () => {
  const v = evaluateMandate(baseMandate, { ...okCtx, merchantReputation: 0.38 });
  assert.equal(v.approved, false);
  assert.ok(v.violations.includes('min_reputation'));
});

test('blocks on budget when quantity pushes total over cap', () => {
  const v = evaluateMandate(baseMandate, { ...okCtx, quantity: 2 });
  assert.equal(v.approved, false);
  assert.ok(v.violations.includes('budget_cap'));
});

test('blocks an expired mandate', () => {
  const expired = { ...baseMandate, expires_at: new Date(Date.now() - 1000).toISOString() };
  const v = evaluateMandate(expired, okCtx);
  assert.equal(v.approved, false);
  assert.ok(v.violations.includes('not_expired'));
});

test('every check reports a boolean and a detail (explainable)', () => {
  const v = evaluateMandate(baseMandate, okCtx);
  for (const c of v.checks) {
    assert.equal(typeof c.ok, 'boolean');
    assert.equal(typeof c.detail, 'string');
    assert.ok(c.rule.length > 0);
  }
});
