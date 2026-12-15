// 梓喵圖床：背景程式（Manifest V3 service worker）
// 1. 收巴哈編輯框（content.js）送來的圖 → 壓縮 → 傳到 azu-cat → 回網址；影片分段收齊 → 上傳 → 傳封面圖 → 回播放頁和封面
//    pixiv、X 這類會擋外連的圖片網址：背景程式帶對方要的 Referer 抓下來，再當一般圖片傳（工具列小視窗的開關，預設關）
// 2. 任何網頁的圖片右鍵「傳到 azu-cat」→ 傳完複製網址或巴哈代碼
// 3. 上傳要「上傳憑證」：沒有或用完了，就開 azu-cat.com/ext/ 小視窗過真人驗證，頁面把憑證交回來（externally_connectable，只收 azu-cat.com）
// 上傳用使用者在 azu-cat.com 的登入 cookie（有登入才能選 90 天以上、永久，也會出現在網站的「我的檔案」）
import { BASE } from "./config.js";

const ORIGIN = new URL(BASE).origin;
const OK_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"];
const LONG = ["90d", "180d", "365d", "keep"];
const DEFAULTS = { hold: "", mode: "compress", edge: 1920, bahaPaste: true, rehost: false }; // hold 空白＝自動：有登入選永久、沒登入選 30 天
const VIDEO_TYPES = ["video/mp4", "video/webm"];
const MB = 1048576;
const RECENT_MAX = 50;

const fmt = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB");
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const settings = async () => ({ ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) });

// ---------- 登入狀態（/api/me；帶 azu-cat.com 的 cookie） ----------
// 每張圖都重新問一次（不快取）：剛在網站登入或登出，下一張就照新的狀態
async function getMe() {
  const r = await fetch(BASE + "/api/me", { credentials: "include", cache: "no-store" }).catch(() => null);
  if (!r || !r.ok) throw new Error(`連不上 azu-cat.com${r ? `（${r.status}）` : "，請確認網路"}`);
  return r.json();
}
// 實際要用的保存時間：沒登入不能選長期；永久或長期的全站空間滿了就退一級（圖片、影片的永久空間分開算）
function pickHold(s, me, kind = "image") {
  let h = s.hold || (me.user ? "keep" : "30d");
  if (!me.user && LONG.includes(h)) h = "30d";
  if (h === "keep" && me.keepOpen && !me.keepOpen[kind]) h = "365d";
  if (LONG.includes(h) && me.longOpen === false) h = "30d";
  return h;
}

// ---------- 上傳憑證 ----------
let waiting = null; // { promise, resolve, reject, winId, timer }
async function getTicket() {
  const { ticket } = await chrome.storage.session.get("ticket");
  if (ticket && ticket.left > 0 && ticket.exp > Date.now()) return ticket;
  return askTicket();
}
function askTicket() {
  if (waiting) return waiting.promise;
  const w = {};
  w.promise = new Promise((a, b) => { w.resolve = a; w.reject = b; });
  w.timer = setTimeout(() => endWait(new Error("5 分鐘內沒有完成真人驗證，這張圖沒有傳")), 5 * 60000);
  waiting = w;
  chrome.windows.create({ url: BASE + "/ext/", type: "popup", width: 480, height: 600, focused: true })
    .then((win) => { if (waiting === w) w.winId = win.id; else chrome.windows.remove(win.id).catch(() => {}); }) // 視窗還沒開好就取消了（例如建輪播途中關掉巴哈的視窗）：開好馬上關
    .catch(() => endWait(new Error("打不開真人驗證的小視窗")));
  return w.promise;
}
function endWait(error, ticket) {
  const w = waiting;
  if (!w) return;
  waiting = null; clearTimeout(w.timer);
  if (error) w.reject(error); else w.resolve(ticket);
  if (w.winId != null) setTimeout(() => chrome.windows.remove(w.winId).catch(() => {}), error ? 0 : 1200);
}
chrome.windows.onRemoved.addListener((id) => { if (waiting && waiting.winId === id) { waiting.winId = null; endWait(new Error("真人驗證的小視窗被關掉了，這張圖沒有傳")); } });
// azu-cat.com/ext/ 頁面交回憑證。只收本站網址傳來的（manifest 的 externally_connectable 也只開 azu-cat.com）
chrome.runtime.onMessageExternal.addListener((msg, sender, reply) => {
  if (sender.origin !== ORIGIN || !msg || msg.type !== "azucat-ticket" || typeof msg.ticket !== "string" || !/^[A-Za-z0-9]{32}$/.test(msg.ticket)) return;
  const files = Math.max(1, Math.min(100, Number(msg.files) || 1)), minutes = Math.max(1, Math.min(60, Number(msg.minutes) || 15));
  const t = { t: msg.ticket, left: files, exp: Date.now() + minutes * 60000 - 30000 };
  chrome.storage.session.set({ ticket: t }).then(() => { reply({ ok: true }); endWait(null, t); });
  return true;
});

