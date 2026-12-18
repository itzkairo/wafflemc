package com.wafflemc.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.wafflemc.bridge.core.DeliveryLedger;
import com.wafflemc.bridge.core.HmacSigner;
import com.wafflemc.bridge.core.RequestValidator;
import org.bukkit.scheduler.BukkitTask;
import org.bukkit.plugin.java.JavaPlugin;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Pulls paid orders from the website over outbound HTTPS, so the Minecraft
 * server never needs an externally reachable port, firewall rule or RCON.
 * Every request is HMAC-signed; every order is de-duplicated locally.
 */
public final class BridgePoller {
    private final JavaPlugin plugin;
    private final HttpClient http;
    private final String baseUrl;
    private final String serverId;
    private final String secret;
    private final boolean allowInsecureHttp;
    private final long timeoutSeconds;
    private final Map<String, String> rankGroups;
    private final DeliveryService deliveryService;
    private final DeliveryLedger ledger;
    private final long intervalSeconds;
    private final AtomicBoolean busy = new AtomicBoolean(false);
    private final com.google.gson.Gson gson = new com.google.gson.Gson();

    private BukkitTask task;
    private int consecutiveFailures = 0;
    private long nextAttemptAtMillis = 0;

    public BridgePoller(JavaPlugin plugin, String baseUrl, String serverId, String secret,
                        boolean allowInsecureHttp, long timeoutSeconds, long intervalSeconds,
                        Map<String, String> rankGroups, DeliveryService deliveryService,
                        DeliveryLedger ledger) {
        this.plugin = plugin;
        this.baseUrl = baseUrl;
        this.serverId = serverId;
        this.secret = secret;
        this.allowInsecureHttp = allowInsecureHttp;
        this.timeoutSeconds = timeoutSeconds;
        this.intervalSeconds = intervalSeconds;
        this.rankGroups = rankGroups;
        this.deliveryService = deliveryService;
        this.ledger = ledger;
        this.http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
    }

    public void start() {
        task = plugin.getServer().getScheduler().runTaskTimerAsynchronously(
                plugin, this::tick, 100L, Math.max(20L, intervalSeconds * 20L));
        plugin.getLogger().info("Polling " + baseUrl + " every " + intervalSeconds + "s as " + serverId);
    }

    public void stop() {
        if (task != null) {
            task.cancel();
            task = null;
        }
    }

    public boolean isRunning() {
        return task != null && !task.isCancelled();
    }

    private void tick() {
        if (System.currentTimeMillis() < nextAttemptAtMillis) return;
        if (!busy.compareAndSet(false, true)) return;
        try {
            if (pollOnce()) {
                consecutiveFailures = 0;
                nextAttemptAtMillis = 0;
            } else {
                consecutiveFailures++;
                long backoff = Math.min(intervalSeconds * (1L << Math.min(consecutiveFailures - 1, 5)), 300L);
                nextAttemptAtMillis = System.currentTimeMillis() + backoff * 1000L;
                plugin.getLogger().warning("Bridge poll failed; retrying in " + backoff + "s");
            }
        } finally {
            busy.set(false);
        }
    }

    /** @return true when the claim request succeeded (even if it returned no orders). */
    private boolean pollOnce() {
        List<JsonObject> deliveries = claim();
        if (deliveries == null) return false;

        for (JsonObject item : deliveries) {
            String orderId = string(item, "orderId");
            String username = string(item, "username");
            String rank = string(item, "rank");

            String validationError = RequestValidator.validate(
                    new RequestValidator.DeliveryRequest(orderId, username, rank), rankGroups);
            if (validationError != null) {
                report(orderId, "failed", validationError);
                continue;
            }

            if (ledger.isDelivered(orderId)) {
                // The command already ran earlier but the website did not get the result.
                report(orderId, "delivered", "Already delivered by this server.");
                continue;
            }

            DeliveryService.Result result = deliveryService.deliver(orderId, username, rank);
            if (result.httpStatus() == 200) {
                report(orderId, "delivered", result.message());
            } else {
                report(orderId, "failed", result.message());
            }
        }
        return true;
    }

    private List<JsonObject> claim() {
        JsonObject body = new JsonObject();
        body.addProperty("limit", 3);
        JsonObject response = post("/api/bridge/deliveries/claim", body);
        if (response == null || !response.has("deliveries") || !response.get("deliveries").isJsonArray()) {
            return null;
        }
        List<JsonObject> deliveries = new ArrayList<>();
        JsonArray array = response.getAsJsonArray("deliveries");
        for (JsonElement element : array) {
            if (element.isJsonObject()) deliveries.add(element.getAsJsonObject());
        }
        return deliveries;
    }

    private void report(String orderId, String status, String message) {
        JsonObject body = new JsonObject();
        body.addProperty("status", status);
        body.addProperty("message", truncate(message, 300));
        JsonObject response = post("/api/bridge/deliveries/" + orderId + "/result", body);
        if (response == null) {
            plugin.getLogger().warning("Could not report delivery result for " + orderId + "; it will retry on the next poll.");
        }
    }

    private JsonObject post(String path, JsonObject body) {
        String raw = body == null ? "" : gson.toJson(body);
        long timestamp = Instant.now().getEpochSecond();
        String signature = HmacSigner.sign(secret, timestamp + ".POST." + path + "." + raw);
        HttpRequest request = HttpRequest.newBuilder(URI.create(baseUrl + path))
                .timeout(Duration.ofSeconds(timeoutSeconds))
                .header("Content-Type", "application/json")
                .header("X-Waffle-Server-Id", serverId)
                .header("X-Waffle-Timestamp", Long.toString(timestamp))
                .header("X-Waffle-Signature", signature)
                .POST(HttpRequest.BodyPublishers.ofString(raw))
                .build();
        try {
            HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200) {
                plugin.getLogger().warning("Bridge HTTP " + response.statusCode() + ": " + truncate(response.body(), 200));
                return null;
            }
            return JsonParser.parseString(response.body()).getAsJsonObject();
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            return null;
        } catch (Exception exception) {
            plugin.getLogger().warning("Bridge request failed: " + exception.getMessage());
            return null;
        }
    }

    private static String string(JsonObject json, String key) {
        try {
            return json.has(key) && !json.get(key).isJsonNull() ? json.get(key).getAsString() : null;
        } catch (RuntimeException exception) {
            return null;
        }
    }

    private static String truncate(String value, int max) {
        if (value == null) return "";
        return value.length() <= max ? value : value.substring(0, max) + "...";
    }
}
