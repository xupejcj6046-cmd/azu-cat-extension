// 梓喵圖床：上傳前簡易編輯（左轉、右轉、裁切、馬賽克、蓋圖案）。規格：編輯打碼規格.md（2026-12-05）
// 網站 public/editor.js 和擴充 擴充/editor.js 是「同一份檔」（test_ext 會比對），改一邊要複製到另一邊。
// 用法：
//   AzuEditor.editable(file) → Promise<string>：空字串＝可以編輯，不然是不能編輯的原因（GIF、動圖、不是圖片）
//   AzuEditor.open(file, { host, store }) → Promise<{ file, note } | null>：按「取消」回 null；讀不了圖會丟錯（訊息可以直接給人看）
//     host：不給＝蓋滿整個視窗；給一個元素＝放在那個元素裡面（擴充放在巴哈的視窗裡，巴哈會擋掉視窗外面的點擊）
//     store：「自己的圖」存哪裡：{ get(): Promise<string|null>, set(dataUrl|null): Promise<void> }；不給＝這個網站的 localStorage
// 輸出一律是 canvas 重新畫的新檔：馬賽克、圖案蓋到的地方像素真的換掉，也沒有 EXIF（拍攝地點、相機資料）。
// 做法：每個動作記成一步（轉向、裁切、馬賽克、圖案），畫面用縮小版照順序重畫；按「完成」才用原尺寸重畫一次輸出。
(() => {
  if (window.AzuEditor) return;
  const MAX_PX = 16777216; // iPhone Safari 的 canvas 上限（1600 萬像素），輸出超過就等比例縮
  const PREV = 1600, STAMP_EDGE = 512, UNDO = 30, MIN_BOX = 16;
  const OUT = { "image/jpeg": ["image/jpeg", 0.95, "jpg"], "image/png": ["image/png", undefined, "png"], "image/webp": ["image/webp", 0.95, "webp"] };
  const SIZES = [["小", 80, 8], ["中", 55, 10], ["大", 40, 12], ["特大", 25, 16]]; // 格子＝目前圖片長邊 ÷ 第二個數字，至少第三個數字（像素）
  const COLORS = [["黑", "#111111"], ["白", "#ffffff"], ["紫", "#6a3db5"]];
  const STAMPS = [["logo", "梓喵頭像"], ["cat", "貓頭"], ["paw", "貓掌"], ["bar", "長條"]];
  const RATIOS = [["自由", 0], ["1:1", 1], ["4:3", 4 / 3], ["16:9", 16 / 9], ["3:4", 3 / 4], ["9:16", 9 / 16]];
  const LKEY = "azucat.stamp";
  const LOGO = "data:image/webp;base64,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";

  // ---------- 小工具 ----------
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const canvas = (w, h) => { const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
  async function bitmapFromDataUrl(u) { // 不用 <img src=data:…>：巴哈頁面的 CSP 可能擋 data: 圖片，自己解 base64
    const i = u.indexOf(","), s = atob(u.slice(i + 1)), a = new Uint8Array(s.length);
    for (let k = 0; k < s.length; k++) a[k] = s.charCodeAt(k);
    return createImageBitmap(new Blob([a], { type: u.slice(5, u.indexOf(";")) }));
  }
  const isSafari = /^((?!chrome|chromium|crios|edg|android).)*safari/i.test(navigator.userAgent || "");
  function viaImg(file) { // 備援：<img> 一定照 EXIF 方向轉正
    return new Promise((ok, no) => {
      const u = URL.createObjectURL(file), im = new Image();
      im.onload = () => { URL.revokeObjectURL(u); ok(im); };
      im.onerror = () => { URL.revokeObjectURL(u); no(new Error("decode")); };
      im.src = u;
    });
  }
  async function decode(file) {
    if (!isSafari) { try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch {} }
    try { return await viaImg(file); } catch {}
    if (isSafari) { try { return await createImageBitmap(file); } catch {} }
    throw new Error("這個瀏覽器讀不了這張圖，不能編輯（HEIC 請把 iPhone 相機設定改成「最相容」）");
  }
  const defaultStore = {
    async get() { try { return localStorage.getItem(LKEY); } catch { return null; } },
    async set(v) { try { v ? localStorage.setItem(LKEY, v) : localStorage.removeItem(LKEY); } catch {} },
  };

  async function editable(file) {
    const t = (file && file.type) || "", n = (file && file.name) || "";
    if (t === "image/gif" || /\.gif$/i.test(n)) return "GIF 動圖不能編輯";
    if (!t.startsWith("image/") && !/\.(jpe?g|png|webp|avif|hei[cf])$/i.test(n)) return "只能編輯圖片";
    try {
      const head = new TextDecoder("latin1").decode(new Uint8Array(await file.slice(0, 65536).arrayBuffer()));
      if ((t === "image/webp" || /\.webp$/i.test(n)) && head.includes("ANIM")) return "WebP 動圖不能編輯";
      if ((t === "image/avif" || /\.avif$/i.test(n)) && head.slice(0, 64).includes("avis")) return "AVIF 動圖不能編輯";
    } catch {}
    return "";
  }

  // ---------- 馬賽克：每一格算平均色、整格塗滿（底下原本的像素不會留著） ----------
  function pixelate(c, cells, s) {
    if (!cells.length) return;
    const W = c.width, H = c.height, px = [];
    let x0 = W, y0 = H, x1 = 0, y1 = 0;
    for (const [cx, cy, cw, ch] of cells) {
      const a = clamp(Math.round(cx * s), 0, W), b = clamp(Math.round(cy * s), 0, H), e = clamp(Math.round((cx + cw) * s), 0, W), f = clamp(Math.round((cy + ch) * s), 0, H);
      if (e <= a || f <= b) continue;
      px.push([a, b, e, f]); x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, e); y1 = Math.max(y1, f);
    }
    if (!px.length) return;
    const g = c.getContext("2d", { willReadFrequently: true }), bw = x1 - x0, im = g.getImageData(x0, y0, bw, y1 - y0), d = im.data;
    for (const [a, b, e, f] of px) {
      let r = 0, gg = 0, bb = 0, al = 0, n = 0;
      for (let y = b; y < f; y++) for (let x = a, i = ((y - y0) * bw + (a - x0)) * 4; x < e; x++, i += 4) { r += d[i]; gg += d[i + 1]; bb += d[i + 2]; al += d[i + 3]; n++; }
      r = Math.round(r / n); gg = Math.round(gg / n); bb = Math.round(bb / n); al = Math.round(al / n);
      for (let y = b; y < f; y++) for (let x = a, i = ((y - y0) * bw + (a - x0)) * 4; x < e; x++, i += 4) { d[i] = r; d[i + 1] = gg; d[i + 2] = bb; d[i + 3] = al; }
    }
    g.putImageData(im, x0, y0);
  }
  function rectCells(op) { // 拉框：格子從框的左上角開始排，最後一排、一列切齊框
    const out = [], { x, y, w, h } = op.rect, k = op.cell;
    for (let yy = y; yy < y + h; yy += k) for (let xx = x; xx < x + w; xx += k) out.push([xx, yy, Math.min(k, x + w - xx), Math.min(k, y + h - yy)]);
    return out;
  }
  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    const t = L ? clamp(((px - ax) * dx + (py - ay) * dy) / L, 0, 1) : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  }
  function brushCells(op, W, H) { // 筆刷：格子對齊整張圖，格子中心在筆刷範圍內就整格塗
    const { cell: k, r, pts } = op, out = [];
    let a = Infinity, b = Infinity, e = -Infinity, f = -Infinity;
    for (const [x, y] of pts) { a = Math.min(a, x - r); b = Math.min(b, y - r); e = Math.max(e, x + r); f = Math.max(f, y + r); }
    for (let j = Math.max(0, Math.floor(b / k)); j * k < Math.min(H, f + k); j++) for (let i = Math.max(0, Math.floor(a / k)); i * k < Math.min(W, e + k); i++) {
      const cx = (i + 0.5) * k, cy = (j + 0.5) * k;
      let hit = false;
      for (let p = 0; p < pts.length && !hit; p++) { const q = pts[Math.min(p + 1, pts.length - 1)]; hit = segDist(cx, cy, pts[p][0], pts[p][1], q[0], q[1]) <= r; }
      if (hit) out.push([i * k, j * k, Math.min(k, W - i * k), Math.min(k, H - j * k)]);
    }
    return out;
  }

  // ---------- 圖案 ----------
  const ink = (col) => (col === "#ffffff" ? "#222222" : "#ffffff");
  function drawStamp(g, st, s, imgs) {
    const x = st.x * s, y = st.y * s, w = st.w * s, h = st.h * s;
    g.save();
    if (st.k === "logo" || st.k === "own") { const im = st.k === "logo" ? imgs.logo : st.im; if (im) g.drawImage(im, x, y, w, h); } // 自己的圖：用放上去時那一張（之後忘記、換圖都不影響已經蓋的）
    else if (st.k === "bar") { g.fillStyle = st.color; g.fillRect(x, y, w, h); }
    else if (st.k === "cat") { // 貓頭剪影：圓臉＋兩個耳朵（實心），眼睛用對比色
      g.fillStyle = st.color; g.beginPath();
      g.moveTo(x + w * 0.1, y + h * 0.5); g.lineTo(x + w * 0.12, y); g.lineTo(x + w * 0.42, y + h * 0.22);
      g.lineTo(x + w * 0.58, y + h * 0.22); g.lineTo(x + w * 0.88, y); g.lineTo(x + w * 0.9, y + h * 0.5); g.closePath(); g.fill();
      g.beginPath(); g.ellipse(x + w / 2, y + h * 0.6, w * 0.46, h * 0.4, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = ink(st.color); g.beginPath(); g.ellipse(x + w * 0.33, y + h * 0.58, w * 0.05, h * 0.07, 0, 0, Math.PI * 2); g.ellipse(x + w * 0.67, y + h * 0.58, w * 0.05, h * 0.07, 0, 0, Math.PI * 2); g.fill();
    } else if (st.k === "paw") { // 圓形底（實心）＋對比色的貓掌
      g.fillStyle = st.color; g.beginPath(); g.arc(x + w / 2, y + h / 2, Math.min(w, h) / 2, 0, Math.PI * 2); g.fill();
      g.fillStyle = ink(st.color); g.beginPath();
      g.ellipse(x + w * 0.5, y + h * 0.64, w * 0.2, h * 0.16, 0, 0, Math.PI * 2);
      for (const [cx, cy] of [[0.27, 0.42], [0.41, 0.3], [0.59, 0.3], [0.73, 0.42]]) { g.moveTo(x + w * cx + w * 0.07, y + h * cy); g.ellipse(x + w * cx, y + h * cy, w * 0.07, h * 0.09, 0, 0, Math.PI * 2); }
      g.fill();
    }
    g.restore();
  }

  // ---------- 照順序重畫（s＝縮放比例；完成時 s＝1） ----------
  function dims(src, ops) {
    let W = src.width, H = src.height;
    for (const op of ops) { if (op.t === "rot") [W, H] = [H, W]; else if (op.t === "crop") { W = op.w; H = op.h; } }
    return [W, H];
  }
  function replay(src, ops, s, imgs) {
    let c = canvas(src.width * s, src.height * s), W = src.width, H = src.height;
    c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
    for (const op of ops) {
      if (op.t === "rot") {
        const n = canvas(c.height, c.width), g = n.getContext("2d");
        g.translate(n.width / 2, n.height / 2); g.rotate(op.d * Math.PI / 2); g.drawImage(c, -c.width / 2, -c.height / 2);
        c = n; [W, H] = [H, W];
      } else if (op.t === "crop") {
        const n = canvas(op.w * s, op.h * s);
        n.getContext("2d").drawImage(c, op.x * s, op.y * s, op.w * s, op.h * s, 0, 0, n.width, n.height);
        c = n; W = op.w; H = op.h;
      } else if (op.t === "mosaic") pixelate(c, op.rect ? rectCells(op) : brushCells(op, W, H), s);
      else if (op.t === "stamp") drawStamp(c.getContext("2d"), op, s, imgs);
    }
    return c;
  }

  // ---------- 畫面 ----------
  const CSS = `
:host { all: initial; }
.wrap { box-sizing: border-box; display: flex; flex-direction: column; gap: 6px; padding: 10px; background: #1d1433; color: #f3edff; font: 14px/1.5 "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", system-ui, sans-serif; outline: none; }
.wrap.full { position: fixed; inset: 0; z-index: 2147483000; }
.wrap.inline { position: relative; width: 100%; height: 100%; min-height: 420px; }
.wrap * { box-sizing: border-box; }
.head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.head b { font-size: 16px; }
.hint { color: #d6c8f2; font-size: 13px; min-height: 20px; }
.stage { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; overflow: hidden; }
canvas { display: block; max-width: 100%; max-height: 100%; touch-action: none; cursor: crosshair; background: repeating-conic-gradient(#3a3050 0 25%, #2c2440 0 50%) 0 0 / 16px 16px; }
.row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.row .sep { width: 1px; align-self: stretch; background: #4d3e70; margin: 0 2px; }
.row .lab { color: #d6c8f2; font-size: 13px; }
button { font: inherit; min-height: 40px; padding: 4px 12px; border: 1px solid #c7a6ef; border-radius: 3px; background: #fff; color: #3f2475; cursor: pointer; }
button[aria-pressed=true] { background: #6a3db5; border-color: #6a3db5; color: #fff; }
button:disabled { opacity: .45; cursor: default; }
button.main { background: #6a3db5; border-color: #6a3db5; color: #fff; font-weight: 700; min-width: 88px; }
button.sw { width: 40px; padding: 0; }
.foot { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; justify-content: flex-end; }
.foot .msg { flex: 1 1 200px; color: #ffd8a8; font-size: 13px; }
@media (max-width: 520px) { .wrap { padding: 8px; } button { padding: 4px 9px; } .row .sep { display: none; } }`;
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null)); return e; };

  async function open(file, opts = {}) {
    if (!opts.host && document.querySelector('[data-azucat-editor="full"]')) return null; // 已經開著一個（鍵盤 Tab 到後面的「編輯」再按）：不開第二個
    const store = opts.store || defaultStore;
    const raw = await decode(file);
    let W0 = raw.width, H0 = raw.height, note = "";
    const k0 = W0 * H0 > MAX_PX ? Math.sqrt(MAX_PX / (W0 * H0)) : 1;
    const src = canvas(W0 * k0, H0 * k0);
    src.getContext("2d").drawImage(raw, 0, 0, src.width, src.height); raw.close?.();
    if (k0 < 1) note = `圖太大，已縮成 ${src.width}×${src.height}`;
    const imgs = { logo: null, own: null }, bitmaps = []; // bitmaps：用過的點陣圖，關掉編輯畫面時才一起釋放（已經蓋上去的圖案還要用）
    try { imgs.logo = await bitmapFromDataUrl(LOGO); bitmaps.push(imgs.logo); } catch {} // 先解好才開畫面：不然太快按「完成」，頭像會沒蓋上去
    let ownUrl = null;
    try { ownUrl = await store.get(); if (ownUrl) { imgs.own = await bitmapFromDataUrl(ownUrl); bitmaps.push(imgs.own); } } catch { ownUrl = null; imgs.own = null; }

    // 狀態
    let ops = [], live = [], sel = -1, tool = "mosaic", mode = "rect", size = 2, color = COLORS[0][1], ratio = 0, crop = null, drag = null, hist = [];
    let cache = null, s = 1;

    // 畫面
    const host = el("div"); host.dataset.azucatEditor = opts.host ? "inline" : "full";
    const root = host.attachShadow({ mode: "open" });
    const cv = el("canvas"), hint = el("div", { className: "hint" }), msg = el("div", { className: "msg", textContent: note });
    const B = (label, act, fn, extra = {}) => { const b = el("button", { type: "button", textContent: label, onclick: fn, ...extra }); b.dataset.act = act; return b; };
    const tools = el("div", { className: "row" },
      B("左轉", "rotL", () => rotate(-1)), B("右轉", "rotR", () => rotate(1)), el("span", { className: "sep" }),
      B("裁切", "crop", () => setTool("crop")), B("馬賽克", "mosaic", () => setTool("mosaic")), B("圖案", "stamp", () => setTool("stamp")), el("span", { className: "sep" }),
      B("上一步", "undo", undo), B("全部重來", "reset", reset));
    const opt = el("div", { className: "row" });
    const done = B("完成", "done", finish, { className: "main" });
    const wrap = el("div", { className: "wrap " + (opts.host ? "inline" : "full"), tabIndex: -1 },
      el("div", { className: "head" }, el("b", { textContent: "編輯圖片" }), el("span", { className: "hint", textContent: "只在這台電腦裡改，按「完成」才會換成新的圖" })),
      hint, el("div", { className: "stage" }, cv), tools, opt,
      el("div", { className: "foot" }, msg, B("取消", "cancel", () => close(null)), done));
    root.append(el("style", { textContent: CSS }), wrap);
    const mountTo = opts.host || document.body;
    const oldOverflow = document.documentElement.style.overflow;
    if (!opts.host) document.documentElement.style.overflow = "hidden";
    // 蓋滿整個視窗時，後面的頁面設 inert：按 Tab 不會跑到後面的「開始上傳」，免得還沒打碼就把原圖傳出去（2026-12-05 安全審查）
    const inerted = opts.host ? [] : [...document.body.children].filter((x) => !x.inert);
    for (const x of inerted) x.inert = true;
    mountTo.append(host);
    wrap.focus({ preventScroll: true });

    let resolve;
    const result = new Promise((r) => { resolve = r; });
    const watch = setInterval(() => { if (!host.isConnected) close(null); }, 1000); // 外面整個被拿掉（例如巴哈視窗關了）：當作取消
    function close(v) {
      clearInterval(watch);
      host.remove(); removeEventListener("resize", draw); if (!opts.host) document.documentElement.style.overflow = oldOverflow;
      for (const x of inerted) x.inert = false;
      for (const b of bitmaps) b.close?.(); cache = null;
      resolve(v);
    }

    // ---------- 重畫 ----------
    function rebuild() {
      const [W, H] = dims(src, ops);
      s = Math.min(1, PREV / Math.max(W, H));
      cache = replay(src, ops, s, imgs);
      cv.width = cache.width; cv.height = cache.height;
      draw();
    }
    const kpx = () => cv.width / Math.max(1, cv.getBoundingClientRect().width); // 一個螢幕像素＝幾個畫布像素
    function draw() {
      if (!cache) return;
      const g = cv.getContext("2d"); g.clearRect(0, 0, cv.width, cv.height); g.drawImage(cache, 0, 0);
      const k = kpx();
      for (let i = 0; i < live.length; i++) {
        const st = live[i]; drawStamp(g, st, s, imgs);
        if (i === sel) {
          g.save(); g.lineWidth = 2 * k; g.strokeStyle = "#ffcc33"; g.setLineDash([6 * k, 4 * k]); g.strokeRect(st.x * s, st.y * s, st.w * s, st.h * s);
          const hs = 14 * k; g.setLineDash([]); g.fillStyle = "#ffcc33"; g.fillRect((st.x + st.w) * s - hs / 2, (st.y + st.h) * s - hs / 2, hs, hs); g.restore();
        }
      }
      if (tool === "crop" && crop) {
        const x = crop.x * s, y = crop.y * s, w = crop.w * s, h = crop.h * s;
        g.save(); g.fillStyle = "rgba(0,0,0,.55)";
        g.fillRect(0, 0, cv.width, y); g.fillRect(0, y + h, cv.width, cv.height - y - h); g.fillRect(0, y, x, h); g.fillRect(x + w, y, cv.width - x - w, h);
        g.lineWidth = 2 * k; g.strokeStyle = "#fff"; g.strokeRect(x, y, w, h);
        g.fillStyle = "#fff"; const hs = 12 * k;
        for (const [hx, hy] of handles(crop)) g.fillRect(hx * s - hs / 2, hy * s - hs / 2, hs, hs);
        g.restore();
      }
      if (drag && drag.kind === "box") {
        const r = norm(drag.a, drag.b);
        g.save(); g.lineWidth = 2 * k; g.strokeStyle = "#ffcc33"; g.setLineDash([6 * k, 4 * k]); g.strokeRect(r.x * s, r.y * s, r.w * s, r.h * s); g.restore();
      }
      if (drag && drag.kind === "brush") {
        g.save(); g.strokeStyle = "rgba(255,204,51,.6)"; g.lineCap = g.lineJoin = "round"; g.lineWidth = drag.r * 2 * s; g.beginPath();
        drag.pts.forEach(([x, y], i) => (i ? g.lineTo(x * s, y * s) : g.moveTo(x * s, y * s))); if (drag.pts.length === 1) g.lineTo(drag.pts[0][0] * s + 0.1, drag.pts[0][1] * s);
        g.stroke(); g.restore();
      }
    }
    const norm = (a, b) => ({ x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) });
    const handles = (r) => [[r.x, r.y, "nw"], [r.x + r.w, r.y, "ne"], [r.x, r.y + r.h, "sw"], [r.x + r.w, r.y + r.h, "se"], [r.x + r.w / 2, r.y, "n"], [r.x + r.w / 2, r.y + r.h, "s"], [r.x, r.y + r.h / 2, "w"], [r.x + r.w, r.y + r.h / 2, "e"]].filter((h) => !ratio || h[2].length === 2);

    // ---------- 動作 ----------
    function push(op) { ops.push(op); hist.push("op"); if (hist.length > UNDO) hist = hist.slice(-UNDO); /* 太舊的步驟不能再「上一步」，但照樣保留 */ rebuild(); sync(); }
    function commitLive() { if (!live.length) return; for (const st of live) { ops.push({ t: "stamp", ...st }); hist.push("op"); } live = []; sel = -1; rebuild(); }
    function applyCrop() {
      if (!crop) return;
      const [W, H] = dims(src, ops), r = { x: Math.round(crop.x), y: Math.round(crop.y) };
      r.w = clamp(Math.round(crop.w), 1, W - r.x); r.h = clamp(Math.round(crop.h), 1, H - r.y);
      crop = null;
      if (r.x === 0 && r.y === 0 && r.w === W && r.h === H) return;
      ops.push({ t: "crop", ...r }); hist.push("op");
    }
    function leaveTool() { if (tool === "crop") applyCrop(); if (tool === "stamp") commitLive(); }
    function rotate(d) { leaveTool(); push({ t: "rot", d }); if (tool === "crop") startCrop(); }
    function startCrop() { const [W, H] = dims(src, ops); crop = { x: 0, y: 0, w: W, h: H }; if (ratio) fitRatio(); }
    function fitRatio() {
      const [W, H] = dims(src, ops), cx = crop.x + crop.w / 2, cy = crop.y + crop.h / 2;
      let w = crop.w, h = w / ratio; if (h > crop.h) { h = crop.h; w = h * ratio; }
      crop = { x: clamp(cx - w / 2, 0, W - w), y: clamp(cy - h / 2, 0, H - h), w, h };
    }
    function setTool(t) {
      if (t === tool) return;
      leaveTool(); tool = t; drag = null;
      if (t === "crop") startCrop();
      rebuild(); sync();
    }
    function undo() {
      if (tool === "crop" && crop) { const [W, H] = dims(src, ops); if (crop.x || crop.y || crop.w !== W || crop.h !== H) { startCrop(); draw(); return; } }
      if (live.length) { live.pop(); sel = live.length - 1; draw(); sync(); return; }
      if (!hist.pop()) return;
      ops.pop();
      if (tool === "crop") startCrop();
      rebuild(); sync();
    }
    function reset() { ops = []; live = []; sel = -1; hist = []; if (tool === "crop") startCrop(); rebuild(); sync(); }
    function cellSize() { const [W, H] = dims(src, ops), [, div, min] = SIZES[size]; return Math.max(min, Math.round(Math.max(W, H) / div)); }
    function addStamp(k) {
      if (k === "own" && !imgs.own) return pickOwn();
      const [W, H] = dims(src, ops), m = Math.min(W, H);
      let w, h;
      if (k === "bar") { w = Math.max(MIN_BOX, W * 0.35); h = Math.max(MIN_BOX, H * 0.06); }
      else if (k === "own") { const ar = imgs.own.width / imgs.own.height; w = ar >= 1 ? m * 0.3 : m * 0.3 * ar; h = w / ar; }
      else { w = h = Math.max(MIN_BOX * 2, m * 0.25); }
      live.push({ k, color, x: (W - w) / 2, y: (H - h) / 2, w, h, ...(k === "own" ? { im: imgs.own } : {}) }); sel = live.length - 1;
      draw(); sync();
    }
    function pickOwn() {
      const inp = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif,image/avif" });
      inp.onchange = async () => {
        const f = inp.files[0]; if (!f) return;
        try {
          const b = await createImageBitmap(f); const k = Math.min(1, STAMP_EDGE / Math.max(b.width, b.height));
          const c = canvas(b.width * k, b.height * k); c.getContext("2d").drawImage(b, 0, 0, c.width, c.height); b.close?.();
          const url = c.toDataURL("image/png"); // PNG：保留透明
          imgs.own = await bitmapFromDataUrl(url); bitmaps.push(imgs.own); ownUrl = url;
          let saved = true; try { await store.set(url); } catch { saved = false; }
          msg.textContent = saved ? "已存成「自己的圖」（只存在這個瀏覽器，透明的地方不會遮住底下）" : "這個瀏覽器存不了，這次可以用，下次要重選";
          addStamp("own"); buildOpts();
        } catch { msg.textContent = "讀不了這張圖，請換一張 PNG 或 JPG"; }
      };
      inp.click();
    }
    async function forgetOwn() { // 只是這個瀏覽器不再記住；圖上已經放的照樣留著（要拿掉用「刪掉這個」或「上一步」）
      imgs.own = null; ownUrl = null; try { await store.set(null); } catch {}
      msg.textContent = "已忘記自己的圖；圖上已經放的還在"; draw(); buildOpts(); sync();
    }

    // ---------- 工具的選項列 ----------
    function chip(label, act, on, fn) { const b = B(label, act, fn); b.setAttribute("aria-pressed", on ? "true" : "false"); return b; }
    function buildOpts() {
      opt.textContent = "";
      if (tool === "crop") {
        opt.append(el("span", { className: "lab", textContent: "比例" }), ...RATIOS.map(([l, r]) => chip(l, "ratio-" + l, ratio === r, () => { ratio = r; if (r) fitRatio(); buildOpts(); draw(); })),
          el("span", { className: "sep" }), B("套用裁切", "applyCrop", () => { applyCrop(); startCrop(); rebuild(); sync(); }));
        hint.textContent = "拖拉框框的四角、四邊調大小，拖框框裡面移動；按「套用裁切」或「完成」就會裁掉框外面";
      } else if (tool === "mosaic") {
        opt.append(chip("拉框", "m-rect", mode === "rect", () => { mode = "rect"; buildOpts(); }), chip("筆刷", "m-brush", mode === "brush", () => { mode = "brush"; buildOpts(); }),
          el("span", { className: "sep" }), el("span", { className: "lab", textContent: "格子" }), ...SIZES.map(([l], i) => chip(l, "size-" + l, size === i, () => { size = i; buildOpts(); })));
        hint.textContent = (mode === "rect" ? "在圖上拉一個框，框裡面就打上馬賽克" : "在圖上塗，塗到的地方打上馬賽克") + "。名字、UID 用「圖案」的長條蓋最保險";
      } else {
        opt.append(...STAMPS.map(([k, l]) => B(l, "s-" + k, () => addStamp(k))), B(imgs.own ? "自己的圖" : "＋自己的圖", "s-own", () => addStamp("own")));
        if (imgs.own) opt.append(B("換自己的圖", "own-pick", pickOwn), B("忘記自己的圖", "own-forget", forgetOwn));
        opt.append(el("span", { className: "sep" }), el("span", { className: "lab", textContent: "顏色" }),
          ...COLORS.map(([l, c]) => { const b = chip(l, "c-" + l, color === c, () => { color = c; if (sel >= 0 && live[sel].k !== "logo" && live[sel].k !== "own") live[sel].color = c; buildOpts(); draw(); }); b.className = "sw"; return b; }),
          el("span", { className: "sep" }), B("刪掉這個", "s-del", () => { if (sel >= 0) { live.splice(sel, 1); sel = live.length - 1; draw(); sync(); } }));
        hint.textContent = "點一款圖案放到圖上；拖動移動、拉右下角的黃色方塊縮放。顏色只有貓頭、貓掌、長條能換";
      }
    }
    function sync() {
      for (const b of tools.querySelectorAll("button")) if (["crop", "mosaic", "stamp"].includes(b.dataset.act)) b.setAttribute("aria-pressed", b.dataset.act === tool ? "true" : "false");
      const [cW, cH] = dims(src, ops);
      tools.querySelector('[data-act="undo"]').disabled = !hist.length && !live.length && !(tool === "crop" && crop && (crop.x || crop.y || crop.w !== cW || crop.h !== cH));
      tools.querySelector('[data-act="reset"]').disabled = !ops.length && !live.length;
      const del = opt.querySelector('[data-act="s-del"]'); if (del) del.disabled = sel < 0;
      buildOptsIfTool();
    }
    let builtFor = "";
    function buildOptsIfTool() { const key = tool + mode + size + ratio + color + !!imgs.own; if (key !== builtFor) { builtFor = key; buildOpts(); } const del = opt.querySelector('[data-act="s-del"]'); if (del) del.disabled = sel < 0; }

    // ---------- 拖拉（滑鼠、觸控都用 Pointer Events） ----------
    function at(e) { const r = cv.getBoundingClientRect(), k = cv.width / r.width; return [((e.clientX - r.left) * k) / s, ((e.clientY - r.top) * k) / s]; }
    const near = (p, x, y, tol) => Math.abs(p[0] - x) <= tol && Math.abs(p[1] - y) <= tol;
    cv.addEventListener("pointerdown", (e) => {
      if (e.button > 0) return;
      e.preventDefault(); cv.setPointerCapture(e.pointerId);
      const p = at(e), tol = (16 * kpx()) / s, [W, H] = dims(src, ops);
      if (tool === "crop" && crop) {
        const h = handles(crop).find(([x, y]) => near(p, x, y, tol));
        if (h) drag = { kind: "crop-h", h: h[2], start: { ...crop } };
        else if (p[0] >= crop.x && p[0] <= crop.x + crop.w && p[1] >= crop.y && p[1] <= crop.y + crop.h) drag = { kind: "crop-m", p, start: { ...crop } };
        else drag = null;
      } else if (tool === "mosaic") {
        const q = [clamp(p[0], 0, W), clamp(p[1], 0, H)];
        drag = mode === "rect" ? { kind: "box", a: q, b: q } : { kind: "brush", pts: [q], cell: cellSize(), r: cellSize() * 1.5 };
      } else if (tool === "stamp") {
        const cur = sel >= 0 ? live[sel] : null;
        if (cur && near(p, cur.x + cur.w, cur.y + cur.h, tol)) drag = { kind: "st-r", st: cur, ar: cur.w / cur.h };
        else {
          let i = live.length - 1; while (i >= 0 && !(p[0] >= live[i].x && p[0] <= live[i].x + live[i].w && p[1] >= live[i].y && p[1] <= live[i].y + live[i].h)) i--;
          sel = i; drag = i >= 0 ? { kind: "st-m", st: live[i], p, x: live[i].x, y: live[i].y } : null;
        }
      }
      draw(); sync();
    });
    cv.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const p = at(e), [W, H] = dims(src, ops);
      if (drag.kind === "box") drag.b = [clamp(p[0], 0, W), clamp(p[1], 0, H)];
      else if (drag.kind === "brush") { const l = drag.pts[drag.pts.length - 1], q = [clamp(p[0], 0, W), clamp(p[1], 0, H)]; if (Math.hypot(q[0] - l[0], q[1] - l[1]) >= drag.cell / 3) drag.pts.push(q); }
      else if (drag.kind === "crop-m") { const st = drag.start; crop.x = clamp(st.x + p[0] - drag.p[0], 0, W - st.w); crop.y = clamp(st.y + p[1] - drag.p[1], 0, H - st.h); }
      else if (drag.kind === "crop-h") resizeCrop(drag, p, W, H);
      else if (drag.kind === "st-m") { drag.st.x = drag.x + p[0] - drag.p[0]; drag.st.y = drag.y + p[1] - drag.p[1]; }
      else if (drag.kind === "st-r") {
        const st = drag.st; let w = Math.max(MIN_BOX, p[0] - st.x), h = Math.max(MIN_BOX, p[1] - st.y);
        if (st.k !== "bar") { h = w / drag.ar; if (h < MIN_BOX) { h = MIN_BOX; w = h * drag.ar; } }
        st.w = w; st.h = h;
      }
      draw();
    });
    function resizeCrop(d, p, W, H) {
      const st = d.start, h = d.h;
      let x0 = st.x, y0 = st.y, x1 = st.x + st.w, y1 = st.y + st.h;
      const px = clamp(p[0], 0, W), py = clamp(p[1], 0, H);
      if (h.includes("w")) x0 = Math.min(px, x1 - MIN_BOX); if (h.includes("e")) x1 = Math.max(px, x0 + MIN_BOX);
      if (h.includes("n")) y0 = Math.min(py, y1 - MIN_BOX); if (h.includes("s")) y1 = Math.max(py, y0 + MIN_BOX);
      if (ratio) { // 有比例：照寬度算高度，固定對角
        let w = x1 - x0, hh = w / ratio;
        const maxH = h.includes("n") ? st.y + st.h : H - st.y; if (hh > maxH) { hh = maxH; w = hh * ratio; }
        if (h.includes("w")) x0 = x1 - w; else x1 = x0 + w;
        if (h.includes("n")) y0 = y1 - hh; else y1 = y0 + hh;
      }
      crop = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    function endDrag() {
      if (!drag) return;
      const d = drag; drag = null;
      if (d.kind === "box") { const r = norm(d.a, d.b); if (r.w >= 2 && r.h >= 2) return push({ t: "mosaic", cell: cellSize(), rect: { x: Math.floor(r.x), y: Math.floor(r.y), w: Math.ceil(r.w), h: Math.ceil(r.h) } }); }
      else if (d.kind === "brush") return push({ t: "mosaic", cell: d.cell, r: d.r, pts: d.pts });
      draw(); sync();
    }
    cv.addEventListener("pointerup", endDrag);
    cv.addEventListener("pointercancel", endDrag);
    addEventListener("resize", draw);
    // 鍵盤：Esc 取消、Ctrl+Z 上一步、Delete 刪掉選到的圖案；不讓按鍵傳到網頁（巴哈的視窗按 Esc 會整個關掉）
    wrap.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") { e.preventDefault(); close(null); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
      else if ((e.key === "Delete" || e.key === "Backspace") && tool === "stamp" && sel >= 0) { e.preventDefault(); live.splice(sel, 1); sel = live.length - 1; draw(); sync(); }
    });
    for (const ev of ["keyup", "keypress", "paste", "copy", "cut"]) wrap.addEventListener(ev, (e) => e.stopPropagation());

    // ---------- 完成：原尺寸重畫一次，輸出新檔 ----------
    async function finish() {
      leaveTool();
      done.disabled = true; msg.textContent = "產生新的圖中…";
      try {
        const out = replay(src, ops, 1, imgs);
        const [type, q, ext] = OUT[file.type] || OUT["image/png"]; // AVIF、HEIC、其他：存成 PNG（瀏覽器不一定能輸出 AVIF）
        let blob = await new Promise((r) => out.toBlob(r, type, q));
        if (!blob || blob.type !== type) blob = await new Promise((r) => out.toBlob(r, "image/png"));
        if (!blob) throw new Error("產生新的圖失敗：請換 Chrome 或 Edge 再試");
        const e2 = blob.type === "image/png" ? "png" : ext, base = (file.name || "圖片").replace(/\.[A-Za-z0-9]{2,5}$/, "");
        const nf = new File([blob], `${base}.${e2}`, { type: blob.type, lastModified: Date.now() });
        close({ file: nf, note, width: out.width, height: out.height });
      } catch (err) { done.disabled = false; msg.textContent = err.message || "產生新的圖失敗"; }
    }

    rebuild(); buildOpts(); sync();
    requestAnimationFrame(draw); // 放進頁面後才量得到大小（控制點的大小要用）
    return result;
  }

  window.AzuEditor = { open, editable };
})();
