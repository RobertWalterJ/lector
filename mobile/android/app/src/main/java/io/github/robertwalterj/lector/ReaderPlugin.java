// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Build;
import android.os.IBinder;
import android.view.Window;
import android.view.WindowManager;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The web layer's door to the reader (see ReaderService) and to the neural voice downloads.
 * JS: registerPlugin('Reader'). Events: sentence {index}, word {index,start,end}, state {state}, skip {direction: -1|1},
 * error {code,index}, voiceProgress {id,pack,phase,done,total}.
 */
@CapacitorPlugin(
    name = "Reader",
    permissions = { @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications") }
)
public class ReaderPlugin extends Plugin {

    private ReaderService service;
    private boolean binding;
    private boolean askedNotifications;
    private final List<Consumer<ReaderService>> waiting = new ArrayList<>();
    private final ExecutorService installer = Executors.newSingleThreadExecutor();
    private final Map<String, AtomicBoolean> installing = new ConcurrentHashMap<>();

    private final ServiceConnection connection = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder binder) {
            service = ((ReaderService.LocalBinder) binder).service();
            binding = false;
            List<Consumer<ReaderService>> run;
            synchronized (waiting) {
                run = new ArrayList<>(waiting);
                waiting.clear();
            }
            for (Consumer<ReaderService> c : run) c.accept(service);
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            service = null;
            binding = false;
            // The service process died (the system killed it): whatever the web layer thought was loaded is gone. Tell it,
            // so it stops showing "playing" and loads the queue again, from the same place, on the next play.
            notifyListeners("state", new JSObject().put("state", "stopped"));
        }
    };

    @Override
    public void load() {
        ReaderService.events = (name, data) -> notifyListeners(name, data);
    }

    @Override
    protected void handleOnStart() {
        super.handleOnStart();
        ReaderService.webAwake = true;
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        ReaderService.webAwake = true;
    }

    @Override
    protected void handleOnPause() {
        ReaderService.webAwake = false;
        setKeepScreenOn(false); // the app is going to the background; the web layer sets it again when it comes back
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        ReaderService.webAwake = false;
        setKeepScreenOn(false);
        ReaderService.events = null;
        installer.shutdownNow();
        try {
            getContext().unbindService(connection);
        } catch (IllegalArgumentException ignored) {
            // never bound
        }
        super.handleOnDestroy();
    }

    private void withService(Consumer<ReaderService> action) {
        ReaderService s = service;
        if (s != null) {
            action.accept(s);
            return;
        }
        synchronized (waiting) {
            waiting.add(action);
        }
        if (!binding) {
            binding = true;
            boolean bound;
            try {
                bound = getContext().bindService(new Intent(getContext(), ReaderService.class), connection, Context.BIND_AUTO_CREATE);
            } catch (RuntimeException e) {
                bound = false;
            }
            if (!bound) {
                // The service could not be reached. Without this, binding stayed "in progress" for ever and every later call waited.
                binding = false;
                synchronized (waiting) {
                    waiting.clear();
                }
                notifyListeners("error", new JSObject().put("code", "speech-error").put("index", 0));
            }
        }
    }

    // ---- voices

    @PluginMethod
    public void voices(PluginCall call) {
        Context ctx = getContext();
        JSArray out = new JSArray();
        for (VoiceCatalog.Voice v : VoiceCatalog.all()) {
            VoiceCatalog.Pack p = VoiceCatalog.pack(v.pack);
            out.put(new JSObject()
                .put("id", v.id).put("name", v.name).put("engine", "neural").put("lang", v.lang)
                .put("installed", VoiceCatalog.installed(ctx, p)).put("sizeMB", p.sizeMB())
                .put("quality", v.quality).put("pack", p.id).put("licence", v.licence));
        }
        withService(s -> s.listSystemVoices(system -> {
            JSArray all = new JSArray();
            for (JSObject o : system) all.put(o);
            for (int i = 0; i < out.length(); i++) {
                try {
                    all.put(out.get(i));
                } catch (JSONException ignored) {
                    // cannot happen: we built it
                }
            }
            call.resolve(new JSObject().put("voices", all));
        }));
    }

    @PluginMethod
    public void installVoice(PluginCall call) {
        VoiceCatalog.Pack pack = packFor(call.getString("id"));
        if (pack == null) {
            call.reject("unknown-voice");
            return;
        }
        AtomicBoolean cancel = new AtomicBoolean(false);
        if (installing.putIfAbsent(pack.id, cancel) != null) {
            call.reject("busy");
            return;
        }
        final String askedId = call.getString("id");
        installer.execute(() -> {
            try {
                VoiceCatalog.install(getContext(), pack, cancel, (phase, done, total) ->
                    notifyListeners("voiceProgress", new JSObject().put("id", askedId).put("pack", pack.id)
                        .put("phase", phase).put("done", done).put("total", total)));
                call.resolve(new JSObject().put("id", askedId).put("installed", true));
            } catch (IOException | RuntimeException e) {
                call.reject(e.getMessage() == null ? "install-failed" : e.getMessage());
            } finally {
                installing.remove(pack.id);
            }
        });
    }

    @PluginMethod
    public void cancelVoiceInstall(PluginCall call) {
        VoiceCatalog.Pack pack = packFor(call.getString("id"));
        AtomicBoolean cancel = pack == null ? null : installing.get(pack.id);
        if (cancel != null) cancel.set(true);
        call.resolve();
    }

    @PluginMethod
    public void removeVoice(PluginCall call) {
        VoiceCatalog.Pack pack = packFor(call.getString("id"));
        if (pack == null) {
            call.reject("unknown-voice");
            return;
        }
        Synth.get(getContext()).release(); // the files are about to go
        VoiceCatalog.remove(getContext(), pack);
        call.resolve(new JSObject().put("installed", false));
    }

    /** Accepts a voice id ("neural:kokoro-bella") or a pack id. */
    private static VoiceCatalog.Pack packFor(String id) {
        if (id == null) return null;
        VoiceCatalog.Voice v = VoiceCatalog.voice(id);
        return v != null ? VoiceCatalog.pack(v.pack) : VoiceCatalog.pack(id);
    }

    // ---- reading

    @PluginMethod
    public void load(PluginCall call) {
        JSArray arr = call.getArray("sentences");
        if (arr == null) {
            call.reject("no-sentences");
            return;
        }
        List<String> texts = new ArrayList<>();
        List<Integer> pauses = new ArrayList<>();
        try {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                texts.add(o.optString("text", ""));
                pauses.add(o.has("pauseMs") ? o.optInt("pauseMs", -1) : -1);
            }
        } catch (JSONException e) {
            call.reject("bad-sentences");
            return;
        }
        int start = call.getInt("start", 0);
        String voice = call.getString("voiceId", "system:default");
        float rate = call.getFloat("rate", 1f);
        String title = call.getString("title", "Lector");
        String subtitle = call.getString("subtitle", "");
        String art = call.getString("artworkPath", "");
        withService(s -> s.load(texts, pauses, start, voice, rate, title, subtitle, art));
        call.resolve();
    }

    @PluginMethod
    public void play(PluginCall call) {
        // Android 13+ needs permission to show the notification. Ask once, at the first play. Reading
        // works either way; without it the lock-screen card is hidden.
        if (Build.VERSION.SDK_INT >= 33 && !askedNotifications && getPermissionState("notifications") != PermissionState.GRANTED) {
            askedNotifications = true;
            requestPermissionForAlias("notifications", call, "afterNotificationPermission");
            return;
        }
        startPlaying(call);
    }

    @PermissionCallback
    private void afterNotificationPermission(PluginCall call) {
        startPlaying(call);
    }

    private void startPlaying(PluginCall call) {
        Context ctx = getContext();
        ReaderService running = ReaderService.instance;
        // Already in the foreground (Up next carrying on with the screen off): do not ask Android to start it again.
        if (running == null || !running.isForeground()) {
            try {
                ContextCompat.startForegroundService(ctx, new Intent(ctx, ReaderService.class).setAction(ReaderService.ACTION_START));
            } catch (IllegalStateException e) {
                // Refused from the background; the bound service still plays.
            }
        }
        withService(ReaderService::play);
        call.resolve();
    }

    /** The web layer has an Up next item queued: when this document ends, stay in the foreground for a short while. */
    @PluginMethod
    public void holdOnEnd(PluginCall call) {
        ReaderService.holdOnEnd = Boolean.TRUE.equals(call.getBoolean("on", false));
        call.resolve();
    }

    @PluginMethod
    public void pause(PluginCall call) {
        withService(ReaderService::pause);
        call.resolve();
    }

    @PluginMethod
    public void seek(PluginCall call) {
        int index = call.getInt("index", 0);
        withService(s -> s.seek(index));
        call.resolve();
    }

    @PluginMethod
    public void setRate(PluginCall call) {
        float rate = call.getFloat("rate", 1f);
        withService(s -> s.setRate(rate));
        call.resolve();
    }

    @PluginMethod
    public void setVoice(PluginCall call) {
        String voice = call.getString("voiceId", "system:default");
        withService(s -> s.setVoice(voice));
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        ReaderService s = ReaderService.instance;
        if (s != null) s.stop();
        call.resolve();
    }

    @PluginMethod
    public void fadeOutAndPause(PluginCall call) {
        int ms = call.getInt("ms", 3000);
        withService(s -> s.fadeOutAndPause(ms));
        call.resolve();
    }

    /**
     * Keeps the screen from timing out while Lector is reading with the reader showing (FLAG_KEEP_SCREEN_ON on the
     * activity window; no permission needed). The web layer turns it off on pause, stop, finish, leaving the reader.
     */
    @PluginMethod
    public void keepScreenOn(PluginCall call) {
        setKeepScreenOn(Boolean.TRUE.equals(call.getBoolean("on", false)));
        call.resolve();
    }

    /** Sets or clears the flag on the UI thread. Safe to call when there is no activity. */
    private void setKeepScreenOn(boolean on) {
        final Activity a = getActivity();
        if (a == null) return;
        a.runOnUiThread(() -> {
            Window w = a.getWindow();
            if (w == null) return;
            if (on) w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else w.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
    }

    @PluginMethod
    public void state(PluginCall call) {
        ReaderService s = ReaderService.instance;
        call.resolve(s == null ? new JSObject().put("state", "idle").put("index", 0).put("count", 0) : s.stateSnapshot());
    }
}