// ---------- 壓縮（跟網站首頁同一套規則：轉 WebP、長邊最多 edge 像素；GIF、動圖、已經很小的照原檔） ----------
async function prepare(blob, mode, edge) {
  const type = blob.type || "";
  if (mode === "original") {
    if (!OK_TYPES.includes(type)) throw new Error("這種圖片格式不能照原檔傳（只收 JPG、PNG、GIF、WebP、AVIF），請在工具列小視窗改成「壓縮」");
    return { blob, note: "原檔" };
  }
  if (type === "image/gif") return { blob, note: "GIF 照原檔" };
  const head = new TextDecoder("latin1").decode(new Uint8Array(await blob.slice(0, 65536).arrayBuffer()));
  if (type === "image/webp" && head.includes("ANIM")) return { blob, note: "WebP 動圖照原檔" };
  if (type === "image/avif" && head.slice(0, 64).includes("avis")) return { blob, note: "AVIF 動圖照原檔" };
  let bmp;
  try { bmp = await createImageBitmap(blob, { imageOrientation: "from-image" }); }
  catch { if (OK_TYPES.includes(type)) return { blob, note: "沒辦法壓縮，照原檔" }; throw new Error("讀不了這張圖（只收 JPG、PNG、GIF、WebP、AVIF）"); }
  const k = Math.min(1, edge / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  let out = await c.convertToBlob({ type: "image/webp", quality: 0.85 }).catch(() => null);
  if (!out || out.type !== "image/webp") out = await c.convertToBlob({ type: "image/jpeg", quality: 0.85 }).catch(() => null);
  if (!out) { if (OK_TYPES.includes(type)) return { blob, note: "壓縮失敗，照原檔" }; throw new Error("壓縮失敗"); }
  if (out.size >= blob.size && k === 1 && type !== "image/jpeg" && OK_TYPES.includes(type)) return { blob, note: "原檔已經很小，照原檔" };
  return { blob: out, note: `壓縮 ${fmt(blob.size)} → ${fmt(out.size)}` };
}

// ---------- 上傳（一次一張排隊，憑證才不會搶著用） ----------
let chain = Promise.resolve(), jobs = 0, beat = null;
function enqueue(fn) {
  jobs++;
  // 傳圖、等真人驗證時，每 20 秒叫一次 Chrome 的 API，背景程式才不會被 Chrome 當成閒置關掉
  if (!beat) beat = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  const p = chain.then(fn);
  chain = p.catch(() => {}).finally(() => { if (--jobs === 0) { clearInterval(beat); beat = null; } });
  return p;
}
// 影片的前置檢查：要登入、大小在上限內（還沒收影片內容就先檢查，不用白傳）
async function videoCheck(size) {
  const me = await getMe();
  if (!me.user) throw new Error("傳影片要先登入 azu-cat.com（Discord、Google、LINE 都可以）：到 azu-cat.com 按上方的登入，登入後再傳一次");
  if (me.user.banned) throw new Error("這個帳號已經被停權，不能上傳");
  const max = me.limits?.video || 95 * MB;
  if (size > max) throw new Error(`影片太大：單支最大 ${fmt(max)}，可以先壓縮影片或剪短再傳`);
  return me;
}
// kind：image（照小視窗的設定壓縮）或 video（原檔，傳完再傳封面圖 cover = { blob, w, h }）
async function uploadFile(blob, onStage = () => {}, { kind = "image", cover = null, extra = {} } = {}) {
  const s = await settings();
  const me = kind === "video" ? await videoCheck(blob.size) : await getMe();
  if (me.user && me.user.banned) throw new Error("這個帳號已經被停權，不能上傳");
  const hold = pickHold(s, me, kind);
  const p = kind === "video" ? { blob, note: "影片原檔" } : await prepare(blob, s.mode, Number(s.edge) || 1920);
  const max = kind === "video" ? me.limits?.video || 95 * MB : me.limits?.image || 20 * MB;
  if (p.blob.size > max) throw new Error(`${kind === "video" ? "影片" : "圖片"}太大：最大 ${fmt(max)}${kind === "image" && s.mode === "original" ? "，請在工具列小視窗改成「壓縮」" : ""}`);
  const buf = await p.blob.arrayBuffer(), sha = hex(await crypto.subtle.digest("SHA-256", buf));
  for (let i = 0; i < 2; i++) {
    const { ticket } = await chrome.storage.session.get("ticket");
    if (!(ticket && ticket.left > 0 && ticket.exp > Date.now())) onStage("ticket");
    const tk = await getTicket();
    onStage("upload");
    const q = new URLSearchParams({ kind, hold, mode: kind === "image" && s.mode === "original" ? "original" : "compress" });
    const r = await fetch(`${BASE}/api/upload?${q}`, {
      method: "POST", credentials: "include", body: buf,
      headers: { "X-Upload-Ticket": tk.t, "X-Content-SHA256": sha, "Content-Type": p.blob.type || "application/octet-stream" },
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 403 && j.reason === "ticket") { await chrome.storage.session.remove("ticket"); continue; } // 憑證過期或用完：重新驗證一次
    await chrome.storage.session.set({ ticket: { ...tk, left: tk.left - 1 } }); // 伺服器檢查到憑證這一步就扣了，失敗也算一次
    if (!r.ok) throw new Error(j.error || (r.status >= 500 ? `azu-cat 暫時出問題（${r.status}），等一下再試` : `上傳失敗（${r.status}）`));
    const item = { id: j.id, kind, url: j.url, bbcode: j.bbcode || `[img=${j.url}]`, page: j.page, deleteUrl: j.deleteUrl, created: j.created || Date.now(), expires: j.expires ?? null, hold: j.hold, size: j.size, note: p.note, login: !!me.user, ...extra };
    if (kind === "video") {
      // 封面圖：跟網站一樣用一次性的封面憑證傳（10 分鐘內）；失敗的話只給播放頁連結
      Object.assign(item, { video: j.url, url: null, bbcode: j.page, cover: null });
      if (cover && j.coverToken) {
        onStage("cover");
        const cq = new URLSearchParams({ id: j.id }); if (cover.w && cover.h) { cq.set("w", cover.w); cq.set("h", cover.h); }
        const c = await fetch(`${BASE}/api/cover?${cq}`, { method: "POST", credentials: "include", body: cover.blob, headers: { "X-Cover-Token": j.coverToken, "Content-Type": cover.blob.type } }).catch(() => null);
        const cj = c ? await c.json().catch(() => ({})) : {};
        if (c && c.ok && cj.cover) Object.assign(item, { cover: cj.cover, bbcode: cj.bbcode });
        else item.coverError = cj.error || "封面圖上傳失敗";
      }
    }
    const { recent = [] } = await chrome.storage.local.get("recent");
    await chrome.storage.local.set({ recent: [item, ...recent.filter((x) => x.id !== item.id)].slice(0, RECENT_MAX) });
    return item;
  }
  throw new Error("真人驗證一直沒過，請再試一次");
}
// ---------- 輪播（2026-12-01）：選好的幾個檔（2～50 個，照順序）＋巴哈頁面拼好的封面圖 → POST /api/album ----------
// 沒登入傳的檔要附刪除連結證明是自己的（最近上傳記著，放標頭不放網址）；跟上傳一樣要上傳憑證（真人驗證）
const ID_RE = /^[A-Za-z0-9]{10}$/;
// stop()：巴哈的視窗在建立途中被關掉（頁面送來 albumCancel，或整個頁面斷線）→ 還沒送出建立就不送（2026-12-13）。
// onStop(f)：關掉的當下叫 f（等真人驗證時用：不等小視窗，直接收掉）。已經送出的擋不住：建好的照樣記進最近上傳，頁面那邊會說「已經建好、沒插入」
const albumStopped = () => Object.assign(new Error("已取消，輪播沒有建立"), { cancelled: true });
async function makeAlbum(ids, cover, onStage, stop = () => false, onStop = () => {}) {
  if (stop()) throw albumStopped();
  const me = await getMe();
  if (me.user && me.user.banned) throw new Error("這個帳號已經被停權，不能做輪播");
  const { recent = [] } = await chrome.storage.local.get("recent");
  const proof = ids.map((id) => recent.find((x) => x.id === id && typeof x.deleteUrl === "string")).filter(Boolean)
    .map((x) => x.deleteUrl.split("#")[1] || "").filter((s) => /^[A-Za-z0-9]{10}\.[A-Za-z0-9]{32}$/.test(s)).join(",");
  for (let i = 0; i < 2; i++) {
    const { ticket } = await chrome.storage.session.get("ticket");
    if (!(ticket && ticket.left > 0 && ticket.exp > Date.now())) onStage("ticket");
    // 等真人驗證的時候視窗被關掉：關掉驗證小視窗、輪播不建（工作是一個一個排隊做的，這時候在等憑證的只有這個輪播）
    const tk = await new Promise((ok, no) => {
      onStop(() => { if (waiting) endWait(albumStopped()); no(albumStopped()); });
      if (stop()) return no(albumStopped()); // 在這之前（查登入、讀最近上傳時）就取消了：不開驗證小視窗
      getTicket().then(ok, no);
    }).finally(() => onStop(null));
    if (stop()) throw albumStopped();
    onStage("album");
    const r = await fetch(`${BASE}/api/album?ids=${ids.join(",")}`, {
      method: "POST", credentials: "include", body: cover,
      headers: { "X-Upload-Ticket": tk.t, "Content-Type": cover.type, ...(proof ? { "X-Album-Proof": proof } : {}) },
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 403 && j.reason === "ticket") { await chrome.storage.session.remove("ticket"); continue; }
    await chrome.storage.session.set({ ticket: { ...tk, left: tk.left - 1 } });
    if (!r.ok) throw new Error(j.error || (r.status >= 500 ? `azu-cat 暫時出問題（${r.status}），等一下再試` : `做輪播失敗（${r.status}）`));
    const item = { id: j.id, kind: "album", url: j.url, cover: j.cover, page: j.page, bbcode: j.bbcode, deleteUrl: j.deleteUrl, created: j.created || Date.now(), expires: j.expires ?? null, hold: j.hold, size: cover.size, count: j.count, items: ids, login: !!me.user };
    const { recent: now = [] } = await chrome.storage.local.get("recent");
    await chrome.storage.local.set({ recent: [item, ...now.filter((x) => x.id !== item.id)].slice(0, RECENT_MAX) });
    return item;
  }
  throw new Error("真人驗證一直沒過，請再試一次");
}
// 封面用的縮圖：擴充只有 azu-cat.com 的權限，讀不到看圖網域（i.azu-cat.com）的圖，所以從 azu-cat.com/api/thumb 拿；
// 縮成 JPEG（透明的地方補白）交給巴哈頁面畫封面（訊息才不會太大）：第 1 張當大圖，長邊 1280；縮圖列的長邊 320。拿不到的回 null（頁面畫灰色格子）
const b64 = (buf) => { const u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); };
async function thumbOf(id, max = 640) {
  try {
    const r = await fetch(`${BASE}/api/thumb?id=${id}`, { credentials: "omit", cache: "no-store" });
    if (!r.ok) return null;
    const bmp = await createImageBitmap(await r.blob());
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k))), g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
    return "data:image/jpeg;base64," + b64(await (await c.convertToBlob({ type: "image/jpeg", quality: 0.85 })).arrayBuffer());
  } catch { return null; }
}

