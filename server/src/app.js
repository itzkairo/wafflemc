"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { openDatabase, runMigrations } = require("./db");
const { createExchangeService } = require("./exchange");
const { createPaymentProvider, PaymentError } = require("./payments");
const { createDeliveryService } = require("./delivery");
const { createOrderService, httpError } = require("./orders");
const { publicRanks } = require("./ranks");
const views = require("./views");
const lib = require("./lib");

const STRICT_CSP = "default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const ADMIN_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const ADMIN_COOKIE = "wm_admin";
const STATIC_HTML = new Set(["/index.html", "/store.html", "/rules.html", "/about.html"]);
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8"
};

function createApp(config, deps = {}) {
  const db = deps.db || openDatabase(config.databasePath);
  if (!deps.db) runMigrations(db, path.join(__dirname, "migrations"));

  const fetchImpl = deps.fetchImpl || fetch;
  const exchange = deps.exchangeService || createExchangeService(config, fetchImpl);
  const provider = deps.paymentProvider || createPaymentProvider(config);
  const delivery = deps.deliveryService || createDeliveryService({ db, config });
  const orders = deps.orderService || createOrderService({ db, config, exchange, provider, delivery });
  const loginLimiter = lib.rateLimiter({ max: 5, windowMs: 15 * 60 * 1000 });
  const adminConfigured = Boolean(config.adminToken && config.sessionSecret);

  function sessionFromRequest(req) {
    if (!adminConfigured) return null;
    const raw = lib.parseCookies(req.headers.cookie)[ADMIN_COOKIE];
    if (!raw) return null;
    const parts = raw.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") return null;
    const expires = Number(parts[1]);
    if (!Number.isFinite(expires) || expires < Date.now()) return null;
    const expected = lib.hmacHex(config.sessionSecret, `v1.${expires}.${parts[2]}`);
    if (!lib.safeEqual(expected, parts[3])) return null;
    return { csrf: parts[2], expires };
  }

  function newSessionCookie() {
    const expires = Date.now() + 8 * 60 * 60 * 1000;
    const csrf = lib.randomToken(18);
    const value = `v1.${expires}.${csrf}.${lib.hmacHex(config.sessionSecret, `v1.${expires}.${csrf}`)}`;
    return lib.serializeCookie(ADMIN_COOKIE, value, {
      maxAge: 8 * 60 * 60,
      secure: config.publicBaseUrl.startsWith("https://")
    });
  }

  async function formBody(req) {
    return new URLSearchParams((await lib.readBody(req, 16384)).toString("utf8"));
  }

  function authenticateBridge(req, rawBody, pathname) {
    if (!config.bridge.secret) throw httpError(503, "Rank delivery bridge is not configured.");
    const serverId = String(req.headers["x-waffle-server-id"] || "");
    if (!config.bridge.serverIds.includes(serverId)) throw httpError(401, "Unauthorized.");
    const timestamp = Number(req.headers["x-waffle-timestamp"]);
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(timestamp) || Math.abs(now - timestamp) > 300) throw httpError(401, "Stale request.");
    const signature = String(req.headers["x-waffle-signature"] || "");
    const expected = lib.hmacHex(config.bridge.secret,
      `${timestamp}.${req.method}.${pathname}.${rawBody.toString("utf8")}`);
    if (!lib.safeEqual(signature, expected)) throw httpError(401, "Unauthorized.");
    return serverId;
  }

  async function handleAdmin(req, res, url, pathname) {
    lib.securityHeaders(res, { csp: ADMIN_CSP });
    if (!adminConfigured) {
      return lib.sendHtml(res, 503, views.checkoutPage({
        title: "Admin is not configured",
        message: "Set ADMIN_TOKEN and SESSION_SECRET in the server environment first."
      }));
    }
    const session = sessionFromRequest(req);

    if (pathname === "/admin" && req.method === "GET") {
      if (!session) return lib.sendHtml(res, 200, views.adminLogin());
      return lib.sendHtml(res, 200, views.adminOrders({
        orders: orders.listOrders(100),
        csrf: session.csrf,
        flash: url.searchParams.get("msg") || ""
      }));
    }

    if (pathname === "/admin/login" && req.method === "POST") {
      if (!loginLimiter(lib.clientIp(req, config))) {
        return lib.sendHtml(res, 429, views.adminLogin({ error: "Too many attempts. Try again later." }));
      }
      const form = await formBody(req);
      const token = form.get("token") || "";
      if (!lib.safeEqual(token, config.adminToken)) {
        return lib.sendHtml(res, 401, views.adminLogin({ error: "Invalid admin token." }));
      }
      res.setHeader("Set-Cookie", newSessionCookie());
      return lib.redirect(res, "/admin");
    }

    if (pathname === "/admin/logout" && req.method === "POST") {
      const form = await formBody(req);
      if (!session || !lib.safeEqual(form.get("csrf") || "", session.csrf)) {
        return lib.sendText(res, 403, "Forbidden");
      }
      res.setHeader("Set-Cookie", `${ADMIN_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
      return lib.redirect(res, "/admin");
    }

    const retry = /^\/admin\/orders\/([A-Za-z0-9_-]+)\/retry$/.exec(pathname);
    if (retry && req.method === "POST") {
      if (!session) return lib.sendText(res, 401, "Unauthorized");
      const form = await formBody(req);
      if (!lib.safeEqual(form.get("csrf") || "", session.csrf)) {
        return lib.sendText(res, 403, "Forbidden");
      }
      const orderId = retry[1];
      const result = delivery.queueRetry(orderId);
      orders.audit("admin", "retry_delivery", orderId, `${result.status || "error"}: ${result.reason || ""}`);
      const message = encodeURIComponent(`Retry for ${orderId}: ${result.ok ? "queued for the next plugin poll" : result.reason}`);
      return lib.redirect(res, "/admin?msg=" + message);
    }

    return lib.sendText(res, 404, "Not found");
  }

  async function handleCheckout(req, res, url, pathname) {
    lib.securityHeaders(res, { csp: ADMIN_CSP });
    const order = orders.getOrderForToken(url.searchParams.get("order") || "", url.searchParams.get("token") || "");
    if (pathname === "/checkout/cancel") {
      return lib.sendHtml(res, 200, views.checkoutPage({
        title: "Payment cancelled",
        message: "No payment was taken and no rank was delivered.",
        order: order ? orders.publicOrder(order) : null
      }));
    }
    if (!order) {
      return lib.sendHtml(res, 404, views.checkoutPage({
        title: "Order not found",
        message: "This order link is invalid. Check your store receipt or contact support."
      }));
    }
    const current = orders.publicOrder(order);
    const message = current.paymentStatus === "paid"
      ? (current.deliveryStatus === "delivered"
        ? "Your payment is confirmed and your rank has been delivered. Rejoin the server to see it."
        : current.deliveryStatus === "failed"
          ? "Your payment is confirmed, but rank delivery needs attention. Staff can retry it from the order panel - keep your order ID for support."
          : "Your payment is confirmed. Rank delivery is in progress - this page shows the latest recorded status.")
      : current.paymentStatus === "failed"
        ? "The payment was not completed. You can try again from the store."
        : "We are waiting for the payment provider to confirm this payment. A success page alone never delivers a rank.";
    return lib.sendHtml(res, 200, views.checkoutPage({
      title: current.paymentStatus === "paid" ? "Payment received" : "Order status",
      message,
      order: current,
      extra: `<p class="muted">Delivery is automatic once the payment is verified. Keep this order ID for support: <code>${lib.escapeHtml(current.id)}</code></p>`
    }));
  }

  async function handleApi(req, res, url, pathname) {
    if (pathname === "/api/health" && req.method === "GET") {
      return lib.sendJson(res, 200, { ok: true, service: "wafflemc-store" });
    }

    /* ------------------------------------------------------------------
       Outbound-polling bridge used by the Paper plugin. The plugin makes
       HTTPS requests to us; nothing needs to connect to the Minecraft
       server. Requests are HMAC-signed with a per-server shared secret.
       ------------------------------------------------------------------ */
    if (pathname.startsWith("/api/bridge/")) {
      const raw = await lib.readBody(req, 8192);
      const serverId = authenticateBridge(req, raw, pathname);

      if (pathname === "/api/bridge/deliveries/claim" && req.method === "POST") {
        let limit = 3;
        try {
          const json = raw.length ? JSON.parse(raw.toString("utf8")) : {};
          limit = Number(json.limit) || 3;
        } catch {
          return lib.sendJson(res, 400, { error: "Invalid JSON." });
        }
        const deliveries = delivery.claim(serverId, limit).map((row) => ({
          orderId: row.id,
          username: row.minecraft_username,
          rank: row.rank_key,
          attempt: row.delivery_attempts
        }));
        return lib.sendJson(res, 200, { deliveries, serverTime: new Date().toISOString() });
      }

      const result = /^\/api\/bridge\/deliveries\/([A-Za-z0-9_-]+)\/result$/.exec(pathname);
      if (result && req.method === "POST") {
        let json;
        try {
          json = JSON.parse(raw.toString("utf8") || "{}");
        } catch {
          return lib.sendJson(res, 400, { error: "Invalid JSON." });
        }
        if (json.status !== "delivered" && json.status !== "failed") {
          return lib.sendJson(res, 400, { error: "status must be delivered or failed." });
        }
        const reported = delivery.report(serverId, result[1], json.status, json.message);
        return lib.sendJson(res, reported.ok ? 200 : (reported.httpStatus || 400), reported);
      }

      return lib.sendJson(res, 404, { error: "Not found." });
    }

    if (pathname === "/api/ranks" && req.method === "GET") {
      const rate = await exchange.getRate();
      return lib.sendJson(res, 200, {
        ranks: publicRanks(),
        exchange: { usdToPkr: rate.usdToPkr, source: rate.source }
      });
    }

    if (pathname === "/api/exchange-rate" && req.method === "GET") {
      const rate = await exchange.getRate();
      return lib.sendJson(res, 200, { usdToPkr: rate.usdToPkr, source: rate.source, fetchedAt: rate.fetchedAt });
    }

    if (pathname === "/api/orders" && req.method === "POST") {
      const { json } = await lib.readJson(req, 16384);
      const result = await orders.createOrder({
        rankKey: json.rank,
        minecraftUsername: json.minecraftUsername,
        paymentMethod: json.paymentMethod
      });
      return lib.sendJson(res, 201, result);
    }

    const status = /^\/api\/orders\/([A-Za-z0-9_-]+)\/status$/.exec(pathname);
    if (status && req.method === "GET") {
      const order = orders.statusForToken(status[1], url.searchParams.get("token") || "");
      if (!order) return lib.sendJson(res, 404, { error: "Order not found." });
      return lib.sendJson(res, 200, { order });
    }

    const webhook = /^\/api\/payments\/webhook\/([a-z0-9_-]+)$/.exec(pathname);
    if (webhook && req.method === "POST") {
      if (webhook[1] !== provider.id) return lib.sendJson(res, 404, { error: "Unknown payment provider." });
      const raw = await lib.readBody(req, 262144);
      const event = await provider.parseWebhook(req.headers, raw);
      const result = await orders.handlePaymentEvent(event);
      return lib.sendJson(res, 200, { received: true, result });
    }

    if (pathname === "/api/payments/easypaisa/return" && req.method === "GET") {
      if (provider.id !== "easypaisa" || typeof provider.verifyReturn !== "function") {
        return lib.sendText(res, 404, "Not found");
      }
      const order = orders.getOrderForToken(url.searchParams.get("order") || "", url.searchParams.get("token") || "");
      if (!order) return lib.sendText(res, 404, "Order not found");
      const transactionId = url.searchParams.get("transactionId") || url.searchParams.get("txnRef") || "";
      const verification = await provider.verifyReturn(order, transactionId);
      if (verification.paid) {
        await orders.handlePaymentEvent({
          eventId: "return_" + transactionId,
          type: "paid",
          orderId: order.id,
          transactionId,
          amountMinor: order.pkr_amount * 100,
          currency: "pkr"
        });
      }
      return lib.redirect(res, `/checkout/success?order=${encodeURIComponent(order.id)}&token=${encodeURIComponent(order.public_token)}`);
    }

    if (pathname === "/mock-checkout" && req.method === "GET") {
      if (!config.payments.allowMock || provider.id !== "mock") return lib.sendText(res, 404, "Not found");
      const order = orders.getOrderForToken(url.searchParams.get("order") || "", url.searchParams.get("token") || "");
      if (!order) return lib.sendText(res, 404, "Order not found");
      lib.securityHeaders(res, { csp: ADMIN_CSP });
      return lib.sendHtml(res, 200, views.mockCheckout({ order, token: order.public_token }));
    }

    if (pathname === "/api/mock-checkout/pay" && req.method === "POST") {
      if (!config.payments.allowMock || provider.id !== "mock") return lib.sendText(res, 404, "Not found");
      const form = await formBody(req);
      const order = orders.getOrderForToken(form.get("order") || "", form.get("token") || "");
      if (!order) return lib.sendText(res, 404, "Order not found");
      const outcome = form.get("outcome") === "failed" ? "failed" : "paid";
      const transactionId = "mocktxn_" + lib.randomId("");
      await orders.handlePaymentEvent({
        eventId: "mockevt_" + lib.randomId(""),
        type: outcome,
        orderId: order.id,
        transactionId,
        amountMinor: order.usd_price_cents,
        currency: "usd"
      });
      return lib.redirect(res, outcome === "paid"
        ? `/checkout/success?order=${encodeURIComponent(order.id)}&token=${encodeURIComponent(order.public_token)}`
        : `/checkout/cancel?order=${encodeURIComponent(order.id)}&token=${encodeURIComponent(order.public_token)}`);
    }

    return lib.sendJson(res, 404, { error: "Not found." });
  }

  async function serveStatic(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") return lib.sendText(res, 405, "Method not allowed");
    if (pathname === "/") pathname = "/index.html";
    let filePath = null;
    if (STATIC_HTML.has(pathname)) {
      filePath = path.join(config.projectRoot, pathname);
    } else if (pathname.startsWith("/assets/")) {
      if (!Object.hasOwn(MIME, path.extname(pathname).toLowerCase())) return lib.sendText(res, 404, "Not found");
      const assetsRoot = path.join(config.projectRoot, "assets") + path.sep;
      const resolved = path.resolve(config.projectRoot, "." + pathname);
      if (!resolved.startsWith(assetsRoot)) return lib.sendText(res, 404, "Not found");
      filePath = resolved;
    }
    if (!filePath) return lib.sendText(res, 404, "Not found");
    let data;
    try {
      data = await fs.promises.readFile(filePath);
    } catch {
      return lib.sendText(res, 404, "Not found");
    }
    const extension = path.extname(filePath).toLowerCase();
    const isHtml = extension === ".html";
    lib.securityHeaders(res, {
      csp: isHtml ? STRICT_CSP : undefined,
      cacheControl: isHtml ? "no-cache" : "public, max-age=3600"
    });
    res.writeHead(200, { "Content-Type": MIME[extension], "Content-Length": data.length });
    res.end(req.method === "HEAD" ? undefined : data);
  }

  async function handler(req, res) {
    lib.securityHeaders(res);
    let url;
    try {
      url = new URL(req.url, "http://internal");
    } catch {
      return lib.sendText(res, 400, "Bad request");
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return lib.sendText(res, 400, "Bad request");
    }
    try {
      if (pathname.startsWith("/api/")) return await handleApi(req, res, url, pathname);
      if (pathname === "/admin" || pathname.startsWith("/admin/")) return await handleAdmin(req, res, url, pathname);
      if (pathname === "/checkout/success" || pathname === "/checkout/cancel") {
        return await handleCheckout(req, res, url, pathname);
      }
      if (pathname === "/mock-checkout") return await handleApi(req, res, url, pathname);
      return await serveStatic(req, res, pathname);
    } catch (error) {
      const status = error.statusCode || 500;
      if (status >= 500) console.error("[server]", error.message);
      if (res.headersSent) return res.end();
      const message = status >= 500 ? "Internal error." : error.message;
      if (pathname.startsWith("/api/")) return lib.sendJson(res, status, { error: message });
      return lib.sendText(res, status, message);
    }
  }

  return {
    handler,
    db,
    provider,
    services: { exchange, delivery, orders },
    close: () => {
      if (!deps.db) db.close();
    }
  };
}

module.exports = { createApp, STRICT_CSP, ADMIN_CSP };
