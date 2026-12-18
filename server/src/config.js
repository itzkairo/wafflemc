"use strict";

const fs = require("node:fs");
const path = require("node:path");

/**
 * Tiny .env loader (no dependencies). Existing process.env values win.
 */
function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(match[1] in process.env)) process.env[match[1]] = value;
  }
}

function int(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function num(value, fallback) {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function deepMerge(base, extra) {
  const out = { ...base };
  for (const [key, value] of Object.entries(extra || {})) {
    if (value && typeof value === "object" && !Array.isArray(value) && base[key] && typeof base[key] === "object") {
      out[key] = deepMerge(base[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function loadConfig(overrides = {}) {
  const projectRoot = path.resolve(__dirname, "..", "..");
  loadEnvFile(path.join(projectRoot, ".env"));
  loadEnvFile(path.join(projectRoot, "server", ".env"));

  const env = process.env;
  const dataDir = path.resolve(env.DATA_DIR || path.join(projectRoot, "data"));

  const config = {
    projectRoot,
    env: env.NODE_ENV || "development",
    port: int(env.PORT, 3000),
    publicBaseUrl: (env.PUBLIC_BASE_URL || "http://localhost:" + int(env.PORT, 3000)).replace(/\/+$/, ""),
    dataDir,
    databasePath: path.join(dataDir, "wafflemc.sqlite"),
    adminToken: env.ADMIN_TOKEN || "",
    sessionSecret: env.SESSION_SECRET || "",
    trustProxy: bool(env.TRUST_PROXY, false),
    exchange: {
      fallbackRate: num(env.USD_PKR_FALLBACK_RATE, 278.5),
      apiUrl: env.EXCHANGE_RATE_URL || "https://open.er-api.com/v6/latest/USD",
      ttlSeconds: int(env.EXCHANGE_RATE_TTL_SECONDS, 900),
      timeoutMs: int(env.EXCHANGE_RATE_TIMEOUT_MS, 5000)
    },
    payments: {
      provider: (env.PAYMENT_PROVIDER || "mock").toLowerCase(),
      allowMock: bool(env.ALLOW_MOCK_PAYMENTS, (env.NODE_ENV || "development") !== "production"),
      mockWebhookSecret: env.MOCK_WEBHOOK_SECRET || "dev-only-mock-secret",
      easypaisa: {
        checkoutUrl: env.EASYPAISA_CHECKOUT_URL || "",
        merchantId: env.EASYPAISA_MERCHANT_ID || "",
        storeId: env.EASYPAISA_STORE_ID || "",
        hashKey: env.EASYPAISA_HASH_KEY || "",
        webhookSecret: env.EASYPAISA_WEBHOOK_SECRET || "",
        verifyUrl: env.EASYPAISA_VERIFY_URL || "",
        paidStatuses: (env.EASYPAISA_PAID_STATUSES || "paid,success,completed,00")
          .split(",").map((item) => item.trim().toLowerCase()).filter(Boolean)
      },
      stripe: {
        secretKey: env.STRIPE_SECRET_KEY || "",
        webhookSecret: env.STRIPE_WEBHOOK_SECRET || "",
        currency: (env.CARD_CURRENCY || "pkr").toLowerCase(),
        apiBase: env.STRIPE_API_BASE || "https://api.stripe.com"
      }
    },
    bridge: {
      serverIds: (env.BRIDGE_SERVER_IDS || "wafflemc-main")
        .split(",").map((item) => item.trim()).filter(Boolean),
      secret: env.BRIDGE_SHARED_SECRET || "",
      leaseSeconds: int(env.BRIDGE_LEASE_SECONDS, 120),
      maxAttempts: int(env.BRIDGE_MAX_ATTEMPTS, 8)
    },
    delivery: {
      maxRetries: int(env.DELIVERY_MAX_RETRIES, 3),
      retryBaseMs: int(env.DELIVERY_RETRY_BASE_MS, 5000)
    }
  };

  return deepMerge(config, overrides);
}

module.exports = { loadConfig, loadEnvFile, int, num, bool, deepMerge };
