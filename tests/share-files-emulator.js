// Run: node tests/share-files-emulator.js <GPS-Tracker debug apk> <N-assistant beta debug apk>  (emulator running, adb on PATH; uninstalls both apps first)
// Emulator test: GPS-Tracker writes Documents/GPS-Track/share, N-assistant Test gets live events and reads the files.
const { execFileSync } = require("child_process");
const TRK = process.argv[2], NAT = process.argv[3];
const T = "com.norrawitro.gpstracker", N = "com.norrawitro.nassistant.test";
const env = { ...process.env, MSYS_NO_PATHCONV: "1" };
const adb = (...a) => execFileSync("adb", a, { encoding: "utf8", env, maxBuffer: 64 << 20 }).trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const ok = (name, cond, info) => { results.push(!!cond); console.log(cond ? "PASS" : "FAIL", name, info === undefined ? "" : "· " + JSON.stringify(info).slice(0, 400)); };

let ws, seq = 0; const waiting = {};
async function connect(pkg) {
  if (ws) try { ws.close(); } catch {}
  for (let i = 0; i < 60; i++) {
    try {
      const pid = adb("shell", "pidof", pkg);
      if (pid) {
        try { adb("forward", "--remove", "tcp:9222"); } catch {}
        adb("forward", "tcp:9222", "localabstract:webview_devtools_remote_" + pid.split(/\s+/)[0]);
        const pages = await (await fetch("http://127.0.0.1:9222/json")).json();
        const page = pages.find(p => p.type === "page" && /index\.html/.test(p.url));
        if (page) {
          ws = new WebSocket(page.webSocketDebuggerUrl);
          await new Promise((a, b) => { ws.onopen = a; ws.onerror = b; });
          ws.onmessage = m => { const d = JSON.parse(m.data); if (waiting[d.id]) { waiting[d.id](d); delete waiting[d.id]; } };
          return;
        }
      }
    } catch {}
    await sleep(1000);
  }
  throw new Error("page of " + pkg + " did not come up");
}
function ev(expression, timeout = 20000) {
  const id = ++seq;
  return new Promise((a, b) => {
    const t = setTimeout(() => { delete waiting[id]; b(new Error("timeout")); }, timeout);
    waiting[id] = d => { clearTimeout(t); if (d.result && d.result.exceptionDetails) b(new Error(JSON.stringify(d.result.exceptionDetails).slice(0, 300))); else a(d.result && d.result.result ? d.result.result.value : undefined); };
    ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  });
}
async function until(fn, ms = 30000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = String(e); } await sleep(700); }
  return null;
}
const newest = f => { const m = f.match(/^(.*\/)([^/.]+)(\.\w+)$/); try { const n = adb("shell", "ls -t '" + m[1] + "'").split(/\r?\n/).find(x => x.startsWith(m[2]) && x.endsWith(m[3])); return n ? m[1] + n : f; } catch { return f; } };
const cat = f => { try { return adb("shell", "cat '" + newest(f) + "'"); } catch { return ""; } };
const shareDir = "/sdcard/Documents/GPS-Track/share/";
function tap(re) {
  adb("shell", "uiautomator", "dump", "/sdcard/ui.xml");
  const xml = adb("shell", "cat", "/sdcard/ui.xml");
  const nodes = xml.split("<node").filter(n => re.test((n.match(/ text="([^"]*)"/) || [])[1] || "") || re.test((n.match(/content-desc="([^"]*)"/) || [])[1] || ""));
  if (!nodes.length) return false;
  const m = nodes[nodes.length - 1].match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  adb("shell", "input", "tap", String((+m[1] + +m[3]) >> 1), String((+m[2] + +m[4]) >> 1));
  return true;
}

