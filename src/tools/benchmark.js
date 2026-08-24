/**
 * `npm run benchmark` — headless measured-impact harness.
 *
 * Runs N autonomous negotiations against the seeded marketplace (no server, no
 * UI) and reports aggregate business impact: settle rate, Guardian block rate,
 * settlement recovery rate, money saved and average discount. Turns a single
 * demo run into defensible, measured value for judges.
 */
import { seedIfEmpty, seed } from '../db/seed.js';
import { store, Mandates, Negotiations, Deals, MoneyActions } from '../db/index.js';
import { runNegotiation } from '../agents/negotiationEngine.js';
import { toPaise, formatINR } from '../core/money.js';
import { config } from '../config.js';

// Make runs fast + deterministic for the benchmark.
config.negotiation.roundDelayMs = 0;

const N = Number(process.argv[2] || 20);

seed(); // fresh marketplace
seedIfEmpty();

const scenarios = [
  { intent: 'premium ANC headphones', maxUnitPriceRupees: 7500, budgetRupees: 8000, minReputation: 0.6, injectFailure: false },
  { intent: 'value wireless headphones', maxUnitPriceRupees: 7000, budgetRupees: 7200, minReputation: 0.55, injectFailure: false },
  { intent: 'resilience test order', maxUnitPriceRupees: 7500, budgetRupees: 8000, minReputation: 0.6, injectFailure: true },
];

function makeMandate(s) {
  return Mandates.create({
    user_ref: 'bench',
    intent: s.intent,
    category: 'electronics',
    max_unit_price_paise: toPaise(s.maxUnitPriceRupees),
    budget_paise: toPaise(s.budgetRupees),
    max_quantity: 1,
    min_reputation: s.minReputation,
    velocity_cap_paise: toPaise(s.budgetRupees * 3),
    velocity_window_sec: 3600,
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
  });
}

const run = async () => {
  console.log(`\nHaggle benchmark — ${N} negotiations\n`);
  for (let i = 0; i < N; i++) {
    const s = scenarios[i % scenarios.length];
    const mandate = makeMandate(s);
    await runNegotiation({
      mandate,
      intent: {
        category: 'electronics',
        keywords: ['headphones', 'wireless', 'anc'],
        maxUnitPricePaise: mandate.max_unit_price_paise,
        minReputation: mandate.min_reputation,
      },
      quantity: 1,
      injectFailure: s.injectFailure,
    });
    process.stdout.write('.');
  }

  const negs = Negotiations.all();
  const deals = negs.map((n) => Deals.byNegotiation(n.id)).filter(Boolean);
  const settled = deals.filter((d) => d.status === 'settled');
  const actions = MoneyActions.all();
  const gates = actions.filter((a) => a.action === 'gate');
  const blocks = gates.filter((a) => a.gate_result === 'blocked');
  const recoveries = actions.filter((a) => a.action === 'capture' && a.attempt > 1);
  const escalations = actions.filter((a) => a.action === 'escalate');
  const savings = settled.reduce((s, d) => s + d.savings_paise, 0);
  const list = settled.reduce((s, d) => s + d.list_total_paise, 0);

  const pct = (a, b) => (b ? ((a / b) * 100).toFixed(1) + '%' : 'n/a');

  console.log('\n\n── Measured impact ──────────────────────────────────────');
  console.log('negotiations run     :', negs.length);
  console.log('deals closed         :', deals.length);
  console.log('deals settled        :', settled.length, `(${pct(settled.length, deals.length)})`);
  console.log('guardian gates       :', gates.length);
  console.log('guardian blocks      :', blocks.length, `(${pct(blocks.length, gates.length)} of gates)`);
  console.log('settlement recoveries:', recoveries.length, '(transient failures auto-recovered)');
  console.log('escalations          :', escalations.length, '(stopping rule reached, no funds moved)');
  console.log('total money saved    :', formatINR(savings), `(avg ${pct(savings, list)} vs list)`);
  console.log('');

  // Leave the store clean for the next real demo.
  store.reset();
  seed();
  console.log('[benchmark] store reset for demo.\n');
};

run();
