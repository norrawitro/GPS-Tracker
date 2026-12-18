package com.norrawitro.gpstracker;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import org.json.JSONObject;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Background GPS recording. While recording, an exact alarm wakes the service every interval to take one fix.
 * Every fix is written to the day's CSV and matched against saved places. After N fixes at one unnamed spot,
 * the app names it from the coordinates by itself (PlaceNamer); only when that finds nothing (offline, no result)
 * is the person asked "คุณอยู่ที่ไหน?".
 */
public class TrackingService extends Service {
    static final String ACTION_START = "start";
    static final String ACTION_CAPTURE = "capture";
    static final String ACTION_SPEED = "speed";
    static final String KEY_REPLY = "place_name";

    private static final String CH_RUN = "tracking_v1";
    static final String CH_ASK = "where_v2";
    static final int NOTIF_RUN = 5100;
    static final int NOTIF_ASK = 5101;
    private static final long FIX_TIMEOUT_MS = 45_000;

    /** Running instance, so alarms and the page can reach it without starting a new service. */
    static volatile TrackingService instance;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    /** The stop (its {@code at}) whose name is being looked up in this process; 0 when none. */
    private static volatile long lookingFor = 0;
    private PowerManager.WakeLock wake;
    private SpeedAlert speed;
    private boolean fixing;

    public interface FixCallback { void onFix(Location loc, String error); }