(async () => {
  for (const p of [N, T]) try { adb("uninstall", p); } catch {}
  await sleep(20000); // Android orphans an uninstalled app's files a little later; wait so it does not hit the new install's files
  try { adb("shell", "rm", "-rf", "/sdcard/Documents/GPS-Track"); } catch {}
  adb("install", "-r", TRK);
  adb("install", "-r", NAT);
  const perm = adb("shell", "dumpsys", "package", N).split(/\r?\n/).find(l => l.includes("gpstracker.permission.PLACE_EVENTS") && l.includes("granted=")) || "";
  ok("1. N-assistant Test holds GPS-Tracker's permission (without declaring its own)", /granted=true/.test(perm), perm.trim());
  for (const g of ["ACCESS_FINE_LOCATION", "ACCESS_COARSE_LOCATION", "ACCESS_BACKGROUND_LOCATION", "POST_NOTIFICATIONS"]) try { adb("shell", "pm", "grant", T, "android.permission." + g); } catch {}
  adb("emu", "geo", "fix", "100.5018", "13.7563");
  // Open N-assistant Test once so it is not in the "stopped" state (stopped apps get no broadcasts).
  adb("shell", "monkey", "-p", N, "-c", "android.intent.category.LAUNCHER", "1");
  await sleep(4000);
  adb("shell", "input", "keyevent", "HOME");

  adb("shell", "monkey", "-p", T, "-c", "android.intent.category.LAUNCHER", "1");
  await connect(T);
  await ev("Android.setSettings(1, 3, 100)");
  await ev("Android.toggle()");
  const st = await until(async () => JSON.parse(await ev("Android.state()")).recording && true, 15000);
  ok("2. GPS-Tracker started recording", st);
  let now = await until(() => { adb("emu", "geo", "fix", "100.5018", "13.7563"); const s = cat(shareDir + "now.json"); return s && JSON.parse(s).at ? JSON.parse(s) : null; }, 90000);
  ok("3. share/now.json written on a fix", now && now.recording === true && Math.abs(now.lat - 13.7563) < 0.01, now);
  await ev("new Promise(r => { window.__ps = null; Android.savePlace('บ้านทดสอบ'); setTimeout(r, 6000); })");
  adb("shell", "input", "keyevent", "HOME"); // onPause writes places.csv and reminders.csv
  const places = await until(() => { const s = cat(shareDir + "places.csv"); return s.includes("บ้านทดสอบ") && cat(shareDir + "reminders.csv") ? s : null; }, 20000);
  ok("4. share/places.csv has the saved place", places, cat(shareDir + "places.csv"));
  ok("5. README.txt and reminders.csv exist", cat(shareDir + "README.txt").includes("now.json") && cat(shareDir + "reminders.csv").includes(","), adb("shell", "ls", shareDir));
  now = await until(() => { adb("emu", "geo", "fix", "100.50181", "13.75631"); const s = cat(shareDir + "now.json"); const o = s ? JSON.parse(s) : null; return o && o.place === "บ้านทดสอบ" ? o : null; }, 90000);
  ok("6. now.json says the phone is at the saved place", now, now || cat(shareDir + "now.json"));
  const pl = await until(() => { try { const x = adb("shell", "run-as", N, "cat", "shared_prefs/place_link.xml"); return /name="at" value="[1-9]/.test(x) ? x : null; } catch { return null; } }, 20000);
  ok("7. N-assistant Test received GPS-Tracker's live events (round 6)", pl, pl);

  // N-assistant Test: pick the folder through the system picker, then read the files.
  try { adb("shell", "run-as", N, "rm", "shared_prefs/place_link.xml"); } catch {} // so the place can only come from the file
  adb("shell", "am", "force-stop", N);
  adb("shell", "monkey", "-p", N, "-c", "android.intent.category.LAUNCHER", "1");
  await connect(N);
  await sleep(2000);
  await ev("document.getElementById('onboard') && (document.getElementById('onboard').hidden = true); 1");
  await sleep(3000);
  try { adb("shell", "pm", "grant", N, "android.permission.POST_NOTIFICATIONS"); } catch {}
  await ev("Android.pickTrackerFolder()");
  await sleep(5000);
  adb("shell", "uiautomator", "dump", "/sdcard/ui.xml"); console.log("screen:", (adb("shell", "cat", "/sdcard/ui.xml").match(/ text="[^"]+"/g) || []).join(" | "));
  let picked = await until(() => tap(/^(USE THIS FOLDER|Use this folder)$/i), 20000);
  await sleep(1500);
  const allowed = await until(() => tap(/^(ALLOW|Allow)$/), 15000);
  ok("8. folder picker opened at GPS-Track and was accepted", picked && allowed);
  await connect(N);
  const status = await until(async () => { const t = await ev("document.getElementById('trkStatus').textContent"); return /ได้แล้ว/.test(t) ? t : null; }, 20000);
  ok("9. N-assistant Test shows what it read from the files", status && /สถานที่ 1 แห่ง/.test(status), status || await ev("document.getElementById('trkStatus').textContent"));
  const files = JSON.parse(await ev("Android.trackerFiles()"));
  ok("10. trackerFiles(): now, places and today's route", files.ok && files.now && files.places[0].name === "บ้านทดสอบ" && files.today && files.today.rows > 0, files);
  const where = JSON.parse(await ev("Android.whereNow()"));
  ok("11. whereNow uses the file when no live event is kept", where.source === "file" && where.place === "บ้านทดสอบ", where);

  // Stop recording: now.json says so.
  adb("shell", "monkey", "-p", T, "-c", "android.intent.category.LAUNCHER", "1");
  await connect(T);
  await ev("Android.toggle()");
  now = await until(() => { const s = cat(shareDir + "now.json"); const o = s ? JSON.parse(s) : null; return o && o.recording === false ? o : null; }, 20000);
  ok("12. stopping writes recording:false", now, now || cat(shareDir + "now.json"));
  console.log(`${results.filter(Boolean).length}/${results.length} passed`);
  process.exit(0);
})().catch(e => { console.log("ERROR", e.message); console.log(`${results.filter(Boolean).length}/${results.length} passed`); process.exit(1); });