// ---------- 「我的檔案」（2026-12-09）：巴哈視窗的 azu-cat 分頁像「小屋圖片」一樣列出帳號裡全部的檔 ----------
// 用網站現有的 GET /api/mine（帶登入 cookie；伺服器只回這個帳號自己的、還沒到期的檔，一頁 50 個，沒有 id 參數可以改）
// 只回插入要用的欄位（沒有刪除連結）；沒登入回 login，讓分頁顯示登入連結
const WEB = (s) => (typeof s === "string" && /^https?:\/\/[^\s"'<>]+$/.test(s) ? s : null);
async function mineList(page) {
  const p = Number.isSafeInteger(page) && page >= 1 && page <= 10000 ? page : 1;
  const r = await fetch(`${BASE}/api/mine?page=${p}`, { credentials: "include", cache: "no-store" }).catch(() => null);
  if (!r) throw new Error("連不上 azu-cat.com，請確認網路");
  if (r.status === 401) return { login: true, loginUrl: BASE + "/" };
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !Array.isArray(j.files)) throw new Error(r.status >= 500 ? `azu-cat 暫時出問題（${r.status}），等一下再試` : `讀不到我的檔案（${r.status}）`);
  const files = j.files.filter((f) => f && ID_RE.test(f.id || "") && ["image", "video", "album"].includes(f.kind) && WEB(f.url) && WEB(f.page))
    .map((f) => ({ id: f.id, kind: f.kind, url: WEB(f.url), page: WEB(f.page), cover: WEB(f.cover), bbcode: typeof f.bbcode === "string" ? f.bbcode : null,
      created: f.created, expires: f.expires ?? null, hold: f.hold, login: true }));
  return { files, page: Number(j.page) || p, pages: Number(j.pages) || 1, total: Number(j.total) || 0 };
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (!m || m.type !== "azucat-mine" || sender.id !== chrome.runtime.id) return;
  mineList(m.page).then(reply, (e) => reply({ error: e.message }));
  return true;
});

