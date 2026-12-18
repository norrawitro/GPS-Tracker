package com.norrawitro.gpstracker;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.os.Handler;
import android.os.Looper;

/**
 * Gives a reminder (owner order 2026-12-18): no box in the middle of the screen any more. Instead a heads-up
 * notification that slides down from the top, and the reminder read aloud so the person does not have to read it.
 * Two switches in Settings (Voice): "เตือนด้วยเสียงพูด" (bell + speech) and "แสดงแจ้งเตือนด้านบนจอ" (the notification).
 */
final class ReminderAlert {
    /** New channel id: the old "reminder_v1" may have been lowered by the person; a heads-up needs HIGH. */
    static final String CHANNEL = "alert_v2";
    private static final String OLD_CHANNEL = "reminder_v1";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private ReminderAlert() {}

    static void show(Context ctx, long id, String title, String text) {
        Context app = ctx.getApplicationContext();
        if (Voice.bannerOn(app)) notify(app, id, title, text);
        if (Voice.voiceOn(app)) {
            Bell.ring();
            // After the bell (about 0.75 s), so the two do not talk over each other.
            MAIN.postDelayed(() -> Voice.say(app, spoken(title, text)), 900);
        }
    }

    /** What is read aloud: the reminder's own words, with its title when that adds something. */
    static String spoken(String title, String text) {
        String t = title == null ? "" : title.trim(), x = text == null ? "" : text.trim();
        if (t.isEmpty() || t.equals(x)) return "เตือนความจำ. " + x;
        return t + ". " + x;
    }

    /** Removes reminder notifications that are still showing. */
    static void clear(Context ctx) {
        NotificationManager nm = ctx.getApplicationContext().getSystemService(NotificationManager.class);
        try {
            for (android.service.notification.StatusBarNotification n : nm.getActiveNotifications()) {
                String ch = n.getNotification().getChannelId();
                if (CHANNEL.equals(ch) || OLD_CHANNEL.equals(ch)) nm.cancel(n.getId());
            }
        } catch (Exception ignored) {}
    }

    static void ensureChannel(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "การเตือน (แจ้งเตือนด้านบน)", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("การเตือนตามเวลาและสถานที่ เลื่อนลงจากด้านบนจอ แอปอ่านรายละเอียดออกเสียงเอง");
            ch.setSound(null, null); // the app plays its own bell and voice
            ch.enableVibration(true);
            ch.setVibrationPattern(new long[]{0, 250, 120, 250});
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(ch);
        }
        try { if (nm.getNotificationChannel(OLD_CHANNEL) != null) nm.deleteNotificationChannel(OLD_CHANNEL); } catch (Exception ignored) {}
    }

    private static void notify(Context c, long id, String title, String text) {
        ensureChannel(c);
        Notification n = new Notification.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setCategory(Notification.CATEGORY_REMINDER)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setShowWhen(true)
                .setAutoCancel(true)
                .setContentIntent(TrackingService.openApp(c))
                .build();
        try { c.getSystemService(NotificationManager.class).notify((int) (6000 + (id % 1000)), n); } catch (SecurityException ignored) {}
    }

    /** A short two-strike bicycle bell, synthesised so the app needs no sound file. */
    static final class Bell {
        private static final int RATE = 22050;
        private static short[] pcm;

        private Bell() {}

        private static short[] make() {
            double strike = 0.18, ring = 0.55;
            int n = (int) (RATE * (strike + ring));
            short[] out = new short[n];
            // Partials of a small bell, each decaying at its own rate.
            double[][] partials = {{2093, 1.0, 9}, {4186, 0.45, 14}, {5320, 0.30, 18}, {6300, 0.18, 24}};
            for (int hit = 0; hit < 2; hit++) {
                int start = (int) (hit * strike * RATE);
                for (int i = start; i < n; i++) {
                    double t = (i - start) / (double) RATE;
                    double s = 0;
                    for (double[] p : partials) s += p[1] * Math.exp(-p[2] * t) * Math.sin(2 * Math.PI * p[0] * t);
                    int v = out[i] + (int) (s * 7000);
                    out[i] = (short) Math.max(Short.MIN_VALUE, Math.min(Short.MAX_VALUE, v));
                }
            }
            return out;
        }

        static void ring() {
            new Thread(() -> {
                try {
                    if (pcm == null) pcm = make();
                    AudioTrack track = new AudioTrack.Builder()
                            .setAudioAttributes(new AudioAttributes.Builder()
                                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
                                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                            .setAudioFormat(new AudioFormat.Builder()
                                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                                    .setSampleRate(RATE)
                                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                            .setTransferMode(AudioTrack.MODE_STATIC)
                            .setBufferSizeInBytes(pcm.length * 2)
                            .build();
                    track.write(pcm, 0, pcm.length);
                    track.play();
                    Thread.sleep(pcm.length * 1000L / RATE + 200);
                    track.release();
                } catch (Exception ignored) {}
            }, "bell").start();
        }
    }
}
