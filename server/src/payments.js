"use strict";

const { hmacHex, safeEqual } = require("./lib");

class PaymentError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * Provider contract:
 *   id, label, supportsMethod(method)
 *   createCheckout(order) -> { checkoutUrl, providerSessionId }
 *   parseWebhook(headers, rawBody) -> event
 *   verifyTransaction(order, event) -> { paid, transactionId, amountMinor, currency, detail }
 *
 * Event: { eventId, type: "paid" | "failed" | "pending", orderId, transactionId, amountMinor?, currency? }
 * A browser return page is never trusted: verifyTransaction always runs server-side.
 */

function moneyMinor(order, currency) {
  return currency === "pkr" ? order.pkr_amount * 100 : order.usd_price_cents;
}

function mockProvider(config) {
  return {
    id: "mock",
    label: "Mock (development only)",
    supportsMethod: (method) => method === "easypaisa" || method === "card",
    async createCheckout(order) {
      return {
        checkoutUrl: `${config.publicBaseUrl}/mock-checkout?order=${encodeURIComponent(order.id)}&token=${encodeURIComponent(order.public_token)}`,
        providerSessionId: "mock_" + order.id
      };
    },
    async parseWebhook(headers, rawBody) {
      const signature = headers["x-mock-signature"];
      if (!safeEqual(signature || "", hmacHex(config.payments.mockWebhookSecret, rawBody.toString("utf8")))) {
        throw new PaymentError("Invalid mock webhook signature", 401);
      }
      const data = JSON.parse(rawBody.toString("utf8") || "{}");
      const type = data.type === "payment.succeeded" ? "paid" : data.type === "payment.failed" ? "failed" : "pending";
      return {
        eventId: String(data.id || ""),
        type,
        orderId: String(data.orderId || ""),
        transactionId: String(data.transactionId || ""),
        amountMinor: Number(data.amountUsdCents || 0),
        currency: "usd"
      };
    },
    async verifyTransaction(order, event) {
      const paid = event.type === "paid" && event.amountMinor === order.usd_price_cents && !!event.transactionId;
      return {
        paid,
        transactionId: event.transactionId,
        amountMinor: event.amountMinor,
        currency: "usd",
        detail: paid ? "Mock payment verified" : "Mock payment amount or status mismatch"
      };
    }
  };
}

function easypaisaProvider(config) {
  const settings = config.payments.easypaisa;
  const paidStatuses = new Set(settings.paidStatuses);

  async function verifyRemote(order, transactionId) {
    if (!settings.verifyUrl) {
      return { paid: false, detail: "Easypaisa verification endpoint is not configured" };
    }
    const payload = JSON.stringify({
      merchantId: settings.merchantId,
      storeId: settings.storeId,
      orderRefNum: order.id,
      transactionId,
      amount: order.pkr_amount
    });
    const response = await fetch(settings.verifyUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Easypaisa-Signature": hmacHex(settings.hashKey, payload)
      },
      body: payload,
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return { paid: false, detail: "Easypaisa verification HTTP " + response.status };
    const data = await response.json().catch(() => ({}));
    const status = String(data.status || data.transactionStatus || "").toLowerCase();
    const returnedAmount = Number(data.amount ?? order.pkr_amount);
    const paid = paidStatuses.has(status) && returnedAmount === order.pkr_amount;
    return { paid, detail: "Easypaisa status: " + (status || "unknown") };
  }

  return {
    id: "easypaisa",
    label: "Easypaisa",
    supportsMethod: (method) => method === "easypaisa",
    async createCheckout(order) {
      if (!settings.checkoutUrl || !settings.storeId) {
        throw new PaymentError("Easypaisa is not configured yet", 503);
      }
      const url = new URL(settings.checkoutUrl);
      url.searchParams.set("storeId", settings.storeId);
      url.searchParams.set("orderRefNum", order.id);
      url.searchParams.set("amount", String(order.pkr_amount));
      url.searchParams.set("postBackURL",
        `${config.publicBaseUrl}/api/payments/easypaisa/return?order=${encodeURIComponent(order.id)}&token=${encodeURIComponent(order.public_token)}`);
      return { checkoutUrl: url.toString(), providerSessionId: "easypaisa_" + order.id };
    },
    async parseWebhook(headers, rawBody) {
      if (!settings.webhookSecret) throw new PaymentError("Easypaisa webhook is not configured", 503);
      const signature = headers["x-easypaisa-signature"];
      if (!safeEqual(signature || "", hmacHex(settings.webhookSecret, rawBody.toString("utf8")))) {
        throw new PaymentError("Invalid Easypaisa webhook signature", 401);
      }
      const data = JSON.parse(rawBody.toString("utf8") || "{}");
      const status = String(data.status || data.transactionStatus || "").toLowerCase();
      return {
        eventId: String(data.eventId || data.transactionId || ""),
        type: paidStatuses.has(status) ? "paid" : ["failed", "declined", "cancelled"].includes(status) ? "failed" : "pending",
        orderId: String(data.orderRefNum || data.orderId || ""),
        transactionId: String(data.transactionId || ""),
        amountMinor: Number(data.amount || 0) * 100,
        currency: "pkr"
      };
    },
    async verifyTransaction(order, event) {
      const remote = await verifyRemote(order, event.transactionId);
      return {
        paid: remote.paid && event.amountMinor === order.pkr_amount * 100,
        transactionId: event.transactionId,
        amountMinor: event.amountMinor,
        currency: "pkr",
        detail: remote.detail
      };
    },
    async verifyReturn(order, transactionId) {
      const remote = await verifyRemote(order, transactionId);
      return {
        paid: remote.paid,
        transactionId,
        amountMinor: order.pkr_amount * 100,
        currency: "pkr",
        detail: remote.detail
      };
    }
  };
}

