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

test('blocks on budget independently (unit under cap, total over budget)', () => {
  // qty=1 keeps quantity_cap satisfied; a budget below the unit price isolates
  // the budget rule from the unit-price and quantity rules.
  const m = { ...baseMandate, max_unit_price_paise: 750000, budget_paise: 600000, max_quantity: 5 };
  const v = evaluateMandate(m, { ...okCtx, unitPricePaise: 700000, quantity: 1 });
  assert.equal(v.approved, false);
  assert.deepEqual(v.violations, ['budget_cap']);
});

test('blocks on quantity independently (total still under budget)', () => {
  // Large budget so only the quantity rule can fail.
  const m = { ...baseMandate, max_quantity: 2, budget_paise: 100000000 };
  const v = evaluateMandate(m, { ...okCtx, unitPricePaise: 100000, quantity: 3 });
  assert.equal(v.approved, false);
  assert.deepEqual(v.violations, ['quantity_cap']);
});

test('blocks on category mismatch independently', () => {
  const v = evaluateMandate(baseMandate, { ...okCtx, category: 'grocery' });
  assert.equal(v.approved, false);
  assert.deepEqual(v.violations, ['category_allow']);
});

test('blocks a low-reputation merchant', () => {
  const v = evaluateMandate(baseMandate, { ...okCtx, merchantReputation: 0.38 });
  assert.equal(v.approved, false);
  assert.ok(v.violations.includes('min_reputation'));
});

test('blocks on velocity cap independently (budget ok, window spend over cap)', () => {
  // Budget high enough to pass; prior window spend pushes the velocity total over.
  const m = { ...baseMandate, budget_paise: 100000000, velocity_cap_paise: 1000000 };
  const v = evaluateMandate(m, { ...okCtx, unitPricePaise: 700000, quantity: 1, spentSoFarPaise: 500000 });
  assert.equal(v.approved, false);
  assert.deepEqual(v.violations, ['velocity_cap']);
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
