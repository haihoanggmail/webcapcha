// Service worker: điều phối giữa trang web (content.js) và bộ đọc AI (offscreen.html),
// quản lý bản quyền (dùng thử / kích hoạt) và kiểm tra cập nhật.
// Máy chủ duy nhất được gọi là CONFIG.apiUrl (Google Apps Script), chỉ gửi ID máy + ngày cài + phiên bản.
// Ảnh captcha không bao giờ rời khỏi máy.

importScripts("config.js");
const CONFIG = self.CAPTCHA_LOCAL_CONFIG;
const OFFSCREEN_URL = "offscreen.html";
const DEFAULTS = { enabled: true, charset: "alnum", letterCase: "keep" };
const DAY = 86400000;
// Trang dùng captcha toàn chữ IN HOA (Tổng cục Thuế: thuedientu, hoadondientu, canhan...)
const UPPERCASE_SITES = /(^|\.)gdt\.gov\.vn$/i;
// Trang thuế nhưng captcha trộn hoa/thường (vd "7Wkd8") -> để bộ đọc tự nhận theo chiều cao chữ
const MIXED_CASE_SITES = /^tracuunnt\.gdt\.gov\.vn$/i;
let creating = null;

chrome.runtime.onInstalled.addListener(async () => {
  const cur = await chrome.storage.sync.get(DEFAULTS);
  await chrome.storage.sync.set(cur);
  setupUpdateAlarm();
  checkUpdate().catch(() => {});
  license().catch(() => {});
  injectIntoOpenTabs();
});

// Sau khi cài / cập nhật / tải lại tiện ích, các tab đang mở chưa có content script -> chèn vào luôn.
async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  await Promise.all(tabs.map((t) =>
    chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ["content.js"] }).catch(() => {})
  ));
}
chrome.runtime.onStartup.addListener(() => {
  setupUpdateAlarm();
  checkUpdate().catch(() => {});
  license().catch(() => {});
});

// Những gì tiện ích tự học được về từng trang: { host: { digits, hist, case, caseFrom, caseHist } }
let learnQueue = Promise.resolve();
function learnSite(host, fn) {
  if (!host) return Promise.resolve();
  learnQueue = learnQueue.then(async () => {
    const { siteAuto = {} } = await chrome.storage.local.get("siteAuto");
    const a = siteAuto[host] || {};
    fn(a);
    siteAuto[host] = a;
    await chrome.storage.local.set({ siteAuto });
  }).catch(() => {});
  return learnQueue;
}

function errText(e) { return String(e && e.message ? e.message : e); }

function apiUrl(params) {
  const u = new URL(CONFIG.apiUrl);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  u.searchParams.set("t", Date.now());
  return u.toString();
}

async function apiGet(params) {
  if (!CONFIG.apiUrl) throw new Error("Chưa cấu hình máy chủ (config.js → apiUrl)");
  const res = await fetch(apiUrl(params), { cache: "no-store", credentials: "omit" });
  if (!res.ok) throw new Error("Máy chủ lỗi (HTTP " + res.status + ")");
  let j;
  try { j = await res.json(); } catch (e) { throw new Error("Máy chủ trả về dữ liệu lạ - kiểm tra lại quyền truy cập Web App"); }
  if (j.ok === false) throw new Error(j.error || "Máy chủ báo lỗi");
  return j;
}

// ------------------------------------------------------------ Bản quyền
// ID máy giữ nguyên khi gỡ/cài lại hoặc giải nén sang thư mục khác. Thứ tự tìm ID:
//   1. storage.sync / storage.local của tiện ích (mất khi gỡ tiện ích)
//   2. Cookie dự phòng (KHÔNG mất khi gỡ tiện ích, dùng chung cho mọi bản cài trên cùng hồ sơ Chrome)
//   3. Không còn gì -> tạo ID cố định từ phần cứng máy (cùng máy luôn ra cùng ID)
const ID_RE = /^KT-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/;
const ID_COOKIE = { url: "https://ktai-captcha-id.example.com/", name: "ktai_device" };

