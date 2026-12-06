// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.app.Activity;
import android.content.Intent;
import androidx.activity.result.IntentSenderRequest;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;
import java.util.Collections;
import java.util.List;

/**
 * Google Play Books sign-in through Google Identity Services (AuthorizationClient). Asks for one
 * scope, the user's own Books library. There is no client secret: Google matches this app by its
 * package name and the SHA-1 of its signing key. The token is held in memory only and is never
 * written to storage; the web layer asks again (silently) when it needs one.
 */
@CapacitorPlugin(name = "GoogleAuth")
public class GoogleAuthPlugin extends Plugin {

    private static final String SCOPE = "https://www.googleapis.com/auth/books";
    private static final long TOKEN_LIFETIME_MS = 50L * 60 * 1000; // Google tokens last an hour; renew early.
    private static GoogleAuthPlugin current = null;
    private PluginCall waiting = null;

    @Override
    public void load() {
        current = this;
    }

    @PluginMethod
    public void authorize(PluginCall call) {
        boolean interactive = Boolean.TRUE.equals(call.getBoolean("interactive", false));
        if (waiting != null) {
            call.reject("Another sign-in is already open.", "failed");
            return;
        }
        List<Scope> scopes = Collections.singletonList(new Scope(SCOPE));
        AuthorizationRequest request = AuthorizationRequest.builder().setRequestedScopes(scopes).build();
        Identity.getAuthorizationClient(getActivity())
            .authorize(request)
            .addOnSuccessListener(result -> {
                if (result.hasResolution()) {
                    if (!interactive) {
                        call.reject("Consent needed.", "failed");
                        return;
                    }
                    try {
                        waiting = call;
                        ((MainActivity) getActivity()).launchGoogleConsent(
                            new IntentSenderRequest.Builder(result.getPendingIntent().getIntentSender()).build()
                        );
                    } catch (Exception e) {
                        waiting = null;
                        call.reject("Could not open Google's consent screen.", "failed");
                    }
                } else {
                    resolveWith(call, result);
                }
            })
            .addOnFailureListener(e -> call.reject(messageFor(e), codeFor(e)));
    }

    /** Forget the token. Google has no secret on this phone to clear; the next connect asks again. */
    @PluginMethod
    public void signOut(PluginCall call) {
        waiting = null;
        call.resolve();
    }

    static void onConsentResult(Activity activity, int resultCode, Intent data) {
        GoogleAuthPlugin self = current;
        if (self == null || self.waiting == null) return;
        PluginCall call = self.waiting;
        self.waiting = null;
        if (resultCode != Activity.RESULT_OK || data == null) {
            call.reject("Sign-in was cancelled.", "cancelled");
            return;
        }
        try {
            AuthorizationResult result = Identity.getAuthorizationClient(activity).getAuthorizationResultFromIntent(data);
            self.resolveWith(call, result);
        } catch (ApiException e) {
            call.reject(self.messageFor(e), self.codeFor(e));
        }
    }

    private void resolveWith(PluginCall call, AuthorizationResult result) {
        String token = result.getAccessToken();
        if (token == null || token.isEmpty()) {
            call.reject("Google did not return a token.", "failed");
            return;
        }
        JSObject out = new JSObject();
        out.put("accessToken", token);
        out.put("expiresAt", System.currentTimeMillis() + TOKEN_LIFETIME_MS);
        call.resolve(out);
    }

    private String codeFor(Exception e) {
        if (e instanceof ApiException) {
            int status = ((ApiException) e).getStatusCode();
            if (status == 10 || status == 12500 || status == 8) return "not-configured"; // DEVELOPER_ERROR, sign-in failed (not set up), INTERNAL_ERROR
            if (status == 16 || status == 12501) return "cancelled"; // CANCELED
            if (status == 7 || status == 15) return "offline"; // NETWORK_ERROR, TIMEOUT
        }
        return "failed";
    }

    private String messageFor(Exception e) {
        String code = codeFor(e);
        if (code.equals("not-configured")) return "Google sign-in is not set up for this build.";
        if (code.equals("cancelled")) return "Sign-in was cancelled.";
        if (code.equals("offline")) return "No connection to Google.";
        return "Google sign-in failed.";
    }
}
