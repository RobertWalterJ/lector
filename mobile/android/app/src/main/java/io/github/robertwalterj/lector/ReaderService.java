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
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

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
    private static final int SYSTEM_AHEAD = 3;
    private static final int DEFAULT_PAUSE_MS = 150;
    private static final long TICK_MS = 40;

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
    private final ExecutorService synthExec = Executors.newSingleThreadExecutor();
    private NeuralRun run;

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
    private boolean sysRetunePending; // a new speed or voice is waiting for the sentence being heard to end
    private int sysRetuneIdx;         // the sentence that was being heard (or the first one heard since) when it was asked for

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
        synthExec.shutdownNow();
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
            publishSession();
            if (!texts.isEmpty()) emitSentence(index, false);
        });
    }

    void play() {
        main.post(() -> {
            if (texts.isEmpty()) return;
            if ("playing".equals(state)) return;
            main.removeCallbacks(endHold);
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
        main.post(() -> pauseNow(false));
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
     * A new speed, heard at the next sentence at the latest while reading. The sentence being heard is not
     * restarted. Neural: the sentences made ahead with the old speed are dropped and made again. System voice:
     * the engine has already queued a few sentences at the old speed and cannot drop single ones, so the queue
     * is flushed when the current sentence ends and the next one is spoken at the new speed.
     */
    void setRate(float speed) {
        main.post(() -> {
            float next = clampRate(speed);
            if (next == rate) return;
            rate = next;
            vRate = rate;
            if (handOverInFlight()) return; // the restart that is already coming reads the new speed
            if ("playing".equals(state)) {
                if (Synth.isNeural(voiceId) && run != null && !run.dead) {
                    run.retune(voiceId, rate);
                    return;
                }
                if (!Synth.isNeural(voiceId) && ttsReady) {
                    tts.setSpeechRate(rate); // sentences queued from now on use it
                    flushSystemAtSentenceEnd();
                    return;
                }
            }
            restartIfPlaying();
        });
    }

    /**
     * A new voice, heard at the next sentence at the latest while reading, without losing the place. The
     * sentence being heard plays to its end. Neural to neural is seamless; a switch between a neural and a
     * phone voice (or between neural voices of different sample rates) waits for the buffered audio to
     * finish, then carries on from the next sentence.
     */
    void setVoice(String voice) {
        main.post(() -> {
            String next = voice == null || voice.isEmpty() ? "system:default" : voice;
            if (next.equals(voiceId)) return;
            boolean wasPlaying = "playing".equals(state);
            boolean wasNeural = Synth.isNeural(voiceId);
            boolean inFlight = handOverInFlight();
            voiceId = next;
            vVoice = next;
            appliedVoice = "";
            if (inFlight) return; // the restart that is already coming reads the new voice
            if (wasPlaying && !texts.isEmpty()) {
                if (wasNeural && run != null && !run.dead) {
                    if (run.writerDone) return; // the last sentence is playing; nothing more to change
                    if (Synth.isNeural(next) && Synth.isInstalled(this, next)) run.retune(next, rate);
                    else run.requestHandOver();
                    return;
                }
                if (!wasNeural && ttsReady) {
                    flushSystemAtSentenceEnd();
                    return;
                }
            }
            killRun();
            stopSystem();
            sysOffset = 0;
            if (wasPlaying) startBackend(index, 0);
        });
    }

    /** True while a neural run is waiting for its buffer to drain before it hands over to a new back end. */
    private boolean handOverInFlight() {
        NeuralRun r = run;
        return r != null && !r.dead && r.handOverRequested;
    }

    /** System voice: at the end of the sentence being heard, drop what the engine queued and start again with the current voice and speed. */
    private void flushSystemAtSentenceEnd() {
        sysRetunePending = true;
        sysRetuneIdx = index;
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
        killRun();
        stopSystem();
        fading = false;
        resumeOnGain = false;
        releaseWake();
        unregisterNoisy();
    }

    private void startBackend(int from, int offset) {
        gen++;
        sysRetunePending = false;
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
        killRun();
        stopSystem();
        setState("error");
        emitRaw("error", new JSObject().put("code", code).put("index", index));
        releaseWake();
        unregisterNoisy();
        publishSession();
    }

    private void emitRaw(String name, JSObject data) {
        Events e = events;
        if (e != null) e.emit(name, data);
    }

    private void finished() {
        killRun();
        stopSystem();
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
        final int[][] words; // {start, end, startMs, endMs}
        int nextWord;
        Mark(long startFrame, long endFrame, int index, int[][] words) {
            this.startFrame = startFrame;
            this.endFrame = endFrame;
            this.index = index;
            this.words = words;
        }
    }

    private final class NeuralRun {
        final int myGen;
        /** Voice and speed for sentences not yet synthesised. Written on the main thread by retune(), read by the writer. */
        volatile String voice;
        volatile float speed;
        /** Bumped (by the main thread only) each time voice, speed or handOver change; the writer compares it with the last one it saw. */
        volatile int settingsVer;
        /** Set when the voice moves to another back end: the writer lets what is queued play out, then asks the service to restart. */
        volatile boolean handOverRequested;
        final int from;
        final List<String> myTexts;
        final List<Integer> myPauses;
        final ConcurrentLinkedQueue<Mark> marks = new ConcurrentLinkedQueue<>();
        volatile boolean dead;
        volatile boolean writerDone;
        volatile long framesWritten;
        volatile int sampleRate = 24000;
        volatile AudioTrack track;
        volatile String failure;
        Thread writer;
        Mark current;

        NeuralRun(int myGen, String voice, float speed, int from) {
            this.myGen = myGen;
            this.voice = voice;
            this.speed = speed;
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
         * Main thread. New voice or speed for everything not yet written to the track. The sentence being heard
         * plays to its end; the writer drops the sentences it had synthesised ahead and makes them again.
         */
        void retune(String newVoice, float newSpeed) {
            voice = newVoice;
            speed = newSpeed;
            settingsVer++; // single writer (the main thread), so the plain increment is safe
        }

        /** Main thread. Let what is already queued finish, then the service restarts the next sentence on the current back end. */
        void requestHandOver() {
            handOverRequested = true;
            settingsVer++;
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
                try { t.play(); } catch (IllegalStateException ignored) { /* released */ }
            }
        }

        void kill() {
            dead = true;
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

        void applyVolume() {
            AudioTrack t = track;
            if (t == null) return;
            float v = ducked ? 0.3f : 1f;
            if (fading) {
                float f = 1f - Math.min(1f, (System.currentTimeMillis() - fadeStart) / (float) fadeMs);
                v *= f * f; // a squared curve sounds more even to the ear than a straight line
            }
            try { t.setVolume(v); } catch (IllegalStateException ignored) { /* released */ }
        }

        private void writeLoop() {
            Synth synth = Synth.get(ReaderService.this);
            Map<Integer, Future<Synth.Pcm>> ahead = new HashMap<>();
            AudioTrack t = null;
            int seen = settingsVer;
            try {
                int n = myTexts.size();
                for (int i = from; i < n && !dead; i++) {
                    int ver = settingsVer;
                    if (ver != seen) {
                        // The voice or speed changed. Sentences made ahead with the old settings have not
                        // started playing, so drop them; the sentence being heard is not touched.
                        seen = ver;
                        for (Future<Synth.Pcm> f : ahead.values()) f.cancel(false);
                        ahead.clear();
                        if (handOverRequested) {
                            handOver(i);
                            return;
                        }
                    }
                    final String v = voice;
                    final float s = speed;
                    for (int k = 0; k <= NEURAL_AHEAD && i + k < n; k++) {
                        final int at = i + k;
                        if (!ahead.containsKey(at)) {
                            final String text = myTexts.get(at);
                            ahead.put(at, synthExec.submit(() -> synth.synthesize(text, v, s)));
                        }
                    }
                    Synth.Pcm pcm = ahead.remove(i).get();
                    if (dead) break;
                    if (seen != settingsVer) {
                        // Changed while this sentence was being made, and it has not started: make it again.
                        i--;
                        continue;
                    }
                    if (t != null && pcm.sampleRate != sampleRate) {
                        // The new voice runs at another sample rate, which this track cannot play.
                        handOver(i);
                        return;
                    }
                    if (t == null) {
                        sampleRate = pcm.sampleRate;
                        t = buildTrack(pcm.sampleRate);
                        track = t;
                        if (dead) break;
                        t.play();
                        main.post(this::applyVolume);
                    }
                    long start = framesWritten;
                    int pauseMs = i < myPauses.size() && myPauses.get(i) >= 0 ? myPauses.get(i) : DEFAULT_PAUSE_MS;
                    int speechFrames = pcm.samples.length;
                    int silenceFrames = (int) ((long) pauseMs * pcm.sampleRate / 1000);
                    marks.add(new Mark(start, start + speechFrames + silenceFrames, i,
                        Synth.estimateWords(myTexts.get(i), (int) pcm.durationMs())));
                    writeAll(t, pcm.samples, speechFrames);
                    if (silenceFrames > 0) writeAll(t, new short[silenceFrames], silenceFrames);
                }
                if (!dead) writerDone = true;
            } catch (InterruptedException e) {
                // killed
            } catch (Exception e) {
                if (!dead) {
                    Throwable c = e.getCause() != null ? e.getCause() : e;
                    failure = c.getMessage() != null && c.getMessage().contains("not-installed") ? "not-installed" : "synthesis-failed";
                    writerDone = true;
                    final int g = myGen;
                    main.post(() -> {
                        if (g == gen && failure != null) emitError(failure);
                    });
                }
            } finally {
                for (Future<Synth.Pcm> f : ahead.values()) f.cancel(false);
                if (dead && t != null) {
                    try { t.release(); } catch (RuntimeException ignored) { /* already gone */ }
                }
            }
        }

        /**
         * Writer thread. Waits until everything already written has been heard, then asks the main thread to
         * start a new run at sentence `at` (the back end or sample rate changed). The sentence in the buffer
         * is never cut off; the only cost is a short pause while the next one is made.
         */
        private void handOver(final int at) throws InterruptedException {
            AudioTrack t = track;
            while (!dead && t != null) {
                long head;
                try {
                    head = t.getPlaybackHeadPosition() & 0xFFFFFFFFL;
                } catch (IllegalStateException e) {
                    break;
                }
                if (head >= framesWritten) break;
                Thread.sleep(20);
            }
            if (dead) return;
            final int g = myGen;
            final NeuralRun self = this;
            main.post(() -> {
                if (g != gen || run != self || self.dead) return;
                killRun();
                if (t != null) {
                    try { t.release(); } catch (RuntimeException ignored) { /* already gone */ }
                }
                if ("playing".equals(state)) startBackend(at, 0);
                else index = Math.max(0, Math.min(at, Math.max(0, texts.size() - 1)));
            });
        }

        private void writeAll(AudioTrack t, short[] data, int len) {
            int off = 0;
            while (off < len && !dead) {
                int chunk = Math.min(len - off, 4096);
                int wrote = t.write(data, off, chunk);
                if (wrote < 0) throw new IllegalStateException("audio-write-" + wrote);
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
                emitSentence(next.index, true);
                publishSession();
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

    private AudioTrack buildTrack(int sampleRate) {
        int minBytes = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
        int bytes = Math.max(minBytes * 4, sampleRate / 2 * 2); // about half a second of cushion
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
        if (run != null) {
            run.kill();
            run = null;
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
            topUpSystem(offset);
        });
    }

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
                tts.speak(text.substring(offset, end), TextToSpeech.QUEUE_ADD, params, gen + ":" + i + ":" + offset + ":" + (last ? 1 : 0));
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
            if (sysRetunePending && p[1] > sysRetuneIdx) sysRetuneIdx = p[1]; // a sentence began before the flush: let it finish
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
            lastWordStart = p[2] + start;
            emitRaw("word", new JSObject().put("index", p[1]).put("start", p[2] + start).put("end", p[2] + end));
        });
    }

    private void onUtteranceDone(String id) {
        int[] p = parseId(id);
        if (p == null) return;
        main.post(() -> {
            if (p[0] != gen || !"playing".equals(state) || p[3] != 1) return;
            if (p[1] >= texts.size() - 1) {
                finished();
            } else if (sysRetunePending && !sysPauseAfterSentence && p[1] >= sysRetuneIdx) {
                // The sentence that was playing when the speed or voice changed has ended: the engine's queue
                // still holds sentences at the old settings. Drop them and carry on from the next one.
                sysRetunePending = false;
                stopSystem();
                startBackend(p[1] + 1, 0);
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
                if (comma < 0) return null;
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
