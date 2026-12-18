"use strict";

const http = require("node:http");
const { loadConfig } = require("./config");
const { createApp } = require("./app");
const { randomToken } = require("./lib");

const config = loadConfig();

if (!config.adminToken) {
  config.adminToken = randomToken(24);
  console.warn("[server] ADMIN_TOKEN is not set. Generated for this run only: " + config.adminToken);
}
if (!config.sessionSecret) {
  config.sessionSecret = randomToken(32);
  console.warn("[server] SESSION_SECRET is not set. Generated for this run only.");
}
if (!config.bridge.secret) {
  console.warn("[server] BRIDGE_SHARED_SECRET is not set: the Paper plugin cannot claim orders until it matches.");
}

const app = createApp(config);
const server = http.createServer(app.handler);

server.listen(config.port, () => {
  console.log(`[server] WaffleMC store listening on http://localhost:${config.port}`);
  console.log(`[server] Payment provider: ${app.provider.id}`);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] ${signal} received, shutting down...`);
  server.close(() => {
    app.close();
    process.exit(0);
  });
  const timer = setTimeout(() => process.exit(0), 5000);
  if (typeof timer.unref === "function") timer.unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
