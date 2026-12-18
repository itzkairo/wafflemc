# WaffleMC automatic rank delivery

The full purchase-to-rank pipeline: static storefront, Node.js store backend,
SQLite orders, server-side payment verification, and the `WaffleMCBridge`
Paper plugin. The plugin uses **outbound polling**: it connects to the website
over HTTPS, so the Minecraft server needs no open port, firewall rule, RCON or
public IP.

```
store.html + store.js
        |  POST /api/orders (rank, username, payment method)
        v
Node backend  --> payment provider (Easypaisa / Stripe cards / mock)
        |  webhook or return, signature checked, transaction verified server-side
        |  order marked paid (idempotent, unique transaction ID)
        v
   SQLite delivery queue  <---------- HTTPS poll ----------  WaffleMCBridge
        |  claim (lease)                                          |
        +----------------------------------------------------------+
                        signed claim returns paid orders only
                                   |
                                   v
                    lp user <username> parent set <group>
                                   |
                    signed result: delivered / failed
                                   v
                        order status updated + admin view
```

Only a verified provider event can mark an order paid. A browser success page
never delivers anything.

## Components

| Path | Purpose |
| --- | --- |
| `minecraft-plugin/` | Paper plugin source + `pom.xml` (Paper API 1.21.11, Java 21) |
| `dist/WaffleMCBridge.jar` | Compiled plugin |
| `server/` | Zero-dependency Node.js backend (HTTP, SQLite, crypto) |
| `server/src/migrations/` | Database migrations (`001_init`, `002_bridge_polling`) |
| `.env.example` | Every backend environment variable |
| `assets/js/store.js` | Checkout dialog flow on the storefront |

## 1. Paper plugin (outbound only)

1. Put `dist/WaffleMCBridge.jar` in `plugins/` and restart the server.
2. Install LuckPerms if it is not already installed.
3. Edit `plugins/WaffleMCBridge/config.yml`:
   - `bridge.url`: your website URL, e.g. `https://wafflemc.vercel.app`
   - `bridge.server-id`: `wafflemc-main` (must be in `BRIDGE_SERVER_IDS`)
   - `bridge.shared-secret`: same value as `BRIDGE_SHARED_SECRET`
   - `rank-groups`: map each website rank key to your real LuckPerms group
   - `luckperms.command-template`: defaults to `lp user {username} parent set {group}`
4. `/wmcbridge reload`, then `/wmcbridge status`.

No port is opened. The plugin makes only outbound HTTPS requests (Java
`HttpClient`). `allow-insecure-http` exists solely for local development.

Security: HMAC-SHA256 over `timestamp.METHOD.path.body`, 5-minute replay
window, server-ID allowlist, strict username/order/rank validation, a fixed
LuckPerms command template, lease-based claims, persistent order-ID
de-duplication, exponential backoff on failures, and truncated logs that never
contain secrets.

If your Paper server is not 1.21.x, change `paper.version` in
`minecraft-plugin/pom.xml` and rebuild.

## 2. Store backend

Requirements: Node.js 24+ (built-in `node:sqlite`; no npm packages).

```powershell
cd server
node src/index.js
```

It serves the existing website on `http://localhost:3000` and the admin panel
at `/admin`. Copy `.env.example` to `.env` first.

```dotenv
ADMIN_TOKEN=<long random token>
SESSION_SECRET=<different long random value>
BRIDGE_SERVER_IDS=wafflemc-main
BRIDGE_SHARED_SECRET=<same value as the plugin shared-secret>
```

Generate secrets with:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

The SQLite database is created at `data/wafflemc.sqlite` and migrated on boot.

### Vercel hosting note

The polling endpoints are ordinary HTTPS routes and work on Vercel, but
**Vercel functions have an ephemeral filesystem**: a SQLite file written at
runtime does not survive between invocations. To run on Vercel you need
persistent storage (e.g. Turso/libSQL or a managed SQL database) or the backend
must run on a host with a persistent disk. The current database layer is
SQLite; migrating it is the only hosting-related remaining task if you deploy
to Vercel. The plugin itself only needs the public HTTPS URL and is unaffected.

### Payments

`PAYMENT_PROVIDER=mock` is development-only (refused when `NODE_ENV=production`)
and exercises the same verification and delivery pipeline.

- **Easypaisa**: set `EASYPAISA_CHECKOUT_URL`, `EASYPAISA_MERCHANT_ID`,
  `EASYPAISA_STORE_ID`, `EASYPAISA_HASH_KEY`, `EASYPAISA_WEBHOOK_SECRET`,
  `EASYPAISA_VERIFY_URL` from your merchant documents.
- **Cards**: set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `CARD_CURRENCY`
  and register `https://your-domain/api/payments/webhook/stripe`.

Prices are shown in USD and converted to PKR with a live rate (fallback
`USD_PKR_FALLBACK_RATE`). The USD amount, PKR amount and rate are stored.

### Admin

`/admin` with `ADMIN_TOKEN` shows order ID, username, rank, payment status,
delivery status, transaction ID and date. **Retry delivery** re-queues a paid,
undelivered order for the next plugin poll (CSRF-protected and audited).

## 3. Database

`orders` holds the full order/payment/delivery record plus bridge lease
columns (`delivery_claimed_by`, `delivery_lease_expires_at`,
`next_attempt_at`). `payment_events` makes provider callbacks idempotent,
`delivery_log` records claims, failures and deliveries, and `admin_audit`
records admin actions.

## 4. Tests

Backend (17 integration tests):

```powershell
cd server
node --test
```

Plugin core (HMAC vector, replay window, validation, persisted de-duplication):

```powershell
cd minecraft-plugin
$gson = "$env:USERPROFILE\.m2\repository\com\google\code\gson\gson\2.11.0\gson-2.11.0.jar"
javac -cp "target/classes;$gson" -d target/test-classes src/test/java/com/wafflemc/bridge/core/CoreSelfTest.java
java -cp "target/classes;target/test-classes;$gson" com.wafflemc.bridge.core.CoreSelfTest
```

Rebuild the JAR:

```powershell
cd minecraft-plugin
mvn -q -DskipTests package
Copy-Item target/WaffleMCBridge.jar ..\dist\WaffleMCBridge.jar -Force
```

## 5. Deployment

1. Host the backend on HTTPS with persistent storage (see Vercel note). Set
   `PUBLIC_BASE_URL=https://your-domain` and `TRUST_PROXY=true` only behind
   your own proxy.
2. Install the plugin + LuckPerms on the Minecraft server and fill in
   `bridge.url`, `server-id`, `shared-secret` and `rank-groups`.
3. Configure the payment provider webhook and do a sandbox purchase.
4. Confirm `/admin` shows `paid` / `delivered`.

## 6. Manual access / approval checklist

- [ ] Paper server access to install the plugin and restart.
- [ ] LuckPerms group names confirmed for `rank-groups`.
- [ ] Easypaisa merchant approval + credentials (and exact API field names).
- [ ] Card gateway approval + live keys + webhook secret.
- [ ] Public HTTPS domain and, for Vercel, persistent database storage.
- [ ] Real `ADMIN_TOKEN`, `SESSION_SECRET`, `BRIDGE_SHARED_SECRET`.
- [ ] One sandbox/live purchase to confirm the provider callback and in-game rank.

Everything else - plugin source/JAR, polling, leases, idempotency, retries,
backend, migrations, admin panel, checkout UI and automated tests - is
implemented here.