    // ---------- state shared with the page ----------

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("tracker", Context.MODE_PRIVATE);
    }

    static int intervalMin(Context c) { return prefs(c).getInt("intervalMin", 10); }
    static int checkEvery(Context c) { return Math.max(1, prefs(c).getInt("checkEvery", 6)); }
    static int radiusM(Context c) { return Math.max(5, prefs(c).getInt("radiusM", 100)); }
    static boolean recording(Context c) { return prefs(c).getBoolean("recording", false); }

    static boolean hasLocationPermission(Context c) {
        return c.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || c.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    /**
     * Rule 20: a force close kills the service and its alarms but leaves "recording" saved.
     * When the app opens again and no service is running, the recording has stopped.
     */
    static void reconcile(Context c) {
        if (recording(c) && instance == null) {
            prefs(c).edit().putBoolean("recording", false).putInt("count", 0).remove("pending").apply();
        }
    }

    static JSONObject state(Context c) {
        SharedPreferences p = prefs(c);
        JSONObject o = new JSONObject();
        try {
            o.put("recording", p.getBoolean("recording", false));
            o.put("count", p.getInt("count", 0));
            o.put("checkEvery", checkEvery(c));
            o.put("intervalMin", intervalMin(c));
            o.put("radiusM", radiusM(c));
            o.put("lastAt", p.getLong("lastAt", 0));
            o.put("lastLat", Double.longBitsToDouble(p.getLong("lastLat", 0)));
            o.put("lastLng", Double.longBitsToDouble(p.getLong("lastLng", 0)));
            o.put("lastPlace", p.getString("lastPlace", ""));
            o.put("nearName", p.getString("nearName", ""));
            o.put("nearM", p.getLong("nearM", -1));
            o.put("battery", p.getInt("battery", -1));
            String today = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(new java.util.Date());
            o.put("stepM", p.getLong("lastStepM", -1));
            o.put("dayM", today.equals(p.getString("distDay", "")) ? Math.round(Double.longBitsToDouble(p.getLong("distDayM", 0))) : 0);
            o.put("nextAt", p.getLong("nextAt", 0));
            o.put("lastError", p.getString("lastError", ""));
            o.put("speedOn", SpeedAlert.on(c));
            o.put("speedLimit", SpeedAlert.limit(c));
            o.put("speedNow", instance != null && instance.speed != null && instance.speed.running() ? p.getInt("speedNow", -1) : -1);
            o.put("speedError", p.getString("speedError", ""));
            o.put("pending", p.getString("pending", null) != null ? new JSONObject(p.getString("pending", "{}")) : JSONObject.NULL);
            o.put("places", PlacesDb.get(c).count());
            o.put("permission", hasLocationPermission(c));
            o.put("alertVoice", Voice.voiceOn(c));
            o.put("alertBanner", Voice.bannerOn(c));
            o.put("notifications", c.getSystemService(NotificationManager.class).areNotificationsEnabled());
        } catch (Exception ignored) {}
        return o;
    }

    // ---------- start / stop ----------

    static void start(Context c) {
        prefs(c).edit().putBoolean("recording", true).putLong("recStartedAt", System.currentTimeMillis()).putInt("count", 0).remove("pending").remove("lastError")
                .remove("anchorLat").remove("anchorLng").apply();
        c.startForegroundService(new Intent(c, TrackingService.class).setAction(ACTION_START));
    }

    static void stop(Context c) {
        AssistantLink.onStop(c);
        Context app = c.getApplicationContext();
        new Thread(() -> ShareFiles.onStop(app)).start();
        prefs(c).edit().putBoolean("recording", false).putInt("count", 0).remove("pending").putLong("nextAt", 0).apply();
        cancelAlarm(c);
        c.getSystemService(NotificationManager.class).cancel(NOTIF_ASK);
        TrackingService s = instance;
        if (s != null) {
            if (SpeedAlert.active(c)) s.startAsForeground(); // Speed alert still needs the service; just update its notification
            else s.stopSelf();
        }
        MainActivity.push(c);
    }

    /** Speed alert on or off (the "Speed alert" button). */
    static void setSpeed(Context c, boolean on) {
        prefs(c).edit().putBoolean("speedOn", on).remove("speedError").apply();
        applySpeed(c);
    }

    /** Speed limit in km/h from Settings; 0 means not set. */
    static void setSpeedLimit(Context c, int kmh) {
        prefs(c).edit().putInt("speedLimit", Math.max(0, Math.min(400, kmh))).apply();
        applySpeed(c);
    }

    /** Starts or stops the per-second GPS reading to match the settings. */
    static void applySpeed(Context c) {
        TrackingService s = instance;
        if (SpeedAlert.active(c)) {
            if (s != null) { s.watchSpeed(); s.startAsForeground(); }
            else if (hasLocationPermission(c)) c.startForegroundService(new Intent(c, TrackingService.class).setAction(ACTION_SPEED));
        } else if (s != null) {
            s.watchSpeed();
            if (recording(c)) s.startAsForeground(); else s.stopSelf();
        }
        MainActivity.push(c);
    }

    private void watchSpeed() {
        if (speed == null) speed = new SpeedAlert(this);
        if (SpeedAlert.active(this)) speed.start(); else speed.stop();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        ensureChannels(this);
        startAsForeground();
    }

    @Override
    public void onDestroy() {
        instance = null;
        if (speed != null) speed.stop();
        cancelAlarm(this);
        releaseWake();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startAsForeground();
        boolean rec = recording(this);
        if (!rec && !SpeedAlert.active(this)) { stopSelf(); return START_NOT_STICKY; }
        watchSpeed();
        if (rec && !ACTION_SPEED.equals(intent == null ? null : intent.getAction())) {
            capture(); // start, or an alarm arriving while the service had been stopped by the system
        }
        // Sticky: if Android stops the service to free memory, it starts it again while recording or Speed alert is on.
        return START_STICKY;
    }

    /** The alert switches changed: with the top notifications off, take away the ones still showing. */
    static void alertsChanged(Context c) {
        if (!Voice.bannerOn(c)) {
            c.getSystemService(NotificationManager.class).cancel(NOTIF_ASK);
            ReminderAlert.clear(c);
        }
    }

    private void startAsForeground() {
        boolean rec = recording(this);
        String speedText = SpeedAlert.active(this) ? "Speed alert เกิน " + SpeedAlert.limit(this) + " กม./ชม." : "";
        Notification n = new Notification.Builder(this, CH_RUN)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(rec ? "กำลังบันทึกการเดินทาง" : "Speed alert เปิดอยู่")
                .setContentText(rec
                        ? "จับพิกัดทุก " + intervalLabel(intervalMin(this)) + " · ครั้งที่ " + prefs(this).getInt("count", 0) + "/" + checkEvery(this)
                            + (speedText.isEmpty() ? "" : " · " + speedText)
                        : "เตือนด้วยเสียงเมื่อเร็วเกิน " + SpeedAlert.limit(this) + " กม./ชม.")
                .setOngoing(true)
                .setContentIntent(openApp(this))
                .build();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_RUN, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(NOTIF_RUN, n);
        }
    }

    static String intervalLabel(int min) {
        if (min < 60) return min + " นาที";
        return (min / 60) + " ชั่วโมง";
    }

    // ---------- alarms: one exact alarm per interval ----------

    private static PendingIntent alarmPi(Context c) {
        Intent i = new Intent(c, CaptureReceiver.class).setAction("com.norrawitro.gpstracker.CAPTURE");
        return PendingIntent.getBroadcast(c, 1, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static void cancelAlarm(Context c) {
        c.getSystemService(AlarmManager.class).cancel(alarmPi(c));
    }

    private void scheduleNext() {
        if (!recording(this)) return;
        long at = System.currentTimeMillis() + intervalMin(this) * 60_000L; // settings apply from the next round
        AlarmManager am = getSystemService(AlarmManager.class);
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarmPi(this));
            } else {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarmPi(this));
            }
        } catch (SecurityException e) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarmPi(this));
        }
        prefs(this).edit().putLong("nextAt", at).apply();
    }

    // ---------- taking a fix ----------

    private void holdWake() {
        if (wake == null) {
            wake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "gpstracker:fix");
            wake.setReferenceCounted(false);
        }
        wake.acquire(FIX_TIMEOUT_MS + 15_000);
    }

    private void releaseWake() {
        if (wake != null && wake.isHeld()) wake.release();
    }

    /** One fresh GPS fix, falling back to the newest last-known position if the sky is not visible in time. */
    void requestFix(FixCallback cb) {
        if (!hasLocationPermission(this)) { cb.onFix(null, "ไม่มีสิทธิ์เข้าถึงตำแหน่ง"); return; }
        LocationManager lm = getSystemService(LocationManager.class);
        final boolean[] done = {false};
        Runnable timeout = () -> {
            if (done[0]) return;
            done[0] = true;
            Location last = bestLastKnown(lm);
            cb.onFix(last, last == null ? "จับสัญญาณ GPS ไม่ได้" : null);
        };
        main.postDelayed(timeout, FIX_TIMEOUT_MS);
        String provider = lm.isProviderEnabled(LocationManager.GPS_PROVIDER) ? LocationManager.GPS_PROVIDER
                : lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) ? LocationManager.NETWORK_PROVIDER : null;
        if (provider == null) {
            main.removeCallbacks(timeout);
            cb.onFix(null, "ปิดบริการตำแหน่ง (GPS) ของเครื่องอยู่");
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                lm.getCurrentLocation(provider, new CancellationSignal(), getMainExecutor(), loc -> {
                    if (done[0]) return;
                    done[0] = true;
                    main.removeCallbacks(timeout);
                    Location use = loc != null ? loc : bestLastKnown(lm);
                    cb.onFix(use, use == null ? "จับสัญญาณ GPS ไม่ได้" : null);
                });
            } else {
                lm.requestSingleUpdate(provider, loc -> {
                    if (done[0]) return;
                    done[0] = true;
                    main.removeCallbacks(timeout);
                    cb.onFix(loc, null);
                }, Looper.getMainLooper());
            }
        } catch (SecurityException e) {
            main.removeCallbacks(timeout);
            cb.onFix(null, "ไม่มีสิทธิ์เข้าถึงตำแหน่ง");
        }
    }

    private Location bestLastKnown(LocationManager lm) {
        Location best = null;
        try {
            for (String p : lm.getProviders(true)) {
                Location l = lm.getLastKnownLocation(p);
                if (l != null && (best == null || l.getTime() > best.getTime())) best = l;
            }
        } catch (SecurityException ignored) {}
        return best;
    }

    void capture() {
        if (fixing) return;
        fixing = true;
        holdWake();
        requestFix((loc, err) -> {
            fixing = false;
            if (loc == null) {
                prefs(this).edit().putString("lastError", err).apply();
                scheduleNext();
                refresh();
                releaseWake();
                return;
            }
            long now = System.currentTimeMillis();
            onFix(now, loc.getLatitude(), loc.getLongitude());
            scheduleNext();
            refresh();
            releaseWake();
        });
    }

    /**
     * Every fix is matched against the saved places: inside one's radius, the row gets that name.
     * Outside all of them, the app counts how many fixes in a row stayed within the radius of where this
     * stop began; once that reaches the set number, it asks "คุณอยู่ที่ไหน?". Moving on starts the count again,
     * so nothing is asked while travelling.
     */
    private void onFix(long at, double lat, double lng) {
        io.execute(() -> Reminders.onFix(this, lat, lng)); // place reminders (issue #8)
        StatusLink.onFix(this); // looks for an owner command at most every few minutes
        PlaceNamer.retryMissing(this, false); // fills names/addresses saved while offline, at most every 15 min
        SharedPreferences p = prefs(this);
        p.edit().putLong("lastAt", at)
                .putLong("lastLat", Double.doubleToRawLongBits(lat)).putLong("lastLng", Double.doubleToRawLongBits(lng))
                .remove("lastError").apply();

        PlacesDb.Place near = PlacesDb.get(this).nearestWithin(lat, lng);
        AssistantLink.onFix(this, at, lat, lng, near); // arrive / leave events for N-assistant reminders
        final String placeNow = near != null ? near.name : "";
        io.execute(() -> ShareFiles.onFix(this, at, lat, lng, placeNow)); // plain files other apps can read
        if (near != null) {
            write(at, lat, lng, near.name);
            p.edit().putInt("count", 0).remove("anchorLat").remove("anchorLng").putString("lastPlace", near.name).apply();
            return;
        }
        String pendRaw = p.getString("pending", null);
        if (pendRaw != null) { // already asking about this stop
            write(at, lat, lng, "");
            resumeLostLookup(pendRaw);
            return;
        }
        // Still at the same unnamed spot, or somewhere new?
        int count;
        boolean hasAnchor = p.contains("anchorLat");
        double aLat = Double.longBitsToDouble(p.getLong("anchorLat", 0)), aLng = Double.longBitsToDouble(p.getLong("anchorLng", 0));
        if (hasAnchor && PlacesDb.distanceM(aLat, aLng, lat, lng) <= radiusM(this)) {
            count = p.getInt("count", 0) + 1;
        } else {
            count = 1;
            p.edit().putLong("anchorLat", Double.doubleToRawLongBits(lat)).putLong("anchorLng", Double.doubleToRawLongBits(lng)).apply();
        }
        p.edit().putInt("count", count).apply();
        if (count < checkEvery(this)) {
            write(at, lat, lng, "");
            return;
        }
        try {
            JSONObject pend = new JSONObject();
            pend.put("at", at);
            pend.put("lat", lat);
            pend.put("lng", lng);
            pend.put("looking", true); // name being looked up from the coordinates; the page does not ask yet
            p.edit().putString("pending", pend.toString()).apply();
        } catch (Exception ignored) {}
        refresh();
        startLookup(at, lat, lng);
    }

    private void startLookup(long at, double lat, double lng) {
        lookingFor = at;
        PlaceNamer.lookupAsync(this, lat, lng, r -> onLookup(at, lat, lng, r));
    }

    /**
     * A stop still marked "looking" with no lookup running in this process: Android stopped the app
     * between fixes. Without this, the stop would never be named or asked about, and no new spot would
     * be counted while recording. Look it up again (it falls back to asking when nothing is found).
     */
    private void resumeLostLookup(String pendRaw) {
        try {
            JSONObject pend = new JSONObject(pendRaw);
            if (!pend.optBoolean("looking", false)) return;
            long pAt = pend.getLong("at");
            if (lookingFor == pAt) return; // still running
            startLookup(pAt, pend.getDouble("lat"), pend.getDouble("lng"));
        } catch (Exception ignored) {}
    }

    /** The lookup for the stop that began asking at {@code at} finished (main thread). */
    private void onLookup(long at, double lat, double lng, PlaceNamer.Result r) {
        if (lookingFor == at) lookingFor = 0;
        SharedPreferences p = prefs(this);
        String raw = p.getString("pending", null);
        try {
            if (raw == null || new JSONObject(raw).getLong("at") != at) return; // answered, stopped or replaced meanwhile
        } catch (Exception e) { return; }
        if (r != null) {
            PlacesDb.get(this).add(r.name, lat, lng, radiusM(this), TrackLog.stamp(at), r.address,
                    PlaceNamer.SOURCE_AUTO, TrackLog.stamp(System.currentTimeMillis()));
            p.edit().putString("lastPlace", r.name).remove("pending").putInt("count", 0).remove("anchorLat").remove("anchorLng").apply();
            write(at, lat, lng, r.name);
            MainActivity.notice(this, "ตั้งชื่อสถานที่จากพิกัดให้แล้ว: " + r.name);
            MainActivity.pushPlaces(this);
            refresh();
            return;
        }
        // Nothing found (offline or no result): ask the person, as before.
        try {
            JSONObject pend = new JSONObject(raw);
            pend.remove("looking");
            p.edit().putString("pending", pend.toString()).apply();
        } catch (Exception ignored) {}
        if (MainActivity.askWhere(this)) return; // the app is on screen: asked on its own page
        if (!Voice.bannerOn(this)) {
            // Top notifications turned off in Settings: keep the spot as "ยังไม่ทราบชื่อ", the same as closing the
            // question; it is named from its coordinates once online.
            answer("");
            return;
        }
        // Rule 12 while the app is in the background (owner order 2026-12-18): no window in the middle of the screen.
        // A heads-up notification slides down from the top with a box to type the name in, and the question is spoken.
        showAskNotification(lat, lng, at);
        if (Voice.voiceOn(this)) {
            ReminderAlert.Bell.ring();
            main.postDelayed(() -> Voice.say(this, "คุณอยู่ที่ไหน? หาชื่อสถานที่นี้จากพิกัดไม่ได้ พิมพ์ชื่อในแจ้งเตือนด้านบนได้เลย"), 900);
        }
    }

    /** Rule 13/14: the person named the place, or closed the prompt without a name. */
    void answer(String name) {
        SharedPreferences p = prefs(this);
        String raw = p.getString("pending", null);
        getSystemService(NotificationManager.class).cancel(NOTIF_ASK);
        if (raw == null) return;
        try {
            JSONObject pend = new JSONObject(raw);
            long at = pend.getLong("at");
            double lat = pend.getDouble("lat"), lng = pend.getDouble("lng");
            String clean = name == null ? "" : name.trim();
            if (!clean.isEmpty()) {
                PlacesDb.get(this).add(clean, lat, lng, radiusM(this), TrackLog.stamp(at)); // address filled in later
                p.edit().putString("lastPlace", clean).apply();
            } else {
                // Closed without a name: keep the spot under a placeholder, so it is not asked again,
                // and the name is looked up again once online (PlaceNamer.retryMissing).
                PlacesDb.get(this).add(PlaceNamer.unknownName(lat, lng), lat, lng, radiusM(this), TrackLog.stamp(at),
                        null, PlaceNamer.SOURCE_UNKNOWN, null);
            }
            write(at, lat, lng, clean);
            MainActivity.pushPlaces(this);
        } catch (Exception ignored) {}
        p.edit().remove("pending").putInt("count", 0).remove("anchorLat").remove("anchorLng").apply();
        refresh();
    }

    /** Rule 8: button 2 while recording — name the current position now. */
    void saveManualPlace(String name, FixCallback done) {
        holdWake();
        requestFix((loc, err) -> {
            releaseWake();
            if (loc == null) { done.onFix(null, err); return; }
            long at = System.currentTimeMillis();
            String clean = name.trim();
            PlacesDb.get(this).add(clean, loc.getLatitude(), loc.getLongitude(), radiusM(this), TrackLog.stamp(at));
            prefs(this).edit().putString("lastPlace", clean).apply();
            write(at, loc.getLatitude(), loc.getLongitude(), clean);
            done.onFix(loc, null);
            refresh();
        });
    }

    private void write(long at, double lat, double lng, String place) {
        io.execute(() -> {
            try {
                PlacesDb.Place near = PlacesDb.get(this).nearest(lat, lng);
                int battery = batteryPct(this);
                double[] dist = distance(at, lat, lng);
                TrackLog.append(this, at, lat, lng, place, near == null ? null : near.name, near == null ? 0 : near.distanceM, battery, dist[0], dist[1]);
                prefs(this).edit().putInt("battery", battery).apply();
                SharedPreferences.Editor e = prefs(this).edit();
                if (near == null) e.remove("nearName").remove("nearM");
                else e.putString("nearName", near.name).putLong("nearM", Math.round(near.distanceM));
                e.apply();
            } catch (Exception e) {
                prefs(this).edit().putString("lastError", "เขียนไฟล์ไม่สำเร็จ: " + e.getMessage()).apply();
            }
            MainActivity.push(this);
        });
    }

    /** Moves shorter than this are GPS drift while standing still, not travel. */
    static final double DRIFT_M = 20;

    /**
     * Distance from the previous written row (straight line) and the day's running total, in metres.
     * Returns {-1, total} for the first row ever and for a row older than the previous one (a place answered late),
     * so those never count twice. Runs on the single io thread, so rows are chained in the order they are written.
     */
    private double[] distance(long at, double lat, double lng) {
        SharedPreferences p = prefs(this);
        String day = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(new java.util.Date(at));
        double total = day.equals(p.getString("distDay", "")) ? Double.longBitsToDouble(p.getLong("distDayM", 0)) : 0;
        long prevAt = p.getLong("distAt", 0);
        if (prevAt != 0 && at < prevAt) return new double[]{-1, total};
        double step = -1;
        if (prevAt != 0) {
            double d = PlacesDb.distanceM(Double.longBitsToDouble(p.getLong("distLat", 0)), Double.longBitsToDouble(p.getLong("distLng", 0)), lat, lng);
            step = d < DRIFT_M ? 0 : d;
        }
        if (step > 0) total += step;
        SharedPreferences.Editor e = p.edit().putLong("distAt", at).putString("distDay", day)
                .putLong("distDayM", Double.doubleToRawLongBits(total)).putLong("lastStepM", step < 0 ? -1 : Math.round(step));
        // Drift does not move the chain's point, so slow creeping is not lost and standing still adds nothing.
        if (step != 0) e.putLong("distLat", Double.doubleToRawLongBits(lat)).putLong("distLng", Double.doubleToRawLongBits(lng));
        e.apply();
        return new double[]{step, total};
    }

    /** Battery level 0-100, or -1 when the phone does not report it. */
    static int batteryPct(Context c) {
        try {
            int v = c.getSystemService(android.os.BatteryManager.class)
                    .getIntProperty(android.os.BatteryManager.BATTERY_PROPERTY_CAPACITY);
            return v >= 0 && v <= 100 ? v : -1;
        } catch (Exception e) {
            return -1;
        }
    }

    private void refresh() {
        startAsForeground(); // updates the ongoing notification's counter
        MainActivity.push(this);
    }

    // ---------- "คุณอยู่ที่ไหน?" when the app is not on screen ----------

    private void showAskNotification(double lat, double lng, long at) {
        RemoteInput input = new RemoteInput.Builder(KEY_REPLY).setLabel("ชื่อสถานที่").build();
        PendingIntent replyPi = PendingIntent.getBroadcast(this, 2,
                new Intent(this, CaptureReceiver.class).setAction(CaptureReceiver.ACTION_ANSWER),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
        PendingIntent dismissPi = PendingIntent.getBroadcast(this, 3,
                new Intent(this, CaptureReceiver.class).setAction(CaptureReceiver.ACTION_DISMISS),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Action reply = new Notification.Action.Builder(null, "บันทึก", replyPi)
                .addRemoteInput(input).build();
        Notification n = new Notification.Builder(this, CH_ASK)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("คุณอยู่ที่ไหน?")
                .setContentText("หาชื่อจากพิกัดไม่ได้ (ไม่มีเน็ต?) พิมพ์ชื่อแล้วกดบันทึก หรือปัดทิ้ง แล้วแอปจะหาชื่อให้เองเมื่อมีเน็ต")
                .setStyle(new Notification.BigTextStyle().bigText(String.format(java.util.Locale.US,
                        "หาชื่อจากพิกัดไม่ได้ (ไม่มีเน็ต?) พิมพ์ชื่อแล้วกดบันทึก หรือปัดทิ้ง แล้วแอปจะหาชื่อให้เองเมื่อมีเน็ต\n%.5f, %.5f · %s",
                        lat, lng, TrackLog.stamp(at).substring(11, 16))))
                .setCategory(Notification.CATEGORY_REMINDER)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setContentIntent(openApp(this))
                .setDeleteIntent(dismissPi)
                .addAction(reply)
                .build();
        try {
            getSystemService(NotificationManager.class).notify(NOTIF_ASK, n);
        } catch (SecurityException e) {
            answer(""); // cannot ask: keep the coordinates without a name
        }
    }

    static PendingIntent openApp(Context c) {
        Intent i = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static void ensureChannels(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CH_RUN) == null) {
            NotificationChannel ch = new NotificationChannel(CH_RUN, "กำลังบันทึกการเดินทาง", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("แสดงตลอดเวลาที่แอปกำลังจับพิกัด");
            nm.createNotificationChannel(ch);
        }
        if (nm.getNotificationChannel(CH_ASK) == null) {
            NotificationChannel ch = new NotificationChannel(CH_ASK, "ถามชื่อสถานที่ (แจ้งเตือนด้านบน)", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("ถามว่า \"คุณอยู่ที่ไหน?\" เมื่ออยู่ในที่ที่ยังไม่เคยบันทึก เลื่อนลงจากด้านบนจอ พิมพ์ชื่อในแจ้งเตือนได้");
            ch.setSound(null, null); // the app plays its own bell and voice
            ch.enableVibration(true);
            nm.createNotificationChannel(ch);
        }
        try { if (nm.getNotificationChannel("where_v1") != null) nm.deleteNotificationChannel("where_v1"); } catch (Exception ignored) {}
        ReminderAlert.ensureChannel(c);
    }
}
