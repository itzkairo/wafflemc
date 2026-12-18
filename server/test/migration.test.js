"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openDatabase, runMigrations } = require("../src/db");

test("002 upgrades an existing 001 database without losing orders", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wafflemc-migration-"));
  const migrationsDir = path.join(__dirname, "..", "src", "migrations");
  const db = openDatabase(path.join(dir, "old.sqlite"));
  try {
    db.exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);`);
    db.exec(fs.readFileSync(path.join(migrationsDir, "001_init.sql"), "utf8"));
    db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run("001_init.sql", new Date().toISOString());
    db.prepare(`INSERT INTO orders
      (id, public_token, rank_key, rank_name, minecraft_username, usd_price_cents, pkr_amount,
       exchange_rate, payment_method, payment_provider, payment_status, delivery_status, created_at, updated_at)
      VALUES ('ord_existing', 'token', 'lord', 'Lord', 'Notch', 200, 560, 280, 'easypaisa', 'mock', 'paid', 'pending', 'x', 'x')`).run();

    runMigrations(db, migrationsDir);

    const columns = db.prepare("PRAGMA table_info(orders)").all().map((row) => row.name);
    assert.ok(columns.includes("delivery_claimed_by"));
    assert.ok(columns.includes("delivery_lease_expires_at"));
    assert.ok(columns.includes("next_attempt_at"));
    assert.equal(db.prepare("SELECT minecraft_username FROM orders WHERE id = 'ord_existing'").get().minecraft_username, "Notch");
    assert.ok(db.prepare("SELECT version FROM schema_migrations WHERE version = '002_bridge_polling.sql'").get());
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