let identityP = null;
function identity() {
  return identityP || (identityP = (async () => {
    const keys = ["deviceId", "installAt"];
    const [sy, lo, ck] = await Promise.all([
      chrome.storage.sync.get(keys).catch(() => ({})), chrome.storage.local.get(keys), cookieGet()
    ]);
    const pick = (o) => (o && ID_RE.test(o.deviceId || "") ? o.deviceId : "");
    const deviceId = pick(sy) || pick(lo) || pick(ck) || (await hardwareId());
    const installAt = Math.min(sy.installAt || Infinity, lo.installAt || Infinity, ck.installAt || Infinity, Date.now());
    if (sy.deviceId !== deviceId || sy.installAt !== installAt) await chrome.storage.sync.set({ deviceId, installAt }).catch(() => {});
    if (lo.deviceId !== deviceId || lo.installAt !== installAt) await chrome.storage.local.set({ deviceId, installAt });
    await cookieSet(deviceId, installAt); // ghi lại mỗi lần để gia hạn cookie (Chrome giới hạn tối đa 400 ngày)
    return { deviceId, installAt };
  })().catch((e) => { identityP = null; throw e; }));
}

async function cookieGet() {
  try {
    const c = await chrome.cookies.get(ID_COOKIE);
    if (c && c.value) {
      const [deviceId, at] = c.value.split(".");
      return { deviceId, installAt: Number(at) || 0 };
    }
  } catch (e) {}
  return {};
}

async function cookieSet(deviceId, installAt) {
  try {
    await chrome.cookies.set(Object.assign({}, ID_COOKIE, {
      value: deviceId + "." + installAt, secure: true, httpOnly: true, sameSite: "strict",
      expirationDate: Math.floor(Date.now() / 1000) + 399 * 86400
    }));
  } catch (e) {}
}

// ID cố định từ thông tin phần cứng: card đồ họa, số nhân CPU, RAM, hệ điều hành, múi giờ.
async function hardwareId() {
  const parts = [];
  try {
    const p = await chrome.runtime.getPlatformInfo();
    parts.push(p.os, p.arch, p.nacl_arch);
  } catch (e) {}
  parts.push(navigator.hardwareConcurrency, navigator.deviceMemory, navigator.language,
    Intl.DateTimeFormat().resolvedOptions().timeZone);
  try {
    const gl = new OffscreenCanvas(1, 1).getContext("webgl");
    const dbg = gl && gl.getExtension("WEBGL_debug_renderer_info");
    if (dbg) parts.push(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL), gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL));
    if (gl) parts.push(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
  } catch (e) {}
  try {
    if (navigator.gpu) {
      const a = await navigator.gpu.requestAdapter();
      const i = a && (a.info || (a.requestAdapterInfo && (await a.requestAdapterInfo())));
      if (i) parts.push(i.vendor, i.architecture, i.device, i.description);
    }
  } catch (e) {}
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("KT_AI|" + parts.join("|"))));
  return formatId(hash);
}

function formatId(bytes) {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // bỏ ký tự dễ nhầm O/0, I/1
  const s = Array.from(bytes.slice(0, 12), (x) => A[x % A.length]).join("");
  return "KT-" + s.slice(0, 4) + "-" + s.slice(4, 8) + "-" + s.slice(8, 12);
}

