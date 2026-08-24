import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Embedded JSON-backed store implementing the canonical schema in schema.sql.
 * Chosen over a native DB (better-sqlite3) so Haggle installs and runs with
 * ZERO compile steps on any machine — critical for a flawless live demo.
 * Every repository maps 1:1 to a table; swapping to Postgres is mechanical.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');
const DATA_FILE = path.join(DATA_DIR, 'haggle.json');

const EMPTY = () => ({
  merchants: [],
  catalog_items: [],
  mandates: [],
  negotiations: [],
  offers: [],
  deals: [],
  audit_log: [],
  proofs: [],
  settlements: [],
  reputation_events: [],
  money_actions: [],
});

class Store {
  constructor() {
    this._data = EMPTY();
    this._seq = 0;
    this._load();
  }

  _load() {
    try {
      if (fs.existsSync(DATA_FILE)) {
        const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
        this._data = { ...EMPTY(), ...raw.data };
        this._seq = raw.seq || 0;
      }
    } catch (err) {
      console.warn('[store] could not load data file, starting fresh:', err.message);
      this._data = EMPTY();
    }
  }

  _persist() {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(DATA_FILE, JSON.stringify({ seq: this._seq, data: this._data }, null, 2));
    } catch (err) {
      console.warn('[store] persist failed:', err.message);
    }
  }

  reset() {
    this._data = EMPTY();
    this._seq = 0;
    this._persist();
  }

  nextSeq() {
    return ++this._seq;
  }

  /** Generic insert. Adds id + created_at if absent. */
  insert(collection, row) {
    if (!this._data[collection]) throw new Error(`unknown collection: ${collection}`);
    const record = {
      id: row.id || randomUUID(),
      created_at: row.created_at || new Date().toISOString(),
      ...row,
    };
    this._data[collection].push(record);
    this._persist();
    return record;
  }

  update(collection, id, patch) {
    const col = this._data[collection];
    const idx = col.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    col[idx] = { ...col[idx], ...patch };
    this._persist();
    return col[idx];
  }

  get(collection, id) {
    return this._data[collection].find((r) => r.id === id) || null;
  }

  all(collection) {
    return [...this._data[collection]];
  }

  where(collection, predicate) {
    return this._data[collection].filter(predicate);
  }
}

export const store = new Store();

// ── Thin, intention-revealing repositories ────────────────────────────
export const Merchants = {
  create: (m) => store.insert('merchants', m),
  get: (id) => store.get('merchants', id),
  all: () => store.all('merchants'),
  update: (id, patch) => store.update('merchants', id, patch),
};

export const Catalog = {
  create: (i) => store.insert('catalog_items', i),
  get: (id) => store.get('catalog_items', id),
  all: () => store.all('catalog_items'),
  byMerchant: (mid) => store.where('catalog_items', (i) => i.merchant_id === mid),
  byCategory: (cat) => store.where('catalog_items', (i) => i.category === cat),
  update: (id, patch) => store.update('catalog_items', id, patch),
};

export const Mandates = {
  create: (m) => store.insert('mandates', m),
  get: (id) => store.get('mandates', id),
};

export const Negotiations = {
  create: (n) => store.insert('negotiations', n),
  get: (id) => store.get('negotiations', id),
  all: () => store.all('negotiations'),
  update: (id, patch) => store.update('negotiations', id, patch),
};

export const Offers = {
  create: (o) => store.insert('offers', o),
  byNegotiation: (nid) => store.where('offers', (o) => o.negotiation_id === nid),
};

export const Deals = {
  create: (d) => store.insert('deals', d),
  get: (id) => store.get('deals', id),
  byNegotiation: (nid) => store.where('deals', (d) => d.negotiation_id === nid)[0] || null,
  update: (id, patch) => store.update('deals', id, patch),
};

export const Proofs = {
  create: (p) => store.insert('proofs', p),
  get: (id) => store.get('proofs', id),
  byDeal: (did) => store.where('proofs', (p) => p.deal_id === did)[0] || null,
};

export const Settlements = {
  create: (s) => store.insert('settlements', s),
  update: (id, patch) => store.update('settlements', id, patch),
  byDeal: (did) => store.where('settlements', (s) => s.deal_id === did)[0] || null,
  byOrderId: (oid) => store.where('settlements', (s) => s.order_id === oid)[0] || null,
};

export const ReputationEvents = {
  create: (e) => store.insert('reputation_events', e),
  byMerchant: (mid) => store.where('reputation_events', (e) => e.merchant_id === mid),
};

export const MoneyActions = {
  create: (a) => store.insert('money_actions', a),
  update: (id, patch) => store.update('money_actions', id, patch),
  byNegotiation: (nid) =>
    store.where('money_actions', (a) => a.negotiation_id === nid).sort((a, b) => (a.created_at < b.created_at ? -1 : 1)),
  byDeal: (did) => store.where('money_actions', (a) => a.deal_id === did),
  all: () => store.all('money_actions'),
};

export const AuditLog = {
  append: (entry) => store.insert('audit_log', entry),
  byNegotiation: (nid) =>
    store
      .where('audit_log', (a) => a.negotiation_id === nid)
      .sort((a, b) => a.seq - b.seq),
  nextSeq: () => store.nextSeq(),
};
