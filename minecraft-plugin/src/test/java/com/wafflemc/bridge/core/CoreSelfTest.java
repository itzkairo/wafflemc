package com.wafflemc.bridge.core;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

/** Dependency-free self test: javac/java against target/classes + gson. */
public final class CoreSelfTest {
    private static int passed = 0;

    private CoreSelfTest() {
    }

    public static void main(String[] args) throws Exception {
        // HMAC known vector (RFC 4231 test case 2).
        String expected = "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843";
        check("hmac vector", expected.equals(HmacSigner.sign("Jefe", "what do ya want for nothing?")));
        check("hmac verify", HmacSigner.verify("Jefe", "what do ya want for nothing?", expected));
        check("hmac reject", !HmacSigner.verify("Jefe", "tampered", expected));

        // Timestamp window.
        long now = 1_700_000_000L;
        check("fresh timestamp", RequestValidator.timestampFresh(now - 120, now, 300));
        check("stale timestamp", !RequestValidator.timestampFresh(now - 400, now, 300));
        check("future timestamp", !RequestValidator.timestampFresh(now + 400, now, 300));

        // Request validation.
        Map<String, String> groups = Map.of("lord", "lord", "patron-plus", "patronplus");
        check("valid request", RequestValidator.validate(
                new RequestValidator.DeliveryRequest("ord_12345678", "Notch_123", "lord"), groups) == null);
        check("bad username", RequestValidator.validate(
                new RequestValidator.DeliveryRequest("ord_12345678", "not a name", "lord"), groups) != null);
        check("bad rank", RequestValidator.validate(
                new RequestValidator.DeliveryRequest("ord_12345678", "Notch", "admin"), groups) != null);
        check("bad order id", RequestValidator.validate(
                new RequestValidator.DeliveryRequest("x", "Notch", "lord"), groups) != null);
        check("patron-plus maps", RequestValidator.validate(
                new RequestValidator.DeliveryRequest("ord_12345678", "Notch", "patron-plus"), groups) == null);

        // Ledger persistence + dedupe.
        Path dir = Files.createTempDirectory("waffle-ledger-test");
        Path file = dir.resolve("delivered.json");
        DeliveryLedger first = new DeliveryLedger(file, 100);
        check("ledger empty", !first.isDelivered("ord_abcdef12"));
        first.markDelivered("ord_abcdef12", "Notch", "lord");
        check("ledger memory", first.isDelivered("ord_abcdef12"));
        DeliveryLedger second = new DeliveryLedger(file, 100);
        check("ledger persisted", second.isDelivered("ord_abcdef12"));
        check("ledger content", Files.readString(file, StandardCharsets.UTF_8).contains("ord_abcdef12"));
        Files.deleteIfExists(file);
        Files.deleteIfExists(dir);

        System.out.println("CoreSelfTest: " + passed + " checks passed");
    }

    private static void check(String name, boolean condition) {
        if (!condition) throw new AssertionError("FAILED: " + name);
        passed++;
        System.out.println("ok - " + name);
    }
}