// ---- Chữ ký số: chỉ tin kết quả do máy chủ ký (không giả được máy chủ / không sửa được dữ liệu lưu trên máy)
let pubKeyP = null;
function pubKey() {
  return pubKeyP || (pubKeyP = crypto.subtle.importKey(
    "spki", Uint8Array.from(atob(CONFIG.publicKey), (c) => c.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
}
const verified = new Map(); // sig -> true/false (đỡ phải kiểm tra lại)
async function verifyRec(rec) {
  if (!rec || typeof rec.sig !== "string") return false;
  const data = [rec.id, rec.status, rec.expires, rec.trialEnds, rec.now].join("|");
  const k = rec.sig + "#" + data;
  if (verified.has(k)) return verified.get(k);
  let ok = false;
  try {
    const sig = Uint8Array.from(atob(rec.sig), (c) => c.charCodeAt(0));
    ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", await pubKey(), sig, new TextEncoder().encode(data));
  } catch (e) { ok = false; }
  verified.set(k, ok);
  return ok;
}

// Tính trạng thái từ kết quả máy chủ gần nhất (rec, đã kiểm tra chữ ký) hoặc từ ngày cài nếu chưa có.
function evaluate(rec, ident, now) {
  if (rec && rec.id === ident.deviceId) {
    const t = Math.max(now, rec.now || 0);
    if (rec.status === "locked") return { status: "locked", until: 0, wasLicensed: rec.expires > 0 };
    if (rec.expires > t) {
      if (CONFIG.apiUrl && t - rec.now > CONFIG.offlineGraceDays * DAY) return { status: "offline", until: rec.expires };
      return { status: "licensed", until: rec.expires };
    }
    if (rec.trialEnds > t) return { status: "trial", until: rec.trialEnds, pending: !!rec.pending };
    return { status: "expired", until: 0, wasLicensed: rec.expires > 0, pending: !!rec.pending };
  }
  const trialEnds = ident.installAt + CONFIG.trialDays * DAY;
  return trialEnds > now ? { status: "trial", until: trialEnds } : { status: "expired", until: 0 };
}

function licenseMessage(lic) {
  if (lic.status === "locked") return "ID này đã bị khóa. Vui lòng liên hệ " + CONFIG.phone + " (Zalo).";
  if (lic.status === "offline") return "Không kết nối được máy chủ bản quyền đã " + CONFIG.offlineGraceDays + " ngày. Kiểm tra mạng rồi bấm \"Kiểm tra lại\".";
  const call = "Vui lòng liên hệ " + CONFIG.phone + " (Zalo), gửi ID: " + lic.id + " để nhận key kích hoạt.";
  const p = CONFIG.prices || [];
  const year = p.find((x) => x.days === 365);
  const price = p.length ? " Giá chỉ từ " + p[0].price + "/" + p[0].name + (year ? ", " + year.price + "/" + year.name : "") +
    " - bấm biểu tượng KT_AI Captcha để xem bảng giá." : "";
  if (lic.wasLicensed) return "Đã hết hạn sử dụng. " + call + price;
  return "Đã hết hạn dùng thử " + CONFIG.trialDays + " ngày. " + call + price;
}

async function saveServerRec(j, ident) {
  const rec = {
    id: String(j.id), status: String(j.status), expires: Number(j.expires) || 0, trialEnds: Number(j.trialEnds) || 0,
    now: Number(j.now) || 0, sig: String(j.sig || ""), pending: !!j.pending, checkedAt: Date.now()
  };
  if (rec.id !== ident.deviceId || !(await verifyRec(rec))) throw new Error("Phản hồi máy chủ không hợp lệ (sai chữ ký)");
  await chrome.storage.local.set({ licRec: rec });
  return rec;
}

let refreshing = null;
let lastAttempt = 0;
function refreshLicense() {
  if (!refreshing) {
    lastAttempt = Date.now();
    refreshing = (async () => {
      const ident = await identity();
      const j = await apiGet({ action: "license", id: ident.deviceId, installAt: ident.installAt, v: chrome.runtime.getManifest().version });
      return saveServerRec(j, ident);
    })().finally(() => (refreshing = null));
  }
  return refreshing;
}

// Khách nhập key -> máy chủ kiểm tra key đúng với ID máy này
async function activate(key) {
  const ident = await identity();
  const j = await apiGet({ action: "activate", id: ident.deviceId, key: String(key || "").trim(), v: chrome.runtime.getManifest().version });
  await saveServerRec(j, ident);
  return license();
}

// Trả về trạng thái bản quyền hiện tại; force = hỏi lại máy chủ ngay.
async function license({ force = false } = {}) {
  const ident = await identity();
  let { licRec: rec, maxNow = 0 } = await chrome.storage.local.get(["licRec", "maxNow"]);
  if (rec && !(await verifyRec(rec))) rec = null; // dữ liệu bị sửa tay -> bỏ
  // Không cho chỉnh lùi đồng hồ máy tính để kéo dài thời hạn
  const now = Math.max(Date.now(), maxNow);
  if (now - maxNow > 60000) chrome.storage.local.set({ maxNow: now });

  let st = evaluate(rec, ident, now);
  let error = "";
  const usable = st.status === "trial" || st.status === "licensed";
  const stale = !rec || rec.id !== ident.deviceId || Date.now() - rec.checkedAt > (CONFIG.licenseCheckMinutes || 45) * 60e3;
  // Chưa có kết quả hợp lệ từ máy chủ (mới cài, hoặc dữ liệu bị sửa) -> phải hỏi máy chủ, không tự cho dùng thử
  const noValid = !rec || rec.id !== ident.deviceId;
  if (CONFIG.apiUrl && (force || noValid || (!usable && Date.now() - lastAttempt > 15000))) {
    // Đang hết hạn: hỏi lại máy chủ ngay (tối đa 1 lần/15 giây)
    try { rec = await refreshLicense(); st = evaluate(rec, ident, now); } catch (e) { error = errText(e); }
  } else if (CONFIG.apiUrl && stale) {
    refreshLicense().then(() => license()).catch(() => {});
  }

  const lic = {
    id: ident.deviceId, status: st.status, until: st.until, wasLicensed: !!st.wasLicensed, pending: !!st.pending,
    usable: st.status === "trial" || st.status === "licensed",
    daysLeft: st.until > now ? Math.ceil((st.until - now) / DAY) : 0,
    trialDays: CONFIG.trialDays, checkedAt: rec && rec.id === ident.deviceId ? rec.checkedAt : 0,
    server: !!CONFIG.apiUrl, error
  };
  lic.message = lic.usable ? "" : licenseMessage(lic);
  const { lic: old } = await chrome.storage.local.get("lic");
  if (JSON.stringify(old) !== JSON.stringify(lic)) await chrome.storage.local.set({ lic });
  refreshBadge();
  return lic;
}

async function refreshBadge() {
  const { lic, update } = await chrome.storage.local.get(["lic", "update"]);
  if (lic && !lic.usable) {
    chrome.action.setBadgeText({ text: "!" });
    chrome.action.setBadgeBackgroundColor({ color: "#dc2626" });
    chrome.action.setTitle({ title: "KT_AI Captcha - hết hạn, liên hệ " + CONFIG.phone });
  } else {
    chrome.action.setBadgeText({ text: update && update.available ? "NEW" : "" });
    chrome.action.setBadgeBackgroundColor({ color: "#f97316" });
    chrome.action.setTitle({ title: "KT_AI Captcha" });
  }
}

// ------------------------------------------------------------ Cập nhật (qua tab "CapNhat" của Google Sheet)
// Máy chủ trả về: { version: "1.3.1", download: "https://drive.google.com/uc?export=download&id=...", notes: "..." }
function cmpVer(a, b) {
  const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

function setupUpdateAlarm() {
  // Kể cả khi chưa có máy chủ: báo hết hạn dùng thử đúng lúc
  chrome.alarms.create("check-update", { periodInMinutes: Math.min(CONFIG.checkEveryHours * 60, 360) });
  // Kiểm tra bản quyền mỗi 15 phút (chỉ thực sự hỏi máy chủ khi kết quả cũ hơn licenseCheckMinutes)
  // -> bấm Khóa trên Sheet thì máy khách bị chặn trong vòng tối đa ~1 giờ.
  chrome.alarms.create("check-license", { periodInMinutes: 15 });
}
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "check-update") {
    if (CONFIG.apiUrl) checkUpdate().catch(() => {});
    license().catch(() => {});
  } else if (a.name === "check-license") {
    license().catch(() => {});
  }
});

async function checkUpdate() {
  const info = await apiGet({ action: "version" });
  const current = chrome.runtime.getManifest().version;
  const update = {
    checkedAt: Date.now(),
    current,
    latest: String(info.version || current),
    download: String(info.download || ""),
    notes: String(info.notes || ""),
    available: cmpVer(info.version, current) > 0
  };
  await chrome.storage.local.set({ update });
  refreshBadge();
  return update;
}

async function ensureOffscreen() {
  const ctx = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
  });
  if (ctx.length) return;
  if (!creating) {
    creating = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_URL,
        reasons: ["WORKERS"],
        justification: "Chạy mô hình nhận dạng captcha cục bộ bằng WebAssembly"
      })
      .catch((e) => {
        if (!String(e).includes("Only a single offscreen")) throw e;
      })
      .finally(() => (creating = null));
  }
  await creating;
}

