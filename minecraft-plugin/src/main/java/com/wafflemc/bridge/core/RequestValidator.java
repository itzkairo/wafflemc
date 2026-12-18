package com.wafflemc.bridge.core;

import java.util.Map;
import java.util.regex.Pattern;

/** Strict validation for everything that arrives from the website. */
public final class RequestValidator {
    public static final Pattern USERNAME = Pattern.compile("^[A-Za-z0-9_]{3,16}$");
    public static final Pattern ORDER_ID = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$");
    public static final Pattern RANK_KEY = Pattern.compile("^[a-z0-9][a-z0-9-]{1,31}$");
    public static final Pattern GROUP = Pattern.compile("^[A-Za-z0-9_+.-]{1,32}$");

    private RequestValidator() {
    }

    public record DeliveryRequest(String orderId, String username, String rankKey) {
    }

    /** @return null when valid, otherwise a safe human readable error. */
    public static String validate(DeliveryRequest request, Map<String, String> rankGroups) {
        if (request == null || request.orderId() == null || request.username() == null || request.rankKey() == null) {
            return "Missing orderId, username or rank.";
        }
        if (!ORDER_ID.matcher(request.orderId()).matches()) return "Invalid orderId.";
        if (!USERNAME.matcher(request.username()).matches()) return "Invalid Minecraft username.";
        if (!RANK_KEY.matcher(request.rankKey()).matches()) return "Invalid rank.";
        String group = rankGroups.get(request.rankKey());
        if (group == null) return "Rank is not configured.";
        if (!GROUP.matcher(group).matches()) return "Configured LuckPerms group name is invalid.";
        return null;
    }

    public static boolean timestampFresh(long timestampSeconds, long nowSeconds, long toleranceSeconds) {
        if (timestampSeconds <= 0 || toleranceSeconds < 0) return false;
        long difference = Math.abs(nowSeconds - timestampSeconds);
        // Reject timestamps from the future beyond tolerance and stale replays.
        return difference <= toleranceSeconds;
    }
}
