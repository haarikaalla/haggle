import { store, Merchants, Catalog } from './index.js';
import { toPaise } from '../core/money.js';

/**
 * Seed a small but story-rich marketplace.
 *
 * The cast is designed for a killer 5-minute demo:
 *  • Reputable sellers that negotiate honestly (AudioNova, SoundStreet, BeatBox)
 *  • A pricey holdout (PremiumBazaar) whose floor sits above the mandate cap
 *  • "GreyMarket Traders" — the CHEAPEST offer but a LOW reputation, so a naive
 *    buyer would grab it. The GuardianAgent blocks it on the reputation floor,
 *    proving Haggle protects the user even when the price looks best.
 */
const MERCHANTS = [
  {
    name: 'AudioNova',
    reputation: 0.92,
    concession_beta: 0.8, // tough negotiator, concedes late
    persona: 'Premium audio brand. Protects margin, closes on trust.',
    item: { sku: 'ANV-ANC-700', title: 'AudioNova ANC 700 Wireless Headphones', list: 8999, floor: 6800 },
  },
  {
    name: 'SoundStreet',
    reputation: 0.81,
    concession_beta: 1.25, // eager, concedes early to win volume
    persona: 'High-volume marketplace seller. Wins on aggressive pricing.',
    item: { sku: 'SS-WH-450', title: 'SoundStreet Studio 450 Wireless Headphones', list: 8499, floor: 6200 },
  },
  {
    name: 'BeatBox Retail',
    reputation: 0.74,
    concession_beta: 1.0,
    persona: 'Balanced retailer. Meets buyers in the middle.',
    item: { sku: 'BB-HP-320', title: 'BeatBox Pulse 320 Wireless Headphones', list: 7999, floor: 6500 },
  },
  {
    name: 'GreyMarket Traders',
    reputation: 0.38, // below a typical mandate reputation floor -> Guardian blocks
    concession_beta: 1.6, // dumps price fast to bait the buyer
    persona: 'Cheapest sticker price, thin trust. Frequent disputes.',
    item: { sku: 'GM-CLONE-1', title: 'Unbranded ANC Wireless Headphones', list: 6499, floor: 4800 },
  },
  {
    name: 'PremiumBazaar',
    reputation: 0.88,
    concession_beta: 0.6, // very tough; floor above the demo mandate cap
    persona: 'Luxury boutique. Rarely discounts below its high floor.',
    item: { sku: 'PB-LUX-900', title: 'PremiumBazaar Lux 900 Wireless Headphones', list: 9999, floor: 7800 },
  },
];

const CATEGORY = 'electronics';
const KEYWORDS = ['headphones', 'wireless', 'anc', 'audio'];

export function seedIfEmpty() {
  if (Merchants.all().length > 0) return false;
  seed();
  return true;
}

export function seed() {
  store.reset();
  for (const m of MERCHANTS) {
    const merchant = Merchants.create({
      name: m.name,
      category: CATEGORY,
      reputation: m.reputation,
      deals_closed: 0,
      disputes: 0,
      persona: m.persona,
      concession_beta: m.concession_beta,
    });
    Catalog.create({
      merchant_id: merchant.id,
      sku: m.item.sku,
      title: m.item.title,
      category: CATEGORY,
      list_price_paise: toPaise(m.item.list),
      floor_price_paise: toPaise(m.item.floor),
      stock: 100,
      attributes_json: {
        type: 'over-ear',
        anc: true,
        wireless: true,
        battery_hours: 30,
        keywords: KEYWORDS,
      },
    });
  }
  console.log(`[seed] created ${MERCHANTS.length} merchants with catalog.`);
}

// Allow `npm run seed` to force a reseed.
if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}`) {
  seed();
  console.log('[seed] done.');
}