function stripeProvider(config) {
  const settings = config.payments.stripe;

  async function stripeRequest(path, params) {
    if (!settings.secretKey) throw new PaymentError("Stripe is not configured yet", 503);
    const response = await fetch(settings.apiBase + path, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + settings.secretKey,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: params.toString(),
      signal: AbortSignal.timeout(10000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new PaymentError("Stripe error: " + (data.error?.message || response.status), 502);
    return data;
  }

  async function getSession(sessionId) {
    if (!settings.secretKey) throw new PaymentError("Stripe is not configured yet", 503);
    const response = await fetch(settings.apiBase + "/v1/checkout/sessions/" + encodeURIComponent(sessionId), {
      headers: { Authorization: "Bearer " + settings.secretKey },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new PaymentError("Stripe session lookup failed", 502);
    return response.json();
  }

  return {
    id: "stripe",
    label: "Credit / debit card",
    supportsMethod: (method) => method === "card",
    async createCheckout(order) {
      const params = new URLSearchParams();
      params.set("mode", "payment");
      params.set("success_url", `${config.publicBaseUrl}/checkout/success?order=${encodeURIComponent(order.id)}&token=${encodeURIComponent(order.public_token)}`);
      params.set("cancel_url", `${config.publicBaseUrl}/checkout/cancel?order=${encodeURIComponent(order.id)}&token=${encodeURIComponent(order.public_token)}`);
      params.set("client_reference_id", order.id);
      params.set("metadata[orderId]", order.id);
      params.set("line_items[0][quantity]", "1");
      params.set("line_items[0][price_data][currency]", settings.currency);
      params.set("line_items[0][price_data][unit_amount]", String(moneyMinor(order, settings.currency)));
      params.set("line_items[0][price_data][product_data][name]", `WaffleMC ${order.rank_name} rank`);
      const session = await stripeRequest("/v1/checkout/sessions", params);
      return { checkoutUrl: session.url, providerSessionId: session.id };
    },
    async parseWebhook(headers, rawBody) {
      if (!settings.webhookSecret) throw new PaymentError("Stripe webhook is not configured", 503);
      const header = String(headers["stripe-signature"] || "");
      const parts = Object.fromEntries(header.split(",").map((part) => part.split("=")));
      const timestamp = parts.t;
      const expected = hmacHex(settings.webhookSecret, `${timestamp}.${rawBody.toString("utf8")}`);
      const valid = timestamp && Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300 &&
        header.split(",").some((part) => part.startsWith("v1=") && safeEqual(part.slice(3), expected));
      if (!valid) throw new PaymentError("Invalid Stripe webhook signature", 401);
      const event = JSON.parse(rawBody.toString("utf8") || "{}");
      const object = event.data?.object || {};
      const type = event.type === "checkout.session.completed" || event.type === "payment_intent.succeeded"
        ? "paid"
        : ["checkout.session.expired", "payment_intent.payment_failed"].includes(event.type) ? "failed" : "pending";
      return {
        eventId: String(event.id || ""),
        type,
        orderId: String(object.client_reference_id || object.metadata?.orderId || ""),
        transactionId: String(object.payment_intent || object.id || ""),
        amountMinor: Number(object.amount_total ?? object.amount_received ?? 0),
        currency: String(object.currency || settings.currency)
      };
    },
    async verifyTransaction(order, event) {
      const sessionId = event.transactionId;
      const session = await getSession(sessionId);
      const expected = moneyMinor(order, settings.currency);
      const paid = session.payment_status === "paid" &&
        session.amount_total === expected &&
        String(session.metadata?.orderId || session.client_reference_id || "") === order.id;
      return {
        paid,
        transactionId: session.payment_intent || session.id,
        amountMinor: session.amount_total,
        currency: session.currency,
        detail: paid ? "Stripe payment verified" : "Stripe payment not completed or amount mismatch"
      };
    }
  };
}

function createPaymentProvider(config) {
  switch (config.payments.provider) {
    case "mock":
      if (!config.payments.allowMock) throw new Error("Mock payments are disabled outside development");
      return mockProvider(config);
    case "easypaisa":
      return easypaisaProvider(config);
    case "stripe":
    case "card":
      return stripeProvider(config);
    default:
      throw new Error("Unknown PAYMENT_PROVIDER: " + config.payments.provider);
  }
}

module.exports = { createPaymentProvider, PaymentError, moneyMinor };
