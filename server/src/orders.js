"use strict";

const { randomId, randomToken, safeEqual, isValidUsername, nowIso } = require("./lib");
const { resolveRank } = require("./ranks");

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function publicOrder(row) {
  return {
    id: row.id,
    rankKey: row.rank_key,
    rankName: row.rank_name,
    minecraftUsername: row.minecraft_username,
    usdPrice: row.usd_price_cents / 100,
    pkrAmount: row.pkr_amount,
    exchangeRate: row.exchange_rate,
    paymentMethod: row.payment_method,
    paymentStatus: row.payment_status,
    deliveryStatus: row.delivery_status,
    createdAt: row.created_at,
    paidAt: row.paid_at,
    deliveredAt: row.delivered_at
  };
}

function createOrderService({ db, config, exchange, provider, delivery, logger = console }) {
  function getOrder(orderId) {
    return db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
  }

  function getOrderForToken(orderId, token) {
    const row = getOrder(orderId);
    if (!row || typeof token !== "string" || !safeEqual(row.public_token, token)) return null;
    return row;
  }

  async function createOrder({ rankKey, minecraftUsername, paymentMethod }) {
    const rank = resolveRank(rankKey);
    if (!rank) throw httpError(400, "Unknown rank.");
    if (!isValidUsername(minecraftUsername)) {
      throw httpError(400, "Minecraft usernames must be 3-16 characters (letters, numbers or underscore).");
    }
    if (!["easypaisa", "card"].includes(paymentMethod)) throw httpError(400, "Unsupported payment method.");
    if (!provider.supportsMethod(paymentMethod)) {
      throw httpError(400, "That payment method is not available right now.");
    }

    const rateInfo = await exchange.getRate();
    const pkrAmount = exchange.convertUsdCents(rank.usdCents, rateInfo.usdToPkr);
    if (!Number.isFinite(pkrAmount) || pkrAmount <= 0) throw httpError(500, "Could not calculate the PKR amount.");

    const id = randomId("ord_");
    const token = randomToken();
    const timestamp = nowIso();
    db.prepare(`INSERT INTO orders
      (id, public_token, rank_key, rank_name, minecraft_username, usd_price_cents, pkr_amount, exchange_rate,
       payment_method, payment_provider, payment_status, delivery_status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', ?, ?)`)
      .run(id, token, rank.key, rank.name, minecraftUsername, rank.usdCents, pkrAmount,
        rateInfo.usdToPkr, paymentMethod, provider.id, timestamp, timestamp);

    let order = getOrder(id);
    let checkout;
    try {
      checkout = await provider.createCheckout(order);
    } catch (error) {
      db.prepare("UPDATE orders SET last_error = ?, updated_at = ? WHERE id = ?")
        .run(String(error.message).slice(0, 500), nowIso(), id);
      throw error;
    }
    db.prepare("UPDATE orders SET provider_session_id = ?, updated_at = ? WHERE id = ?")
      .run(checkout.providerSessionId || null, nowIso(), id);
    order = getOrder(id);

    return {
      order: { ...publicOrder(order), token },
      checkoutUrl: checkout.checkoutUrl,
      exchange: { usdToPkr: rateInfo.usdToPkr, source: rateInfo.source }
    };
  }

  function recordEvent(providerId, event, kind) {
    db.prepare(`INSERT OR IGNORE INTO payment_events (provider, event_id, order_id, kind, payload, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .run(providerId, event.eventId, event.orderId || null, kind,
        JSON.stringify({ ...event, raw: undefined }).slice(0, 4000), nowIso());
  }

  /**
   * Idempotent payment event handling. Rank delivery starts only after
   * server-side verification succeeds, never from a browser redirect.
   */
  async function handlePaymentEvent(event) {
    if (!event || !event.eventId || !event.orderId) {
      return { ok: false, reason: "Malformed payment event." };
    }
    const order = getOrder(event.orderId);
    if (!order) {
      recordEvent(provider.id, event, "unknown_order");
      return { ok: false, reason: "Unknown order." };
    }

    if (event.type === "failed") {
      db.prepare("UPDATE orders SET payment_status = 'failed', updated_at = ? WHERE id = ? AND payment_status = 'pending'")
        .run(nowIso(), order.id);
      recordEvent(provider.id, event, "failed");
      return { ok: true, status: "failed" };
    }
    if (event.type !== "paid") {
      recordEvent(provider.id, event, "pending");
      return { ok: true, status: "pending" };
    }
    if (order.payment_status === "paid") {
      recordEvent(provider.id, event, "duplicate");
      return { ok: true, status: "duplicate" };
    }

    const verification = await provider.verifyTransaction(order, event);
    if (!verification.paid) {
      recordEvent(provider.id, event, "verification_failed");
      logger.warn(`Payment verification failed for ${order.id}: ${verification.detail || "unknown reason"}`);
      return { ok: false, reason: verification.detail || "Payment could not be verified." };
    }

    db.exec("BEGIN IMMEDIATE;");
    try {
      const current = getOrder(order.id);
      if (!current || current.payment_status === "paid") {
        db.exec("COMMIT;");
        recordEvent(provider.id, event, "duplicate");
        return { ok: true, status: "duplicate" };
      }
      const reused = db.prepare("SELECT id FROM orders WHERE transaction_id = ? AND id <> ?")
        .get(verification.transactionId, order.id);
      if (reused) throw new Error("Transaction ID already belongs to another order.");
      const result = db.prepare(`UPDATE orders
        SET payment_status = 'paid', transaction_id = ?, paid_at = ?, updated_at = ?
        WHERE id = ? AND payment_status IN ('pending', 'failed')`)
        .run(verification.transactionId, nowIso(), nowIso(), order.id);
      db.exec("COMMIT;");
      recordEvent(provider.id, event, "paid");
      if (result.changes === 1) {
        // The Paper plugin claims paid orders on its next poll.
        return { ok: true, status: "paid" };
      }
      return { ok: true, status: "duplicate" };
    } catch (error) {
      db.exec("ROLLBACK;");
      recordEvent(provider.id, event, "error");
      throw error;
    }
  }

  function statusForToken(orderId, token) {
    const row = getOrderForToken(orderId, token);
    if (!row) return null;
    return publicOrder(row);
  }

  function listOrders(limit = 100) {
    return db.prepare("SELECT * FROM orders ORDER BY created_at DESC LIMIT ?").all(Math.min(Math.max(limit, 1), 500));
  }

  function deliveryLog(orderId) {
    return db.prepare("SELECT * FROM delivery_log WHERE order_id = ? ORDER BY id DESC LIMIT 20").all(orderId);
  }

  function audit(actor, action, orderId, detail) {
    db.prepare("INSERT INTO admin_audit (actor, action, order_id, detail, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(actor, action, orderId || null, detail || null, nowIso());
  }

  return {
    createOrder, getOrderForToken, statusForToken, handlePaymentEvent,
    listOrders, deliveryLog, audit, publicOrder
  };
}

module.exports = { createOrderService, httpError, publicOrder };
