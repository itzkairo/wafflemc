"use strict";

const { escapeHtml } = require("./lib");

const BASE_CSS = `
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; background: #241b0d; color: #fff9e9; font: 15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
a { color: #e9bb55; }
.wrap { max-width: 1080px; margin: 0 auto; padding: 28px 20px 64px; }
.top { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 24px; }
.brand { display: inline-flex; align-items: center; gap: 10px; font-weight: 800; letter-spacing: .02em; color: #fff9e9; text-decoration: none; }
.brand img { width: 34px; height: 34px; }
.panel { background: #302312; border: 1px solid #574623; border-radius: 16px; padding: 22px; box-shadow: 0 10px 30px rgba(0,0,0,.3); }
.panel + .panel { margin-top: 18px; }
h1, h2 { margin: 0 0 12px; line-height: 1.2; }
h1 { font-size: 1.6rem; }
h2 { font-size: 1.15rem; }
p { margin: 0 0 12px; color: #d9c9a9; }
label { display: block; margin: 14px 0 6px; font-weight: 600; }
input[type=text], input[type=password], input[type=email] { width: 100%; padding: 11px 13px; border-radius: 10px; border: 1px solid #574623; background: #241b0d; color: #fff9e9; font: inherit; }
input:focus { outline: 2px solid #e9bb55; outline-offset: 1px; }
button, .button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; padding: 11px 16px; border-radius: 10px; border: 1px solid #e9bb55; background: #e9bb55; color: #241b0d; font: inherit; font-weight: 700; cursor: pointer; text-decoration: none; }
button:hover, .button:hover { background: #f2d488; }
button.secondary { background: transparent; color: #e9bb55; }
button.danger { background: #e06875; border-color: #e06875; }
button:disabled { opacity: .55; cursor: not-allowed; }
.row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.muted { color: #b3a07e; font-size: .9rem; }
.error { padding: 10px 13px; border-radius: 10px; background: rgba(224,104,117,.14); border: 1px solid rgba(224,104,117,.5); color: #f08c97; margin: 12px 0; }
.flash { padding: 10px 13px; border-radius: 10px; background: rgba(233,187,85,.12); border: 1px solid rgba(233,187,85,.4); color: #f2d488; margin-bottom: 16px; }
table { width: 100%; border-collapse: collapse; font-size: .88rem; }
th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid #46381d; vertical-align: top; }
th { color: #e9bb55; font-size: .74rem; letter-spacing: .08em; text-transform: uppercase; }
code { font-size: .82em; color: #f2d488; word-break: break-all; }
.badge { display: inline-block; padding: 2px 9px; border-radius: 999px; font-size: .74rem; font-weight: 700; border: 1px solid; white-space: nowrap; }
.badge.paid, .badge.delivered { color: #86c96a; border-color: rgba(134,201,106,.5); background: rgba(134,201,106,.12); }
.badge.pending, .badge.delivering { color: #e9bb55; border-color: rgba(233,187,85,.5); background: rgba(233,187,85,.1); }
.badge.failed { color: #e06875; border-color: rgba(224,104,117,.5); background: rgba(224,104,117,.12); }
.table-wrap { overflow-x: auto; }
@media (max-width: 640px) { .wrap { padding: 18px 12px 48px; } .panel { padding: 16px; } }
`;

