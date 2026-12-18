package com.wafflemc.bridge;

import com.wafflemc.bridge.core.DeliveryLedger;
import org.bukkit.Bukkit;
import org.bukkit.plugin.java.JavaPlugin;

import java.io.IOException;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** Runs validated deliveries on the main thread and prevents duplicates. */
public final class DeliveryService {
    public record Result(int httpStatus, String status, String message) {
    }

    private final JavaPlugin plugin;
    private final DeliveryLedger ledger;
    private final Map<String, String> rankGroups;
    private final String commandTemplate;
    private final boolean requireLuckPerms;
    private final long timeoutSeconds;
    private final Map<String, CompletableFuture<Result>> inFlight = new ConcurrentHashMap<>();

    public DeliveryService(JavaPlugin plugin, DeliveryLedger ledger, Map<String, String> rankGroups,
                           String commandTemplate, boolean requireLuckPerms, long timeoutSeconds) {
        this.plugin = plugin;
        this.ledger = ledger;
        this.rankGroups = rankGroups;
        this.commandTemplate = commandTemplate;
        this.requireLuckPerms = requireLuckPerms;
        this.timeoutSeconds = timeoutSeconds;
    }

    public Result deliver(String orderId, String username, String rankKey) {
        if (ledger.isDelivered(orderId)) {
            return new Result(200, "duplicate", "Order was already delivered.");
        }

        CompletableFuture<Result> mine = new CompletableFuture<>();
        CompletableFuture<Result> running = inFlight.putIfAbsent(orderId, mine);
        if (running != null) {
            try {
                Result result = running.get(timeoutSeconds, TimeUnit.SECONDS);
                return result.httpStatus() == 200
                        ? new Result(200, "duplicate", "Order was already delivered.")
                        : result;
            } catch (InterruptedException exception) {
                Thread.currentThread().interrupt();
                return new Result(503, "error", "Delivery is still in progress.");
            } catch (ExecutionException | TimeoutException exception) {
                return new Result(503, "error", "Delivery is still in progress.");
            }
        }

        try {
            deliverOnMainThread(orderId, username, rankKey, mine);
            return mine.get(timeoutSeconds + 5, TimeUnit.SECONDS);
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            return new Result(503, "error", "Delivery was interrupted.");
        } catch (ExecutionException | TimeoutException exception) {
            return new Result(504, "error", "Delivery timed out.");
        } finally {
            inFlight.remove(orderId, mine);
            if (!mine.isDone()) mine.complete(new Result(504, "error", "Delivery timed out."));
        }
    }

    private void deliverOnMainThread(String orderId, String username, String rankKey,
                                     CompletableFuture<Result> result) {
        if (!plugin.isEnabled()) {
            result.complete(new Result(503, "error", "Plugin is disabled."));
            return;
        }
        Bukkit.getScheduler().runTask(plugin, () -> {
            try {
                if (requireLuckPerms && Bukkit.getPluginManager().getPlugin("LuckPerms") == null) {
                    result.complete(new Result(503, "error", "LuckPerms is not installed."));
                    return;
                }
                String group = rankGroups.get(rankKey);
                if (group == null) {
                    result.complete(new Result(400, "invalid_rank", "Rank is not configured."));
                    return;
                }
                String command = commandTemplate
                        .replace("{username}", username)
                        .replace("{group}", group);
                plugin.getLogger().info("Delivering " + orderId + " -> " + username + " (" + group + ")");
                boolean dispatched = Bukkit.dispatchCommand(Bukkit.getConsoleSender(), command);
                if (!dispatched) {
                    plugin.getLogger().warning("LuckPerms command was not accepted for order " + orderId);
                    result.complete(new Result(500, "command_failed", "LuckPerms command was not accepted."));
                    return;
                }
                try {
                    ledger.markDelivered(orderId, username, group);
                } catch (IOException exception) {
                    plugin.getLogger().severe("Rank was assigned but the delivery ledger could not be saved: "
                            + exception.getMessage());
                }
                plugin.getLogger().info("Delivered order " + orderId + " to " + username + " as " + group);
                result.complete(new Result(200, "delivered", "Rank delivered."));
            } catch (RuntimeException exception) {
                plugin.getLogger().severe("Delivery failed for order " + orderId + ": " + exception.getMessage());
                result.complete(new Result(500, "error", "Delivery failed."));
            }
        });
    }
}