// 輪播裡有哪些檔（2026-12-10）：編輯器裡寫「輪播 · N 張」、鉛筆重新排序、文章頁換成可以滑的輪播都用這個。
// 讀 azu-cat 自己的輪播頁（只讀 ORIGIN、代號只收 10 碼英數、8 秒逾時、不帶 cookie），從 <figure class="slide"> 拿每張的網址
const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
function albumItemsOf(html) {
  const out = [];
  for (const m of html.matchAll(/<figure class="slide">(<(img|video)\b[^>]*>)/g)) {
    const tag = m[1], attr = (k) => { const x = new RegExp(`\\s${k}="([^"]*)"`).exec(tag); return x ? WEB(unesc(x[1])) : null; };
    const src = attr("src"), id = src && (/\/([A-Za-z0-9]{10})\.[A-Za-z0-9]+$/.exec(new URL(src).pathname) || [])[1];
    if (!id) continue;
    out.push(m[2] === "img" ? { id, kind: "image", url: src } : { id, kind: "video", src, page: `${ORIGIN}/v/${id}`, cover: attr("poster") || "" });
  }
  return out;
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (!m || m.type !== "azucat-album" || sender.id !== chrome.runtime.id || typeof m.id !== "string" || !ID_RE.test(m.id)) return;
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 8000);
  fetch(`${ORIGIN}/s/${m.id}`, { signal: ac.signal, credentials: "omit" })
    .then((r) => (r.ok ? r.text() : ""))
    .then((h) => { const items = albumItemsOf(h).slice(0, 50); reply(items.length ? { n: items.length, items } : { n: null, items: [] }); }, () => reply({ n: null, items: [] }))
    .finally(() => clearTimeout(t));
  return true;
});

