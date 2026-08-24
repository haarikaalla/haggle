import { rationale } from '../services/llm.js';
import { toRupees } from '../core/money.js';

/**
 * MerchantAgent — an autonomous seller.
 *
 * Uses a monotonic time-based concession strategy (Faratin et al.): it opens at
 * list price and concedes toward its private floor as rounds elapse, shaped by a
 * personality exponent `beta`. beta<1 => holds firm early (tough); beta>1 =>
 * concedes early (eager). It never sells below floor — economically rational.
 */
export class MerchantAgent {
  constructor(merchant, item) {
    this.merchant = merchant;
    this.item = item;
    this.list = item.list_price_paise;
    this.floor = item.floor_price_paise;
    this.beta = merchant.concession_beta || 1.0;
  }

  /** Seller ask at round t of maxRounds (paise, integer). */
  priceAtRound(t, maxRounds) {
    const frac = Math.max(0, (maxRounds - t) / maxRounds); // 1 -> 0
    const price = this.floor + (this.list - this.floor) * Math.pow(frac, 1 / this.beta);
    return Math.max(this.floor, Math.round(price));
  }

  /** Will this merchant accept a buyer's bid this round? */
  accepts(buyerBidPaise, t, maxRounds) {
    return buyerBidPaise >= this.priceAtRound(t, maxRounds);
  }

  mood(t, maxRounds) {
    return this.priceAtRound(t, maxRounds) - this.floor < (this.list - this.floor) * 0.15 ? 'firm' : 'flexible';
  }

  async explain(t, maxRounds, prevPaise) {
    const price = this.priceAtRound(t, maxRounds);
    return rationale({
      role: 'merchant',
      merchantName: this.merchant.name,
      round: t,
      priceRupees: toRupees(price),
      prevRupees: prevPaise != null ? toRupees(prevPaise) : null,
      targetRupees: toRupees(this.floor),
      mood: this.mood(t, maxRounds),
    });
  }
}
