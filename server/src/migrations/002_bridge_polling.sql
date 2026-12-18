-- Outbound polling bridge: delivery leases so a plugin can claim paid orders
-- without an inbound port, and report the result back.

ALTER TABLE orders ADD COLUMN delivery_claimed_by TEXT;
ALTER TABLE orders ADD COLUMN delivery_lease_expires_at TEXT;
ALTER TABLE orders ADD COLUMN next_attempt_at TEXT;

CREATE INDEX idx_orders_bridge_queue
  ON orders (payment_status, delivery_status, next_attempt_at);