const holdLabel = (code) => ({ "1h": "1 小時", "6h": "6 小時", "1d": "1 天", "3d": "3 天", "7d": "7 天", "14d": "14 天", "30d": "30 天", "90d": "90 天", "180d": "半年", "365d": "1 年", keep: "永久" })[code] || code;

// 巴哈編輯框送來的檔：一個檔一條連線，回報進度（ticket＝等真人驗證、ready＝影片可以開始送、upload＝上傳中、cover＝傳封面、done、error）
//   圖片：{ dataUrl }
//   影片：{ video: { name, type, size, cover } } → 回 ready → { chunk, i }（4 MB 一段，base64）… → { end, chunks }
//   轉存：{ fetchUrl }（pixiv、X 等會擋外連的圖片網址）
//   輪播：{ album: { ids } } → 回 thumbs（前 5 張的縮圖）→ { albumCover: dataUrl }（頁面拼好的封面）→ album（建立中）、done
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "azucat-upload" || port.sender?.id !== chrome.runtime.id) return;
  let alive = true, vid = null, alb = null, quit = false, hook = null, step = Promise.resolve();
  const halt = () => { quit = true; if (hook) hook(); };
  port.onDisconnect.addListener(() => { alive = false; vid = null; halt(); });
  const say = (m) => { if (alive) port.postMessage(m); };
  const finish = (p) => p.then((item) => say({ stage: "done", item, holdLabel: holdLabel(item.hold) }), (e) => say({ stage: "error", error: e.message, cancelled: !!e.cancelled }));
  // 訊息照順序一個一個處理（影片的每一段要照順序接）
  // 取消輪播不排隊：建立中（等真人驗證）的時候 step 還沒輪到下一則，要馬上記下來
  port.onMessage.addListener((m) => { if (m && m.albumCancel === true) return halt(); step = step.then(() => onMsg(m)).catch((e) => { vid = null; say({ stage: "error", error: e.message }); }); });
  async function onMsg(m) {
    if (!m) return;
    if (typeof m.dataUrl === "string") {
      if (!m.dataUrl.startsWith("data:image/")) return say({ stage: "error", error: "這不是圖片" });
      const blob = await (await fetch(m.dataUrl)).blob();
      return finish(enqueue(() => uploadFile(blob, (stage) => say({ stage }))));
    }
    if (m.album && !alb) {
      const ids = Array.isArray(m.album.ids) ? m.album.ids : [];
      if (ids.length < 2 || ids.length > 50 || new Set(ids).size !== ids.length || !ids.every((x) => typeof x === "string" && ID_RE.test(x))) return say({ stage: "error", error: "輪播要選 2 到 50 個不重複的檔" });
      alb = ids;
      return say({ stage: "thumbs", thumbs: await Promise.all(ids.slice(0, 5).map((id, i) => thumbOf(id, i ? 320 : 1280))) });
    }
    if (alb && typeof m.albumCover === "string") {
      const ids = alb; alb = null;
      if (!/^data:image\/(webp|jpeg|png);/.test(m.albumCover)) return say({ stage: "error", error: "輪播封面圖格式不對" });
      const cover = await (await fetch(m.albumCover)).blob();
      return finish(enqueue(() => makeAlbum(ids, cover, (stage) => say({ stage }), () => quit, (f) => { hook = f; })));
    }
    if (typeof m.fetchUrl === "string") return finish(enqueue(async () => uploadFile(await fetchHot(m.fetchUrl), (stage) => say({ stage }), { extra: { from: m.fetchUrl } })));
    if (m.video && !vid) {
      const v = m.video;
      if (!VIDEO_TYPES.includes(v.type) || !Number.isSafeInteger(v.size) || v.size <= 0) return say({ stage: "error", error: "只收 MP4、WebM 影片" });
      await videoCheck(v.size);
      let cover = null;
      if (v.cover && typeof v.cover.dataUrl === "string" && /^data:image\/(webp|jpeg|png);/.test(v.cover.dataUrl)) cover = { blob: await (await fetch(v.cover.dataUrl)).blob(), w: v.cover.w, h: v.cover.h };
      vid = { type: v.type, size: v.size, cover, parts: [], got: 0 };
      return say({ stage: "ready" });
    }
    if (vid && typeof m.chunk === "string") {
      if (m.i !== vid.parts.length) { vid = null; return say({ stage: "error", error: "影片沒有照順序收到，請再試一次" }); }
      const part = new Uint8Array(await (await fetch("data:application/octet-stream;base64," + m.chunk)).arrayBuffer());
      vid.parts.push(part); vid.got += part.byteLength;
      if (vid.got > vid.size) { vid = null; return say({ stage: "error", error: "影片大小對不上，請再試一次" }); }
      return;
    }
    if (vid && m.end) {
      const v = vid; vid = null;
      if (v.got !== v.size || m.chunks !== v.parts.length) return say({ stage: "error", error: "影片沒有傳完整，請再試一次" });
      const blob = new Blob(v.parts, { type: v.type }); v.parts = null;
      return finish(enqueue(() => uploadFile(blob, (stage) => say({ stage }), { kind: "video", cover: v.cover })));
    }
  }
});

