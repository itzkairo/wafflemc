"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  startApp, createOrder, mockPay, postMockWebhook, claim, report,
  getStatus, waitFor, adminLogin, adminCsrf
} = require("./helpers");

async function paidOrder(app, overrides = {}) {
  const { data } = await createOrder(app.baseUrl, overrides);
  await mockPay(app.baseUrl, data.order);
  await waitFor(async () => (await getStatus(app.baseUrl, data.order)).paymentStatus === "paid", { label: "payment" });
  return data.order;
}

test("paid order is converted to PKR and delivered through the polling bridge exactly once", async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const { response, data } = await createOrder(app.baseUrl, { rank: "lord", minecraftUsername: "Notch" });
  assert.equal(response.status, 201);
  assert.equal(data.order.paymentStatus, "pending");
  assert.equal(data.order.deliveryStatus, "pending");
  assert.equal(data.order.usdPrice, 2);
  assert.equal(data.order.exchangeRate, 280);
  assert.equal(data.order.pkrAmount, 560);
  assert.match(data.checkoutUrl, /mock-checkout/);

  assert.equal((await mockPay(app.baseUrl, data.order)).status, 303);
  await waitFor(async () => (await getStatus(app.baseUrl, data.order)).paymentStatus === "paid", { label: "payment" });

  // Nothing is delivered before the plugin polls.
  assert.equal((await getStatus(app.baseUrl, data.order)).deliveryStatus, "pending");

  const first = await claim(app.baseUrl);
  assert.equal(first.response.status, 200);
  assert.equal(first.data.deliveries.length, 1);
  assert.deepEqual(
    { orderId: first.data.deliveries[0].orderId, username: first.data.deliveries[0].username, rank: first.data.deliveries[0].rank },
    { orderId: data.order.id, username: "Notch", rank: "lord" }
  );
  assert.equal((await getStatus(app.baseUrl, data.order)).deliveryStatus, "delivering");

  // A second claim while the lease is active returns nothing (no double delivery).
  assert.equal((await claim(app.baseUrl)).data.deliveries.length, 0);

  const result = await report(app.baseUrl, data.order.id, "delivered", "lp command accepted");
  assert.equal(result.response.status, 200);
  assert.equal(result.data.status, "delivered");
  assert.equal((await getStatus(app.baseUrl, data.order)).deliveryStatus, "delivered");
  assert.equal((await claim(app.baseUrl)).data.deliveries.length, 0);

  // Duplicate result reports are idempotent.
  assert.equal((await report(app.baseUrl, data.order.id, "delivered")).data.status, "duplicate");

  const row = app.app.db.prepare("SELECT * FROM orders WHERE id = ?").get(data.order.id);
  assert.equal(row.payment_status, "paid");
  assert.equal(row.delivery_status, "delivered");
  assert.ok(row.transaction_id);
  assert.equal(app.app.db.prepare("SELECT COUNT(*) AS n FROM delivery_log WHERE order_id = ? AND status = 'delivered'").get(data.order.id).n, 1);
});

test("bridge rejects bad signatures, unknown servers and stale timestamps", async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await paidOrder(app);

  assert.equal((await claim(app.baseUrl, { secret: "wrong-secret" })).response.status, 401);
  assert.equal((await claim(app.baseUrl, { serverId: "someone-else" })).response.status, 401);
  assert.equal((await claim(app.baseUrl, { timestamp: Math.floor(Date.now() / 1000) - 600 })).response.status, 401);
  assert.equal((await claim(app.baseUrl)).data.deliveries.length, 1);
});

test("invalid username, rank and payment method are rejected", async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  assert.equal((await createOrder(app.baseUrl, { minecraftUsername: "bad name" })).response.status, 400);
  assert.equal((await createOrder(app.baseUrl, { minecraftUsername: "ab" })).response.status, 400);
  assert.equal((await createOrder(app.baseUrl, { rank: "admin" })).response.status, 400);
  assert.equal((await createOrder(app.baseUrl, { paymentMethod: "bitcoin" })).response.status, 400);
  assert.equal(app.app.db.prepare("SELECT COUNT(*) AS n FROM orders").get().n, 0);
});

