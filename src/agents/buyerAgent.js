import { rationale } from '../services/llm.js';
import { toRupees } from '../core/money.js';

/**
 * BuyerAgent — the user's autonomous purchasing agent.
 *
 * Holds the spending mandate and negotiates to minimise price. It anchors low
 * and concedes UP toward its reservation price (never above the mandate cap),
 * shaped by a patience exponent. It plays multiple merchants competitively and
 * always routes an intended acceptance through the Guardian before committing.
 */
export class BuyerAgent {
  constructor(mandate, { patience = 1.1 } = {}) {
    this.mandate = mandate;
    // Reservation = the most the buyer will ever pay = the mandate's hard cap.
    this.reservation = mandate.max_unit_price_paise;
    // Anchor aggressively below reservation to test each merchant's floor.
    this.anchor = Math.round(this.reservation * 0.55);
    this.patience = patience;
  }

  /** Buyer bid at round t of maxRounds (paise, integer, capped at reservation). */
  bidAtRound(t, maxRounds) {
    const frac = Math.min(1, t / maxRounds); // 0 -> 1
    const bid = this.anchor + (this.reservation - this.anchor) * Math.pow(frac, 1 / this.patience);
    return Math.min(this.reservation, Math.round(bid));
  }

  async explain(t, maxRounds, prevPaise) {
    const bid = this.bidAtRound(t, maxRounds);
    return rationale({
      role: 'buyer',
      round: t,
      priceRupees: toRupees(bid),
      prevRupees: prevPaise != null ? toRupees(prevPaise) : null,
      targetRupees: toRupees(this.reservation),
      mood: 'value',
    });
  }
}
