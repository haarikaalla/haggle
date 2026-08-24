/**
 * Spending Mandate policy engine.
 *
 * A mandate is the user's cryptographically-scoped authority delegated to the
 * BuyerAgent. The GuardianAgent evaluates EVERY candidate money action against
 * it. This is the "bounded and gated" bar from the Razorpay brief: no agent can
 * spend outside the envelope the human authorised.
 */

/**
 * @typedef {Object} MandateCheckContext
 * @property {number} unitPricePaise
 * @property {number} quantity
 * @property {string} category
 * @property {number} merchantReputation
 * @property {number} spentSoFarPaise  cumulative committed spend in this session
 */

/**
 * Evaluate a candidate deal against a mandate.
 * Returns a structured verdict with EVERY rule's pass/fail — fully explainable.
 */
export function evaluateMandate(mandate, ctx) {
  const total = ctx.unitPricePaise * ctx.quantity;
  const now = Date.now();
  const expired = new Date(mandate.expires_at).getTime() < now;

  const checks = [
    {
      rule: 'unit_price_cap',
      ok: ctx.unitPricePaise <= mandate.max_unit_price_paise,
      detail: `unit ${ctx.unitPricePaise} <= cap ${mandate.max_unit_price_paise}`,
    },
    {
      rule: 'budget_cap',
      ok: total <= mandate.budget_paise,
      detail: `total ${total} <= budget ${mandate.budget_paise}`,
    },
    {
      rule: 'quantity_cap',
      ok: ctx.quantity <= mandate.max_quantity,
      detail: `qty ${ctx.quantity} <= max ${mandate.max_quantity}`,
    },
    {
      rule: 'category_allow',
      ok: !mandate.category || mandate.category === ctx.category,
      detail: `category ${ctx.category} vs mandate ${mandate.category || 'any'}`,
    },
    {
      rule: 'min_reputation',
      ok: ctx.merchantReputation >= mandate.min_reputation,
      detail: `reputation ${ctx.merchantReputation.toFixed(2)} >= min ${mandate.min_reputation}`,
    },
    {
      rule: 'velocity_cap',
      ok: (ctx.spentSoFarPaise || 0) + total <= mandate.velocity_cap_paise,
      detail: `window spend ${(ctx.spentSoFarPaise || 0) + total} <= cap ${mandate.velocity_cap_paise}`,
    },
    {
      rule: 'not_expired',
      ok: !expired,
      detail: expired ? 'mandate expired' : 'within validity',
    },
  ];

  const failed = checks.filter((c) => !c.ok);
  return {
    approved: failed.length === 0,
    checks,
    violations: failed.map((c) => c.rule),
    reason: failed.length
      ? `Blocked by ${failed.map((c) => c.rule).join(', ')}`
      : 'All mandate constraints satisfied',
  };
}