test("a browser success page alone never delivers a rank", async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const { data } = await createOrder(app.baseUrl);
  const page = await fetch(`${app.baseUrl}/checkout/success?order=${data.order.id}&token=${data.order.token}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /waiting for the payment provider|payment provider to confirm/i);

  const status = await getStatus(app.baseUrl, data.order);
  assert.equal(status.paymentStatus, "pending");
  assert.equal(status.deliveryStatus, "pending");
  assert.equal((await claim(app.baseUrl)).data.deliveries.length, 0);
});

test("webhook rejects a bad signature", async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const { data } = await createOrder(app.baseUrl);
  const event = { id: "evt_bad", type: "payment.succeeded", orderId: data.order.id, transactionId: "txn_bad", amountUsdCents: 200 };
  const response = await postMockWebhook(app.baseUrl, event, { signature: "deadbeef" });
  assert.equal(response.status, 401);
  assert.equal((await getStatus(app.baseUrl, data.order)).paymentStatus, "pending");
});

test("duplicate webhook callbacks do not create a second delivery", async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const { data } = await createOrder(app.baseUrl);
  const event = { id: "evt_dupe", type: "payment.succeeded", orderId: data.order.id, transactionId: "txn_dupe", amountUsdCents: 200 };

  assert.equal((await postMockWebhook(app.baseUrl, event)).status, 200);
  await waitFor(async () => (await getStatus(app.baseUrl, data.order)).paymentStatus === "paid", { label: "payment" });

  const second = await postMockWebhook(app.baseUrl, event);
  assert.equal(second.status, 200);
  assert.equal((await second.json()).result.status, "duplicate");

  assert.equal((await claim(app.baseUrl)).data.deliveries.length, 1);
  await report(app.baseUrl, data.order.id, "delivered");
  assert.equal((await claim(app.baseUrl)).data.deliveries.length, 0);
  assert.equal(app.app.db.prepare("SELECT COUNT(*) AS n FROM payment_events WHERE event_id = ?").get("evt_dupe").n, 1);
});

test("failed payment never enters the delivery queue", async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const { data } = await createOrder(app.baseUrl);
  const event = { id: "evt_fail", type: "payment.failed", orderId: data.order.id, transactionId: "txn_fail", amountUsdCents: 200 };
  assert.equal((await postMockWebhook(app.baseUrl, event)).status, 200);

  const status = await getStatus(app.baseUrl, data.order);
  assert.equal(status.paymentStatus, "failed");
  assert.equal(status.deliveryStatus, "pending");
  assert.equal((await claim(app.baseUrl)).data.deliveries.length, 0);
});

test("transaction ID cannot be reused for a second order", async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const first = (await createOrder(app.baseUrl)).data;
  const second = (await createOrder(app.baseUrl)).data;
  const shared = { transactionId: "txn_shared", amountUsdCents: 200, type: "payment.succeeded" };

  assert.equal((await postMockWebhook(app.baseUrl, { id: "evt_one", orderId: first.order.id, ...shared })).status, 200);
  assert.equal((await postMockWebhook(app.baseUrl, { id: "evt_two", orderId: second.order.id, ...shared })).status, 500);
  assert.equal((await getStatus(app.baseUrl, second.order)).paymentStatus, "pending");
});

test("offline player names are delivered and the result is recorded", async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const order = await paidOrder(app, { minecraftUsername: "Offline_User" });
  const claimed = (await claim(app.baseUrl)).data.deliveries[0];
  assert.equal(claimed.username, "Offline_User");
  assert.equal(claimed.rank, "lord");
  assert.equal((await report(app.baseUrl, order.id, "delivered")).response.status, 200);
  assert.equal((await getStatus(app.baseUrl, order)).deliveryStatus, "delivered");
});

test("failed delivery is retried from the admin panel and audited", async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const order = await paidOrder(app);
  assert.equal((await claim(app.baseUrl)).data.deliveries.length, 1);
  assert.equal((await report(app.baseUrl, order.id, "failed", "LuckPerms command was not accepted")).response.status, 200);
  const failed = await getStatus(app.baseUrl, order);
  assert.equal(failed.deliveryStatus, "failed");

  const login = await adminLogin(app.baseUrl);
  assert.equal(login.response.status, 303);
  const csrf = await adminCsrf(app.baseUrl, login.cookie);
  assert.ok(csrf);

  const retry = await fetch(`${app.baseUrl}/admin/orders/${order.id}/retry`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: login.cookie },
    body: new URLSearchParams({ csrf }),
    redirect: "manual"
  });
  assert.equal(retry.status, 303);

  const reclaimed = (await claim(app.baseUrl)).data.deliveries;
  assert.equal(reclaimed.length, 1);
  assert.equal(reclaimed[0].orderId, order.id);
  await report(app.baseUrl, order.id, "delivered");
  assert.equal((await getStatus(app.baseUrl, order)).deliveryStatus, "delivered");
  assert.ok(app.app.db.prepare("SELECT * FROM admin_audit WHERE order_id = ? AND action = 'retry_delivery'").get(order.id));
});

test("an expired lease makes the order claimable again", async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const order = await paidOrder(app);
  assert.equal((await claim(app.baseUrl)).data.deliveries.length, 1);
  app.app.db.prepare("UPDATE orders SET delivery_lease_expires_at = ? WHERE id = ?")
    .run(new Date(Date.now() - 1000).toISOString(), order.id);

  const reclaimed = (await claim(app.baseUrl)).data.deliveries;
  assert.equal(reclaimed.length, 1);
  assert.equal(reclaimed[0].orderId, order.id);
  assert.equal(reclaimed[0].attempt, 2);
  await report(app.baseUrl, order.id, "delivered");
});

test("a result report for an unpaid order is rejected", async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const { data } = await createOrder(app.baseUrl);
  const response = await report(app.baseUrl, data.order.id, "delivered");
  assert.equal(response.response.status, 409);
  assert.equal((await getStatus(app.baseUrl, data.order)).deliveryStatus, "pending");
});

test("a server cannot report an order claimed by another server", async (t) => {
  const app = await startApp({ overrides: { bridge: { serverIds: ["wafflemc-main", "wafflemc-other"] } } });
  t.after(() => app.close());

  const order = await paidOrder(app);
  assert.equal((await claim(app.baseUrl)).data.deliveries.length, 1);

  const stolen = await report(app.baseUrl, order.id, "delivered", "", { serverId: "wafflemc-other" });
  assert.equal(stolen.response.status, 409);
  assert.equal((await getStatus(app.baseUrl, order)).deliveryStatus, "delivering");

  assert.equal((await report(app.baseUrl, order.id, "delivered")).response.status, 200);
  assert.equal((await getStatus(app.baseUrl, order)).deliveryStatus, "delivered");
});

test("admin retry requires an authenticated session", async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const { data } = await createOrder(app.baseUrl);
  const response = await fetch(`${app.baseUrl}/admin/orders/${data.order.id}/retry`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf: "anything" }),
    redirect: "manual"
  });
  assert.equal(response.status, 401);
  assert.equal((await fetch(app.baseUrl + "/admin")).status, 200);
});

test("order status requires the secret order token", async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const { data } = await createOrder(app.baseUrl);
  assert.equal((await fetch(`${app.baseUrl}/api/orders/${data.order.id}/status`)).status, 404);
  assert.equal((await fetch(`${app.baseUrl}/api/orders/${data.order.id}/status?token=wrong`)).status, 404);
  assert.equal((await fetch(`${app.baseUrl}/api/orders/${data.order.id}/status?token=${data.order.token}`)).status, 200);
});
