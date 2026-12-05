// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.content.Intent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Hands text shared into Lector (Android's Share menu, ACTION_SEND text/plain) to the web layer.
 * Chrome shares a page as its address, sometimes with the title; shared selections arrive as text.
 * The text is held in memory only until the web layer takes it, and is never written anywhere.
 */
@CapacitorPlugin(name = "ShareIn")
public class ShareInPlugin extends Plugin {

    private static final int MAX_CHARS = 200_000;
    /** Extra carried by launcher shortcuts and the Quick Settings tile: continue | read-clipboard | open-document. */
    static final String EXTRA_ACTION = "lector.action";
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
        if (!action.equals("continue") && !action.equals("read-clipboard") && !action.equals("open-document")) return false;
        JSObject item = new JSObject();
        item.put("action", action);
        pendingAction = item;
        return true;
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
        if (subject != null) item.put("subject", subject.length() > 300 ? subject.substring(0, 300) : subject);
        pending = item;
        // Consume the intent so rotating the screen or returning to the app does not share it twice.
        intent.setAction(Intent.ACTION_MAIN);
        intent.removeExtra(Intent.EXTRA_TEXT);
        return true;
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