// ---------- 轉存會擋外連的圖片（pixiv、X、微博、bilibili） ----------
// 這些網站看到 Referer 不是自己的就不給圖，所以背景程式抓圖時把 Referer 換成對方網站（declarativeNetRequest，只改擴充自己發的、不屬於分頁的請求）
// 要先在工具列小視窗打開開關（同時跟 Chrome 要這幾個網域的讀取權限）；content.js、popup.js 各有一份同樣的網域清單，三邊要一起改
const HOT = [
  { host: "i.pximg.net", ref: "https://www.pixiv.net/" },
  { host: "pbs.twimg.com", ref: "https://x.com/" },
  { host: ".sinaimg.cn", ref: "https://weibo.com/" },
  { host: ".hdslb.com", ref: "https://www.bilibili.com/" },
];
const HOT_PROTO = ["https:"];
const hotOf = (u) => HOT.find((h) => (h.host.startsWith(".") ? u.hostname.endsWith(h.host) : u.hostname === h.host));
const RULE_BASE = 100;
async function refRules() {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: HOT.map((_, i) => RULE_BASE + i),
    addRules: HOT.map((h, i) => ({
      id: RULE_BASE + i, priority: 1,
      action: { type: "modifyHeaders", requestHeaders: [{ header: "referer", operation: "set", value: h.ref }] },
      condition: { requestDomains: [h.host.replace(/^\./, "")], tabIds: [chrome.tabs.TAB_ID_NONE], resourceTypes: ["xmlhttprequest", "other"] },
    })),
  });
}
async function fetchHot(src) {
  let u;
  try { u = new URL(src); } catch { throw new Error("圖片網址不對"); }
  if (!HOT_PROTO.includes(u.protocol) || !hotOf(u)) throw new Error("這個網址不在轉存清單裡");
  const { rehost } = await chrome.storage.local.get("rehost");
  if (rehost !== true) throw new Error("轉存功能沒打開：請按工具列的 azu-cat 圖示打開「轉存」");
  if (!(await chrome.permissions.contains({ origins: [`${u.protocol}//${u.host}/*`] }))) throw new Error("還沒給擴充讀這個網站的權限：請按工具列的 azu-cat 圖示，把「轉存」關掉再打開一次，在跳出的視窗按「允許」");
  await refRules();
  // X 的圖：網址帶 name=small／medium 時改抓原圖（拿不到再照原網址）
  const tries = [];
  if (u.hostname === "pbs.twimg.com" && u.searchParams.has("name") && u.searchParams.get("name") !== "orig") { const o = new URL(u); o.searchParams.set("name", "orig"); tries.push(o.href); }
  tries.push(u.href);
  for (const t of tries) {
    const r = await fetch(t, { credentials: "omit", cache: "no-store" }).catch(() => null);
    if (!r || !r.ok) continue;
    const b = await r.blob();
    if (b.type.startsWith("image/")) return b;
  }
  throw new Error("抓不到這張圖（對方網站擋住了，或圖已經刪掉）。可以先把圖存到電腦，再拖進編輯框");
}

