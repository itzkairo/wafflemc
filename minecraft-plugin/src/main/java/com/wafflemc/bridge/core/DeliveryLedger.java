package com.wafflemc.bridge.core;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.reflect.TypeToken;

import java.io.IOException;
import java.lang.reflect.Type;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Persistent, idempotent record of delivered order IDs.
 * Only successful deliveries are stored, so failed deliveries can be retried.
 */
public final class DeliveryLedger {
    public record Entry(String deliveredAt, String username, String group) {
    }

    private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();
    private static final Type TYPE = new TypeToken<LinkedHashMap<String, Entry>>() {
    }.getType();

    private final Path file;
    private final int maxEntries;
    private final LinkedHashMap<String, Entry> entries;

    public DeliveryLedger(Path file, int maxEntries) {
        this.file = file;
        this.maxEntries = Math.max(100, maxEntries);
        this.entries = load();
    }

    private LinkedHashMap<String, Entry> load() {
        if (!Files.isRegularFile(file)) return new LinkedHashMap<>();
        try {
            String json = Files.readString(file, StandardCharsets.UTF_8);
            LinkedHashMap<String, Entry> loaded = GSON.fromJson(json, TYPE);
            return loaded == null ? new LinkedHashMap<>() : loaded;
        } catch (Exception exception) {
            // Never silently wipe a corrupt ledger: keep a backup and start clean.
            try {
                Files.move(file, file.resolveSibling(file.getFileName() + ".corrupt-" + Instant.now().toEpochMilli()),
                        StandardCopyOption.REPLACE_EXISTING);
            } catch (IOException ignored) {
                // The next save will surface a clear error.
            }
            return new LinkedHashMap<>();
        }
    }

    public synchronized boolean isDelivered(String orderId) {
        return entries.containsKey(orderId);
    }

    public synchronized int size() {
        return entries.size();
    }

    public synchronized void markDelivered(String orderId, String username, String group) throws IOException {
        entries.put(orderId, new Entry(Instant.now().toString(), username, group));
        while (entries.size() > maxEntries) {
            String oldest = entries.keySet().iterator().next();
            entries.remove(oldest);
        }
        save();
    }

    private void save() throws IOException {
        Files.createDirectories(file.getParent());
        Path temp = file.resolveSibling(file.getFileName() + ".tmp");
        Files.writeString(temp, GSON.toJson(entries, TYPE), StandardCharsets.UTF_8);
        try {
            Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (AtomicMoveNotSupportedException exception) {
            Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING);
        }
    }
}