function siteOf(host) {
  // So khớp theo 2 nhãn cuối, hoặc 3 nhãn nếu là *.gov.vn / *.com.vn ...
  const p = String(host).toLowerCase().split(".");
  const n = p.length >= 3 && ["gov", "com", "edu", "net", "org"].includes(p[p.length - 2]) ? 3 : 2;
  return p.slice(-n).join(".");
}

async function fetchAsDataUrl(url) {
  const res = await fetch(url, { credentials: "include", cache: "no-store" });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const blob = await res.blob();
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return "data:" + (blob.type || "image/png") + ";base64," + btoa(bin);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === "offscreen") return; // tin dành cho offscreen

  if (msg.type === "CHECK_UPDATE") {
    checkUpdate()
      .then((update) => sendResponse({ ok: true, update }))
      .catch((e) => sendResponse({ ok: false, error: errText(e) }));
    return true;
  }

  if (msg.type === "LICENSE") {
    license({ force: !!msg.force })
      .then((lic) => sendResponse({ ok: true, lic }))
      .catch((e) => sendResponse({ ok: false, error: errText(e) }));
    return true;
  }

  if (msg.type === "ACTIVATE") {
    activate(msg.key)
      .then((lic) => sendResponse({ ok: true, lic }))
      .catch((e) => sendResponse({ ok: false, error: errText(e) }));
    return true;
  }

  if (msg.type === "LEARN") {
    let host = "";
    try { host = new URL((sender.tab && sender.tab.url) || sender.url || "").hostname; } catch (e) {}
    learnSite(host, (a) => {
      if (msg.case === "upper" || msg.case === "lower") { a.case = msg.case; a.caseFrom = "user"; }
      if (msg.digits === true) a.digits = true;
      if (msg.digits === false) { a.digits = false; a.hist = []; }
    }).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === "OCR") {
    (async () => {
      const lic = await license();
      if (!lic.usable) return { ok: false, code: "LICENSE", error: lic.message };
      const settings = await chrome.storage.sync.get(DEFAULTS);
      const hint = msg.hint || {};
      let host = "";
      try { host = new URL((sender.tab && sender.tab.url) || sender.url || "").hostname; } catch (e) {}
      const { siteAuto = {} } = await chrome.storage.local.get("siteAuto");
      const auto = siteAuto[host] || {};
      // Bộ ký tự: người dùng chọn riêng > ô nhập chỉ cho số > trang đã tự nhận là toàn số
      let charsetMode = settings.charset;
      if (charsetMode === "alnum" && (hint.digits || auto.digits)) charsetMode = "digits";
      let dataUrl = msg.dataUrl;
      if (!dataUrl && msg.url) {
        // Chỉ tải lại ảnh nếu cùng site với trang đang mở
        const pageHost = new URL(sender.url || (sender.tab && sender.tab.url) || "about:blank").hostname;
        if (siteOf(new URL(msg.url).hostname) !== siteOf(pageHost)) throw new Error("Ảnh không cùng nguồn với trang");
        dataUrl = await fetchAsDataUrl(msg.url);
      }
      await ensureOffscreen();
      const res = await chrome.runtime.sendMessage({
        target: "offscreen",
        type: "OCR",
        dataUrl,
        charset: charsetMode
      });
      if (!res || !res.ok) throw new Error((res && res.error) || "Bộ đọc không phản hồi");
      let text = res.text;
      // Chữ hoa/thường, theo thứ tự ưu tiên:
      //   chọn riêng cho trang > ô nhập tự IN HOA/thường > đã học được ở trang này > cài chung > trang thuế > đo chiều cao chữ
      const { siteCase = {} } = await chrome.storage.sync.get("siteCase");
      let mode = siteCase[host] || (hint.upper ? "upper" : hint.lower ? "lower" : "") ||
        (auto.caseFrom === "user" ? auto.case : "") ||
        (settings.letterCase !== "keep" ? settings.letterCase : auto.case || "keep");
      if (mode === "keep" && UPPERCASE_SITES.test(host) && !MIXED_CASE_SITES.test(host)) mode = "upper";
      if (mode === "keep" && res.auto) text = res.auto;
      if (mode === "upper") text = text.toUpperCase();
      if (mode === "lower") text = text.toLowerCase();

      // Tự học theo trang (không cần chỉnh tay):
      //  - 5/6 lần gần nhất đọc ra toàn số -> trang này chỉ dùng số (đọc chính xác hơn: 0 không thành O, 1 không thành I)
      //  - 4 lần liền đo chiều cao chữ đều ra IN HOA (hoặc đều thường) -> nhớ kiểu chữ của trang
      if (host && settings.charset === "alnum") {
        learnSite(host, (a) => {
          if (charsetMode === "alnum" && res.text.length >= 3) {
            a.hist = (a.hist || []).concat(/^\d+$/.test(res.text) ? 1 : 0).slice(-6);
            if (a.hist.length >= 5 && a.hist.reduce((x, y) => x + y, 0) >= 5) a.digits = true;
          }
          if (a.caseFrom !== "user" && res.auto && /[a-z]/i.test(res.auto)) {
            const c = res.auto === res.auto.toUpperCase() ? "U" : res.auto === res.auto.toLowerCase() ? "L" : "M";
            a.caseHist = (a.caseHist || []).concat(c).slice(-4);
            if (a.caseHist.length === 4 && a.caseHist.every((x) => x === "U")) { a.case = "upper"; a.caseFrom = "auto"; }
            else if (a.caseHist.length === 4 && a.caseHist.every((x) => x === "L")) { a.case = "lower"; a.caseFrom = "auto"; }
            else if (c === "M" && a.caseFrom === "auto") { delete a.case; delete a.caseFrom; } // captcha trộn hoa/thường
          }
        }).catch(() => {});
      }
      const { count = 0 } = await chrome.storage.local.get("count");
      await chrome.storage.local.set({
        count: count + 1,
        last: { text, at: Date.now(), ms: res.ms, host: sender.url ? new URL(sender.url).hostname : "" }
      });
      return { ok: true, text };
    })()
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: errText(e) }));
    return true;
  }
});
