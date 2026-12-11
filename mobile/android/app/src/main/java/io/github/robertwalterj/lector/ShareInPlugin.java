// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Hands text shared into Lector (Android's Share menu, ACTION_SEND text/plain) to the web layer.
 * Chrome shares a page as its address, sometimes with the title; shared selections arrive as text.
 * The text is held in memory only until the web layer takes it, and is never written anywhere.
 */
@CapacitorPlugin(name = "ShareIn")
public class ShareInPlugin extends Plugin {

    private static final int MAX_CHARS = 200_000;
    /** Extra carried by launcher shortcuts and the Quick Settings tile: continue | read-clipboard | open-document | open-item. */
    static final String EXTRA_ACTION = "lector.action";
    /** History item key carried by a dynamic "recent item" shortcut. */
    static final String EXTRA_ITEM = "lector.item";
    /** Id of the dynamic shortcut that launched the app, so it can be reported as used. */
    static final String EXTRA_SHORTCUT_ID = "lector.shortcut";
    private static final String DYNAMIC_PREFIX = "recent-";
    private JSObject pending = null;
    private JSObject pendingAction = null;

    @Override
    public void load() {
        Intent first = getActivity().getIntent();
        capture(first);
        captureAction(first);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (capture(intent)) notifyListeners("shared", pending, true);
        if (captureAction(intent)) notifyListeners("action", pendingAction, true);
    }

    /** Returns the shortcut or tile action waiting to be run, once, as {action}, or an empty object. */
    @PluginMethod
    public void takeAction(PluginCall call) {
        JSObject out = pendingAction != null ? pendingAction : new JSObject();
        pendingAction = null;
        call.resolve(out);
    }

    private boolean captureAction(Intent intent) {
        if (intent == null) return false;
        String action = intent.getStringExtra(EXTRA_ACTION);
        if (action == null) return false;
        intent.removeExtra(EXTRA_ACTION);
        String itemKey = intent.getStringExtra(EXTRA_ITEM);
        String shortcutId = intent.getStringExtra(EXTRA_SHORTCUT_ID);
        intent.removeExtra(EXTRA_ITEM);
        intent.removeExtra(EXTRA_SHORTCUT_ID);
        boolean openItem = action.equals("open-item");
        if (!openItem && !action.equals("continue") && !action.equals("read-clipboard") && !action.equals("open-document")) return false;
        if (openItem && (itemKey == null || itemKey.isEmpty())) return false;
        JSObject item = new JSObject();
        item.put("action", action);
        if (openItem) {
            item.put("item", itemKey);
            if (shortcutId != null) {
                try {
                    ShortcutManagerCompat.reportShortcutUsed(getContext(), shortcutId);
                } catch (RuntimeException ignored) {
                    // Usage reporting is best effort.
                }
            }
        }
        pendingAction = item;
        return true;
    }

    /**
     * Opens a link from a document in the system browser. The only way a link ever leaves the app: http
     * and https only, no embedded password, a plain address of reasonable length. The web layer calls it
     * after a tap on the link; anything else is refused here too.
     */
    @PluginMethod
    public void openLink(PluginCall call) {
        String url = call.getString("url", "");
        Uri u = url == null || url.length() > 2048 ? null : Uri.parse(url);
        if (u == null || !isOpenable(u)) {
            call.reject("Only web links can be opened.", "bad-link");
            return;
        }
        try {
            Intent view = new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE);
            if (getActivity() != null) getActivity().startActivity(view);
            else getContext().startActivity(view.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("No app could open that link.", "no-app");
        }
    }

    /** http or https, a host, no user info, no control characters or spaces. */
    static boolean isOpenable(Uri u) {
        String scheme = u.getScheme();
        if (scheme == null || !(scheme.equalsIgnoreCase("https") || scheme.equalsIgnoreCase("http"))) return false;
        String host = u.getHost();
        if (host == null || host.isEmpty() || u.getUserInfo() != null) return false;
        return !u.toString().matches(".*[\\x00-\\x20\\x7f].*");
    }

    /** Returns the shared item waiting to be read, once, or an empty object. */
    @PluginMethod
    public void take(PluginCall call) {
        JSObject out = pending != null ? pending : new JSObject();
        pending = null;
        call.resolve(out);
    }

