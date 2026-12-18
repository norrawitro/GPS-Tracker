(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const A = window.Android || null;
  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const pad = n => String(n).padStart(2, "0");
  const fmt = ms => { const d = new Date(ms); return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const hm = ms => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const intervalLabel = m => m < 60 ? `${m} นาที` : `${m / 60} ชั่วโมง`;
  const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];

  const handlers = {};
  // Show any unexpected error instead of failing silently.
  window.addEventListener("error", e => { try { toast("เกิดข้อผิดพลาด: " + (e.message || e)); } catch {} });
  window.__native = (ev, payload) => { try { handlers[ev] && handlers[ev](payload); } catch (e) { console.error(e); } };

  let state = { recording: false, count: 0, checkEvery: 6, intervalMin: 10, radiusM: 100, lastAt: 0, places: 0, permission: true };
  let toastTimer;
  function toast(msg) { $("toast").textContent = msg; $("toast").hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $("toast").hidden = true, 3500); }

  // ---------- distance ----------
  /** 850 -> "850 ม.", 12345 -> "12.35 กม." */
  function dist(m) { m = Math.round(+m || 0); return m < 1000 ? `${m.toLocaleString("th-TH")} ม.` : `${(m / 1000).toFixed(2)} กม.`; }
  /** Straight-line metres between two rows, same rule as the app: under 20 m is GPS drift (0). */
  function rowStep(a, b) {
    const R = 6371008.8, r = x => x * Math.PI / 180;
    const la1 = +a[1], lo1 = +a[2], la2 = +b[1], lo2 = +b[2];
    if (![la1, lo1, la2, lo2].every(isFinite)) return 0;
    const h = Math.sin(r(la2 - la1) / 2) ** 2 + Math.cos(r(la1)) * Math.cos(r(la2)) * Math.sin(r(lo2 - lo1) / 2) ** 2;
    const d = 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
    return d < 20 ? 0 : d;
  }

  // ---------- status ----------
  function render() {
    const s = state, on = !!s.recording;
    $("statusCard").classList.toggle("on", on);
    $("stateText").textContent = on ? "กำลังบันทึก" : "หยุดบันทึก";
    $("intervalText").textContent = `จับพิกัดทุก ${intervalLabel(s.intervalMin)}`;
    $("countText").textContent = `${s.count}/${s.checkEvery}`;
    $("meter").style.width = `${Math.min(100, (s.count / Math.max(1, s.checkEvery)) * 100)}%`;
    $("lastPos").textContent = s.lastAt ? `${(+s.lastLat).toFixed(5)}, ${(+s.lastLng).toFixed(5)}` : "-";
    $("lastAt").textContent = s.lastAt ? fmt(s.lastAt) : "-";
    $("lastPlace").textContent = s.lastPlace || "-";
    $("nearText").textContent = s.nearName && s.nearM >= 0 ? `ใกล้ ${s.nearName} ${Number(s.nearM).toLocaleString("th-TH")} เมตร` : "-";
    $("stepText").textContent = s.stepM >= 0 ? dist(s.stepM) : "-";
    $("dayText").textContent = s.dayM > 0 ? dist(s.dayM) : "0 ม.";
    $("nextAt").textContent = on && s.nextAt ? hm(s.nextAt) : on ? "กำลังจับพิกัด…" : "-";
    $("errText").hidden = !s.lastError; $("errText").textContent = s.lastError || "";
    $("placesText").textContent = `สถานที่ที่จำไว้แล้ว ${s.places || 0} แห่ง` + (s.battery >= 0 ? ` · แบตตอนบันทึกล่าสุด ${s.battery}%` : "");
    $("b1").classList.toggle("primary", !on); $("b1").classList.toggle("stop", on);
    $("b1t").textContent = on ? "หยุดบันทึก" : "เริ่มบันทึก";
    const sp = !!s.speedOn, lim = +s.speedLimit || 0;
    $("b6").classList.toggle("primary", sp && lim > 0); $("b6").setAttribute("aria-pressed", String(sp));
    $("b6d").textContent = !sp ? (lim > 0 ? `ปิดอยู่ · ตั้งไว้ ${lim} กม./ชม.` : "ปิดอยู่")
      : lim <= 0 ? "ใส่ความเร็วในตั้งค่าก่อน"
      : `เปิด · เกิน ${lim} กม./ชม.` + (s.speedNow >= 0 ? ` · ตอนนี้ ${s.speedNow}` : "");
    $("b1d").textContent = on ? "หยุดจับพิกัดและการทำงานเบื้องหลัง" : "เริ่มจับพิกัดตามความถี่ที่ตั้งไว้";
    $("permCard").hidden = s.permission !== false || on;
    const popupOn = s.alertPopup === true;
    const needPopup = popupOn && s.overlay === false, needNotif = popupOn && s.notifications === false;
    $("popupCard").hidden = !(needPopup || needNotif);
    if (document.activeElement !== $("aVoice")) $("aVoice").checked = s.alertVoice !== false;
    if (document.activeElement !== $("aPopup")) $("aPopup").checked = popupOn;
    $("popupPerms").hidden = !popupOn;
    $("alertNote").textContent = s.alertVoice === false && !popupOn ? "ปิดทั้งสองอย่างอยู่: ถึงเวลาเตือนจะไม่มีเสียงและไม่มีอะไรขึ้นบนจอ" : "";
    $("popupAllow").hidden = !needPopup; $("notifAllow").hidden = !needNotif;
    $("popupText").textContent = needNotif && !needPopup ? "การแจ้งเตือนของแอปถูกปิดอยู่ ถ้าแอปอยู่เบื้องหลังจะไม่รู้ว่ามีคำถาม \"คุณอยู่ที่ไหน?\""
      : "ให้แอปเด้งหน้าต่างถามชื่อสถานที่ขึ้นกลางจอได้ แม้กำลังใช้แอปอื่นอยู่ ไม่อย่างนั้นจะมีแค่การแจ้งเตือนเล็ก ๆ ด้านบน";
    $("popupSetting").textContent = (s.overlay ? "เด้งหน้าต่างกลางจอได้แล้ว" : "ยังไม่ได้อนุญาตให้แสดงทับแอปอื่น จะเห็นแค่การแจ้งเตือน")
      + (s.notifications === false ? " · การแจ้งเตือนถูกปิดอยู่" : "");
    if (!$("mAsk").hidden && !s.pending) $("mAsk").hidden = true;
  }
  handlers.state = s => {
    if (!s) return;
    if (s.locked) { if (handlers.lock) handlers.lock({ enabled: true, locked: true }); return; }
    state = { ...state, ...s }; render();
  };
  handlers.warn = msg => toast(msg);
  handlers.needPermission = () => { state.permission = false; render(); };
  function pullState() { if (A) { try { handlers.state(JSON.parse(A.state())); } catch {} } }

  // ---------- views (buttons 3 and 4) ----------
  const VIEWS = ["vFiles", "vFile", "vSettings", "vRemind", "vPlaces"];
  function showView(id) {
    VIEWS.forEach(v => $(v).hidden = v !== id);
    document.body.classList.toggle("sheet-open", !!id);
    $("b3").setAttribute("aria-current", id === "vFiles" || id === "vFile" ? "page" : "false");
    $("b4").setAttribute("aria-current", id === "vSettings" ? "page" : "false");
    $("b7").setAttribute("aria-current", id === "vPlaces" ? "page" : "false");
    if (id) setTimeout(() => $(id).scrollIntoView({ behavior: "smooth", block: "start" }), 30);
  }

  // ---------- button 1 ----------
  $("b1").addEventListener("click", () => {
    if (!A) { toast("ใช้ได้เฉพาะในแอปบนมือถือ"); return; }
    A.toggle();
  });
  $("openSettings").addEventListener("click", () => A && A.openAppSettings());
  // Alert switches (owner order 2026-12-10): saved at once, no Save button needed.
  ["aVoice", "aPopup"].forEach(id => $(id).addEventListener("change", () => {
    if (A && A.setAlerts) A.setAlerts($("aVoice").checked, $("aPopup").checked);
  }));
  ["popupAllow", "popupAllow2"].forEach(id => $(id).addEventListener("click", () => A && A.openOverlaySettings && A.openOverlaySettings()));
  ["notifAllow", "notifAllow2"].forEach(id => $(id).addEventListener("click", () => A && A.openNotificationSettings && A.openNotificationSettings()));

  // ---------- button 2 ----------
  $("b2").addEventListener("click", () => {
    if (!state.recording) { toast("ไม่ได้เริ่มบันทึกการเดินทาง"); return; }
    $("placeName").value = ""; $("placeStatus").textContent = ""; $("placeSave").disabled = false;
    $("mPlace").hidden = false; setTimeout(() => $("placeName").focus(), 50);
  });
  $("placeSave").addEventListener("click", () => {
    const name = $("placeName").value.trim();
    if (!name) { $("placeStatus").textContent = "พิมพ์ชื่อสถานที่ก่อน"; return; }
    if (!A) { $("placeStatus").textContent = "ใช้ได้เฉพาะในแอปบนมือถือ"; return; }
    $("placeSave").disabled = true; $("placeStatus").textContent = "กำลังจับพิกัด… (อาจใช้เวลาถึง 45 วินาที)";
    A.savePlace(name);
  });
  handlers.placeSaved = r => {
    $("placeSave").disabled = false;
    if (r && r.ok) { $("mPlace").hidden = true; toast(`บันทึก "${r.name}" แล้ว`); }
    else { $("placeStatus").textContent = (r && r.error) || "บันทึกไม่สำเร็จ"; if (r && r.error === "ไม่ได้เริ่มบันทึกการเดินทาง") { $("mPlace").hidden = true; toast(r.error); } }
  };
  document.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => $(b.dataset.close).hidden = true));

  // ---------- automatic check: "คุณอยู่ที่ไหน?" ----------
  handlers.ask = p => {
    if (!p) return;
    $("askWhere").textContent = `ยังไม่มีสถานที่ที่บันทึกไว้ใกล้จุดนี้ (${(+p.lat).toFixed(5)}, ${(+p.lng).toFixed(5)} เวลา ${hm(p.at)})`;
    if ($("mAsk").hidden) { $("askName").value = ""; $("mAsk").hidden = false; setTimeout(() => $("askName").focus(), 50); }
  };
  $("askSave").addEventListener("click", () => {
    const name = $("askName").value.trim();
    if (!name) { $("askName").focus(); return; }
    $("mAsk").hidden = true; if (A) A.answer(name); toast(`บันทึก "${name}" แล้ว`);
  });
  $("askClose").addEventListener("click", () => {
    $("mAsk").hidden = true; if (A) A.answer(""); toast("บันทึกพิกัดไว้ จะหาชื่อจากพิกัดให้เองเมื่อมีเน็ต");
  });
  [["placeName", "placeSave"], ["askName", "askSave"]].forEach(([i, b]) => $(i).addEventListener("keydown", e => { if (e.key === "Enter" && !e.isComposing) $(b).click(); }));

  // ---------- button 3: files ----------
  let files = [], current = null;
  $("b3").addEventListener("click", () => { showView("vFiles"); renderFolderHint(); loadFiles(); });
  $("refreshFiles").addEventListener("click", loadFiles);
  let filesTimer;
  function loadFiles() {
    $("fileTree").innerHTML = '<p class="small muted">กำลังโหลด…</p>';
    if (!A) { handlers.files([]); return; }
    clearTimeout(filesTimer);
    filesTimer = setTimeout(() => { $("fileTree").innerHTML = '<div class="empty">โหลดรายการไฟล์ไม่สำเร็จ กด "โหลดใหม่" อีกครั้ง</div>'; }, 10000);
    try { A.listFiles(); } catch (e) { clearTimeout(filesTimer); $("fileTree").innerHTML = `<div class="empty">เปิดรายการไฟล์ไม่ได้: ${esc(e.message)}</div>`; }
  }
  function renderFolderHint() {
    const has = A && A.hasFolder ? A.hasFolder() : false;
    $("folderHint").hidden = has;
  }
  $("pickFolder").addEventListener("click", () => { if (A && A.pickFolder) A.pickFolder(); });
  handlers.folderPicked = () => { toast("แสดงไฟล์ทั้งหมดในโฟลเดอร์แล้ว"); renderFolderHint(); loadFiles(); };
  handlers.filesError = msg => { clearTimeout(filesTimer); $("fileTree").innerHTML = `<div class="empty">อ่านรายการไฟล์ไม่ได้: ${esc(msg)}</div>`; };
  handlers.files = list => {
    clearTimeout(filesTimer);
    // One entry per day: an earlier install can leave a day split over "…-track.csv", "…-track (1).csv", …
    const byDay = {};
    for (const f of (Array.isArray(list) ? list : [])) {
      const day = String(f.name).slice(0, 10);
      const e = byDay[day] || (byDay[day] = { id: "", ids: [], name: day + "-track.csv", folder: f.folder, size: 0 });
      e.ids.push(f.id); e.size += +f.size || 0;
    }
    files = Object.values(byDay).map(e => { e.ids.sort((x, y) => String(x).localeCompare(String(y), undefined, { numeric: true })); e.id = e.ids.join("|"); return e; })
      .sort((x, y) => y.name.localeCompare(x.name));
    if (!files.length) { $("fileTree").innerHTML = '<div class="empty">ยังไม่มีข้อมูลการเดินทาง</div>'; return; }
    const groups = {};
    for (const f of files) {
      const m = String(f.folder).match(/GPS-Track\/(\d{4})\/(\d{2})\//);
      const key = m ? `${m[1]}-${m[2]}` : "อื่น ๆ";
      (groups[key] = groups[key] || []).push(f);
    }
    $("fileTree").innerHTML = Object.keys(groups).sort().reverse().map(k => {
      const [y, mo] = k.split("-");
      const title = mo ? `${MONTHS[+mo - 1]} ${y}` : k;
      return `<div class="month"><h3>${esc(title)} · ${groups[k].length} วัน</h3><div class="files">${groups[k].map(f =>
        `<button type="button" data-file="${esc(f.id)}"><span><b>${esc(f.name)}</b><br><span class="p">${esc(f.folder)}</span></span><span class="small muted">${Math.max(1, Math.round(f.size / 1024))} KB</span></button>`).join("")}</div></div>`;
    }).join("");
  };
  $("fileTree").addEventListener("click", e => {
    const b = e.target.closest("[data-file]"); if (!b) return;
    current = files.find(f => String(f.id) === b.dataset.file);
    if (!current) return;
    $("fileName").textContent = current.name; $("fileFolder").textContent = current.folder;
    $("fileSummary").textContent = "กำลังเปิดไฟล์…"; $("fileRows").innerHTML = "";
    showView("vFile");
    A.readFile(String(current.id));
  });
  handlers.file = r => {
    if (!current || String(r.id) !== String(current.id)) return;
    if (r.error) { $("fileSummary").textContent = "เปิดไฟล์ไม่ได้: " + r.error; return; }
    // Rows from split files, oldest first by their dd-MM-yyyy HH:mm:ss time.
    const key = t => { const m = String(t || "").match(/^(\d{2})-(\d{2})-(\d{4}) (\d{2}:\d{2}:\d{2})/); return m ? `${m[3]}${m[2]}${m[1]}${m[4]}` : String(t); };
    const rows = (r.rows || []).slice().sort((x, y) => key(x[0]).localeCompare(key(y[0])));
    const named = rows.filter(x => (x[3] || "").trim()).length;
    // Distances are worked out from the coordinates, so older files (written before the distance columns) get them too.
    // Drift does not move the reference point, the same as when recording.
    const steps = []; let ref = null, total = 0;
    rows.forEach(x => { const d = ref ? rowStep(ref, x) : -1; steps.push(d); if (d !== 0) ref = x; if (d > 0) total += d; });
    $("fileSummary").textContent = rows.length ? `บันทึก ${rows.length} ครั้ง · มีชื่อสถานที่ ${named} ครั้ง · ระยะทางรวม ${dist(total)} (วัดเป็นเส้นตรงระหว่างจุด)` : "ไฟล์นี้ยังไม่มีข้อมูล";
    // Date above time, so the whole row fits a phone screen without scrolling sideways.
    const when = v => { const [d, t] = String(v || "").split(" "); return t ? `<span class="t">${esc(t)}</span><span class="dd">${esc(d)}</span>` : esc(v); };
    $("fileRows").innerHTML = rows.map((x, i) => `<tr><td class="num when">${when(x[0])}</td><td class="num pos"><span>${esc(x[1])}</span><span>${esc(x[2])}</span></td><td class="place">${esc(x[3] || "")}${x[4] ? `<span class="near">ใกล้ ${esc(x[4])} · ${esc(x[5])} ม.</span>` : ""}${x[6] ? `<span class="near">แบต ${esc(x[6])}%</span>` : ""}${steps[i] > 0 ? `<span class="near">+${dist(steps[i])} จากจุดก่อน</span>` : ""}</td></tr>`).join("")
      || '<tr><td colspan="3" class="empty">ยังไม่มีข้อมูลการเดินทาง</td></tr>';
  };
  $("backFiles").addEventListener("click", () => showView("vFiles"));
  document.querySelectorAll("[data-sheet-close]").forEach(b => b.addEventListener("click", () => showView(null)));
  $("shareFile").addEventListener("click", () => { if (A && current) A.shareFile(String(current.id), current.name); });

  // ---------- button 6: Speed alert ----------
  $("b6").addEventListener("click", () => {
    if (!A) return;
    if (!state.speedOn && !(+state.speedLimit > 0)) { toast("ใส่ความเร็วที่ต้องการให้เตือนในตั้งค่า (ปุ่ม 4) ก่อน"); }
    A.toggleSpeed();
  });

  // ---------- button 4: settings ----------
  $("b4").addEventListener("click", () => {
    renderBoot(); renderBattery();
    $("sInterval").value = String(state.intervalMin); $("sCheck").value = state.checkEvery; $("sRadius").value = state.radiusM;
    $("sSpeed").value = +state.speedLimit > 0 ? state.speedLimit : "";
    updateHint(); $("sStatus").textContent = ""; showView("vSettings"); if (A && A.linkInfo) A.linkInfo();
  });
  function updateHint() {
    const m = +$("sInterval").value * Math.max(1, +$("sCheck").value || 1);
    $("checkHint").textContent = `ถ้าหยุดอยู่ที่ใหม่ที่ยังไม่มีชื่อนานราว ${m < 60 ? m + " นาที" : (m / 60).toFixed(m % 60 ? 1 : 0) + " ชั่วโมง"} จะถามว่า "คุณอยู่ที่ไหน?" ระหว่างเดินทางจะไม่ถาม`;
  }
  ["sInterval", "sCheck"].forEach(id => $(id).addEventListener("input", updateHint));
  $("sSave").addEventListener("click", () => {
    const interval = +$("sInterval").value, check = Math.round(+$("sCheck").value), radius = Math.round(+$("sRadius").value);
    if (!(check >= 1 && check <= 999)) { $("sStatus").textContent = "จำนวนครั้งต้องอยู่ระหว่าง 1 ถึง 999"; return; }
    if (!(radius >= 5 && radius <= 50000)) { $("sStatus").textContent = "รัศมีต้องอยู่ระหว่าง 5 ถึง 50,000 เมตร"; return; }
    const speedRaw = $("sSpeed").value.trim(), speed = speedRaw === "" ? 0 : Math.round(+speedRaw);
    if (speedRaw !== "" && !(speed >= 1 && speed <= 400)) { $("sStatus").textContent = "ความเร็วต้องอยู่ระหว่าง 1 ถึง 400 กม./ชม."; return; }
    if (A) { A.setSettings(interval, check, radius); A.setSpeedLimit(speed); }
    state = { ...state, speedLimit: speed };
    state = { ...state, intervalMin: interval, checkEvery: check, radiusM: radius }; render();
    $("sStatus").textContent = state.recording ? "บันทึกแล้ว ใช้ตั้งแต่รอบการบันทึกถัดไป" : "บันทึกแล้ว";
  });

  // ---------- app update (OTA from GitHub Releases) ----------
  let latest = null;
  $("appVer").textContent = A && A.version ? A.version() : "-";
  $("checkUpd").addEventListener("click", () => {
    if (!A) { $("updState").textContent = "ตรวจหาอัปเดตได้เฉพาะในแอปบนมือถือ"; return; }
    $("checkUpd").disabled = true; $("updNow").hidden = true; $("updState").textContent = "กำลังตรวจ…";
    A.checkUpdate();
  });
  handlers.update = u => {
    $("checkUpd").disabled = false;
    if (!u) return;
    $("updBanner").hidden = !(u.available && u.url);
    if (u.available) { $("bannerVer").textContent = u.latest; }
    if (u.error) { $("updState").textContent = "ตรวจหาอัปเดตไม่สำเร็จ: " + u.error; $("updNow").disabled = false; $("updNow").textContent = "อัปเดตเลย"; return; }
    if (u.available) {
      latest = u;
      $("updState").textContent = `มีเวอร์ชันใหม่ ${u.latest}` + (u.notes ? ` · ${String(u.notes).split("\n")[0]}` : "");
      $("updNow").hidden = false; $("updNow").disabled = false; $("updNow").textContent = "อัปเดตเลย";
    } else {
      $("updState").textContent = u.message || "เป็นเวอร์ชันล่าสุดแล้ว";
    }
  };
  function startInstall() {
    if (!A || !latest || !latest.url) return;
    $("updNow").disabled = true; $("updNow").textContent = "กำลังดาวน์โหลด…";
    $("bannerBtn").disabled = true; $("bannerState").textContent = "กำลังดาวน์โหลด…";
    A.installUpdate(latest.url);
  }
  $("updNow").addEventListener("click", startInstall);
  $("bannerBtn").addEventListener("click", startInstall);
  // Check for a new version every time the app opens; Android still asks before installing.
  if (A && A.checkUpdate) A.checkUpdate();
  handlers.updateProgress = pct => {
    $("updNow").textContent = pct < 100 ? `กำลังดาวน์โหลด ${pct}%` : "ติดตั้ง";
    $("bannerState").textContent = pct < 100 ? `กำลังดาวน์โหลด ${pct}%` : "ดาวน์โหลดแล้ว กดติดตั้งในหน้าต่างที่ขึ้นมา";
    if (pct >= 100) $("bannerBtn").disabled = false;
    if (pct >= 100) { $("updNow").disabled = false; $("updState").textContent = "ดาวน์โหลดแล้ว กดติดตั้งในหน้าต่างที่ขึ้นมา"; }
  };

  // ---------- app password ----------
  let lockEnabled = false;
  function renderPw() {
    $("pwState").textContent = lockEnabled ? "ตั้งรหัสผ่านแล้ว แอปจะล็อกทุกครั้งที่ออกจากแอป" : "ยังไม่ได้ตั้งรหัสผ่าน ใครเปิดเครื่องก็เข้าแอปได้";
    $("pwCurField").hidden = !lockEnabled; $("pwRemove").hidden = !lockEnabled;
    $("pwSave").textContent = lockEnabled ? "เปลี่ยนรหัสผ่าน" : "ตั้งรหัสผ่าน";
  }
  // Lock screen: a big on-screen number pad by default, so no keyboard has to open.
  // Passwords may contain letters, so the keyboard stays one tap away; the choice is remembered.
  let padEntry = "", lockChecking = false;
  let lockKb = false;
  try { lockKb = localStorage.getItem("lockMode") === "kb"; } catch (e) {}
  function renderDots() {
    const n = padEntry.length;
    $("lockDots").innerHTML = n ? "<i></i>".repeat(Math.min(n, 12)) + (n > 12 ? ` +${n - 12}` : "") : '<span class="muted small">กดตัวเลขด้านล่าง</span>';
    $("lockDots").setAttribute("aria-label", `ใส่แล้ว ${n} ตัว`);
  }
  function setLockMode(kb) {
    lockKb = kb;
    try { localStorage.setItem("lockMode", kb ? "kb" : "pad"); } catch (e) {}
    $("lockPad").hidden = kb; $("lockKb").hidden = !kb;
    $("lockMode").textContent = kb ? "ใช้ปุ่มตัวเลขแทน" : "รหัสมีตัวอักษร? ใช้แป้นพิมพ์แทน";
    padEntry = ""; $("lockPw").value = ""; renderDots();
    if (kb && !$("lockScreen").hidden) setTimeout(() => $("lockPw").focus(), 60);
  }
  function setChecking(on) {
    lockChecking = on;
    $("lockBtn").disabled = on;
    document.querySelectorAll("#lockPad .pad-key").forEach(b => b.disabled = on);
  }
  function submitLock() {
    if (!A || lockChecking) return;
    const pw = lockKb ? $("lockPw").value : padEntry;
    if (!pw) { $("lockStatus").textContent = "ใส่รหัสผ่านก่อน"; return; }
    setChecking(true); $("lockStatus").textContent = "กำลังตรวจ…";
    A.unlockAsync(pw); // answered by the "unlocked" event
  }
  document.querySelectorAll("#lockPad .pad-key[data-d]").forEach(b => b.addEventListener("click", () => {
    if (lockChecking || padEntry.length >= 32) return;
    padEntry += b.dataset.d; $("lockStatus").textContent = ""; renderDots();
  }));
  $("padDel").addEventListener("click", () => { if (!lockChecking) { padEntry = padEntry.slice(0, -1); renderDots(); } });
  $("padOk").addEventListener("click", submitLock);
  $("lockMode").addEventListener("click", () => setLockMode(!lockKb));
  setLockMode(lockKb);
  handlers.lock = l => {
    lockEnabled = !!(l && l.enabled); renderPw();
    const show = !!(l && l.locked);
    if (show && $("lockScreen").hidden) { $("lockPw").value = ""; padEntry = ""; renderDots(); $("lockStatus").textContent = ""; }
    $("lockScreen").hidden = !show;
    if (show) { $("mAsk").hidden = true; $("mPlace").hidden = true; if (lockKb) setTimeout(() => $("lockPw").focus(), 60); }
    else pullState();
  };
  $("lockBtn").addEventListener("click", submitLock);
  handlers.unlocked = err => {
    setChecking(false);
    if (err) {
      $("lockStatus").textContent = err;
      if (lockKb) $("lockPw").select(); else { padEntry = ""; renderDots(); }
      return;
    }
    $("lockScreen").hidden = true; $("lockPw").value = ""; padEntry = ""; renderDots(); $("lockStatus").textContent = "";
    pullState();
  };
  $("lockPw").addEventListener("keydown", e => { if (e.key === "Enter" && !e.isComposing) submitLock(); });
  // A hardware or Bluetooth keyboard also works on the number pad.
  document.addEventListener("keydown", e => {
    if ($("lockScreen").hidden || lockKb) return;
    if (/^[0-9]$/.test(e.key)) { const b = document.querySelector(`#lockPad .pad-key[data-d="${e.key}"]`); if (b) b.click(); }
    else if (e.key === "Backspace") $("padDel").click();
    else if (e.key === "Enter") submitLock();
  });
  function savePw(remove) {
    if (!A) { $("pwStatus").textContent = "ใช้ได้เฉพาะในแอปบนมือถือ"; return; }
    const cur = $("pwCur").value, next = remove ? "" : $("pwNew").value;
    if (!remove) {
      if (next.length < 4) { $("pwStatus").textContent = "รหัสผ่านต้องยาวอย่างน้อย 4 ตัว"; return; }
      if (next !== $("pwNew2").value) { $("pwStatus").textContent = "รหัสผ่านใหม่ 2 ช่องไม่ตรงกัน"; return; }
    }
    $("pwStatus").textContent = "กำลังบันทึก…";
    pwRemoving = remove;
    A.changePasswordAsync(cur, next); // answered by the "pwChanged" event
  }
  let pwRemoving = false;
  handlers.pwChanged = err => {
    if (err) { $("pwStatus").textContent = err; return; }
    lockEnabled = !pwRemoving; renderPw();
    ["pwCur", "pwNew", "pwNew2"].forEach(id => $(id).value = "");
    $("pwStatus").textContent = pwRemoving ? "เอารหัสผ่านออกแล้ว" : "ตั้งรหัสผ่านแล้ว ครั้งหน้าที่เปิดแอปจะต้องใส่รหัสนี้";
  };
  $("pwSave").addEventListener("click", () => savePw(false));
  $("pwRemove").addEventListener("click", () => savePw(true));
  if (A && A.lockEnabled) { lockEnabled = A.lockEnabled(); renderPw(); }

  // ---------- button 7: saved places, names found from coordinates ----------
  const SOURCE = {
    auto: ['หาชื่อจากพิกัดให้เอง', ''],
    owner: ['ตั้งชื่อเอง', 'owner'],
    unknown: ['ยังหาชื่อไม่ได้ · จะลองใหม่เมื่อมีเน็ต', 'unknown'],
  };
  $("b7").addEventListener("click", () => {
    showView("vPlaces");
    $("plList").innerHTML = '<p class="small muted">กำลังโหลด…</p>';
    if (A && A.listPlaces) A.listPlaces(); else handlers.places({ places: [], online: false });
  });
  handlers.places = d => {
    const list = (d && d.places) || [];
    $("plOnline").textContent = d && d.online ? "" : "ตอนนี้ไม่มีอินเทอร์เน็ต ชื่อที่ยังขาดจะหาให้เองเมื่อออนไลน์";
    $("plOnline").className = d && d.online ? "small" : "small err";
    if ($("plList").querySelector("input[data-plname]:focus")) return; // do not wipe a rename being typed
    $("plList").innerHTML = list.length ? list.map(p => {
      const src = SOURCE[p.source] || SOURCE.owner;
      return `<div class="plc">
        <div class="row" style="justify-content:space-between"><b>${esc(p.name)}</b><span class="tag ${src[1]}">${esc(src[0])}</span></div>
        <span class="addr">${p.address ? esc(p.address) : '<span class="muted">ยังไม่มีที่อยู่</span>'}</span>
        <span class="small muted mono">${(+p.lat).toFixed(5)}, ${(+p.lng).toFixed(5)} · รัศมี ${Math.round(p.radiusM)} ม.</span>
        <span class="small muted">บันทึก ${esc(p.firstSaved)}${p.lookedUp ? ` · หาที่อยู่เมื่อ ${esc(p.lookedUp)}` : ""}</span>
        <div class="row"><input type="text" maxlength="60" data-plname="${p.id}" aria-label="ชื่อใหม่ของ ${esc(p.name)}" placeholder="ชื่อใหม่" style="flex:1 1 160px;width:auto">
        <button class="btn" type="button" data-plsave="${p.id}">เปลี่ยนชื่อ</button></div></div>`;
    }).join("") : '<div class="empty">ยังไม่มีสถานที่ที่จำไว้</div>';
  };
  $("plList").addEventListener("click", e => {
    const id = e.target.dataset.plsave; if (!id) return;
    const inp = $("plList").querySelector(`input[data-plname="${id}"]`), name = inp ? inp.value.trim() : "";
    if (!name) { if (inp) inp.focus(); toast("พิมพ์ชื่อใหม่ก่อน"); return; }
    if (!A) { toast("ใช้ได้เฉพาะในแอปบนมือถือ"); return; }
    inp.value = ""; inp.blur(); A.renamePlace(id, name); toast(`เปลี่ยนชื่อเป็น "${name}" แล้ว`);
  });
  $("plRetry").addEventListener("click", () => { if (A && A.retryLookups) A.retryLookups(); else toast("ใช้ได้เฉพาะในแอปบนมือถือ"); });

  // ---------- button 5: reminders (issue #8) ----------
  let reminderPlaces = [];
  $("b5").addEventListener("click", () => {
    showView("vRemind"); $("rStatus").textContent = "";
    $("rList").innerHTML = '<p class="small muted">กำลังโหลด…</p>';
    if (A && A.listReminders) A.listReminders(); else handlers.reminders({ reminders: [], places: [] });
  });
  function showKind() { const t = $("rKind").value === "time"; $("rTimeField").hidden = !t; $("rPlaceField").hidden = t; showWhere(); }
  $("rKind").addEventListener("change", showKind);

  // Pin a new place: on a map (OpenStreetMap, needs internet) or at the current position.
  let pin = null, map = null, marker = null, ring = null;
  const isPin = () => $("rWherePin").checked;
  function showWhere() {
    $("rSavedBox").hidden = isPin(); $("rPinBox").hidden = !isPin();
    if (isPin() && !$("rPlaceField").hidden) setTimeout(initMap, 30);
  }
  ["rWhereSaved", "rWherePin"].forEach(id => $(id).addEventListener("change", showWhere));
  function initMap() {
    if (map) { map.invalidateSize(); return; }
    if (!window.L) { $("rMapHint").textContent = "โหลดแผนที่ไม่ได้ ใช้ปุ่ม \"ใช้ตำแหน่งปัจจุบัน\" แทน"; $("rMap").hidden = true; return; }
    const start = state.lastAt ? [+state.lastLat, +state.lastLng] : [13.7563, 100.5018];
    map = L.map("rMap").setView(start, state.lastAt ? 16 : 11);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
    map.on("click", e => setPin(e.latlng.lat, e.latlng.lng));
  }
  function setPin(lat, lng) {
    pin = { lat, lng };
    $("rPinText").textContent = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    if (map && window.L) {
      const r = +$("rPinRadius").value || 150;
      if (!marker) { marker = L.marker([lat, lng]).addTo(map); ring = L.circle([lat, lng], { radius: r }).addTo(map); }
      else { marker.setLatLng([lat, lng]); ring.setLatLng([lat, lng]); ring.setRadius(r); }
      map.setView([lat, lng], Math.max(map.getZoom(), 16));
    }
  }
  $("rPinRadius").addEventListener("input", () => { if (ring) ring.setRadius(+$("rPinRadius").value || 150); });
  $("rHere").addEventListener("click", () => {
    if (!A || !A.currentLocation) { toast("ใช้ได้เฉพาะในแอปบนมือถือ"); return; }
    $("rHere").disabled = true; $("rPinText").textContent = "กำลังจับตำแหน่ง… (อาจใช้เวลาครึ่งนาที)";
    A.currentLocation();
  });
  handlers.here = h => {
    $("rHere").disabled = false;
    if (h && h.ok) setPin(+h.lat, +h.lng); else $("rPinText").textContent = (h && h.error) || "จับตำแหน่งไม่ได้";
  };
  handlers.reminders = d => {
    const list = (d && d.reminders) || [];
    reminderPlaces = (d && d.places) || [];
    const sel = $("rPlace"), keep = sel.value;
    sel.innerHTML = reminderPlaces.length ? reminderPlaces.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join("")
      : '<option value="">ยังไม่มีสถานที่ที่บันทึกไว้</option>';
    if (reminderPlaces.includes(keep)) sel.value = keep;
    $("rList").innerHTML = list.length ? list.map(r => `<div class="rem${r.enabled ? "" : " off"}">
        <div class="rem-main"><span class="small muted">${r.kind === "time" ? `ทุกวัน เวลา ${esc(r.time)}` : `เมื่อถึง ${esc(r.place)}${r.pinLat != null ? ` (หมุด ${Math.round(r.pinRadius)} ม.)` : ""}`}</span><b>${esc(r.text)}</b></div>
        <div class="row"><label class="small"><input type="checkbox" data-rtoggle="${r.id}" ${r.enabled ? "checked" : ""}> เปิด</label>
        <button class="btn" type="button" data-rdel="${r.id}">ลบ</button></div></div>`).join("")
      : '<div class="empty">ยังไม่มีการเตือน</div>';
  };
  $("rList").addEventListener("change", e => { const id = e.target.dataset.rtoggle; if (id && A) A.setReminderEnabled(id, e.target.checked); });
  $("rList").addEventListener("click", e => { const id = e.target.dataset.rdel; if (id && A) { A.deleteReminder(id); toast("ลบการเตือนแล้ว"); } });
  $("rAdd").addEventListener("click", () => {
    const text = $("rText").value.trim(), kind = $("rKind").value, time = $("rTime").value, place = $("rPlace").value;
    if (!text) { $("rStatus").textContent = "พิมพ์ข้อความที่จะให้เตือนก่อน"; return; }
    if (kind === "time" && !/^\d{2}:\d{2}$/.test(time)) { $("rStatus").textContent = "เลือกเวลาที่จะให้เตือน"; return; }
    if (!A) { $("rStatus").textContent = "ใช้ได้เฉพาะในแอปบนมือถือ"; return; }
    if (kind === "place" && isPin()) {
      if (!pin) { $("rStatus").textContent = "ปักหมุดบนแผนที่ หรือกด \"ใช้ตำแหน่งปัจจุบัน\" ก่อน"; return; }
      const label = $("rPinName").value.trim() || "หมุดที่ปักไว้", radius = Math.max(20, +$("rPinRadius").value || 150);
      A.addPinReminder(text, label, pin.lat, pin.lng, radius);
      $("rText").value = "";
      $("rStatus").textContent = `ตั้งเตือนเมื่อถึง ${label} (รัศมี ${radius} ม.) แล้ว ต้องเปิดการบันทึกไว้`;
      return;
    }
    if (kind === "place" && !place) { $("rStatus").textContent = "ยังไม่มีสถานที่ที่บันทึกไว้ เลือก \"ปักหมุดใหม่\" หรือตั้งชื่อสถานที่ด้วยปุ่ม 2 ก่อน"; return; }
    A.addReminder(text, kind, time, place);
    $("rText").value = "";
    $("rStatus").textContent = kind === "time" ? `ตั้งเตือนทุกวันเวลา ${time} แล้ว` : `ตั้งเตือนเมื่อถึง ${place} แล้ว (ต้องเปิดการบันทึกไว้)`;
  });
  $("rTest").addEventListener("click", () => { if (A && A.testReminder) A.testReminder($("rText").value.trim()); });

  // ---------- after a restart ----------
  function renderBoot() {
    const ok = A && A.backgroundLocation ? A.backgroundLocation() : false;
    $("bootState").textContent = ok ? "เปิดเครื่องใหม่หรืออัปเดตแอปแล้ว จะบันทึกต่อเองอัตโนมัติ"
      : "ตอนนี้ต้องกดเริ่มบันทึกเองหลังเปิดเครื่องใหม่ ถ้าอยากให้บันทึกต่อเอง ให้อนุญาตตำแหน่งแบบ \"อนุญาตตลอดเวลา\"";
    $("bootAllow").hidden = ok;
  }
  $("bootAllow").addEventListener("click", () => A && A.openAppSettings());
  function renderBattery() {
    const ok = A && A.batteryUnrestricted ? A.batteryUnrestricted() : false;
    $("batState").textContent = ok ? "Android จะไม่ปิดแอปเพื่อประหยัดแบต การบันทึกและการเตือนทำงานต่อเนื่อง"
      : "Android อาจปิดแอปตอนอยู่เบื้องหลังเพื่อประหยัดแบต ทำให้การบันทึกหยุด กดปุ่มด้านล่างแล้วเลือก \"อนุญาต\"";
    $("batAllow").hidden = ok;
  }
  $("batAllow").addEventListener("click", () => A && A.askBatteryUnrestricted && A.askBatteryUnrestricted());

  // ---------- backup, restore, older versions ----------
  // ---------- status link with GitHub ----------
  const fmtT = t => t ? new Date(t).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" }) : "ยังไม่เคย";
  let lkFilled = false;
  handlers.link = i => {
    if (!i) return;
    if (!lkFilled) { $("lkRepo").value = i.repo || ""; $("lkEvery").value = i.everyMin; lkFilled = true; }
    $("lkTokenLabel").textContent = "GitHub token (fine-grained เฉพาะ repo นี้)" + (i.hasToken ? " - มีแล้ว เว้นว่างไว้ถ้าไม่เปลี่ยน" : "");
    $("lkKeyLabel").textContent = "กุญแจเข้ารหัส (อย่างน้อย 16 ตัว ใช้ตัวอังกฤษหรือตัวเลข)" + (i.hasKey ? " - มีแล้ว เว้นว่างไว้ถ้าไม่เปลี่ยน" : "");
    $("lkState").textContent = i.ready
      ? `พร้อมใช้ ตรวจคำสั่งล่าสุด ${fmtT(i.lastCheck)} ส่งสถานะล่าสุด ${fmtT(i.lastSent)}`
      : "ยังไม่พร้อม ใส่ repo, token และกุญแจให้ครบ";
    $("lkUsage").textContent = i.usageAllowed ? "ดูเวลาใช้งาน: อนุญาตแล้ว" : "อนุญาตดูเวลาใช้งาน";
    ["lkCheck", "lkSend"].forEach(id => $(id).disabled = !i.ready);
    const ol = $("lkLog"); ol.textContent = "";
    (i.log || []).forEach(t => { const li = document.createElement("li"); li.textContent = t; ol.appendChild(li); });
    if (i.log && i.log.length && $("lkStatus").dataset.wait) { $("lkStatus").textContent = i.log[0].replace(/^\S+\s+\S+\s+/, ""); delete $("lkStatus").dataset.wait; }
  };
  handlers.linkSaved = r => {
    $("lkStatus").textContent = r && r.ok ? "บันทึกแล้ว" : `บันทึกไม่สำเร็จ: ${(r && r.error) || ""}`;
    if (r && r.ok) { $("lkToken").value = ""; $("lkKey").value = ""; }
  };
  $("lkSave").addEventListener("click", () => {
    if (!A) return;
    const every = parseInt($("lkEvery").value, 10);
    $("lkStatus").textContent = "กำลังบันทึก…";
    A.linkSave($("lkRepo").value.trim(), $("lkToken").value, $("lkKey").value, isNaN(every) ? 15 : every);
  });
  $("lkCheck").addEventListener("click", () => { if (!A) return; $("lkStatus").textContent = "กำลังตรวจ…"; $("lkStatus").dataset.wait = 1; A.linkCheck(); });
  $("lkSend").addEventListener("click", () => { if (!A) return; $("lkStatus").textContent = "กำลังส่ง…"; $("lkStatus").dataset.wait = 1; A.linkSend(); });
  $("lkUsage").addEventListener("click", () => A && A.openUsageAccess());
  $("lkClear").addEventListener("click", () => { if (A && confirm("ลบ token และกุญแจออกจากเครื่องนี้?")) A.linkClear(); });

  $("bkNow").addEventListener("click", () => { if (!A) return; $("bkStatus").textContent = "กำลังสำรอง…"; A.backupNow(); });
  handlers.backedUp = r => { $("bkStatus").textContent = r && r.ok ? `สำรองแล้วที่ ${r.path}` : `สำรองไม่สำเร็จ: ${(r && r.error) || ""}`; };
  $("bkRestore").addEventListener("click", () => { if (A) A.pickRestore(); });
  handlers.restored = msg => { $("bkStatus").textContent = msg; pullState(); };
  let olders = [], dgPick = null;
  $("dgList").addEventListener("click", () => {
    if (!A || !A.listOlderVersions) { $("dgVersions").innerHTML = '<p class="small muted">ใช้ได้เฉพาะในแอปบนมือถือ</p>'; return; }
    $("dgVersions").innerHTML = '<p class="small muted">กำลังดูรายการจาก GitHub…</p>'; A.listOlderVersions();
  });
  handlers.olderVersions = list => {
    if (!Array.isArray(list)) { $("dgVersions").innerHTML = `<p class="small">ดูรายการไม่ได้: ${esc((list && list.error) || "")}</p>`; return; }
    olders = list;
    $("dgVersions").innerHTML = list.length ? `<div class="files">${list.map((v, i) =>
      `<button type="button" data-dg="${i}"><span><b>${esc(v.version)}</b><br><span class="p">${esc(String(v.date).slice(0, 10))}</span></span><span class="small">ย้อนไปเวอร์ชันนี้</span></button>`).join("")}</div>`
      : '<p class="small muted">ไม่มีเวอร์ชันที่เก่ากว่านี้</p>';
  };
  $("dgVersions").addEventListener("click", e => {
    const b = e.target.closest("[data-dg]"); if (!b) return;
    dgPick = olders[+b.dataset.dg]; $("dgVer").textContent = dgPick.version; $("mDg").hidden = false;
  });
  $("dgGo").addEventListener("click", () => {
    if (!A || !dgPick) return;
    $("mDg").hidden = true; $("dgSteps").hidden = false; $("dgHow").hidden = true; $("dgUninstall").hidden = true;
    $("dgMsg").textContent = "เริ่มแล้ว…";
    A.prepareDowngrade(dgPick.url, dgPick.name);
  });
  handlers.downgrade = d => {
    if (!d) return;
    if (d.step === "ready") {
      $("dgMsg").textContent = `พร้อมย้อนไปเวอร์ชัน ${dgPick ? dgPick.version : ""} แล้ว ทำตามขั้นตอนนี้`;
      $("dgBackup").textContent = d.backup; $("dgFile").textContent = d.file;
      $("dgHow").hidden = false; $("dgUninstall").hidden = false;
    } else {
      $("dgMsg").textContent = d.ok ? d.message : `ทำต่อไม่ได้: ${d.message} (ข้อมูลในแอปยังอยู่ครบ)`;
    }
  };
  $("dgUninstall").addEventListener("click", () => { if (A) A.uninstallSelf(); });

  // ---------- clock ----------
  function tick() { $("clock").textContent = hm(Date.now()); }
  tick(); setInterval(tick, 10000);
  setInterval(pullState, 30000);

  pullState(); render();
})();
