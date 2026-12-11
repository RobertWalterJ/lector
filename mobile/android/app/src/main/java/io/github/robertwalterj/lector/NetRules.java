// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import java.net.URI;
import java.util.Locale;

/**
 * Where Lector's own downloads (voice packs, updates) may go, and how a published checksum is read.
 * Plain Java with no Android classes, so it is unit tested on a desktop (NetRulesTest).
 */
final class NetRules {
    private NetRules() {}

    /** github.com, its subdomains (api, objects) and githubusercontent.com with its subdomains (release assets). */
    static boolean trustedGithubHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.ROOT);
        if (h.endsWith(".")) return false;
        return h.equals("github.com") || h.endsWith(".github.com") || h.equals("githubusercontent.com") || h.endsWith(".githubusercontent.com");
    }

    /** https, a trusted host, the default port, no user name or password. Used on every redirect target. */
    static boolean trustedRedirect(String location) {
        if (location == null || location.length() > 4096) return false;
        try {
            URI u = new URI(location);
            if (!"https".equalsIgnoreCase(u.getScheme())) return false;
            if (u.getUserInfo() != null) return false;
            if (u.getPort() != -1 && u.getPort() != 443) return false;
            return trustedGithubHost(u.getHost());
        } catch (Exception e) {
            return false;
        }
    }

    /** "sha256:<64 hex>" (as GitHub lists an asset's digest) to the lower-case hex, else null. */
    static String parseSha256Digest(String digest) {
        if (digest == null) return null;
        String d = digest.trim().toLowerCase(Locale.ROOT);
        if (!d.startsWith("sha256:")) return null;
        String hex = d.substring(7);
        return hex.matches("[0-9a-f]{64}") ? hex : null;
    }
}