// ---------- 右鍵選單 ----------
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "azucat-url", title: "傳到 azu-cat，複製網址", contexts: ["image"] });
    chrome.contextMenus.create({ id: "azucat-bbcode", title: "傳到 azu-cat，複製巴哈代碼", contexts: ["image"] });
  });
});
chrome.contextMenus.onClicked.addListener(onMenu);
self.azucatMenuForTest = onMenu; // 只有擴充自己的背景程式碰得到；test_ext.mjs 用來模擬按右鍵選單（自動測試按不到 Chrome 的選單）
function onMenu(info, tab) {
  if (info.menuItemId !== "azucat-url" && info.menuItemId !== "azucat-bbcode") return;
  const src = info.srcUrl || "";
  let perm = Promise.resolve(true);
  try {
    const o = new URL(src), tabOrigin = tab?.url ? new URL(tab.url).origin : "";
    // 圖片在別的網域（例如網頁放在 a.com、圖在 cdn.b.com）：擴充要那個網域的讀取權限才拿得到圖。
    // 一定要在按下選單的當下問（之後就不算使用者按的了）；已經同意過的網域不會再跳出來
    if (/^https?:$/.test(o.protocol) && o.origin !== tabOrigin && o.origin !== ORIGIN) perm = chrome.permissions.request({ origins: [o.origin + "/*"] }).catch(() => false);
  } catch {}
  const tabId = tab?.id;
  toast(tabId, "azu-cat：上傳中…");
  enqueue(async () => {
    await perm;
    if (!/^(https?:|data:image\/)/.test(src)) throw new Error("這張圖拿不到（網頁裡暫時產生的圖），請先存到電腦再傳");
    let blob;
    try {
      // 先帶 cookie 拿（要登入才看得到的圖）；網站不允許的話不帶 cookie 再拿一次
      const r = await fetch(src, { credentials: "include" }).catch(() => fetch(src, { credentials: "omit" }));
      if (!r.ok) throw new Error();
      blob = await r.blob();
    } catch { throw new Error("拿不到這張圖：網站不讓擴充讀，或沒有給擴充讀這個網站的權限。可以先把圖存到電腦，再到 azu-cat.com 上傳"); }
    if (!blob.type.startsWith("image/")) throw new Error("這個網址拿到的不是圖片");
    return uploadFile(blob, (stage) => { if (stage === "ticket") toast(tabId, "azu-cat：請在跳出的小視窗完成真人驗證"); });
  }).then(async (item) => {
    const text = info.menuItemId === "azucat-bbcode" ? item.bbcode : item.url;
    const copied = await copyText(text);
    toast(tabId, copied ? `azu-cat：傳好了，已複製${info.menuItemId === "azucat-bbcode" ? "巴哈代碼" : "網址"}（保存 ${holdLabel(item.hold)}）` : "azu-cat：傳好了，但複製失敗，請按工具列的 azu-cat 圖示複製");
  }, (e) => toast(tabId, "azu-cat：" + e.message, true));
}

