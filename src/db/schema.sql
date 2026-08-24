-- ═══════════════════════════════════════════════════════════════════════
-- HAGGLE — CANONICAL DATA SCHEMA (reference)
-- ═══════════════════════════════════════════════════════════════════════
-- This is the authoritative schema for Haggle's Trust, Negotiation and
-- Settlement layer. The runtime uses an embedded JSON-backed store
-- (src/db/index.js) that implements these exact collections/columns so the
-- project installs and runs with ZERO native build steps. Swap in Postgres
-- or SQLite by mapping each repository to these tables 1:1.
-- ═══════════════════════════════════════════════════════════════════════

-- Autonomous merchant participants. Each has a MerchantAgent brain.
CREATE TABLE merchants (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  category          TEXT NOT NULL,
  reputation        REAL NOT NULL DEFAULT 0.75,   -- 0..1, drives discovery rank
  deals_closed      INTEGER NOT NULL DEFAULT 0,
  disputes          INTEGER NOT NULL DEFAULT 0,
  persona           TEXT NOT NULL,                -- negotiation personality
  concession_beta   REAL NOT NULL DEFAULT 1.0,    -- concession curve exponent
  created_at        TEXT NOT NULL
);

-- Agent-readable catalog. One row per sellable SKU per merchant.
CREATE TABLE catalog_items (
  id                TEXT PRIMARY KEY,
  merchant_id       TEXT NOT NULL REFERENCES merchants(id),
  sku               TEXT NOT NULL,
  title             TEXT NOT NULL,
  category          TEXT NOT NULL,
  list_price_paise  INTEGER NOT NULL,             -- shelf price (paise)
  floor_price_paise INTEGER NOT NULL,             -- reservation price (private)
  stock             INTEGER NOT NULL DEFAULT 100,
  attributes_json   TEXT NOT NULL DEFAULT '{}',   -- structured, agent-readable
  created_at        TEXT NOT NULL
);

-- A user-authorised spending mandate held by the BuyerAgent.
CREATE TABLE mandates (
  id                    TEXT PRIMARY KEY,
  user_ref              TEXT NOT NULL,
  intent                TEXT NOT NULL,
  category              TEXT,
  max_unit_price_paise  INTEGER NOT NULL,          -- hard per-unit cap
  budget_paise          INTEGER NOT NULL,          -- hard total cap
  max_quantity          INTEGER NOT NULL DEFAULT 1,
  min_reputation        REAL NOT NULL DEFAULT 0.5,
  velocity_cap_paise    INTEGER NOT NULL,          -- max spend per window
  velocity_window_sec   INTEGER NOT NULL DEFAULT 3600,
  expires_at            TEXT NOT NULL,
  created_at            TEXT NOT NULL
);

-- A negotiation session between one BuyerAgent and N MerchantAgents.
CREATE TABLE negotiations (
  id            TEXT PRIMARY KEY,
  mandate_id    TEXT NOT NULL REFERENCES mandates(id),
  status        TEXT NOT NULL,   -- discovering|negotiating|closed|failed
  winner_id     TEXT REFERENCES merchants(id),
  final_price_paise INTEGER,
  rounds        INTEGER NOT NULL DEFAULT 0,
  started_at    TEXT NOT NULL,
  ended_at      TEXT
);

-- Every offer / counter-offer exchanged (the negotiation transcript).
CREATE TABLE offers (
  id              TEXT PRIMARY KEY,
  negotiation_id  TEXT NOT NULL REFERENCES negotiations(id),
  round           INTEGER NOT NULL,
  from_role       TEXT NOT NULL,   -- buyer|merchant
  merchant_id     TEXT REFERENCES merchants(id),
  item_id         TEXT REFERENCES catalog_items(id),
  unit_price_paise INTEGER NOT NULL,
  quantity        INTEGER NOT NULL,
  rationale       TEXT,
  created_at      TEXT NOT NULL
);

-- A closed, Guardian-approved deal ready for settlement.
CREATE TABLE deals (
  id               TEXT PRIMARY KEY,
  negotiation_id   TEXT NOT NULL REFERENCES negotiations(id),
  mandate_id       TEXT NOT NULL REFERENCES mandates(id),
  merchant_id      TEXT NOT NULL REFERENCES merchants(id),
  item_id          TEXT NOT NULL REFERENCES catalog_items(id),
  unit_price_paise INTEGER NOT NULL,
  quantity         INTEGER NOT NULL,
  total_paise      INTEGER NOT NULL,
  list_total_paise INTEGER NOT NULL,
  savings_paise    INTEGER NOT NULL,
  status           TEXT NOT NULL,   -- closed|settling|settled|failed
  created_at       TEXT NOT NULL
);

-- Immutable, hash-chained audit ledger (tamper-evident).
CREATE TABLE audit_log (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  negotiation_id TEXT NOT NULL,
  actor          TEXT NOT NULL,   -- which agent produced the event
  event_type     TEXT NOT NULL,
  payload_json   TEXT NOT NULL,
  prev_hash      TEXT NOT NULL,
  hash           TEXT NOT NULL,   -- sha256(prev_hash + canonical(entry))
  created_at     TEXT NOT NULL
);

-- ProofOfDeal artifacts — signed, portable, independently verifiable.
CREATE TABLE proofs (
  id              TEXT PRIMARY KEY,
  deal_id         TEXT NOT NULL REFERENCES deals(id),
  negotiation_id  TEXT NOT NULL REFERENCES negotiations(id),
  artifact_json   TEXT NOT NULL,   -- canonical ProofOfDeal document
  audit_head_hash TEXT NOT NULL,   -- seals the audit chain at close time
  signature       TEXT NOT NULL,   -- HMAC-SHA256 over artifact
  created_at      TEXT NOT NULL
);

-- Razorpay (or simulated) settlement records.
CREATE TABLE settlements (
  id               TEXT PRIMARY KEY,
  deal_id          TEXT NOT NULL REFERENCES deals(id),
  provider         TEXT NOT NULL,   -- razorpay|simulated
  order_id         TEXT,
  payment_id       TEXT,
  amount_paise     INTEGER NOT NULL,
  currency         TEXT NOT NULL DEFAULT 'INR',
  status           TEXT NOT NULL,   -- created|captured|failed
  raw_json         TEXT,
  created_at       TEXT NOT NULL
);

-- Reputation events feeding the merchant trust score.
CREATE TABLE reputation_events (
  id           TEXT PRIMARY KEY,
  merchant_id  TEXT NOT NULL REFERENCES merchants(id),
  delta        REAL NOT NULL,
  reason       TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

-- Money-Action Ledger — the "every money action explainable, bounded and gated"
-- artifact. One row per attempted movement of money, each carrying its own
-- explanation, the bound that constrained it, and the gate decision.
CREATE TABLE money_actions (
  id             TEXT PRIMARY KEY,
  negotiation_id TEXT NOT NULL REFERENCES negotiations(id),
  deal_id        TEXT REFERENCES deals(id),
  action         TEXT NOT NULL,   -- gate|authorize|capture|retry|escalate|refund
  amount_paise   INTEGER NOT NULL,
  explanation    TEXT NOT NULL,   -- human-readable WHY
  bounded_by     TEXT NOT NULL,   -- which mandate bound constrained this action
  gate_result    TEXT NOT NULL,   -- approved|blocked|n/a
  status         TEXT NOT NULL,   -- ok|failed|retrying|escalated
  attempt        INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL
);
