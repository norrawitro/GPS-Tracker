# Work log

## 2026-12-18: alerts as a notification from the top, details spoken

Request (relayed from the user): no popup in the middle of the screen; a notification that slides down from the top is enough, and the app should speak the alert's details so they do not have to read it. Built on #15 (voice alerts).

- **No window over other apps any more.** The reminder box and the "คุณอยู่ที่ไหน?" floating window (`WherePopup`) are removed, with the "display over other apps" permission and its settings buttons.
- **Reminders:** a heads-up notification on a new high-importance channel `alert_v2` (vibrates, no system sound; the old `reminder_v1` channel is removed), plus the bicycle bell and the title and text read aloud in Thai.
- **"คุณอยู่ที่ไหน?":** when the app is not on screen, a heads-up notification (new channel `where_v2`, high) with a box to type the name in, and the question spoken. With the app open it is still asked on the app's own page.
- **Speed alert:** the beep-beep stays every 10 s; with voice on, the speed and the limit are also spoken, at most every 30 s.
- **Settings › การเตือน:** "เตือนด้วยเสียงพูด" (on) and "แสดงแจ้งเตือนด้านบนจอ" (on, replaces #15's off-by-default box switch). Off: an unnamed spot is kept as "ยังไม่ทราบชื่อ" as before.
- Thai voice: falls back to the phone's default language when no Thai voice is installed (from #15).

### Checks
- `node --check` on app.js; APK built by CI.
- Not tried on a phone: heads-up look, Thai voice, a real reminder or speed alert.

## 2026-12-18: big number pad on the lock screen

Request (relayed from the user): typing the password meant tapping the box and waiting for the keyboard; they want a large on-screen number pad instead.

- The lock screen now opens on a 3×4 pad: 0-9, ⌫ (delete last) and ตกลง (unlock). Entered digits show as dots only. The pad does not focus any text box, so no keyboard opens.
- Passwords can still contain letters (the rule stays "at least 4 characters", stored as before as a salted PBKDF2 hash). "รหัสมีตัวอักษร? ใช้แป้นพิมพ์แทน" switches to the old text box; the choice is remembered on the phone (localStorage) until switched back.
- A wrong code clears the pad and shows the same message and try counter as before. The check still runs through `unlockAsync`; no Java changes.
- Settings now notes that an all-digit password can be entered with the pad.
- A hardware keyboard also works on the pad (digits, Backspace, Enter). On short screens the keys shrink so the pad fits.

### Checks
- jsdom test with a mock bridge: pad shown and text box not focused, 12 keys, masking, delete, wrong then right code, empty OK not sent, re-lock clears the entry, switching to the keyboard and back, letter password through the keyboard. No page errors.
- Not yet tried on a phone.

## 2026-11-12: Reminders, freeze fix, resume after restart (issue #8)

Request (relayed from the user): reminders that fire once per trigger; fix the app freezing; start again by itself after the phone restarts. Do not push to main until the user says so.

### 1. Freeze ("แอปค้าง"): causes found in the code
1. **"คุณอยู่ที่ไหน?" floating window blocked the whole phone.** `WherePopup` added its window with `FLAG_DIM_BEHIND` and without `FLAG_NOT_TOUCH_MODAL`, so it took every touch on the screen, not only those on the box. Until the question was answered, nothing else on the phone could be tapped, which looks like a freeze.
   Fix: `FLAG_NOT_TOUCH_MODAL`, no dimming. Taps outside the box now reach the app underneath.
2. **Password check froze the screen.** `unlock` and `changePassword` ran PBKDF2 (120,000 rounds) inside a synchronous JavaScript bridge call, which blocks the page until it returns.
   Fix: `unlockAsync` / `changePasswordAsync` run it on a background thread and answer with an event.
3. **A new SQLite helper was opened on every GPS fix and never closed.** `new PlacesDb(...)` appeared in 5 places, including twice per fix. Each helper holds its own connection; connections piled up, and a write from one could wait on the lock of another (one of them on the main thread).
   Fix: a single shared helper, `PlacesDb.get(context)`.

Not confirmed on a phone: there are no crash or ANR logs from the device in this session. If the app still freezes, a screen recording or the time it happened would help narrow it down.

### 2. Reminders (issue #8)
- Button 5 "การเตือน": add, switch on or off, delete; "ลองเสียงและกล่องเตือน" plays a test alert.
- **Time:** fires at HH:MM, then again every time that time comes round (every day). Exact alarm per reminder (`Reminders`), set again after a restart, an update, a clock change, and whenever the app opens.
- **Place:** chosen from saved places. Fires once on entering the radius of any saved point with that name; re-arms only after leaving, so it fires again on the next entry. Checked on each GPS fix, so it needs recording on and responds at the recording interval.
- **Alert:** a box in the middle of the screen (over any app, with "display over other apps"; it does not block the phone), a short synthesised two-strike bicycle bell, and a notification as backup.
- **Storage:** new `reminders` table in `places.db` (database version 2).
- **Waiting for the user:** whether places can also be a new pin dropped on the spot, or only saved places. Only saved places are built.

### 3. Start again after a restart
- `BootReceiver` now also handles `QUICKBOOT_POWERON` (some brands) and `MY_PACKAGE_REPLACED`, which covers updates through the in-app button: those used to stop recording silently.
- Time reminders are set again every time.
- Recording that was on resumes by itself only when location is allowed "all the time" (`ACCESS_BACKGROUND_LOCATION`), because Android does not let an app start GPS in the background otherwise. Without it, a notification asks the person to tap and start again. Settings shows which case applies and opens the app's permission page.
- Some brands (TECNO among them) also need "auto-start" switched on for the app in the phone's settings; the app cannot change that.

### Checks
- Page tested in a browser at 400 px with a mock bridge: adding, switching off and deleting time and place reminders, the test alert, and wrong then right password through the new async unlock. No errors, no sideways scrolling.
- Java compiles only in CI (no Android SDK in this session). Not yet run on a phone.

## 2026-11-12 (later): correction from the user, pins, always running

The user clarified, through the Manager session:
- "ค้าง" did not mean the app freezes. It meant the app should **keep running all the time** and start again by itself after the phone restarts. Section 1 above was a misreading of the request; those three fixes stay because each is a real defect in the code (the overlay blocked every touch on the screen, the password check blocked the page, database connections leaked), but they were not what the user asked for.
- Place reminders: **a saved place or a new pin**.
- A "เตือนความจำ" button: write the message, then choose the trigger, time or place.

### Changes
- Button 5 renamed "เตือนความจำ".
- **New pin:** when "ถึงสถานที่" is chosen, pick "สถานที่ที่บันทึกไว้" or "ปักหมุดใหม่". A pin is placed by tapping a map (OpenStreetMap tiles, needs internet) or with "ใช้ตำแหน่งปัจจุบัน", with its own name and radius (default 150 m, minimum 20 m). Stored on the reminder (`pin_lat`, `pin_lng`, `pin_radius`, database version 3); it does not add a saved place.
- The map library (Leaflet 1.9.4, BSD-2-Clause, licence in `assets/www/leaflet/LICENSE`) is bundled in the app, so only the map tiles need the internet.
- **Keep running:**
  - the tracking service is now `START_STICKY`, so Android starts it again if it stops it to free memory while recording is on;
  - Settings has "ให้แอปทำงานตลอด", which asks Android to exempt the app from battery optimization (`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`); without it, Android may stop the app in the background;
  - together with the restart handling in section 3.

### Checks
- Browser test with a mock bridge: pin from the current position, pin label and radius, the map drawing the pin and its radius, the reminder list showing pins, and the fallback text when the map cannot load. No errors, no sideways scrolling.
- Could not load real map tiles here: this session's network blocks tile.openstreetmap.org. On the phone they load over its own connection.

## 2026-11-12 (later): going back to an older version, release

Request (relayed): a button to go back to an older version; release when done.

### What Android allows
- Android refuses to install an APK with a lower `versionCode` over the installed app (`INSTALL_FAILED_VERSION_DOWNGRADE`). Only adb with `-d` on a debuggable build, or a system app, can bypass it. An ordinary app cannot.
- Rebuilding an old version with a higher number would not help either: the old code expects database version 1 or 2, and Android refuses to open the current version-3 database with an older helper (`onDowngrade` throws).
- So the only working route is to uninstall, then install the older APK. **Uninstalling deletes the app's own data**: saved places, reminders, settings and the app password. The route CSV files in Documents/GPS-Track are not app data and stay.

### What was built
- Settings → "สำรองข้อมูลในแอป": backs up places, reminders and settings to `Documents/GPS-Track/backup/gps-tracker-backup-<date>.json`, and "กู้ข้อมูลจากไฟล์สำรอง" restores one picked with the system file picker. Places already present are skipped, and reminders already present are not duplicated.
- Settings → "ย้อนกลับไปเวอร์ชันเก่า": lists older releases from GitHub. After a confirmation that spells out what is lost, it:
  1. always backs up first;
  2. stops recording;
  3. downloads the chosen APK into the phone's Download folder with Android's download manager, so it can still be opened once this app is gone;
  4. shows the remaining steps and a "ถอนแอปนี้" button that opens Android's uninstall prompt.
  The person then taps the downloaded file to install it. If anything fails before the uninstall, nothing is lost.
- Older versions have no restore button. Coming back to this version or later, "กู้ข้อมูลจากไฟล์สำรอง" brings places and reminders back.

### Checks
- Browser test with a mock bridge: backup, restore, the list of older versions, the confirmation, the progress and ready steps, and the uninstall call. No errors, no sideways scrolling. The earlier reminder and pin tests still pass.

## 2026-11-13: status link with GitHub

Request: the owner asked through Manager for a two-way GitHub link so they can check the app's status. In this session they then said to decide the open questions myself and build the new version as fast as possible ("รีบจัดทำเวอร์ชั่นใหม่ของ app มาโดยเร็วที่สุด").

### Decisions
- **Repo:** typed into the app (owner/name). The owner creates it and has not fixed the name yet. The app never creates a repo.
- **Token and AES key:** typed into the app.
  - They are sealed with an AES-GCM key kept in the Android Keystore, and are never shown again.
  - They are not in code, any repo, any chat room, the log or the backup file.
- **Command channel:** any file in `commands/` is a command (names starting with a dot are skipped). The app looks for one:
  - when the app comes on screen, at most once a minute;
  - on "ตรวจคำสั่งตอนนี้";
  - while recording, at most once per N minutes (default 15; 0 turns this off). This check rides on the existing GPS fix and adds no wake-ups.
  When it finds one, it uploads the status, then deletes the command file.
- **No sending on a timer:** status goes up only for a command, or on "ส่งสถานะตอนนี้".
- **Files:** `status/YYYY-MM-DD/HHmmss.enc` keeps the history, and `status/latest.enc` is overwritten each time.
- **Encryption:** the same as NRW `chat.sh`.
  - OpenSSL AES-256-CBC, PBKDF2-SHA256 with 200000 iterations, "Salted__" header, base64 on one line.
  - The owner decrypts with `openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -a -A -pass pass:KEY -in latest.enc`.
- **Battery voltage:** almost every phone reports it as `EXTRA_VOLTAGE` of `ACTION_BATTERY_CHANGED`, in mV, with no permission.
  - A few phones report volts, so values under 100 are multiplied by 1000.
  - Current (mA) comes from `BATTERY_PROPERTY_CURRENT_NOW` where the phone supports it, and is null otherwise.
- **Status contents:**
  - **App and phone:** version, device, Android version.
  - **Battery:** %, mV, °C, charging, plugged, health, mA, power saver, unrestricted.
  - **Times:** phone on, app running, recording time and start, time on screen today. Time on screen needs the optional "usage access" permission and is null without it.
  - **Recording:** on or off, interval, number of fixes, last fix with its position and place, next fix, last error.
  - **Permissions.**
  - **Data:** counts of places and reminders, free storage, network type.
- **Log:** the last 30 actions and failures, with their causes, are under "บันทึกการทำงาน" in settings. The log never holds the token or the key.

### Checks
- **Encryption:** the encryption code, run on the desktop JDK, decrypted correctly with `openssl enc -d ... -iter 200000 -a -A` (OpenSSL 3.0.13), Thai text included.
- **Settings page:** browser test with a mock bridge.
  - Covered save (token and key fields clear afterwards), the ready state, send, check and usage access.
  - No errors and no sideways scrolling. The downgrade test still passes.
- **Not tested:** against a real GitHub repo, which does not exist yet and I hold no token for, and on a real phone.
- **Push:** a force push to reset the branch onto main was blocked. Instead I merged the old branch history, which is already in main through the squash-merge of #9, so nothing was overwritten.

## 2026-11-15: Speed alert

Request: owner order relayed by Manager on 2026-11-15.
- A "Speed alert" button that turns the alert on and off.
- One speed number (km/h), typed in Settings and saved with that screen's save button. No fixed values.
- Above that speed, a short beep-beep. Sound only: no text, no popup.

### What was built
- **Button 6 "Speed alert"** on the main screen. It shows on or off, the limit, and the current speed.
- **Settings:** a new "Speed alert" field in km/h (1 to 400). The existing "บันทึกการตั้งค่า" button saves it. Empty means not set.
- **Service:** reuses the existing location foreground service, `TrackingService`.
  - While the alert is on and a limit is set, the service asks the GPS for a reading every second, through `SpeedAlert`.
  - The service keeps running for the alert even when route recording is off. Its notification then says "Speed alert เปิดอยู่".
  - Stopping recording does not stop the alert, and turning the alert off does not stop recording.
- **Sound:** two short 1760 Hz beeps (110 ms each, 80 ms apart), made in code.
  - They play on the navigation-guidance audio stream, so they sound over music like a navigation app.
  - While still over the limit, they repeat every 10 s. After the speed drops to the limit or below, the next time over beeps at once.
  - Readings the phone marks as worse than ±5 m/s are ignored.
- **Restart:** after a phone restart or an app update, the alert starts again if it was on and "allow all the time" location is granted. Opening the app also starts it again if the service had been killed.

### Decision taken without an answer yet
- I asked the owner: repeat every 10 s while over the limit (a), or beep once per time over (b)? No answer came before building, so I built (a), which I had recommended. Changing to (b) is one line, `REPEAT_MS`.

### Checks
- **Browser test** with a mock bridge:
  - button 6 with no limit set, which shows a hint;
  - an invalid limit (999) is rejected;
  - saving 80;
  - turning the alert on, which shows "เปิด · เกิน 80 กม./ชม. · ตอนนี้ 72";
  - the field shows the saved value again.
  - No errors and no sideways scrolling. The earlier status-link and reminder tests still pass.
- **Not tested:** the Java builds in CI. I have not tried it on a real phone or while driving.

## 2026-11-18: link to N-assistant (arrive / leave events), dark theme, confirm dialogs

**Owner:** link N-assistant to GPS-Tracker, so it knows where the phone is and can remind by place. Example: when the owner drives out of home, remind "อย่าลืมเติมน้ำมันรถ".

### What changed
- **`AssistantLink` (new):** on every recorded fix, it works out whether the phone is in a saved place, then sends explicit broadcasts to `com.norrawitro.nassistant`:
  - `enter` on arriving at a saved place;
  - `leave` on leaving it;
  - `fix` on every recording, with the current place.
  - Every event carries lat, lng, the time and the list of saved place names.
  - When recording stops, it sends `stopped`.
- **Leaving needs a clear margin:** the fix must be more than twice the place radius away, and at least 200 m. This stops GPS jitter at the edge of a place from sending leave/enter over and over.
- **Security:** the broadcasts need the signature permission `com.norrawitro.gpstracker.permission.PLACE_EVENTS`, declared in both apps. Only apps signed with the owner's key hold it. Nothing leaves the phone.
- **Dark theme always** (owner rule 2026-11-16, first GPS-Tracker change since): the page, the Android window theme, the "คุณอยู่ที่ไหน?" popup and the reminder popup.
- **`confirm()` fixed:** the WebView had no `WebChromeClient`, so `confirm()` returned false. "ลบ token และกุญแจ" never went ahead, and the same bug had been found in N-assistant. Confirm and alert now show Android dialogs.

### Limits
- Events only exist while recording is on.
- They come at the fix interval (default 10 minutes), so a "leave" reminder can be up to one interval late.

### Checks
- The earlier Speed alert and status-link browser tests still pass.
- With the phone in light mode, the page background is dark.
- Java compiles in CI.
- Not tested on the phone: the broadcast between the two apps.

## 2026-11-18 (later): distance from the previous point

- Every route row now also has `ระยะจากจุดก่อน(เมตร)` (straight line from the previous row) and `ระยะรวมวันนี้(กม.)`.
  Today's file keeps its old header (two unnamed columns at the end); tomorrow's file gets the new header.
- Moves under 20 m count as 0 (GPS drift while standing still) and do not move the reference point, so slow
  creeping is still counted once it adds up. A late row (a place answered after newer fixes) gets no distance.
- Main screen: "ระยะจากจุดก่อน" and "ระยะรวมวันนี้". File view: "+x จากจุดก่อน" per row and the day's total,
  worked out from the coordinates, so older files show distances too.
- Straight lines between fixes are shorter than the road; a shorter capture interval (Settings) gets closer.
- Not tested on a real phone yet.

## 2026-12-06: name new places from their coordinates (reverse geocoding)

**Owner (via Manager cloud):** stop asking "what is this place?" all the time. Look the place up from its lat/long and save the result with the place.

### What changed
- **`PlaceNamer` (new):** reverse geocoding with the phone's built-in Android Geocoder, in Thai (`th_TH`).
  - No API key, nothing secret in the repo. Google's Geocoding API needs a key; Nominatim's rules do not allow regular app use. So neither is used.
  - Each lookup runs on its own thread, gives up after 15 s, and skips straight to "no result" when there is no internet.
- **New spot, after N fixes:** the app looks the name up first and saves the place as `auto`, with no question. It asks "คุณอยู่ที่ไหน?" only when the lookup finds nothing. While the lookup runs, the pending stop is marked `looking`, so the page does not open the question early.
- **Closed without a name:** the spot is kept as "ยังไม่ทราบชื่อ (lat, lng)", source `unknown`, so it is not asked again. Before, nothing was saved.
- **Retry:** at most every 15 minutes while recording, and only when online (or on "หาชื่อที่ยังขาด"), up to 20 places get filled in:
  - `unknown` places get a name;
  - places without an address get one;
  - a name the owner typed is never replaced.
- **`places` table v4:** new columns `address`, `source` (owner / auto / unknown), `looked_up`. Old rows read as `owner`. The backup saves and restores the new fields.
- **Button 7 "สถานที่ที่จำไว้" (dark):** shows name, address, source, coordinates and times. Places can be renamed there; place reminders on the old name move to the new one.
- **`ACCESS_NETWORK_STATE` added** (normal permission, no prompt). Lint flagged it: without it, the online check throws and the app would always think it is offline. `StatusLink`'s network field had the same hidden problem, and this fixes it too.

### Checks
- `assembleDebug` builds locally with SDK 35.
- `lintDebug`: no new errors. The one left (`ByteOrderMark` in `TrackLog.java`) was there before, and CI does not run lint.
- Browser test (Playwright, mock bridge, 360 px, phone in light mode):
  - the places screen has a dark background and no sideways scrolling;
  - all 3 source labels show, and the offline note shows;
  - rename calls the bridge, and an empty rename does not;
  - "หาชื่อที่ยังขาด" calls the bridge;
  - the old "คุณอยู่ที่ไหน?" dialog still opens;
  - no JS errors.
- **Not tested:** a real phone (Geocoder results, Thai address quality, offline and back online), and the N-assistant broadcast. That code is unchanged.

## 2026-12-10: reminders by voice; nothing on the screen unless turned on

Owner order: "อยากให้การแจ้งเตือนเป็นการแจ้งเตือนด้วยเสียง ไม่ต้องมีไอคอนเด้งขึ้นมาให้ลบหน้าจอ ทำสวิตซ์ปิดเปิดในตั้งค่า". Branch `claude/voice-alerts`, on top of PR #14 (`claude/auto-place-names`). Step log: `logs/2026-12-10-voice-alerts.log`.

### What changed
- **Settings › การเตือน**, two switches, saved at once:
  - **เตือนด้วยเสียงพูด** (on by default): a short bicycle bell, then the reminder is read aloud in Thai (`Voice.java`, Android TextToSpeech, heard over music like a navigation voice).
  - **แสดงกล่องข้อความและการแจ้งเตือนบนจอ** (off by default): the box in the middle of the screen, the reminder notification, and the question "คุณอยู่ที่ไหน?". Off, a spot that cannot be named from its coordinates is kept as "ยังไม่ทราบชื่อ" and named later (PR #14). Turning it off removes a box or reminder notification still showing.
  - Both off: the page warns that reminders will make no sound and show nothing.
- Speed alert is unchanged (it was already sound only).
- Manifest: `<queries>` for the TTS engine (required on Android 11+).
- Debug builds turn on WebView debugging so tests can drive the page. Release builds do not.

### What Android does not allow
- The "กำลังบันทึกการเดินทาง" notification and its small icon stay while recording or Speed alert is on: Android requires it for a foreground service. A minimum-importance channel was tried; Android raised it to low importance (measured on the emulator). Android 13+ lets the person swipe it away. Settings says this.

### Checks
- `assembleDebug` builds.
- Emulator (Android 15, Google TTS), test driving the real page: 9/9.
  - defaults voice on and popups off;
  - with defaults, the test reminder shows no notification and no box, and Thai speech is synthesised (`Synthesis request for locale tha-THA`, audio usage NAVIGATION_GUIDANCE);
  - popups on: notification on channel reminder_v1 and the box over the screen;
  - both off: nothing at all;
  - switches kept after restarting the app.
- **Not tested:** a real phone, a real time or place reminder firing, the no-internet "ยังไม่ทราบชื่อ" path.

## 2026-12-18: PR #14 review fixes (auto place names)

Request (Owner, relayed): finish PR #14. Review found three gaps; all fixed on the same branch.
1. **A stop could get stuck in "looking".** If Android stopped the app during the lookup (up to 15 s, the service sleeps between fixes), `pending` kept `looking:true` with no lookup running. The page never asked, and while `pending` was set no new spot was counted, so nothing more was named until recording was stopped and started.
   Fix: `TrackingService` remembers which stop it is looking up (`lookingFor`). On the next fix, a stop still marked `looking` with no lookup running in this process is looked up again; it still falls back to asking when nothing is found.
2. **A new stop's lookup could wait behind retries.** Both used one thread, and a retry batch is up to 20 places x 15 s, so the name or the question for a new stop could come about 5 minutes late.
   Fix: retries run on their own thread (`PlaceNamer.retries`).
3. **No time limit on Android 10-12.** Before Android 13 the geocoder call blocks with no limit of its own (minSdk is 29), so a hung call would hold every later lookup.
   Fix: that call runs on a separate thread and is given up after 15 s.

### Checks
- Java compiles only in CI here (no Android SDK in this session); the PR's build check runs on push.
- Still not tested on a real phone.

## 2026-12-12: plain files other apps can read; events also for N-assistant Test
- **Asked:** the tracker should keep its data as plain files on the phone, so other apps can use it.
- **Before:**
  - Routes were already CSV files.
  - Places and reminders were only in the app's private database.
  - The live position went only to N-assistant prod.
- **Now:**
  - The app writes these files to `Documents/GPS-Track/share/`:
    - `now.json`: on every fix, and when recording stops;
    - `places.csv`;
    - `reminders.csv`;
    - `README.txt`.
  - A file is rewritten only when its content changed.
  - Arrive/leave/fix events also go to `com.norrawitro.nassistant.test`.
- **Android 11+:** another app reads these files only after the owner grants it the `GPS-Track` folder once (SAF).
- **N-assistant:** has the button "อ่านไฟล์จาก GPS-Tracker" for this (N-assistant branch improve/tracker-files).
- **Checked:**
  - Emulator: 12/12 (`tests/share-files-emulator.js`).
  - Step log: `logs/2026-12-12-share-files.log`.
