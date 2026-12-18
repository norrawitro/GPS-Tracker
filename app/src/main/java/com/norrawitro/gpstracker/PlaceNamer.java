package com.norrawitro.gpstracker;

import android.content.Context;
import android.location.Address;
import android.location.Geocoder;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Names a place from its coordinates (reverse geocoding) with the phone's own Android Geocoder:
 * no API key, nothing stored in the repo. Thai names and addresses when the phone's geocoder has them.
 * Every lookup runs on its own thread with a time limit, so no internet means "no result", never a freeze.
 */
final class PlaceNamer {
    private PlaceNamer() {}

    static final String SOURCE_OWNER = "owner";    // the person typed the name
    static final String SOURCE_AUTO = "auto";      // name found from the coordinates
    static final String SOURCE_UNKNOWN = "unknown"; // no name yet; looked up again when online

    private static final long LOOKUP_TIMEOUT_MS = 15_000;
    private static final long RETRY_EVERY_MS = 15 * 60_000L;
    // A new stop's lookup gets its own thread, so it never waits behind a batch of retries (up to 20 x 15 s).
    private static final ExecutorService net = Executors.newSingleThreadExecutor();
    private static final ExecutorService retries = Executors.newSingleThreadExecutor();
    // Runs the blocking pre-Android-13 geocoder call, so the 15 s limit holds there too.
    private static final ExecutorService blocking = Executors.newCachedThreadPool();
    private static final Handler main = new Handler(Looper.getMainLooper());

    static final class Result {
        final String name, address;
        Result(String name, String address) { this.name = name; this.address = address; }
    }

    interface Callback { void onResult(Result r); }

    /** Looks the point up off the main thread; the callback runs on the main thread, with null when nothing was found. */
    static void lookupAsync(Context c, double lat, double lng, Callback cb) {
        Context app = c.getApplicationContext();
        net.execute(() -> {
            Result r = lookup(app, lat, lng);
            main.post(() -> cb.onResult(r));
        });
    }

    static boolean online(Context c) {
        try {
            ConnectivityManager cm = c.getSystemService(ConnectivityManager.class);
            NetworkCapabilities nc = cm.getNetworkCapabilities(cm.getActiveNetwork());
            return nc != null && nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Exception e) {
            return false;
        }
    }

    /** Blocking lookup, at most LOOKUP_TIMEOUT_MS. Never call on the main thread. Returns null when offline or nothing found. */
    static Result lookup(Context c, double lat, double lng) {
        if (!online(c) || !Geocoder.isPresent()) return null;
        try {
            Geocoder g = new Geocoder(c, new Locale("th", "TH"));
            List<Address> list;
            if (Build.VERSION.SDK_INT >= 33) {
                AtomicReference<List<Address>> got = new AtomicReference<>();
                CountDownLatch done = new CountDownLatch(1);
                g.getFromLocation(lat, lng, 1, new Geocoder.GeocodeListener() {
                    @Override public void onGeocode(List<Address> a) { got.set(a); done.countDown(); }
                    @Override public void onError(String msg) { done.countDown(); }
                });
                if (!done.await(LOOKUP_TIMEOUT_MS, TimeUnit.MILLISECONDS)) return null;
                list = got.get();
            } else {
                // Android 10-12: the old call blocks with no time limit of its own; bound it here.
                Future<List<Address>> f = blocking.submit(() -> getFromLocationOld(g, lat, lng));
                try {
                    list = f.get(LOOKUP_TIMEOUT_MS, TimeUnit.MILLISECONDS);
                } catch (java.util.concurrent.TimeoutException e) {
                    f.cancel(true);
                    return null;
                }
            }
            if (list == null || list.isEmpty()) return null;
            return fromAddress(list.get(0));
        } catch (Throwable e) {
            return null; // IOException offline, service unavailable, bad coordinates
        }
    }

    @SuppressWarnings("deprecation")
    private static List<Address> getFromLocationOld(Geocoder g, double lat, double lng) throws java.io.IOException {
        return g.getFromLocation(lat, lng, 1);
    }

    static Result fromAddress(Address a) {
        String feature = clean(a.getFeatureName());
        String road = clean(a.getThoroughfare());
        String sub = clean(a.getSubLocality());
        String loc = clean(a.getLocality());
        String subAdmin = clean(a.getSubAdminArea());
        String admin = clean(a.getAdminArea());
        // A feature name that is only a house number ("123/4") is not a place name.
        if (feature != null && feature.matches("[0-9/\\-\\s]+")) feature = null;
        List<String> parts = new ArrayList<>();
        for (String s : new String[]{feature, road, sub, loc, subAdmin, admin}) {
            if (s != null && !parts.contains(s)) parts.add(s);
            if (parts.size() == 2) break;
        }
        if (parts.isEmpty()) return null;
        String name = String.join(", ", parts);
        String address = clean(a.getMaxAddressLineIndex() >= 0 ? a.getAddressLine(0) : null);
        if (address == null) {
            List<String> all = new ArrayList<>();
            for (String s : new String[]{road, sub, loc, subAdmin, admin, clean(a.getPostalCode())}) if (s != null && !all.contains(s)) all.add(s);
            address = String.join(" ", all);
        }
        return new Result(name, address);
    }

    private static String clean(String s) {
        if (s == null) return null;
        s = s.trim();
        return s.isEmpty() || s.equalsIgnoreCase("unnamed road") ? null : s;
    }

    /** Placeholder name for a place whose name could not be found yet. */
    static String unknownName(double lat, double lng) {
        return String.format(Locale.US, "ยังไม่ทราบชื่อ (%.4f, %.4f)", lat, lng);
    }

    /**
     * Fills in names and addresses that are still missing: places saved while offline get a name,
     * places the person named get an address (their name is kept). Runs at most every 15 minutes
     * unless forced, only when online, off the main thread.
     */
    static void retryMissing(Context c, boolean force) {
        Context app = c.getApplicationContext();
        android.content.SharedPreferences p = TrackingService.prefs(app);
        long now = System.currentTimeMillis();
        if (!force && now - p.getLong("lookupRetryAt", 0) < RETRY_EVERY_MS) return;
        if (!online(app)) return;
        p.edit().putLong("lookupRetryAt", now).apply();
        retries.execute(() -> {
            int filled = 0;
            try {
                PlacesDb db = PlacesDb.get(app);
                JSONArray todo = db.needLookup(20);
                for (int i = 0; i < todo.length(); i++) {
                    JSONObject o = todo.getJSONObject(i);
                    Result r = lookup(app, o.getDouble("lat"), o.getDouble("lng"));
                    if (r == null) continue;
                    db.setLookup(o.getLong("id"), r, TrackLog.stamp(System.currentTimeMillis()));
                    filled++;
                }
            } catch (Exception ignored) {}
            if (filled > 0) {
                MainActivity.push(app);
                MainActivity.pushPlaces(app);
            }
        });
    }
}
