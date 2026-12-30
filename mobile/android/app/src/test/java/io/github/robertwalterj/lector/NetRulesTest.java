// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class NetRulesTest {

    @Test
    public void githubHostsAreTrusted() {
        assertTrue(NetRules.trustedGithubHost("github.com"));
        assertTrue(NetRules.trustedGithubHost("api.github.com"));
        assertTrue(NetRules.trustedGithubHost("objects.githubusercontent.com"));
        assertTrue(NetRules.trustedGithubHost("release-assets.githubusercontent.com"));
    }

    @Test
    public void lookAlikesAreNot() {
        assertFalse(NetRules.trustedGithubHost("evilgithub.com"));
        assertFalse(NetRules.trustedGithubHost("github.com.evil.example"));
        assertFalse(NetRules.trustedGithubHost("notgithubusercontent.com"));
        assertFalse(NetRules.trustedGithubHost("github.com."));
        assertFalse(NetRules.trustedGithubHost(null));
        assertFalse(NetRules.trustedGithubHost(""));
    }

    @Test
    public void redirectsMustBeHttpsOnTrustedHostsWithoutCredentials() {
        assertTrue(NetRules.trustedRedirect("https://release-assets.githubusercontent.com/github-production-release-asset/1?sig=abc"));
        assertTrue(NetRules.trustedRedirect("https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/x.tar.bz2"));
        assertFalse(NetRules.trustedRedirect("http://github.com/x"));
        assertFalse(NetRules.trustedRedirect("https://evil.example/x"));
        assertFalse(NetRules.trustedRedirect("https://user:pw@github.com/x"));
        assertFalse(NetRules.trustedRedirect("https://github.com:8443/x"));
        assertFalse(NetRules.trustedRedirect("https://github.com@evil.example/x"));
        assertFalse(NetRules.trustedRedirect("file:///data/data/x"));
        assertFalse(NetRules.trustedRedirect("javascript:alert(1)"));
        assertFalse(NetRules.trustedRedirect("//github.com/x"));
        assertFalse(NetRules.trustedRedirect(null));
        assertFalse(NetRules.trustedRedirect("https://github.com/ x"));
    }

    @Test
    public void digestIsReadOnlyWhenWellFormed() {
        String hex = "8c74359f63edd5045d47747f65331f0f6dbcbc91d7e898dd756d631295fe3259";
        assertEquals(hex, NetRules.parseSha256Digest("sha256:" + hex));
        assertEquals(hex, NetRules.parseSha256Digest(" SHA256:" + hex.toUpperCase() + " "));
        assertNull(NetRules.parseSha256Digest("sha1:" + hex));
        assertNull(NetRules.parseSha256Digest("sha256:abc"));
        assertNull(NetRules.parseSha256Digest("sha256:" + hex + "00"));
        assertNull(NetRules.parseSha256Digest(""));
        assertNull(NetRules.parseSha256Digest(null));
    }
}
