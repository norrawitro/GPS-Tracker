package com.norrawitro.gpstracker;

import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * How the app tells the person about a reminder (owner order 2026-12-10): by voice, and no box or notification on the
 * screen unless they turn that on. Two switches in Settings:
 * <ul>
 *   <li>{@code alertVoice} (on by default): a short bell, then the phone's text-to-speech reads the reminder in Thai.</li>
 *   <li>{@code alertPopup} (off by default): the box in the middle of the screen, the notification, and the
 *       "คุณอยู่ที่ไหน?" question. Off, a place the app cannot name is kept as "ยังไม่ทราบชื่อ" and named later.</li>
 * </ul>
 */
final class Voice {
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static TextToSpeech tts;
    private static boolean ready;
    private static final List<String> waiting = new ArrayList<>();
    private static int seq;

    private Voice() {}

    static boolean voiceOn(Context c) { return TrackingService.prefs(c).getBoolean("alertVoice", true); }
    static boolean popupOn(Context c) { return TrackingService.prefs(c).getBoolean("alertPopup", false); }

    static void set(Context c, boolean voice, boolean popup) {
        SharedPreferences.Editor e = TrackingService.prefs(c).edit();
        e.putBoolean("alertVoice", voice).putBoolean("alertPopup", popup).apply();
    }

    /** Reads {@code text} aloud. The engine starts on first use; text said before it is ready waits for it. */
    static void say(Context ctx, String text) {
        if (text == null || text.trim().isEmpty()) return;
        Context app = ctx.getApplicationContext();
        MAIN.post(() -> {
            if (tts == null) {
                ready = false;
                tts = new TextToSpeech(app, status -> MAIN.post(() -> onInit(status)));
            }
            if (ready) speak(text); else waiting.add(text);
        });
    }

    private static void onInit(int status) {
        if (status != TextToSpeech.SUCCESS || tts == null) {
            waiting.clear();
            tts = null; // try again next time
            return;
        }
        Locale th = new Locale("th", "TH");
        int lang = tts.setLanguage(th);
        if (lang == TextToSpeech.LANG_MISSING_DATA || lang == TextToSpeech.LANG_NOT_SUPPORTED) tts.setLanguage(Locale.getDefault());
        // Like a navigation voice: heard over music, and the music ducks while it speaks.
        tts.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
        ready = true;
        for (String t : waiting) speak(t);
        waiting.clear();
    }

    private static void speak(String text) {
        try { tts.speak(text, TextToSpeech.QUEUE_ADD, null, "alert" + (++seq)); } catch (Exception ignored) {}
    }
}
