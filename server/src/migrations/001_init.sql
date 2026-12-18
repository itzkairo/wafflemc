-- WaffleMC order, payment and rank-delivery schema (SQLite).

CREATE TABLE orders (
  id                  TEXT PRIMARY KEY,
  public_token        TEXT NOT NULL UNIQUE,
  rank_key            TEXT NOT NULL,
  rank_name           TEXT NOT NULL,
  minecraft_username  TEXT NOT NULL,
  usd_price_cents     INTEGER NOT NULL CHECK (usd_price_cents > 0),
  pkr_amount          INTEGER NOT NULL CHECK (pkr_amount > 0),
  exchange_rate       REAL NOT NULL CHECK (exchange_rate > 0),
  payment_method      TEXT NOT NULL,
  payment_provider    TEXT NOT NULL,
  payment_status      TEXT NOT NULL DEFAULT 'pending'
                      CHECK (payment_status IN ('pending', 'paid', 'failed', 'refunded')),
  delivery_status     TEXT NOT NULL DEFAULT 'pending'
                      CHECK (delivery_status IN ('pending', 'delivering', 'delivered', 'failed')),
  transaction_id      TEXT UNIQUE,
  provider_session_id TEXT UNIQUE,
  delivery_attempts   INTEGER NOT NULL DEFAULT 0,
  last_error          TEXT,
  paid_at             TEXT,
  delivered_at        TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);

CREATE INDEX idx_orders_created_at ON orders (created_at DESC);
CREATE INDEX idx_orders_delivery ON orders (payment_status, delivery_status);
CREATE INDEX idx_orders_username ON orders (minecraft_username);

CREATE TABLE payment_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  provider    TEXT NOT NULL,
  event_id    TEXT NOT NULL UNIQUE,
  order_id    TEXT,
  kind        TEXT NOT NULL,
  payload     TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE TABLE delivery_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id    TEXT NOT NULL,
  attempt     INTEGER NOT NULL,
  status      TEXT NOT NULL,
  message     TEXT,
  created_at  TEXT NOT NULL
);

CREATE INDEX idx_delivery_log_order ON delivery_log (order_id, id DESC);

CREATE TABLE admin_audit (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  actor       TEXT NOT NULL,
  action      TEXT NOT NULL,
  order_id    TEXT,
  detail      TEXT,
  created_at  TEXT NOT NULL
);
