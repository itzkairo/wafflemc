"use strict";

/**
 * Single source of truth for store ranks and USD prices.
 * Keys are what the API and the Paper plugin use; groups are mapped
 * inside the plugin config, never here.
 */
const RANKS = Object.freeze([
  { key: "lord", name: "Lord", usdCents: 200, emoji: "lords-rank.png" },
  { key: "hero", name: "Hero", usdCents: 400, emoji: "hero-rank.png" },
  { key: "warlord", name: "Warlord", usdCents: 600, emoji: "warlord-rank.png" },
  { key: "noble", name: "Noble", usdCents: 800, emoji: "noble.png" },
  { key: "patron", name: "Patron", usdCents: 900, emoji: "patron.png" },
  { key: "patron-plus", name: "Patron+", usdCents: 1000, emoji: "patron-plus.png" }
]);

const BY_KEY = new Map(RANKS.map((rank) => [rank.key, rank]));
const BY_NAME = new Map(RANKS.map((rank) => [rank.name.toLowerCase(), rank]));

function resolveRank(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return BY_KEY.get(normalized) || BY_NAME.get(normalized) || null;
}

function publicRanks() {
  return RANKS.map((rank) => ({
    key: rank.key,
    name: rank.name,
    usdPrice: rank.usdCents / 100,
    usdCents: rank.usdCents
  }));
}

module.exports = { RANKS, resolveRank, publicRanks };
