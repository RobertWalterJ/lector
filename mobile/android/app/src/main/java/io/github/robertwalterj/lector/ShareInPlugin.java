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
    private JSObject pending = null;

    @Override
    public void load() {
        capture(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (capture(intent)) notifyListeners("shared", pending, true);
    }

    /** Returns the shared item waiting to be read, once, or an empty object. */
    @PluginMethod
    public void take(PluginCall call) {
        JSObject out = pending != null ? pending : new JSObject();
        pending = null;
        call.resolve(out);
    }

    private boolean capture(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return false;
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
}
