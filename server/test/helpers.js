"use strict";

const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createApp } = require("../src/app");
const { loadConfig, deepMerge } = require("../src/config");
const { hmacHex } = require("../src/lib");

const BRIDGE = { serverId: "wafflemc-main", secret: "bridge-secret" };

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

async function closeServer(server) {
  if (typeof server.closeAllConnections === "function") server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

async function startApp({ overrides = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wafflemc-test-"));
  const config = loadConfig(deepMerge({
    env: "test",
    projectRoot: path.resolve(__dirname, "..", ".."),
    dataDir: dir,
    databasePath: path.join(dir, "test.sqlite"),
    publicBaseUrl: "http://127.0.0.1:3000",
    adminToken: "admin-token-for-tests",
    sessionSecret: "session-secret-for-tests-0123456789",
    exchange: { apiUrl: "http://127.0.0.1:1/rate", timeoutMs: 150, fallbackRate: 280, ttlSeconds: 900 },
    payments: { provider: "mock", allowMock: true, mockWebhookSecret: "mock-secret" },
    bridge: { serverIds: [BRIDGE.serverId], secret: BRIDGE.secret, leaseSeconds: 60, maxAttempts: 5 },
    delivery: { retryBaseMs: 10, maxRetries: 0 }
  }, overrides));

  const app = createApp(config);
  const server = http.createServer(app.handler);
  const port = await listen(server);
  const baseUrl = `http://127.0.0.1:${port}`;
  config.publicBaseUrl = baseUrl;

  return {
    app,
    config,
    server,
    baseUrl,
    close: async () => {
      await closeServer(server);
      app.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

async function createOrder(baseUrl, overrides = {}) {
  const response = await fetch(baseUrl + "/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rank: "lord", minecraftUsername: "Notch", paymentMethod: "easypaisa", ...overrides })
  });
  return { response, data: await response.json() };
}

async function mockPay(baseUrl, order, outcome = "paid") {
  return fetch(baseUrl + "/api/mock-checkout/pay", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ order: order.id, token: order.token, outcome }),
    redirect: "manual"
  });
}

async function postMockWebhook(baseUrl, event, { secret = "mock-secret", signature } = {}) {
  const body = JSON.stringify(event);
  return fetch(baseUrl + "/api/payments/webhook/mock", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Mock-Signature": signature !== undefined ? signature : hmacHex(secret, body)
    },
    body
  });
}

/** Signed request exactly as the Paper plugin would send it. */
async function bridgeRequest(baseUrl, pathName, body, {
  serverId = BRIDGE.serverId,
  secret = BRIDGE.secret,
  timestamp = Math.floor(Date.now() / 1000)
} = {}) {
  const raw = JSON.stringify(body || {});
  const signature = hmacHex(secret, `${timestamp}.POST.${pathName}.${raw}`);
  return fetch(baseUrl + pathName, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Waffle-Server-Id": serverId,
      "X-Waffle-Timestamp": String(timestamp),
      "X-Waffle-Signature": signature
    },
    body: raw
  });
}

async function claim(baseUrl, options = {}) {
  const response = await bridgeRequest(baseUrl, "/api/bridge/deliveries/claim", { limit: 3 }, options);
  return { response, data: await response.json() };
}

async function report(baseUrl, orderId, status, message = "", options = {}) {
  const response = await bridgeRequest(baseUrl, `/api/bridge/deliveries/${orderId}/result`, { status, message }, options);
  return { response, data: await response.json() };
}

async function getStatus(baseUrl, order) {
  const response = await fetch(`${baseUrl}/api/orders/${order.id}/status?token=${encodeURIComponent(order.token)}`);
  if (!response.ok) return null;
  return (await response.json()).order;
}

async function waitFor(fn, { timeout = 5000, interval = 40, label = "condition" } = {}) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error("Timed out waiting for " + label);
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

async function adminLogin(baseUrl, token = "admin-token-for-tests") {
  const response = await fetch(baseUrl + "/admin/login", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }),
    redirect: "manual"
  });
  const setCookie = response.headers.get("set-cookie") || "";
  return { response, cookie: setCookie.split(";")[0] };
}

async function adminCsrf(baseUrl, cookie) {
  const response = await fetch(baseUrl + "/admin", { headers: { Cookie: cookie } });
  const html = await response.text();
  const match = /name="csrf" value="([^"]+)"/.exec(html);
  return match ? match[1] : null;
}

module.exports = {
  BRIDGE, startApp, createOrder, mockPay, postMockWebhook, bridgeRequest, claim, report,
  getStatus, waitFor, adminLogin, adminCsrf, hmacHex
};