function shell({ title, body, admin = false }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<link rel="icon" href="/assets/img/favicon.png" type="image/png">
<title>${escapeHtml(title)} | WaffleMC</title>
<style>${BASE_CSS}</style>
</head>
<body>
<main class="wrap">
  <div class="top">
    <a class="brand" href="/"><img src="/assets/img/logo.png" alt="" width="34" height="34">WaffleMC</a>
    ${admin ? '<form method="post" action="/admin/logout"><button class="secondary" type="submit">Sign out</button></form>' : ""}
  </div>
  ${body}
</main>
</body>
</html>`;
}

function badge(value) {
  return `<span class="badge ${escapeHtml(value)}">${escapeHtml(value)}</span>`;
}

function adminLogin({ error = "", next = "/admin" } = {}) {
  return shell({
    title: "Admin sign in",
    admin: false,
    body: `<section class="panel" style="max-width:460px;margin:8vh auto 0">
      <h1>Admin sign in</h1>
      <p>Order management is restricted to WaffleMC staff.</p>
      ${error ? `<div class="error">${escapeHtml(error)}</div>` : ""}
      <form method="post" action="/admin/login">
        <input type="hidden" name="next" value="${escapeHtml(next)}">
        <label for="admin-token">Admin token</label>
        <input id="admin-token" name="token" type="password" autocomplete="current-password" required>
        <div class="row" style="margin-top:16px"><button type="submit">Sign in</button></div>
      </form>
    </section>`
  });
}

function adminOrders({ orders, csrf, flash = "", error = "" }) {
  const rows = orders.map((order) => {
    const canRetry = order.payment_status === "paid" && order.delivery_status !== "delivered";
    return `<tr>
      <td><code>${escapeHtml(order.id)}</code><div class="muted">${escapeHtml(order.created_at)}</div></td>
      <td>${escapeHtml(order.minecraft_username)}</td>
      <td>${escapeHtml(order.rank_name)}<div class="muted">$${(order.usd_price_cents / 100).toFixed(2)} / PKR ${order.pkr_amount}</div></td>
      <td>${badge(order.payment_status)}</td>
      <td>${badge(order.delivery_status)}<div class="muted">attempts: ${order.delivery_attempts}</div>${order.last_error ? `<div class="muted">${escapeHtml(order.last_error)}</div>` : ""}</td>
      <td><code>${escapeHtml(order.transaction_id || "-")}</code></td>
      <td>${canRetry ? `<form method="post" action="/admin/orders/${encodeURIComponent(order.id)}/retry">
        <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
        <button type="submit">Retry delivery</button>
      </form>` : "-"}</td>
    </tr>`;
  }).join("");

  return shell({
    title: "Orders",
    admin: true,
    body: `<section class="panel">
      <h1>Orders</h1>
      ${flash ? `<div class="flash">${escapeHtml(flash)}</div>` : ""}
      ${error ? `<div class="error">${escapeHtml(error)}</div>` : ""}
      <div class="table-wrap">
        <table>
          <thead><tr><th>Order</th><th>Username</th><th>Rank</th><th>Payment</th><th>Delivery</th><th>Transaction</th><th>Action</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="7">No orders yet.</td></tr>'}</tbody>
        </table>
      </div>
    </section>`
  });
}

function checkoutPage({ title, message, order = null, tone = "pending", extra = "" }) {
  return shell({
    title,
    body: `<section class="panel" style="max-width:620px;margin:6vh auto 0">
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
      ${order ? `<div class="panel" style="box-shadow:none">
        <h2>${escapeHtml(order.rankName)} rank</h2>
        <p class="muted">Order <code>${escapeHtml(order.id)}</code></p>
        <p>Minecraft: <strong>${escapeHtml(order.minecraftUsername)}</strong></p>
        <p>Payment: ${badge(order.paymentStatus)} Delivery: ${badge(order.deliveryStatus)}</p>
      </div>` : ""}
      ${extra}
      <p style="margin-top:18px"><a class="button" href="/store.html">Back to the store</a></p>
    </section>`
  });
}

function mockCheckout({ order, token }) {
  return shell({
    title: "Mock checkout",
    body: `<section class="panel" style="max-width:560px;margin:6vh auto 0">
      <h1>Mock checkout</h1>
      <p>Development only. This simulates the payment provider for <strong>${escapeHtml(order.rank_name)}</strong>.</p>
      <p class="muted">Order <code>${escapeHtml(order.id)}</code> - $${(order.usd_price_cents / 100).toFixed(2)} / PKR ${order.pkr_amount} at ${order.exchange_rate} PKR per USD</p>
      <div class="row">
        <form method="post" action="/api/mock-checkout/pay">
          <input type="hidden" name="order" value="${escapeHtml(order.id)}">
          <input type="hidden" name="token" value="${escapeHtml(token)}">
          <input type="hidden" name="outcome" value="paid">
          <button type="submit">Simulate successful payment</button>
        </form>
        <form method="post" action="/api/mock-checkout/pay">
          <input type="hidden" name="order" value="${escapeHtml(order.id)}">
          <input type="hidden" name="token" value="${escapeHtml(token)}">
          <input type="hidden" name="outcome" value="failed">
          <button class="danger" type="submit">Simulate failed payment</button>
        </form>
      </div>
    </section>`
  });
}

module.exports = { adminLogin, adminOrders, checkoutPage, mockCheckout };