    private boolean capture(Intent intent) {
        if (intent == null) return false;
        if (Intent.ACTION_PROCESS_TEXT.equals(intent.getAction())) return captureSelection(intent);
        if (!Intent.ACTION_SEND.equals(intent.getAction())) return false;
        String type = intent.getType();
        if (type == null || !type.startsWith("text/")) return false;
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        if (text == null || text.length() == 0) return false;
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        JSObject item = new JSObject();
        String t = text.toString();
        item.put("text", t.length() > MAX_CHARS ? t.substring(0, MAX_CHARS) : t);
        item.put("mode", launchedAsSave(intent) ? "save" : "read");
        if (subject != null) item.put("subject", subject.length() > 300 ? subject.substring(0, 300) : subject);
        pending = item;
        // Consume the intent so rotating the screen or returning to the app does not share it twice.
        intent.setAction(Intent.ACTION_MAIN);
        intent.removeExtra(Intent.EXTRA_TEXT);
        return true;
    }

    /** True when the share was sent to the "Save for later" activity-alias rather than "Read in Lector". */
    private boolean launchedAsSave(Intent intent) {
        ComponentName c = intent.getComponent();
        return c != null && c.getClassName().endsWith(".SaveForLater");
    }

    /**
     * Publishes up to two launcher shortcuts for the latest items: {items:[{key,title,kind}]}.
     * An empty list removes them. Room left over from the static shortcuts is respected.
     */
    @PluginMethod
    public void setRecentShortcuts(PluginCall call) {
        Context ctx = getContext();
        try {
            JSArray items = call.getArray("items");
            int room = ShortcutManagerCompat.getMaxShortcutCountPerActivity(ctx)
                - ShortcutManagerCompat.getShortcuts(ctx, ShortcutManagerCompat.FLAG_MATCH_MANIFEST).size();
            int limit = Math.min(2, Math.max(0, room));
            List<ShortcutInfoCompat> list = new ArrayList<>();
            for (int i = 0; items != null && i < items.length() && list.size() < limit; i++) {
                JSONObject o = items.getJSONObject(i);
                String key = o.optString("key", "");
                String title = o.optString("title", "").trim();
                if (key.isEmpty() || title.isEmpty()) continue;
                String id = DYNAMIC_PREFIX + list.size();
                Intent launch = new Intent(ctx, MainActivity.class)
                    .setAction(Intent.ACTION_MAIN)
                    .putExtra(EXTRA_ACTION, "open-item")
                    .putExtra(EXTRA_ITEM, key)
                    .putExtra(EXTRA_SHORTCUT_ID, id);
                list.add(new ShortcutInfoCompat.Builder(ctx, id)
                    .setShortLabel(trim(title, 24))
                    .setLongLabel(trim(title, 45))
                    .setIcon(IconCompat.createWithResource(ctx, iconFor(o.optString("kind", ""))))
                    .setIntent(launch)
                    .setRank(list.size())
                    .build());
            }
            if (list.isEmpty()) ShortcutManagerCompat.removeAllDynamicShortcuts(ctx);
            else ShortcutManagerCompat.setDynamicShortcuts(ctx, list);
            call.resolve();
        } catch (JSONException | RuntimeException e) {
            call.reject("Could not set shortcuts");
        }
    }

    private static int iconFor(String kind) {
        if (kind.equals("document")) return R.drawable.ic_shortcut_document;
        if (kind.equals("url")) return R.drawable.ic_shortcut_web;
        return R.drawable.ic_shortcut_text;
    }

    /** Cuts to `max` characters, at a word when there is one, adding an ellipsis. */
    static String trim(String s, int max) {
        String t = s.replaceAll("\\s+", " ").trim();
        if (t.length() <= max) return t;
        String cut = t.substring(0, max - 1);
        int space = cut.lastIndexOf(' ');
        if (space > max / 2) cut = cut.substring(0, space);
        return cut.replaceAll("[\\s,;:.-]+$", "") + "\u2026";
    }

    /** Text selected in another app, sent from the "Read aloud" item in the selection menu. */
    private boolean captureSelection(Intent intent) {
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT);
        if (text == null || text.length() == 0) return false;
        JSObject item = new JSObject();
        String t = text.toString();
        item.put("text", t.length() > MAX_CHARS ? t.substring(0, MAX_CHARS) : t);
        item.put("subject", "");
        item.put("source", "selection");
        pending = item;
        intent.setAction(Intent.ACTION_MAIN);
        intent.removeExtra(Intent.EXTRA_PROCESS_TEXT);
        return true;
    }
}
