// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.media.PlaybackParams;
import android.os.Binder;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Base64;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Lector's reader: a foreground media service that owns the reading queue, so reading carries on with
 * the screen off. Two back ends sit behind one queue:
 *   - the phone's own TextToSpeech (real word boundaries from onRangeStart), and
 *   - neural voices through {@link Synth} (sherpa-onnx), synthesised a couple of sentences ahead and
 *     streamed through one AudioTrack so there is no gap between sentences.
 * Everything that changes state runs on the main thread. Events go out through {@link #events}
 * (set by {@link ReaderPlugin}): sentence {index}, word {index,start,end}, state {state}, error {code}.
 * Word and sentence events fire when the audio actually reaches them, not when it is queued.
 */
public class ReaderService extends Service {

    static final String CHANNEL = "lector-reader";
    static final int NOTIF_ID = 7001;
    static final String ACTION_START = "io.github.robertwalterj.lector.reader.START";
    static final String ACTION_TOGGLE = "io.github.robertwalterj.lector.reader.TOGGLE";
    static final String ACTION_NEXT = "io.github.robertwalterj.lector.reader.NEXT";
    static final String ACTION_PREV = "io.github.robertwalterj.lector.reader.PREV";
    static final String ACTION_STOP = "io.github.robertwalterj.lector.reader.STOP";
    static final String ACTION_REWIND = "io.github.robertwalterj.lector.reader.REWIND";
    static final String ACTION_FORWARD = "io.github.robertwalterj.lector.reader.FORWARD";

    /** Sentences moved by a lock-screen or headphone skip when the web view is asleep and cannot work out the time. */
    private static final int FALLBACK_SKIP_SENTENCES = 2;

    /** Sentences synthesised ahead of the one being heard (neural), and utterances queued ahead (system). */
    private static final int NEURAL_AHEAD = 2;
    /** Neural chunks (pieces of sentences) made or being made ahead of the one being written. */
    private static final int NEURAL_AHEAD_CHUNKS = 6;
    /** A speed change on a neural voice waits this long before the audio is made again at the new speed. */
    private static final long NEURAL_RATE_SETTLE_MS = 600;
    /** A wait for the next chunk, with nothing left to play, counts as a stall when it lasts this long. */
    private static final long STALL_MS = 700;
    /** Stalls are counted over this long from the start of a run. */
    private static final long STALL_WINDOW_MS = 120_000;
    /** Stalls within the window that mark a voice as too slow for this phone. */
    private static final int STALLS_FOR_SLOW = 2;
    private static final int SYSTEM_AHEAD = 3;
    private static final int DEFAULT_PAUSE_MS = 150;
    private static final long TICK_MS = 40;
    /** The old voice fades out over this long when a new one is picked while reading. */
    private static final long RETIRE_FADE_MS = 120;
    /** A speed change on a phone voice waits for the slider to stop for this long before the sentence restarts. */
    private static final long SYSTEM_RATE_SETTLE_MS = 250;

    /** Receives events for the web layer. Null when no plugin is attached. */
    interface Events {
        void emit(String name, JSObject data);
    }

    static volatile Events events;
    static volatile ReaderService instance;
    /** True while the app's web view is running (set by ReaderPlugin). It knows the skip setting and the durations; the service does not. */
    static volatile boolean webAwake;
    /**
     * True while the web layer has an "Up next" item queued after the one being read (set by ReaderPlugin.holdOnEnd).
     * When a document ends, the service then stays in the foreground, with its wake lock, for HOLD_MS, so the web
     * layer can load the next item and call play() without the phone having to let the app start a new foreground
     * service from the background (Android 12 and later refuse that).
     */
    static volatile boolean holdOnEnd;
    private static final long HOLD_MS = 120_000L;

    public class LocalBinder extends Binder {
        ReaderService service() {
            return ReaderService.this;
        }
    }

    private final IBinder binder = new LocalBinder();
    private final Handler main = new Handler(Looper.getMainLooper());
    /** Ends a hold that no new item took over (see holdOnEnd). */
    private final Runnable endHold = () -> {
        releaseWake();
        leaveForeground(false);
    };

    // ---- queue state (main thread; the v* copies are for state() from other threads)
    private List<String> texts = new ArrayList<>();
    private List<Integer> pauses = new ArrayList<>();
    private int index = 0;
    private String state = "idle"; // idle | playing | paused | ended | error
    private String voiceId = "system:default";
    private float rate = 1f;
    private String title = "Lector";
    private String subtitle = "";
    private Bitmap artwork;
    private int gen = 0; // bumped whenever the queue is restarted; stale callbacks compare against it
    private volatile int vIndex;
    private volatile String vState = "idle";
    private volatile String vVoice = "system:default";
    private volatile float vRate = 1f;
    private volatile int vCount;

    // ---- android pieces
    private MediaSessionCompat session;
    private AudioManager audio;
    private AudioFocusRequest focusRequest;
    private boolean resumeOnGain;
    private boolean ducked;
    private PowerManager.WakeLock wake;
    private boolean noisyRegistered;
    private volatile boolean foreground;

    // ---- fade (sleep timer)
    private long fadeStart;
    private long fadeMs;
    private boolean fading;

    // ---- neural back end
    private NeuralRun run;
    /** The run a voice change just replaced, fading out over RETIRE_FADE_MS before it is cut. */
    private NeuralRun retired;
    private long retireStart;
    /** Loads a voice's model ahead of its first sentence (see warmUp). One thread, so two loads never compete. */
    private final ExecutorService warmExec = Executors.newSingleThreadExecutor();
    /** False once this phone has refused PlaybackParams: the speed is then made into the audio, as in 0.8.0. */
    private volatile boolean paramsOk = true;
    /** The voice the web layer is waiting to hear ("" when none): a "voice" event with loading false follows its first sound. */
    private String loadingVoice = "";

    // ---- system back end
    private TextToSpeech tts;
    private boolean ttsReady;
    private boolean ttsFailed;
    private final List<Runnable> ttsWaiting = new ArrayList<>();
    private int sysQueued; // next sentence index to hand to TextToSpeech
    private int sysOffset; // characters of the first sentence already spoken (resume after a pause)
    private int lastWordStart; // start of the last word reached in the current sentence
    private boolean sysPauseAfterSentence;
    private String appliedVoice = "";
    /** When the phone's own engine last called back (start, word or done); a long silence means the engine has died. */
    private long lastSysEvent;
    /** Times the audio output broke under the current run and the run was started again; reset by the next play. */
    private int audioRetries;

    // =========================================================================================
    // Service lifecycle

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        audio = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        createChannel();
        session = new MediaSessionCompat(this, "LectorReader");
        session.setCallback(new MediaSessionCompat.Callback() {
            @Override public void onPlay() { play(); }
            @Override public void onPause() { pause(); }
            @Override public void onSkipToNext() { skip(1); }
            @Override public void onSkipToPrevious() { skip(-1); }
            @Override public void onRewind() { skipByTime(-1); }
            @Override public void onFastForward() { skipByTime(1); }
            @Override public void onStop() { stop(); }
        });
        session.setActive(true);
        publishSession();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return binder;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        // startForegroundService() obliges us to call startForeground() quickly: the plugin only uses it with ACTION_START.
        if (ACTION_START.equals(action) && !foreground) enterForeground();
        if (ACTION_TOGGLE.equals(action)) {
            if ("playing".equals(state)) pause(); else play();
        } else if (ACTION_NEXT.equals(action)) {
            skip(1);
        } else if (ACTION_PREV.equals(action)) {
            skip(-1);
        } else if (ACTION_REWIND.equals(action)) {
            skipByTime(-1);
        } else if (ACTION_FORWARD.equals(action)) {
            skipByTime(1);
        } else if (ACTION_STOP.equals(action)) {
            stop();
        }
        if (ACTION_START.equals(action)) {
            // Started with nothing to read (for example the app was killed): do not linger.
            main.postDelayed(() -> {
                if (texts.isEmpty() && foreground) {
                    leaveForeground(true);
                    stopSelf();
                }
            }, 4000);
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        killRun();
        stopSystem();
        abandonFocus();
        unregisterNoisy();
        releaseWake();
        if (tts != null) {
            tts.shutdown();
            tts = null;
        }
        warmExec.shutdownNow();
        Synth.get(this).release();
        session.setActive(false);
        session.release();
        main.removeCallbacksAndMessages(null);
        if (instance == this) instance = null;
        super.onDestroy();
    }

    // =========================================================================================
    // Commands (callable from any thread)

    void load(List<String> sentenceTexts, List<Integer> pauseMs, int start, String voice, float speed,
              String newTitle, String newSubtitle, String artworkPath) {
        main.post(() -> {
            main.removeCallbacks(endHold);
            stopPlayback();
            texts = new ArrayList<>(sentenceTexts);
            pauses = new ArrayList<>(pauseMs);
            index = Math.max(0, Math.min(start, Math.max(0, texts.size() - 1)));
            voiceId = voice == null || voice.isEmpty() ? "system:default" : voice;
            rate = clampRate(speed);
            title = newTitle == null || newTitle.isEmpty() ? "Lector" : newTitle;
            subtitle = newSubtitle == null ? "" : newSubtitle;
            artwork = decodeArtwork(artworkPath);
            sysOffset = 0;
            lastWordStart = 0;
            // Quiet: the caller asked for this, so no state event (it would look like a pause).
            state = texts.isEmpty() ? "idle" : "paused";
            vState = state;
            vIndex = index;
            vCount = texts.size(); // an empty queue must not keep the count of the one before it
            publishSession();
            if (!texts.isEmpty()) emitSentence(index, false);
            markVoiceReady();
            warmUp(voiceId); // the model is usually loaded by the time play is pressed
        });
    }

    void play() {
        main.post(() -> {
            if ("playing".equals(state)) return;
            if (texts.isEmpty()) {
                // Nothing loaded (the service was restarted, or the document had nothing to say): say so instead of staying silent.
                emitError("empty");
                return;
            }
            main.removeCallbacks(endHold);
            audioRetries = 0;
            if (!requestFocus()) {
                emitError("focus");
                return;
            }
            if (!foreground) enterForeground();
            fading = false;
            sysPauseAfterSentence = false;
            acquireWake();
            registerNoisy();
            if (Synth.isNeural(voiceId) && run != null && !run.dead && "paused".equals(state)) {
                run.resume(); // paused mid-sentence: carry on from the same spot
                run.applyVolume();
                main.removeCallbacks(neuralRateRestart);
                main.postDelayed(neuralRateRestart, NEURAL_RATE_SETTLE_MS); // the speed may have changed while paused
                setState("playing");
                scheduleTick();
            } else {
                if ("ended".equals(state)) index = 0;
                setState("playing");
                startBackend(index, sysOffset);
            }
            publishSession();
        });
    }

    void pause() {
        main.post(() -> {
            // A pause the listener asked for is final: a later audio-focus gain must not start the voice again.
            resumeOnGain = false;
            if ("paused".equals(state)) abandonFocus(); // paused by a call or another app: let go of the focus we still hold
            pauseNow(false);
        });
    }

    void seek(int to) {
        main.post(() -> {
            if (texts.isEmpty()) return;
            int target = Math.max(0, Math.min(to, texts.size() - 1));
            boolean wasPlaying = "playing".equals(state);
            killRun();
            stopSystem();
            fading = false;
            index = target;
            sysOffset = 0;
            lastWordStart = 0;
            if ("ended".equals(state)) setState("paused");
            emitSentence(index, false);
            if (wasPlaying) startBackend(index, 0);
            publishSession();
        });
    }

    void skip(int delta) {
        main.post(() -> seek(index + delta));
    }

    /**
     * Rewind / fast-forward from the notification, lock screen, headphones or a car. The web view knows the
     * skip setting (5 s, 10 s or 2 sentences) and works out the target, so it is asked with a "skip" event.
     * If the web view is asleep, nothing would answer: move two sentences in this queue instead.
     */
    void skipByTime(int direction) {
        final int dir = direction < 0 ? -1 : 1;
        main.post(() -> {
            if (texts.isEmpty()) return;
            if (webAwake && events != null) {
                emitRaw("skip", new JSObject().put("direction", dir));
            } else {
                seek(index + dir * FALLBACK_SKIP_SENTENCES);
            }
        });
    }

    /**
     * A new speed, heard at once while reading. Neural audio already made is stretched by the audio track
     * (PlaybackParams), so the change is heard at once; after the slider has been still for a moment the reading
     * restarts from the current sentence and new audio is made at the new speed (see neuralRateRestart),
     * because a slow voice cannot stay ahead of a stretched track. A phone voice
     * has no such control: its sentence starts over, from the word being spoken, at the new rate (after the
     * slider has been still for a moment, so a drag does not stutter).
     */
    void setRate(float speed) {
        main.post(() -> {
            float next = clampRate(speed);
            if (next == rate) return;
            rate = next;
            vRate = rate;
            if (!"playing".equals(state)) {
                // Paused: a neural run applies it when it resumes; one made at a fixed speed must be made again.
                if (Synth.isNeural(voiceId) && !paramsOk) killRun();
                return;
            }
            if (Synth.isNeural(voiceId)) {
                if (run == null || run.dead) return;
                if (!run.applySpeed()) {
                    paramsOk = false; // this phone refuses; fall back to making the speed into the audio
                    restartIfPlaying();
                    return;
                }
                // Heard at once through the track; once the slider is still, new audio is made at the new speed.
                main.removeCallbacks(neuralRateRestart);
                main.postDelayed(neuralRateRestart, NEURAL_RATE_SETTLE_MS);
                return;
            }
            if (ttsReady) {
                main.removeCallbacks(systemRateRestart);
                main.postDelayed(systemRateRestart, SYSTEM_RATE_SETTLE_MS);
            }
        });
    }

    /**
     * The speed has settled. Audio made earlier is being stretched by the track; start again from the current
     * sentence so new audio is made at the new speed (up to the model's comfortable rate; the track does the rest). A voice change
     * does the same: the old run fades out over a moment while the first (short) chunk is made.
     */
    private final Runnable neuralRateRestart = () -> {
        NeuralRun old = run;
        if (old == null || old.dead || !old.stretch || !"playing".equals(state) || !Synth.isNeural(voiceId)) return;
        float wanted = Synth.modelRate(voiceId, rate);
        if (Math.abs(old.synthSpeed / Math.max(0.1f, wanted) - 1f) < 0.05f) return; // close enough already
        main.removeCallbacks(this.ticker);
        run = null;
        retire(old);
        startBackend(index, 0);
    };

    private final Runnable systemRateRestart = () -> {
        if (!"playing".equals(state) || Synth.isNeural(voiceId) || !ttsReady) return;
        stopSystem();
        startBackend(index, lastWordStart);
    };

    /**
     * A new voice, heard now while reading, without losing the place. The old voice fades out over about
     * 120 ms and the sentence being read starts again in the new voice as soon as its audio is made. The
     * new voice's model is loaded the moment it is picked, on its own thread, while the old one keeps going.
     */
    void setVoice(String voice) {
        main.post(() -> {
            String next = voice == null || voice.isEmpty() ? "system:default" : voice;
            if (next.equals(voiceId)) return;
            boolean playing = "playing".equals(state) && !texts.isEmpty();
            boolean wasNeural = Synth.isNeural(voiceId);
            voiceId = next;
            vVoice = next;
            appliedVoice = "";
            warmUp(next);
            main.removeCallbacks(systemRateRestart);
            if (!playing) {
                // Paused or idle: nothing to fade. The next play starts in the new voice.
                killRun();
                stopSystem();
                sysOffset = 0;
                markVoiceReady();
                return;
            }
            loadingVoice = next;
            emitRaw("voice", new JSObject().put("voiceId", next).put("loading", true));
            NeuralRun old = wasNeural ? run : null;
            if (old != null) {
                main.removeCallbacks(ticker);
                run = null;
                retire(old);
            } else {
                killRun();
                stopSystem();
            }
            // A phone voice carries on from the word being spoken; a neural voice starts the sentence over.
            startBackend(index, lastWordStart);
        });
    }

    /** Main thread. The old run keeps playing, quieter and quieter, until RETIRE_FADE_MS has passed, then it is cut. */
    private void retire(NeuralRun old) {
        if (retired != null) retired.kill();
        retired = old;
        retireStart = System.currentTimeMillis();
        main.removeCallbacks(retireFade);
        main.post(retireFade);
    }

    private final Runnable retireFade = new Runnable() {
        @Override
        public void run() {
            NeuralRun r = retired;
            if (r == null) return;
            float f = 1f - Math.min(1f, (System.currentTimeMillis() - retireStart) / (float) RETIRE_FADE_MS);
            if (f <= 0f) {
                retired = null;
                r.kill();
                return;
            }
            r.setVolumeScale(f * f);
            main.postDelayed(this, 16);
        }
    };

    /** Loads a neural voice's model on its own thread (a no-op for phone voices, and for models already loaded). */
    private void warmUp(String voice) {
        if (!Synth.isNeural(voice) || !Synth.isInstalled(this, voice)) return;
        final Synth synth = Synth.get(this);
        try {
            warmExec.execute(() -> synth.warm(voice));
        } catch (RuntimeException ignored) {
            // shutting down
        }
    }

    /** The first sound of a new voice has played (or nothing is going to play): tell the web layer the wait is over. */
    private void markVoiceReady() {
        if (loadingVoice.isEmpty()) return;
        String id = loadingVoice;
        loadingVoice = "";
        emitRaw("voice", new JSObject().put("voiceId", id).put("loading", false));
    }

    void stop() {
        main.post(() -> {
            stopPlayback();
            setState("idle");
            emitRaw("state", new JSObject().put("state", "stopped"));
            abandonFocus();
            publishSession();
            leaveForeground(true);
            stopSelf();
        });
    }

    /** Sleep timer: neural voices fade the volume out then pause; the system voice pauses at the end of the sentence. */
    void fadeOutAndPause(long ms) {
        main.post(() -> {
            if (!"playing".equals(state)) return;
            if (Synth.isNeural(voiceId)) {
                fading = true;
                fadeStart = System.currentTimeMillis();
                fadeMs = Math.max(200, ms);
                scheduleTick();
            } else {
                sysPauseAfterSentence = true;
            }
        });
    }

    JSObject stateSnapshot() {
        JSObject o = new JSObject();
        o.put("state", vState);
        o.put("index", vIndex);
        o.put("count", vCount);
        o.put("voiceId", vVoice);
        o.put("rate", vRate);
        return o;
    }

    /** Offline system voices, for the plugin's voices(). The callback runs on the main thread. */
    void listSystemVoices(java.util.function.Consumer<List<JSObject>> done) {
        main.post(() -> whenTtsReady(() -> {
            List<JSObject> out = new ArrayList<>();
            out.add(new JSObject()
                .put("id", "system:default").put("name", "Phone voice (default)").put("engine", "system")
                .put("lang", Locale.getDefault().toLanguageTag()).put("installed", true).put("sizeMB", 0).put("quality", "basic"));
            if (tts != null && ttsReady) {
                try {
                    List<Voice> vs = new ArrayList<>();
                    for (Voice v : tts.getVoices()) if (!v.isNetworkConnectionRequired()) vs.add(v);
                    Collections.sort(vs, (a, b) -> a.getName().compareTo(b.getName()));
                    for (Voice v : vs) {
                        out.add(new JSObject()
                            .put("id", "system:" + v.getName()).put("name", v.getName()).put("engine", "system")
                            .put("lang", v.getLocale().toLanguageTag()).put("installed", true).put("sizeMB", 0).put("quality", "basic"));
                    }
                } catch (RuntimeException ignored) {
                    // some engines throw from getVoices(); the default voice is still offered
                }
            }
            done.accept(out);
        }));
    }

    // =========================================================================================
    // Internals (main thread)

    private static float clampRate(float r) {
        return Math.max(0.5f, Math.min(3f, r <= 0 ? 1f : r));
    }

    private void restartIfPlaying() {
        if (!"playing".equals(state)) {
            killRun(); // a paused run holds audio made at the old speed
            return;
        }
        killRun();
        stopSystem();
        startBackend(index, 0);
    }

    private void pauseNow(boolean fromFocus) {
        if (!"playing".equals(state)) return;
        markVoiceReady();
        fading = false;
        if (Synth.isNeural(voiceId)) {
            if (run != null) run.pause();
        } else {
            sysOffset = lastWordStart;
            stopSystem();
        }
        setState("paused");
        releaseWake();
        unregisterNoisy();
        if (!fromFocus) {
            resumeOnGain = false;
            abandonFocus();
        }
        publishSession();
        // Let the notification be swiped away while paused, but keep it.
        leaveForeground(false);
    }

    private void stopPlayback() {
        main.removeCallbacks(systemRateRestart);
        main.removeCallbacks(neuralRateRestart);
        markVoiceReady();
        killRun();
        stopSystem();
        fading = false;
        resumeOnGain = false;
        releaseWake();
        unregisterNoisy();
    }

    private void startBackend(int from, int offset) {
        gen++;
        main.removeCallbacks(systemRateRestart);
        main.removeCallbacks(neuralRateRestart);
        if (Synth.isNeural(voiceId)) {
            if (!Synth.isInstalled(this, voiceId)) {
                emitError("not-installed");
                setState("paused");
                return;
            }
            run = new NeuralRun(gen, voiceId, rate, from);
            run.start();
            scheduleTick();
        } else {
            startSystem(from, offset);
        }
    }

    // ---- state + events

    private void setState(String s) {
        if (s.equals(state)) return;
        state = s;
        vState = s;
        if ("playing".equals(s) || "paused".equals(s) || "ended".equals(s) || "error".equals(s)) {
            emitRaw("state", new JSObject().put("state", s));
        }
    }

    /** audible is false for a queue move the listener asked for (load, seek), true when the sound reaches the sentence. */
    private void emitSentence(int i, boolean audible) {
        index = i;
        vIndex = i;
        vCount = texts.size();
        emitRaw("sentence", new JSObject().put("index", i).put("audible", audible));
    }

    private void emitError(String code) {
        markVoiceReady();
        main.removeCallbacks(systemRateRestart);
        main.removeCallbacks(neuralRateRestart);
        killRun();
        stopSystem();
        fading = false;
        sysPauseAfterSentence = false;
        resumeOnGain = false;
        setState("error");
        emitRaw("error", new JSObject().put("code", code).put("index", index));
        releaseWake();
        unregisterNoisy();
        abandonFocus();
        publishSession();
        leaveForeground(false); // the notification stays (paused) so it can be tapped, but the service is not held up
    }

    private void emitRaw(String name, JSObject data) {
        Events e = events;
        if (e != null) e.emit(name, data);
    }

    private void finished() {
        markVoiceReady();
        killRun();
        stopSystem();
        fading = false; // a sleep-timer fade that was running when the text ended does not carry into the next reading
        sysPauseAfterSentence = false;
        setState("ended");
        unregisterNoisy();
        abandonFocus();
        publishSession();
        if (holdOnEnd) {
            // Up next: keep the foreground service and the wake lock for a short while (see holdOnEnd).
            main.removeCallbacks(endHold);
            main.postDelayed(endHold, HOLD_MS);
            return;
        }
        releaseWake();
        leaveForeground(false);
    }

    // =========================================================================================
    // Neural back end

    private static final class Mark {
        final long startFrame;
        final long endFrame;
        final int index;
        /** True for the first chunk of a sentence: reaching it raises the sentence event. */
        final boolean first;
        final int[][] words; // {start, end, startMs, endMs}: character offsets in the whole sentence, ms from this chunk's start
        int nextWord;
        Mark(long startFrame, long endFrame, int index, boolean first, int[][] words) {
            this.startFrame = startFrame;
            this.endFrame = endFrame;
            this.index = index;
            this.first = first;
            this.words = words;
        }
    }

    /**
     * One pass of neural reading, from a sentence to the end. The voice is fixed for the run (a voice change
     * starts a new run). Each sentence is cut into short chunks (see Chunker) that are made one by one, a few
     * ahead, and written to the track as soon as each is ready, so a slow voice starts sounding after its first
     * few words rather than after a whole sentence. Audio is made at the reading speed; when the speed changes
     * the track stretches what is already made by the ratio (trackSpeed) until the run is restarted. The run has its own synthesis thread, so a run that was replaced
     * can never hold up the new one's first sentence in a queue.
     */
    private final class NeuralRun {
        final int myGen;
        final String voice;
        /** The speed the audio is made at: the reading speed when the run began. */
        final float synthSpeed;
        final boolean stretch;
        final int from;
        final List<String> myTexts;
        final List<Integer> myPauses;
        final ConcurrentLinkedQueue<Mark> marks = new ConcurrentLinkedQueue<>();
        final ExecutorService exec = Executors.newSingleThreadExecutor();
        volatile boolean dead;
        volatile boolean writerDone;
        volatile long framesWritten;
        volatile int sampleRate = 24000;
        volatile AudioTrack track;
        volatile String failure;
        volatile float volumeScale = 1f;
        Thread writer;
        Mark current;

        NeuralRun(int myGen, String voice, float speed, int from) {
            this.myGen = myGen;
            this.voice = voice;
            this.stretch = paramsOk;
            // Made at the model's comfortable rate; the track speeds it up the rest of the way (see Synth.modelRate).
            this.synthSpeed = paramsOk ? Synth.modelRate(voice, speed) : speed;
            this.from = from;
            this.myTexts = texts;
            this.myPauses = pauses;
        }

        void start() {
            writer = new Thread(this::writeLoop, "lector-reader-writer");
            writer.setPriority(Thread.NORM_PRIORITY + 1);
            writer.start();
        }

        /**
         * Sets the track's playback speed (pitch stays put). The head position keeps counting the frames the
         * writer supplied, whatever the speed, so the marks and the word estimates stay right. Returns false if
         * this phone refuses. Safe from any thread.
         */
        boolean applySpeed() {
            AudioTrack t = track;
            if (!stretch) return true; // made at the reading speed already
            if (t == null) return true; // not built yet: the writer sets it before the first sound
            return setTrackSpeed(t, trackSpeed());
        }

        /** How much the track stretches what was made at synthSpeed to reach the reading speed. 1.0 when they match. */
        float trackSpeed() {
            if (!stretch) return 1f;
            return Math.max(0.5f, Math.min(3f, vRate / Math.max(0.1f, synthSpeed)));
        }

        void pause() {
            AudioTrack t = track;
            if (t != null) {
                try { t.pause(); } catch (IllegalStateException ignored) { /* released */ }
            }
        }

        void resume() {
            AudioTrack t = track;
            if (t != null) {
                // The speed may have changed while paused. Set it before play(), not while paused: some phones
                // start playing when the params are set on a paused track.
                if (stretch && !setTrackSpeed(t, trackSpeed())) paramsOk = false;
                try { t.play(); } catch (IllegalStateException ignored) { /* released */ }
            }
        }

        void kill() {
            dead = true;
            exec.shutdownNow();
            AudioTrack t = track;
            if (t != null) {
                // Unblocks a write() that is waiting for room in the buffer; the writer then releases the track.
                try { t.pause(); t.flush(); } catch (IllegalStateException ignored) { /* released */ }
            }
            if (writer != null) writer.interrupt();
            if (writer == null || !writer.isAlive()) {
                // The writer already finished (it only releases the track itself when it was killed mid-run).
                try { if (t != null) t.release(); } catch (RuntimeException ignored) { /* already gone */ }
            }
        }

        /** Volume from ducking, the sleep-timer fade and a voice-change fade. */
        void applyVolume() {
            AudioTrack t = track;
            if (t == null) return;
            float v = ducked ? 0.3f : 1f;
            if (fading) {
                float f = 1f - Math.min(1f, (System.currentTimeMillis() - fadeStart) / (float) fadeMs);
                v *= f * f; // a squared curve sounds more even to the ear than a straight line
            }
            try { t.setVolume(v * volumeScale); } catch (IllegalStateException ignored) { /* released */ }
        }

        /** A voice change is fading this run out: 1 is full, 0 is silent. */
        void setVolumeScale(float scale) {
            volumeScale = scale;
            applyVolume();
        }

        /** One chunk of a sentence, made on the run's synthesis thread. */
        private final class Piece {
            final int sentence;
            final String text;
            final int offset; // where the chunk starts in the sentence's text
            final boolean first;
            final boolean last;
            Future<Synth.Pcm> pcm;
            Piece(int sentence, String text, int offset, boolean first, boolean last) {
                this.sentence = sentence;
                this.text = text;
                this.offset = offset;
                this.first = first;
                this.last = last;
            }
        }

        private final ArrayDeque<Piece> queue = new ArrayDeque<>(); // submitted, in order
        private final ArrayDeque<Piece> unsent = new ArrayDeque<>(); // chunks of the sentence being cut up
        private int feedSentence;
        private int stalls;
        private boolean slowSent;
        private long runStart;

        /** Cuts up and submits chunks until NEURAL_AHEAD_CHUNKS are queued or the sentence window is full. */
        private void topUp(Synth synth, int playing) {
            int n = myTexts.size();
            while (!dead && queue.size() < NEURAL_AHEAD_CHUNKS) {
                if (unsent.isEmpty()) {
                    if (feedSentence >= n || feedSentence > playing + NEURAL_AHEAD) return;
                    String text = myTexts.get(feedSentence);
                    // The run's first chunk is short so the first sound comes fast; every later chunk is longer.
                    // A quick voice (Supertonic) gets longer chunks: very short ones come out slow and choppy from it.
                    boolean quick = Synth.isQuick(voice);
                    int first = quick ? Chunker.QUICK_FIRST_WORDS : Chunker.FIRST_WORDS;
                    int later = quick ? Chunker.QUICK_LATER_WORDS : Chunker.LATER_WORDS;
                    List<int[]> spans = Chunker.spans(text, feedSentence == from ? first : later, later);
                    if (spans.isEmpty()) {
                        unsent.add(new Piece(feedSentence, "", 0, true, true)); // blank: no speech, just its pause
                    } else {
                        for (int k = 0; k < spans.size(); k++) {
                            int[] sp = spans.get(k);
                            unsent.add(new Piece(feedSentence, text.substring(sp[0], sp[1]), sp[0], k == 0, k == spans.size() - 1));
                        }
                    }
                    feedSentence++;
                }
                final Piece p = unsent.poll();
                final String chunk = p.text;
                // With the track stretching, audio is made at synthSpeed (already the model's comfortable rate). On a phone
                // that will not stretch the track, Synth speeds it up itself the same way before it is played.
                p.pcm = exec.submit(() -> stretch
                        ? synth.synthesize(chunk, voice, synthSpeed)
                        : synth.synthesizeAtSpeed(chunk, voice, synthSpeed));
                queue.add(p);
            }
        }

        /**
         * Waits for a chunk. While the track has played everything written and is not paused, the wait is a stall
         * (the listener hears silence). Two stalls of STALL_MS or more early in a run mark the voice as too slow.
         */
        private Synth.Pcm await(Future<Synth.Pcm> f) throws Exception {
            long starvedSince = 0;
            final long waitStart = System.currentTimeMillis();
            while (true) {
                try {
                    Synth.Pcm r = f.get(100, TimeUnit.MILLISECONDS);
                    if (starvedSince != 0) noteStall(System.currentTimeMillis() - starvedSince);
                    return r;
                } catch (TimeoutException e) {
                    if (dead) throw new InterruptedException();
                    // A voice that never answers (a hung engine) must not leave "playing" over silence: give up and report it.
                    if (ReaderGuards.chunkExpired(System.currentTimeMillis() - waitStart, track == null)) {
                        f.cancel(true);
                        throw new java.io.IOException("synthesis-timeout");
                    }
                    starvedSince = starved() ? (starvedSince != 0 ? starvedSince : System.currentTimeMillis()) : 0;
                }
            }
        }

        private boolean starved() {
            AudioTrack t = track;
            if (t == null || !"playing".equals(vState) || writerDone) return false;
            try {
                return (t.getPlaybackHeadPosition() & 0xFFFFFFFFL) >= framesWritten;
            } catch (IllegalStateException e) {
                return false;
            }
        }

        private void noteStall(long ms) {
            long now = System.currentTimeMillis();
            if (slowSent || ms < STALL_MS || now - runStart > STALL_WINDOW_MS) return;
            if (++stalls < STALLS_FOR_SLOW) return;
            slowSent = true;
            final int g = myGen;
            main.post(() -> {
                if (g == gen) emitRaw("voice", new JSObject().put("voiceId", voice).put("loading", false).put("slow", true));
            });
        }

        private void writeLoop() {
            Synth synth = Synth.get(ReaderService.this);
            AudioTrack t = null;
            runStart = System.currentTimeMillis();
            feedSentence = from;
            try {
                topUp(synth, from);
                Piece p;
                while (!dead && (p = queue.poll()) != null) {
                    topUp(synth, p.sentence); // keep the next chunks being made while this one is waited for and played
                    Synth.Pcm pcm;
                    try {
                        pcm = await(p.pcm);
                    } catch (java.util.concurrent.ExecutionException ee) {
                        // The engine has no sound for this text (a line of symbols): play it as silence and read on.
                        if (!ReaderGuards.isNoAudio(ee)) throw ee;
                        pcm = new Synth.Pcm(new short[0], synth.sampleRate(voice));
                    }
                    if (dead) break;
                    if (t == null) {
                        sampleRate = pcm.sampleRate;
                        t = buildTrack(pcm.sampleRate);
                        track = t;
                        if (dead) break;
                        if (stretch && !setTrackSpeed(t, trackSpeed())) {
                            // This phone will not stretch the track. Make the speed into the audio instead.
                            paramsOk = false;
                            dead = true;
                            track = null;
                            try { t.release(); } catch (RuntimeException ignored) { /* already gone */ }
                            t = null;
                            final int g = myGen;
                            final NeuralRun self = this;
                            main.post(() -> {
                                if (g != gen || run != self) return;
                                killRun();
                                if ("playing".equals(state)) startBackend(from, 0);
                            });
                            return;
                        }
                        t.play();
                        main.post(this::applyVolume);
                    }
                    long start = framesWritten;
                    int speechFrames = pcm.samples.length;
                    int silenceFrames = 0;
                    if (p.last) {
                        // The sentence's pause goes after its last chunk only.
                        int pauseMs = p.sentence < myPauses.size() && myPauses.get(p.sentence) >= 0 ? myPauses.get(p.sentence) : DEFAULT_PAUSE_MS;
                        // The track plays everything faster at a higher speed, silence too: ask for more of it so a
                        // pause between paragraphs lasts as long as it did at normal speed.
                        silenceFrames = (int) ((long) pauseMs * pcm.sampleRate / 1000 * trackSpeed());
                    }
                    // Word offsets are in the whole sentence: the chunk's own offset is added to the estimate.
                    int[][] words = Synth.estimateWords(p.text, (int) pcm.durationMs());
                    for (int[] w : words) {
                        w[0] += p.offset;
                        w[1] += p.offset;
                    }
                    marks.add(new Mark(start, start + speechFrames + silenceFrames, p.sentence, p.first, words));
                    writeAll(t, pcm.samples, speechFrames);
                    if (silenceFrames > 0) writeAll(t, new short[silenceFrames], silenceFrames);
                }
                if (!dead) writerDone = true;
            } catch (InterruptedException e) {
                // killed
            } catch (Throwable e) {
                // Throwable, not Exception: an engine that runs out of memory or fails to link must end the reading
                // with an error, not kill this thread and leave "playing" over silence.
                if (!dead) {
                    Throwable c = e.getCause() != null ? e.getCause() : e;
                    failure = c.getMessage() != null && c.getMessage().contains("not-installed") ? "not-installed"
                        : ReaderGuards.isAudioFailure(e) ? "audio-failed" : "synthesis-failed";
                    writerDone = true;
                    final int g = myGen;
                    final NeuralRun self = this;
                    main.post(() -> {
                        if (g != gen || failure == null) return;
                        // The audio output broke (the audio server restarted, a route changed): start the run again, twice at most.
                        if ("audio-failed".equals(failure) && audioRetries < 2 && "playing".equals(state) && run == self) {
                            audioRetries++;
                            killRun();
                            startBackend(index, 0);
                            return;
                        }
                        emitError(failure);
                    });
                }
            } finally {
                for (Piece q : queue) q.pcm.cancel(false);
                exec.shutdownNow();
                if (dead && t != null) {
                    try { t.release(); } catch (RuntimeException ignored) { /* already gone */ }
                }
            }
        }

        private void writeAll(AudioTrack t, short[] data, int len) {
            int off = 0;
            while (off < len && !dead) {
                int chunk = Math.min(len - off, 4096);
                int wrote = t.write(data, off, chunk);
                if (wrote < 0) throw new IllegalStateException("audio-write-" + wrote);
                if (wrote == 0) {
                    // The track took nothing (it is not running yet, or is full): wait a moment, not spin.
                    try { Thread.sleep(5); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); return; }
                }
                off += wrote;
                framesWritten += wrote;
            }
        }

        /** One poll: raises sentence and word events as the playback head reaches them, and spots the end. */
        void tick() {
            AudioTrack t = track;
            if (t == null) return;
            long head;
            try {
                head = t.getPlaybackHeadPosition() & 0xFFFFFFFFL;
            } catch (IllegalStateException e) {
                return;
            }
            while (true) {
                Mark next = marks.peek();
                if (next == null || next.startFrame > head) break;
                marks.poll();
                current = next;
                markVoiceReady(); // the first sound of a new voice has started
                if (next.first) {
                    // The first chunk of a sentence is the sentence reaching the listener's ears.
                    lastWordStart = 0; // a new sentence: no word reached yet
                    emitSentence(next.index, true);
                    publishSession();
                }
            }
            if (current != null) {
                long localMs = (head - current.startFrame) * 1000L / Math.max(1, sampleRate);
                while (current.nextWord < current.words.length && current.words[current.nextWord][2] <= localMs) {
                    int[] w = current.words[current.nextWord++];
                    lastWordStart = w[0];
                    emitRaw("word", new JSObject().put("index", current.index).put("start", w[0]).put("end", w[1]));
                }
            }
            if (writerDone && failure == null && marks.isEmpty() && head >= framesWritten) finished();
        }
    }

    /** Stretches or squeezes the track's playback to `speed` without changing its pitch. False if the phone refuses. */
    private static boolean setTrackSpeed(AudioTrack t, float speed) {
        try {
            t.setPlaybackParams(new PlaybackParams().setSpeed(speed).setPitch(1f));
            return true;
        } catch (IllegalArgumentException | IllegalStateException e) {
            return false;
        }
    }

    private AudioTrack buildTrack(int sampleRate) {
        int minBytes = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
        // About half a second of cushion. PlaybackParams wants a buffer larger than the speed times the minimum
        // size, and the speed goes up to 3, so the buffer is eight times the minimum.
        int bytes = Math.max(minBytes * 8, sampleRate / 2 * 2);
        return new AudioTrack.Builder()
            .setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build())
            .setAudioFormat(new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(sampleRate)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build())
            .setBufferSizeInBytes(bytes)
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build();
    }

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            NeuralRun r = run;
            if (r == null || r.dead || !"playing".equals(state)) return;
            r.tick();
            if (run != r || r.dead || !"playing".equals(state)) return;
            r.applyVolume();
            if (fading && System.currentTimeMillis() - fadeStart >= fadeMs) {
                fading = false;
                pauseNow(false);
                r.applyVolume();
                return;
            }
            main.postDelayed(this, TICK_MS);
        }
    };

    private void scheduleTick() {
        main.removeCallbacks(ticker);
        main.postDelayed(ticker, TICK_MS);
    }

    private void killRun() {
        main.removeCallbacks(ticker);
        main.removeCallbacks(retireFade);
        if (run != null) {
            run.kill();
            run = null;
        }
        if (retired != null) {
            retired.kill();
            retired = null;
        }
    }

    // =========================================================================================
    // System text-to-speech back end

    private void whenTtsReady(Runnable r) {
        if (ttsReady || ttsFailed) {
            r.run();
            return;
        }
        ttsWaiting.add(r);
        if (tts != null) return;
        tts = new TextToSpeech(getApplicationContext(), status -> main.post(() -> {
            if (status == TextToSpeech.SUCCESS) {
                ttsReady = true;
                tts.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build());
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String id) { onUtteranceStart(id); }
                    @Override public void onDone(String id) { onUtteranceDone(id); }
                    @Override public void onError(String id) { onUtteranceError(id); }
                    @Override public void onError(String id, int code) { onUtteranceError(id); }
                    @Override public void onRangeStart(String id, int start, int end, int frame) { onUtteranceRange(id, start, end); }
                });
            } else {
                ttsFailed = true;
            }
            List<Runnable> waiting = new ArrayList<>(ttsWaiting);
            ttsWaiting.clear();
            for (Runnable w : waiting) w.run();
        }));
    }

    private void startSystem(int from, int offset) {
        final int g = gen;
        whenTtsReady(() -> {
            if (g != gen || !"playing".equals(state)) return;
            if (!ttsReady) {
                emitError("voice-unavailable");
                return;
            }
            applySystemVoice();
            tts.setSpeechRate(rate);
            tts.stop();
            sysQueued = from;
            lastWordStart = offset;
            lastSysEvent = System.currentTimeMillis();
            topUpSystem(offset);
            main.removeCallbacks(sysWatch);
            main.postDelayed(sysWatch, SYS_WATCH_MS);
        });
    }

    /** How often the phone engine is checked for life while it should be speaking. */
    private static final long SYS_WATCH_MS = 5000;
    /** An engine that stops calling back is treated as dead (see ReaderGuards.systemSilenceLimitMs). */
    private final Runnable sysWatch = new Runnable() {
        @Override
        public void run() {
            if (!"playing".equals(state) || Synth.isNeural(voiceId)) return;
            String now = index >= 0 && index < texts.size() ? texts.get(index) : "";
            long limit = ReaderGuards.systemSilenceLimitMs(Math.min(now.length(), 3500), rate);
            if (System.currentTimeMillis() - lastSysEvent > limit) {
                emitError("speech-error");
                return;
            }
            main.postDelayed(this, SYS_WATCH_MS);
        }
    };

    private void applySystemVoice() {
        if (voiceId.equals(appliedVoice)) return;
        appliedVoice = voiceId;
        String name = voiceId.startsWith("system:") ? voiceId.substring(7) : "";
        if (name.isEmpty() || "default".equals(name)) return;
        try {
            for (Voice v : tts.getVoices()) {
                if (v.getName().equals(name)) {
                    tts.setVoice(v);
                    return;
                }
            }
        } catch (RuntimeException ignored) {
            // keep the engine's default voice
        }
    }

    /** Keeps SYSTEM_AHEAD sentences queued beyond the one being spoken, so the screen can be off. */
    private void topUpSystem(int firstOffset) {
        if (tts == null || !ttsReady) return;
        if (sysQueued < index) sysQueued = index;
        int firstIdx = sysQueued;
        int limit = Math.min(texts.size(), index + SYSTEM_AHEAD + 1);
        int maxLen = Math.max(500, Math.min(3500, TextToSpeech.getMaxSpeechInputLength() - 200));
        while (sysQueued < limit) {
            int i = sysQueued++;
            String text = texts.get(i);
            int offset = (i == firstIdx && firstOffset > 0 && firstOffset < text.length()) ? firstOffset : 0;
            if (text.trim().isEmpty()) {
                enqueueSilence(i, 1);
                continue;
            }
            while (offset < text.length()) {
                int end = Math.min(text.length(), offset + maxLen);
                if (end < text.length()) {
                    int sp = text.lastIndexOf(' ', end);
                    if (sp > offset) end = sp;
                }
                boolean last = end >= text.length();
                Bundle params = new Bundle();
                params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, ducked ? 0.3f : 1f);
                int queued = tts.speak(text.substring(offset, end), TextToSpeech.QUEUE_ADD, params, gen + ":" + i + ":" + offset + ":" + (last ? 1 : 0));
                if (queued == TextToSpeech.ERROR) {
                    // The engine refused the text (it is gone, or crashed): without this, nothing would ever call back.
                    emitError("speech-error");
                    return;
                }
                offset = end;
            }
            int pauseMs = i < pauses.size() && pauses.get(i) >= 0 ? pauses.get(i) : 0;
            if (pauseMs > 0 && i < texts.size() - 1) tts.playSilentUtterance(pauseMs, TextToSpeech.QUEUE_ADD, "p:" + gen + ":" + i);
        }
    }

    private void enqueueSilence(int i, long ms) {
        tts.playSilentUtterance(ms, TextToSpeech.QUEUE_ADD, gen + ":" + i + ":0:1");
    }

    private void stopSystem() {
        main.removeCallbacks(sysWatch);
        if (tts != null && ttsReady) {
            try { tts.stop(); } catch (RuntimeException ignored) { /* engine gone */ }
        }
    }

    /** Parses "gen:index:offset:last"; null for ids that are not ours (silences between sentences). */
    private static int[] parseId(String id) {
        if (id == null) return null;
        String[] p = id.split(":");
        if (p.length != 4) return null;
        try {
            return new int[] {Integer.parseInt(p[0]), Integer.parseInt(p[1]), Integer.parseInt(p[2]), Integer.parseInt(p[3])};
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private void onUtteranceStart(String id) {
        int[] p = parseId(id);
        if (p == null) return;
        main.post(() -> {
            if (p[0] != gen || !"playing".equals(state)) return;
            lastSysEvent = System.currentTimeMillis();
            markVoiceReady(); // the first sound of a new voice (or speed) has started
            if (p[1] != index || p[2] == 0) {
                lastWordStart = p[2];
                emitSentence(p[1], true);
            }
            publishSession();
            topUpSystem(0);
        });
    }

    private void onUtteranceRange(String id, int start, int end) {
        int[] p = parseId(id);
        if (p == null) return;
        main.post(() -> {
            if (p[0] != gen || !"playing".equals(state)) return;
            lastSysEvent = System.currentTimeMillis();
            lastWordStart = p[2] + start;
            emitRaw("word", new JSObject().put("index", p[1]).put("start", p[2] + start).put("end", p[2] + end));
        });
    }

    private void onUtteranceDone(String id) {
        int[] p = parseId(id);
        if (p == null) return;
        main.post(() -> {
            if (p[0] != gen || !"playing".equals(state)) return;
            lastSysEvent = System.currentTimeMillis();
            if (p[3] != 1) return;
            if (p[1] >= texts.size() - 1) {
                finished();
            } else if (sysPauseAfterSentence) {
                sysPauseAfterSentence = false;
                index = p[1] + 1;
                vIndex = index;
                sysOffset = 0;
                stopSystem();
                setState("paused");
                emitSentence(index, false);
                releaseWake();
                unregisterNoisy();
                publishSession();
                leaveForeground(false);
            }
        });
    }

    private void onUtteranceError(String id) {
        int[] p = parseId(id);
        if (p == null) return;
        main.post(() -> {
            if (p[0] == gen && "playing".equals(state)) emitError("speech-error");
        });
    }

    // =========================================================================================
    // Audio focus, noisy, wake lock

    private boolean requestFocus() {
        if (focusRequest == null) {
            focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build())
                .setOnAudioFocusChangeListener(this::onFocusChange, main)
                .build();
        }
        int r = audio.requestAudioFocus(focusRequest);
        return r == AudioManager.AUDIOFOCUS_REQUEST_GRANTED || r == AudioManager.AUDIOFOCUS_REQUEST_DELAYED;
    }

    private void abandonFocus() {
        if (focusRequest != null) audio.abandonAudioFocusRequest(focusRequest);
        ducked = false;
    }

    private void onFocusChange(int change) {
        switch (change) {
            case AudioManager.AUDIOFOCUS_LOSS:
                resumeOnGain = false;
                pauseNow(true);
                break;
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT:
                if ("playing".equals(state)) {
                    resumeOnGain = true;
                    pauseNow(true);
                }
                break;
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK:
                ducked = true;
                if (run != null) run.applyVolume();
                break;
            case AudioManager.AUDIOFOCUS_GAIN:
                ducked = false;
                if (run != null) run.applyVolume();
                if (resumeOnGain && "paused".equals(state)) {
                    resumeOnGain = false;
                    play();
                }
                break;
            default:
                break;
        }
    }

    private final BroadcastReceiver noisy = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) pauseNow(false);
        }
    };

    private void registerNoisy() {
        if (noisyRegistered) return;
        ContextCompat.registerReceiver(this, noisy, new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED);
        noisyRegistered = true;
    }

    private void unregisterNoisy() {
        if (!noisyRegistered) return;
        try { unregisterReceiver(noisy); } catch (IllegalArgumentException ignored) { /* not registered */ }
        noisyRegistered = false;
    }

    private void acquireWake() {
        if (wake == null) {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "lector:reader");
            wake.setReferenceCounted(false);
        }
        if (!wake.isHeld()) wake.acquire(6 * 60 * 60 * 1000L); // a safety limit; released on pause
    }

    private void releaseWake() {
        if (wake != null && wake.isHeld()) wake.release();
    }

    // =========================================================================================
    // Media session and notification

    private void createChannel() {
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Reading", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("Controls for what Lector is reading aloud");
        ch.setShowBadge(false);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE)).createNotificationChannel(ch);
    }

    private Bitmap decodeArtwork(String path) {
        if (path == null || path.isEmpty()) return null;
        try {
            // The web layer keeps covers as small JPEG data URLs, so it can hand one over directly.
            if (path.startsWith("data:")) {
                int comma = path.indexOf(',');
                if (comma < 0 || path.length() > 600_000) return null; // covers are small (the web layer keeps them under 150 KB)
                byte[] raw = Base64.decode(path.substring(comma + 1), Base64.DEFAULT);
                return BitmapFactory.decodeByteArray(raw, 0, raw.length);
            }
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(path, bounds);
            int sample = 1;
            while (bounds.outWidth / sample > 1024 || bounds.outHeight / sample > 1024) sample *= 2;
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inSampleSize = sample;
            return BitmapFactory.decodeFile(path, o);
        } catch (RuntimeException e) {
            return null;
        }
    }

    private void publishSession() {
        MediaMetadataCompat.Builder md = new MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, subtitle)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, subtitle);
        if (artwork != null) {
            md.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, artwork);
            md.putBitmap(MediaMetadataCompat.METADATA_KEY_ART, artwork);
        }
        session.setMetadata(md.build());
        boolean playing = "playing".equals(state);
        long actions = PlaybackStateCompat.ACTION_PLAY | PlaybackStateCompat.ACTION_PAUSE | PlaybackStateCompat.ACTION_PLAY_PAUSE
            | PlaybackStateCompat.ACTION_SKIP_TO_NEXT | PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS | PlaybackStateCompat.ACTION_STOP
            | PlaybackStateCompat.ACTION_REWIND | PlaybackStateCompat.ACTION_FAST_FORWARD;
        int st = playing ? PlaybackStateCompat.STATE_PLAYING : ("idle".equals(state) ? PlaybackStateCompat.STATE_STOPPED : PlaybackStateCompat.STATE_PAUSED);
        session.setPlaybackState(new PlaybackStateCompat.Builder()
            .setActions(actions)
            .setState(st, PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN, playing ? 1f : 0f)
            .build());
        if (foreground || playing) {
            ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE)).notify(NOTIF_ID, buildNotification());
        }
    }

    private PendingIntent action(String name, int code) {
        Intent i = new Intent(this, ReaderService.class).setAction(name);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private Notification buildNotification() {
        boolean playing = "playing".equals(state);
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent content = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_tile_read)
            .setContentTitle(title)
            .setContentText(subtitle.isEmpty() ? "Lector" : subtitle)
            .setContentIntent(content)
            .setDeleteIntent(action(ACTION_STOP, 5))
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setOngoing(playing)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .addAction(android.R.drawable.ic_media_previous, "Previous sentence", action(ACTION_PREV, 1))
            .addAction(android.R.drawable.ic_media_rew, "Skip back", action(ACTION_REWIND, 6))
            .addAction(playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                playing ? "Pause" : "Play", action(ACTION_TOGGLE, 2))
            .addAction(android.R.drawable.ic_media_ff, "Skip forward", action(ACTION_FORWARD, 7))
            .addAction(android.R.drawable.ic_media_next, "Next sentence", action(ACTION_NEXT, 3))
            .setStyle(new androidx.media.app.NotificationCompat.MediaStyle()
                .setMediaSession(session.getSessionToken())
                .setShowActionsInCompactView(1, 2, 3));
        if (artwork != null) b.setLargeIcon(artwork);
        return b.build();
    }

    boolean isForeground() {
        return foreground;
    }

    private void enterForeground() {
        Notification n = buildNotification();
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                ServiceCompat.startForeground(this, NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIF_ID, n);
            }
            foreground = true;
        } catch (IllegalStateException e) {
            // Android 12 and later refuse this from the background. Reading carries on while the app is bound.
            foreground = false;
        }
    }

    private void leaveForeground(boolean removeNotification) {
        if (!foreground) return;
        ServiceCompat.stopForeground(this, removeNotification ? ServiceCompat.STOP_FOREGROUND_REMOVE : ServiceCompat.STOP_FOREGROUND_DETACH);
        foreground = false;
        if (!removeNotification) {
            ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE)).notify(NOTIF_ID, buildNotification());
        }
    }
}
