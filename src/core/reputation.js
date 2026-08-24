import { Merchants, ReputationEvents } from '../db/index.js';
import { clamp } from './money.js';

/**
 * Agent reputation scoring.
 *
 * Reputation is a 0..1 trust score that (a) gates a merchant's eligibility via
 * the mandate's min_reputation and (b) ranks merchants during Discovery. It is
 * updated by settlement outcomes, creating an incentive for honest agents —
 * the flywheel that makes an open agent marketplace safe.
 */

const WEIGHTS = {
  settled: +0.04,
  fast_close: +0.01,
  guardian_block: -0.06, // a merchant that tried to breach the mandate
  dispute: -0.15,
  failed_settlement: -0.08,
};

export function recordReputationEvent(merchantId, reason) {
  const merchant = Merchants.get(merchantId);
  if (!merchant) return null;
  const delta = WEIGHTS[reason] ?? 0;
  const next = clamp(Number((merchant.reputation + delta).toFixed(4)), 0, 1);

  ReputationEvents.create({ merchant_id: merchantId, delta, reason });
  Merchants.update(merchantId, {
    reputation: next,
    deals_closed: reason === 'settled' ? (merchant.deals_closed || 0) + 1 : merchant.deals_closed,
    disputes: reason === 'dispute' ? (merchant.disputes || 0) + 1 : merchant.disputes,
  });
  return { merchantId, delta, reputation: next };
}
