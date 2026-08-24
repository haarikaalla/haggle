import { Catalog, Merchants } from '../db/index.js';
import { emit } from '../events/bus.js';
import { HNP } from '../core/protocol.js';

/**
 * DiscoveryAgent — turns a natural-language intent into a ranked shortlist of
 * merchant agents to negotiate with, reading the agent-readable catalog.
 *
 * Ranking blends price attractiveness with merchant reputation, so trustworthy
 * agents win discovery placement — the incentive that keeps the marketplace honest.
 */
export class DiscoveryAgent {
  constructor(negotiationId, auditor) {
    this.negotiationId = negotiationId;
    this.auditor = auditor;
  }

  /**
   * @param {{category:string, keywords:string[], maxUnitPricePaise:number, minReputation:number}} intent
   */
  discover(intent) {
    this.auditor.record('DiscoveryAgent', HNP.DISCOVER_REQUEST, intent);

    const keywords = (intent.keywords || []).map((k) => k.toLowerCase());
    let items = Catalog.all().filter((it) => {
      if (intent.category && it.category !== intent.category) return false;
      if (!keywords.length) return true;
      const hay = `${it.title} ${it.sku} ${JSON.stringify(it.attributes_json)}`.toLowerCase();
      return keywords.some((k) => hay.includes(k));
    });

    const results = items
      .map((it) => {
        const merchant = Merchants.get(it.merchant_id);
        // Price score: cheaper list price relative to cap scores higher.
        const priceScore = Math.max(0, 1 - it.list_price_paise / (intent.maxUnitPricePaise * 1.5));
        const repScore = merchant.reputation;
        const eligible = merchant.reputation >= (intent.minReputation ?? 0);
        const score = Number((0.55 * repScore + 0.45 * priceScore).toFixed(4));
        return { item: it, merchant, score, eligible };
      })
      // Keep even "ineligible" ones — a blocked merchant makes a great demo beat.
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    this.auditor.record('DiscoveryAgent', HNP.DISCOVER_RESULT, {
      matches: results.map((r) => ({ merchant: r.merchant.name, sku: r.item.sku, score: r.score })),
    });

    for (const r of results) {
      emit(this.negotiationId, 'discovery:result', {
        merchant_id: r.merchant.id,
        merchant_name: r.merchant.name,
        reputation: r.merchant.reputation,
        sku: r.item.sku,
        title: r.item.title,
        list_price_paise: r.item.list_price_paise,
        score: r.score,
        eligible: r.eligible,
      });
    }

    return results;
  }
}
