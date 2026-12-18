"use strict";

/**
 * USD -> PKR conversion. The live rate is cached; a configured fallback
 * keeps checkout working when the rate API is unreachable.
 */
function createExchangeService(config, fetchImpl = fetch) {
  let cache = null;

  async function fetchLiveRate() {
    const response = await fetchImpl(config.exchange.apiUrl, {
      signal: AbortSignal.timeout(config.exchange.timeoutMs),
      headers: { Accept: "application/json" }
    });
    if (!response.ok) throw new Error("Exchange rate API returned " + response.status);
    const data = await response.json();
    const rate = data && data.rates ? Number(data.rates.PKR) : NaN;
    if (!Number.isFinite(rate) || rate <= 0 || rate > 10000) throw new Error("Invalid PKR rate");
    return rate;
  }

  async function getRate() {
    const now = Date.now();
    if (cache && now - cache.fetchedAtMs < config.exchange.ttlSeconds * 1000) return cache;
    try {
      const rate = await fetchLiveRate();
      cache = { usdToPkr: rate, source: "live", fetchedAtMs: now, fetchedAt: new Date(now).toISOString() };
    } catch (error) {
      cache = {
        usdToPkr: config.exchange.fallbackRate,
        source: "fallback",
        fetchedAtMs: now,
        fetchedAt: new Date(now).toISOString(),
        warning: error.message
      };
    }
    return cache;
  }

  function convertUsdCents(usdCents, rate) {
    return Math.round((usdCents / 100) * rate);
  }

  return { getRate, convertUsdCents };
}

module.exports = { createExchangeService };
