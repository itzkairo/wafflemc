package com.wafflemc.bridge;

import com.wafflemc.bridge.core.DeliveryLedger;
import org.bukkit.Bukkit;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.plugin.java.JavaPlugin;

import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;

/** WaffleMCBridge: outbound-polling, authenticated rank delivery for the WaffleMC store. */
public final class WaffleMCBridgePlugin extends JavaPlugin {
    private BridgePoller poller;
    private DeliveryLedger ledger;

    @Override
    public void onEnable() {
        saveDefaultConfig();
        if (getCommand("wmcbridge") != null) getCommand("wmcbridge").setExecutor(this);
        startBridge();
    }

    @Override
    public void onDisable() {
        stopBridge();
    }

    private void startBridge() {
        String baseUrl = stripSlash(getConfig().getString("bridge.url", ""));
        String serverId = getConfig().getString("bridge.server-id", "");
        String secret = getConfig().getString("bridge.shared-secret", "");
        boolean allowInsecure = getConfig().getBoolean("bridge.allow-insecure-http", false);

        if (baseUrl.isEmpty() || !(baseUrl.startsWith("https://") || (allowInsecure && baseUrl.startsWith("http://")))) {
            getLogger().severe("bridge.url must be an https:// URL (http:// is allowed only with allow-insecure-http: true).");
            getLogger().severe("The bridge is NOT running.");
            return;
        }
        if (secret == null || secret.length() < 16 || "CHANGE_ME".equals(secret)) {
            getLogger().severe("bridge.shared-secret is missing or too short. The bridge is NOT running.");
            return;
        }
        if (serverId == null || !serverId.matches("[A-Za-z0-9_-]{1,64}")) {
            getLogger().severe("bridge.server-id is missing or invalid. The bridge is NOT running.");
            return;
        }

        Map<String, String> rankGroups = new LinkedHashMap<>();
        ConfigurationSection ranks = getConfig().getConfigurationSection("rank-groups");
        if (ranks != null) {
            for (String key : ranks.getKeys(false)) {
                rankGroups.put(key, String.valueOf(ranks.getString(key, "")).trim());
            }
        }
        if (rankGroups.isEmpty()) {
            getLogger().severe("No rank-groups configured. The bridge is NOT running.");
            return;
        }

        String commandTemplate = getConfig().getString("luckperms.command-template",
                "lp user {username} parent set {group}");
        boolean requireLuckPerms = getConfig().getBoolean("luckperms.require-luckperms", true);
        long timeout = Math.max(5, getConfig().getLong("bridge.request-timeout-seconds", 15));
        long interval = Math.max(2, getConfig().getLong("bridge.poll-interval-seconds", 10));

        Path ledgerFile = getDataFolder().toPath()
                .resolve(getConfig().getString("logging.ledger-file", "delivered-orders.json"));
        ledger = new DeliveryLedger(ledgerFile, getConfig().getInt("logging.ledger-max-entries", 10000));

        DeliveryService service = new DeliveryService(this, ledger, rankGroups, commandTemplate,
                requireLuckPerms, timeout);
        poller = new BridgePoller(this, baseUrl, serverId, secret, allowInsecure, timeout, interval,
                rankGroups, service, ledger);
        poller.start();
    }

    private void stopBridge() {
        if (poller != null) {
            poller.stop();
            poller = null;
        }
    }

    private static String stripSlash(String value) {
        if (value == null) return "";
        String result = value.trim();
        while (result.endsWith("/")) result = result.substring(0, result.length() - 1);
        return result;
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (!sender.hasPermission("wafflemcbridge.admin")) {
            sender.sendMessage("You do not have permission to manage WaffleMCBridge.");
            return true;
        }
        String action = args.length > 0 ? args[0].toLowerCase() : "status";
        switch (action) {
            case "status" -> {
                sender.sendMessage("WaffleMCBridge: " + (poller != null && poller.isRunning() ? "polling" : "stopped")
                        + " | LuckPerms: " + (Bukkit.getPluginManager().getPlugin("LuckPerms") != null)
                        + " | delivered orders: " + (ledger != null ? ledger.size() : 0));
            }
            case "reload" -> {
                stopBridge();
                reloadConfig();
                startBridge();
                sender.sendMessage("WaffleMCBridge reloaded: "
                        + (poller != null && poller.isRunning() ? "polling" : "stopped"));
            }
            default -> sender.sendMessage("Usage: /" + label + " <status|reload>");
        }
        return true;
    }
}
