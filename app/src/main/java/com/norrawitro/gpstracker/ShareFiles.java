package com.norrawitro.gpstracker;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.provider.MediaStore;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * Plain files other apps can read, in Documents/GPS-Track/share/ (next to the daily route CSVs):
 *   now.json        where the phone is now: {updated, at, recording, lat, lng, place, places:[names]}
 *   places.csv      saved places: ชื่อสถานที่, ละติจูด, ลองจิจูด, รัศมี(เมตร), ที่อยู่, บันทึกครั้งแรก
 *   reminders.csv   reminders: ข้อความ, ชนิด, เวลา, สถานที่, เปิดอยู่
 *   README.txt      what each file holds
 * On Android 11+ another app reads them after the person grants it the GPS-Track folder once.
 * A file is rewritten only when its content changed. If a file of the same name was left by an earlier
 * install, Android names ours "now (1).json": readers should take the newest file whose name starts with "now".
 */
final class ShareFiles {
    static final String FOLDER = TrackLog.ROOT + "share/";
    private static final Uri FILES = MediaStore.Files.getContentUri("external");

    private ShareFiles() {}

    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences("share_files", Context.MODE_PRIVATE); }

    /** Every recorded fix. `place` is the saved place the phone is in now, "" when none. */
    static void onFix(Context c, long at, double lat, double lng, String place) {
        writeNow(c, at, true, lat, lng, place);
        writeLists(c);
    }

    /** Recording stopped: keep the last position but say it is old. */
    static void onStop(Context c) {
        SharedPreferences p = prefs(c);
        writeNow(c, System.currentTimeMillis(), false,
                Double.longBitsToDouble(p.getLong("lat", 0)), Double.longBitsToDouble(p.getLong("lng", 0)), "");
    }

    /** Places or reminders may have changed on screen. */
    static void writeLists(Context c) {
        try {
            put(c, "README.txt", "text/plain", readme());
            put(c, "places.csv", "text/csv", placesCsv(c));
            put(c, "reminders.csv", "text/csv", remindersCsv(c));
        } catch (Exception e) { Log.w("ShareFiles", "lists", e); }
    }

    /**
     * A fix still queued when recording stops (e.g. behind a slow place-name lookup) must not write over the
     * "stopped" file, and an older fix never replaces a newer one.
     */
    private static synchronized void writeNow(Context c, long at, boolean recording, double lat, double lng, String place) {
        if (recording && !TrackingService.recording(c)) return;
        long last = prefs(c).getLong("nowAt", 0);
        if (at < last && last - at < 10 * 60_000L) return; // (a clock set back further than that starts afresh)
        try {
            JSONObject o = new JSONObject();
            o.put("updated", TrackLog.stamp(at));
            o.put("at", at);
            o.put("recording", recording);
            o.put("lat", lat);
            o.put("lng", lng);
            o.put("place", place == null ? "" : place);
            o.put("places", PlacesDb.get(c).placeNames());
            put(c, "now.json", "application/json", o.toString(1));
            prefs(c).edit().putLong("nowAt", at).putLong("lat", Double.doubleToRawLongBits(lat)).putLong("lng", Double.doubleToRawLongBits(lng)).apply();
        } catch (Exception e) { Log.w("ShareFiles", "now", e); }
    }

    private static String placesCsv(Context c) throws Exception {
        StringBuilder b = new StringBuilder("ชื่อสถานที่,ละติจูด,ลองจิจูด,รัศมี(เมตร),ที่อยู่,บันทึกครั้งแรก\r\n");
        JSONArray a = PlacesDb.get(c).placesDetailed();
        for (int i = a.length() - 1; i >= 0; i--) { // oldest first
            JSONObject o = a.getJSONObject(i);
            b.append(csv(o.optString("name"))).append(',')
                    .append(String.format(Locale.US, "%.6f,%.6f,%d", o.optDouble("lat"), o.optDouble("lng"), Math.round(o.optDouble("radiusM"))))
                    .append(',').append(csv(o.optString("address"))).append(',').append(csv(o.optString("firstSaved"))).append("\r\n");
        }
        return b.toString();
    }

    private static String remindersCsv(Context c) throws Exception {
        StringBuilder b = new StringBuilder("ข้อความ,ชนิด,เวลา,สถานที่,เปิดอยู่\r\n");
        JSONArray a = PlacesDb.get(c).reminders();
        for (int i = 0; i < a.length(); i++) {
            JSONObject o = a.getJSONObject(i);
            b.append(csv(o.optString("text"))).append(',').append("time".equals(o.optString("kind")) ? "เวลา" : "สถานที่").append(',')
                    .append(csv(o.optString("time"))).append(',').append(csv(o.optString("place"))).append(',')
                    .append(o.optBoolean("enabled") ? "ใช่" : "ไม่").append("\r\n");
        }
        return b.toString();
    }

    private static String readme() {
        return "ไฟล์จากแอป GPS-Tracker ให้แอปอื่นอ่านได้\r\n"
                + "now.json       ตำแหน่งล่าสุด (updated, at = มิลลิวินาที, recording = กำลังบันทึกอยู่ไหม, lat, lng, place = สถานที่ที่อยู่ตอนนี้, places = ชื่อสถานที่ทั้งหมด)\r\n"
                + "places.csv     สถานที่ที่บันทึกไว้\r\n"
                + "reminders.csv  การเตือน\r\n"
                + "เส้นทางแต่ละวันอยู่ที่ ../ปี/เดือน/วัน/ปี-เดือน-วัน-track.csv\r\n"
                + "ถ้ามีไฟล์ชื่อซ้ำ เช่น now (1).json ให้ใช้ไฟล์ที่แก้ไขล่าสุด\r\n";
    }

    private static String csv(String v) {
        if (v == null) return "";
        if (v.contains(",") || v.contains("\"") || v.contains("\n") || v.contains("\r")) {
            return "\"" + v.replace("\"", "\"\"").replace("\r", " ").replace("\n", " ") + "\"";
        }
        return v;
    }

    /** Writes the file when its text differs from what this app wrote last time. */
    private static synchronized void put(Context c, String name, String mime, String text) throws Exception {
        SharedPreferences p = prefs(c);
        String key = "h_" + name;
        int h = text.hashCode();
        ContentResolver cr = c.getContentResolver();
        Uri uri = find(cr, name);
        if (uri != null && p.getInt(key, 0) == h && p.contains(key)) return;
        if (uri == null) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, FOLDER);
            uri = cr.insert(FILES, v);
            if (uri == null) throw new Exception("create failed");
        }
        try (OutputStream os = cr.openOutputStream(uri, "wt")) {
            if (os == null) throw new Exception("open failed");
            if (name.endsWith(".csv")) os.write(new byte[]{(byte) 0xEF, (byte) 0xBB, (byte) 0xBF}); // Excel reads Thai
            os.write(text.getBytes(StandardCharsets.UTF_8));
        }
        p.edit().putInt(key, h).apply();
    }

    /** This install's file of that name ("now.json" or "now (1).json" when an earlier install left one). */
    private static Uri find(ContentResolver cr, String name) {
        int dot = name.lastIndexOf('.');
        String stem = name.substring(0, dot), ext = name.substring(dot);
        String sel = MediaStore.MediaColumns.RELATIVE_PATH + "=? AND " + MediaStore.MediaColumns.DISPLAY_NAME + " LIKE ?";
        try (Cursor cur = cr.query(FILES, new String[]{MediaStore.MediaColumns._ID}, sel, new String[]{FOLDER, stem + "%" + ext},
                MediaStore.MediaColumns._ID + " ASC")) {
            if (cur != null && cur.moveToFirst()) return ContentUris.withAppendedId(FILES, cur.getLong(0));
        } catch (Exception ignored) {}
        return null;
    }
}
