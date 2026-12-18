"use strict";

const { nowIso } = require("./lib");

/**
 * Delivery queue for the outbound-polling Paper plugin.
 *
 * The plugin claims paid orders over HTTPS. A claim is a short lease, so a
 * crashed plugin never loses an order: the lease expires and the order is
 * claimable again. The plugin also keeps a local ledger, so the LuckPerms
 * command is never applied twice for the same order ID.
 */
function createDeliveryService({ db, config, logger = console }) {
  function getOrder(orderId) {
    return db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
  }

  function log(orderId, attempt, status, message) {
    db.prepare("INSERT INTO delivery_log (order_id, attempt, status, message, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(orderId, attempt, status, String(message || "").slice(0, 500), nowIso());
  }

  /** Atomically lease up to `limit` deliverable orders to one plugin instance. */
  function claim(serverId, limit = 3) {
    const now = nowIso();
    const leaseUntil = new Date(Date.now() + config.bridge.leaseSeconds * 1000).toISOString();
    const max = Math.min(Math.max(Number(limit) || 1, 1), 10);

    db.exec("BEGIN IMMEDIATE;");
    try {
      const rows = db.prepare(`UPDATE orders
        SET delivery_status = 'delivering',
            delivery_claimed_by = ?,
            delivery_lease_expires_at = ?,
            delivery_attempts = delivery_attempts + 1,
            updated_at = ?
        WHERE id IN (
          SELECT id FROM orders
          WHERE payment_status = 'paid'
            AND delivery_attempts < ?
            AND (
              (delivery_status IN ('pending', 'failed')
                AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
              OR (delivery_status = 'delivering'
                AND delivery_lease_expires_at IS NOT NULL
                AND delivery_lease_expires_at < ?)
            )
          ORDER BY created_at ASC
          LIMIT ?
        )
        RETURNING id, minecraft_username, rank_key, delivery_attempts`).all(
        serverId, leaseUntil, now, config.bridge.maxAttempts, now, now, max
      );
      db.exec("COMMIT;");
      for (const row of rows) log(row.id, row.delivery_attempts, "claimed", "Claimed by " + serverId);
      return rows;
    } catch (error) {
      db.exec("ROLLBACK;");
      throw error;
    }
  }

  /** Record the plugin's result. Idempotent: a duplicate "delivered" is accepted. */
  function report(serverId, orderId, status, message) {
    const order = getOrder(orderId);
    if (!order) return { ok: false, httpStatus: 404, reason: "Unknown order." };
    if (order.payment_status !== "paid") return { ok: false, httpStatus: 409, reason: "Order is not paid." };
    if (order.delivery_status === "delivered") return { ok: true, status: "duplicate" };
    if (order.delivery_status !== "delivering" || order.delivery_claimed_by !== serverId) {
      return { ok: false, httpStatus: 409, reason: "Order is not claimed by this server." };
    }

    const timestamp = nowIso();
    const cleanMessage = String(message || "").slice(0, 500);

    if (status === "delivered") {
      db.prepare(`UPDATE orders
        SET delivery_status = 'delivered', delivered_at = ?, last_error = NULL,
            next_attempt_at = NULL, delivery_lease_expires_at = NULL,
            delivery_claimed_by = NULL, updated_at = ?
        WHERE id = ? AND payment_status = 'paid'`).run(timestamp, timestamp, orderId);
      log(orderId, order.delivery_attempts, "delivered", cleanMessage || "Rank delivered.");
      logger.info(`Rank delivered: order ${orderId} -> ${order.minecraft_username} (${order.rank_key})`);
      return { ok: true, status: "delivered" };
    }

    if (status !== "failed") return { ok: false, httpStatus: 400, reason: "Invalid delivery status." };

    const attempt = Math.max(order.delivery_attempts, 1);
    const backoffMs = Math.min(config.delivery.retryBaseMs * Math.pow(2, attempt - 1), 5 * 60 * 1000);
    const nextAttempt = new Date(Date.now() + backoffMs).toISOString();
    db.prepare(`UPDATE orders
      SET delivery_status = 'failed', last_error = ?, next_attempt_at = ?,
          delivery_lease_expires_at = NULL, delivery_claimed_by = NULL, updated_at = ?
      WHERE id = ? AND delivery_status <> 'delivered'`).run(cleanMessage || "Rank delivery failed.", nextAttempt, timestamp, orderId);
    log(orderId, attempt, "failed", cleanMessage || "Rank delivery failed.");
    logger.warn(`Rank delivery failed for ${orderId}: ${cleanMessage || "unknown error"}`);
    return { ok: true, status: "failed", nextAttemptAt: nextAttempt };
  }

  /** Admin action: make a paid, undelivered order claimable again immediately. */
  function queueRetry(orderId) {
    const order = getOrder(orderId);
    if (!order) return { ok: false, reason: "Unknown order." };
    if (order.payment_status !== "paid") return { ok: false, reason: "Order is not paid." };
    if (order.delivery_status === "delivered") return { ok: false, reason: "Order is already delivered." };
    db.prepare(`UPDATE orders
      SET delivery_status = 'pending', delivery_attempts = 0, next_attempt_at = NULL,
          delivery_lease_expires_at = NULL, delivery_claimed_by = NULL, updated_at = ?
      WHERE id = ?`).run(nowIso(), orderId);
    log(orderId, order.delivery_attempts, "requeued", "Requeued by an administrator.");
    return { ok: true, status: "pending" };
  }

  function pendingCount() {
    return db.prepare(`SELECT COUNT(*) AS n FROM orders
      WHERE payment_status = 'paid' AND delivery_status <> 'delivered'`).get().n;
  }

  return { claim, report, queueRetry, pendingCount, getOrder };
}

module.exports = { createDeliveryService };