// 在目前分頁右下角顯示一行字（右鍵選單按下去之後 Chrome 允許對這個分頁做一次；chrome:// 這類頁面不行就改在圖示上標字）
async function toast(tabId, text, bad) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, args: [text, !!bad], func: (t, b) => {
      let el = document.getElementById("azucat-toast");
      if (!el) { el = document.createElement("div"); el.id = "azucat-toast"; document.documentElement.appendChild(el); }
      el.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:380px;padding:8px 12px;background:#fff;color:#1d1d1f;border:1px solid #9aa0a6;border-left:4px solid " + (b ? "#b3261e" : "#2457a6") + ";border-radius:3px;font:14px/1.5 'Microsoft JhengHei',sans-serif;box-shadow:0 2px 6px rgba(0,0,0,.2)";
      el.textContent = t;
      clearTimeout(el._t); el._t = setTimeout(() => el.remove(), b ? 9000 : 5000);
    } });
  } catch {
    chrome.action.setBadgeBackgroundColor({ color: bad ? "#b3261e" : "#2457a6" });
    chrome.action.setBadgeText({ text: bad ? "!" : "OK" });
    setTimeout(() => chrome.action.setBadgeText({ text: "" }), 5000);
  }
}

// 複製到剪貼簿：背景程式不能直接複製，借一個看不見的擴充頁（offscreen）來做
async function copyText(text) {
  try {
    if (!(await chrome.offscreen.hasDocument())) await chrome.offscreen.createDocument({ url: "offscreen.html", reasons: ["CLIPBOARD"], justification: "把上傳好的圖片網址複製到剪貼簿" });
    const r = await chrome.runtime.sendMessage({ target: "offscreen", type: "copy", text });
    return !!(r && r.ok);
  } catch { return false; }
}
