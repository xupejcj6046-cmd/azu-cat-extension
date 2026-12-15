// 梓喵圖床：巴哈哈啦區（forum.gamer.com.tw）的發文、回文、留言框
// 在編輯框貼上截圖、拖進圖片或影片檔，或按工具列的「azu-cat 傳圖」→ 交給背景程式傳到 azu-cat → 插回游標位置
//   舊版編輯器（post1.php）一般模式（iframe#editor）：插入圖片（巴哈送出時會變成 [img=網址]）
//   舊版編輯器原始碼模式（textarea#source）：插入 [img=網址]
//   新版編輯器（/post/板號、/post/板號/reply/文章號，ProseMirror 的 div.ProseMirror）：插入圖片
//   其他文字框（留言等）：插入網址
//   影片（MP4、WebM）：插入「帶播放鍵的封面圖，點下去連到播放頁」，跟網站的巴哈代碼 [url=播放頁][img=封面][/url] 一樣
// 上傳時先在游標位置放「azu-cat 上傳中…」，傳好換成圖片；失敗就拿掉佔位字、右下角說原因
// 做法參考 Greasy Fork 的「巴哈姆特論壇區剪貼簿圖片上傳補丁」（jtdjdu6868），只是改傳到 azu-cat
(() => {
  if (window.__azucatHooked) return;
  window.__azucatHooked = true;

  let on = true, rehost = false; // 工具列小視窗的兩個開關：巴哈編輯框自動上傳、會擋外連的圖片網址自動轉存
  chrome.storage.local.get(["bahaPaste", "rehost"]).then((r) => { on = r.bahaPaste !== false; rehost = r.rehost === true; }).catch(() => {});
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== "local") return;
    if (c.bahaPaste) on = c.bahaPaste.newValue !== false;
    if (c.rehost) rehost = c.rehost.newValue === true;
  });

  // ---------- 右下角的提示（可以有第二行，例如轉存的提醒） ----------
  let toastEl = null, toastTimer = 0;
  function toast(text, bad, stay) {
    if (!toastEl || !toastEl.isConnected) {
      toastEl = document.createElement("div");
      toastEl.setAttribute("role", "status");
      document.documentElement.appendChild(toastEl);
    }
    toastEl.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:400px;padding:8px 12px;background:#fff;color:#1d1d1f;border:1px solid #9aa0a6;border-left:4px solid " + (bad ? "#b3261e" : "#2457a6") + ";border-radius:3px;font:14px/1.5 'Microsoft JhengHei',sans-serif;box-shadow:0 2px 6px rgba(0,0,0,.2);white-space:pre-line";
    toastEl.textContent = text;
    clearTimeout(toastTimer);
    if (stay !== true) toastTimer = setTimeout(() => { toastEl && toastEl.remove(); }, typeof stay === "number" ? stay : bad ? 9000 : text.includes("\n") ? 9000 : 4000); // stay：true＝不自己消失、數字＝停幾毫秒
  }

  // ---------- 從剪貼簿、拖放、選檔拿圖片和影片 ----------
  const VIDEO_MAX = 95 * 1048576; // 跟網站一樣（伺服器還會再檢查一次）
  const isVideo = (f) => /^video\/(mp4|webm)$/.test(f.type) || (!f.type && /\.(mp4|webm)$/i.test(f.name || ""));
  const isImage = (f) => f.type.startsWith("image/");
  function filesFrom(dt, paste) {
    if (!dt) return [];
    // 從 Word、Excel、網頁複製「文字」時，剪貼簿常常也附一張圖；有文字就照巴哈原本的貼法，不上傳
    if (paste && (dt.getData("text/plain") || "").trim()) return [];
    const list = paste ? [...dt.items].filter((i) => i.kind === "file").map((i) => i.getAsFile()) : [...dt.files];
    return list.filter((f) => f && (isImage(f) || isVideo(f)));
  }
  const hasFiles = (dt) => !!dt && [...dt.types].includes("Files");

  // 會擋外連的圖片網址（pixiv、X、微博、bilibili）：直接貼網址，巴哈上看到的會是破圖，所以轉存到 azu-cat
  // 背景程式另外有一份同樣的清單（還附上各站要的 Referer），兩邊要一起改
  const HOT_PROTO = ["https:"];
  const HOT_HOSTS = ["i.pximg.net", "pbs.twimg.com", ".sinaimg.cn", ".hdslb.com"];
  const isHot = (s) => {
    try { const u = new URL(s); return HOT_PROTO.includes(u.protocol) && HOT_HOSTS.some((h) => (h.startsWith(".") ? u.hostname.endsWith(h) : u.hostname === h)); } catch { return false; }
  };
  function hotFrom(dt) {
    if (!dt) return [];
    const plain = (dt.getData("text/plain") || "").trim();
    let urls = plain ? plain.split(/\s+/) : (dt.getData("text/uri-list") || "").split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#"));
    if (!urls.length) { // 只有 HTML（從網頁拖一張圖、複製圖片）：拿裡面的圖片網址
      const html = dt.getData("text/html") || "";
      urls = [...html.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1].replace(/&amp;/g, "&"));
    }
    return urls.length && urls.length <= 20 && urls.every(isHot) ? urls : [];
  }

  // ---------- 記住游標位置 ----------
  function caretOf(t, e) {
    if (t.kind === "pm") {
      const sel = document.getSelection();
      const r = e && e.type === "drop" && document.caretRangeFromPoint ? document.caretRangeFromPoint(e.clientX, e.clientY) : sel && sel.rangeCount && t.el.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
      return { range: r };
    }
    if (t.kind === "rte") {
      const sel = t.doc.getSelection();
      const r = e && e.type === "drop" && t.doc.caretRangeFromPoint ? t.doc.caretRangeFromPoint(e.clientX, e.clientY) : sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
      return { range: r };
    }
    return { a: t.el.selectionStart ?? t.el.value.length, b: t.el.selectionEnd ?? t.el.value.length };
  }

  // ---------- 要插進去的東西 ----------
  // 巴哈新版的圖片只收 jpg、png、gif、webp 結尾的網址，其他的照網址貼上（巴哈會變成連結）
  const IMG_URL = /^https?:\/\/[^\s"'<>?]+\.(?:jpe?g|gif|png|webp)$/i;
  const attr = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  // 影片、輪播（2026-12-01）一樣：封面圖點下去連到播放頁／輪播頁，下一行再放一次網址
  const linked = (item) => item.kind === "video" || item.kind === "album";
  function htmlOf(item) {
    if (linked(item)) {
      const page = attr(item.page);
      return item.cover ? `<a href="${page}"><img src="${attr(item.cover)}"></a><br><a href="${page}">${page}</a>` : `<a href="${page}">${page}</a>`;
    }
    return IMG_URL.test(item.url) ? `<img src="${attr(item.url)}">` : null;
  }
  const textOf = (t, item) => linked(item) ? (t.kind === "source" ? item.bbcode : item.page) : (t.kind === "source" ? item.bbcode : item.url);
  // 新版編輯器貼上時附的純文字：巴哈看到純文字是一般網址，會自己插成連結、不管 HTML（封面圖就不見了），影片、輪播所以留空
  const pmText = (item) => linked(item) ? "" : item.url;

  // 新版編輯器：ProseMirror 自己管文件內容，直接改畫面會被它蓋掉。
  // 做法是做一個「貼上」事件交給它，跟使用者自己貼上一樣，由它自己插入（圖片節點、文字、連結）
  const tick = (ms) => new Promise((r) => setTimeout(r, ms));
  const pmEl = (t) => { if (!t.el.isConnected) t.el = document.querySelector('.ProseMirror[contenteditable="true"]') || t.el; return t.el; }; // 巴哈重畫編輯器時換新的
  async function pmPaste(t, range, html, plain) {
    const root = pmEl(t), sel = document.getSelection();
    root.focus({ preventScroll: true });
    if (range && root.contains(range.startContainer)) { sel.removeAllRanges(); sel.addRange(range); }
    await tick(30); // 讓 ProseMirror 讀到游標位置（selectionchange 是非同步的）
    const dt = new DataTransfer();
    if (html) dt.setData("text/html", html);
    dt.setData("text/plain", plain);
    root.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })); // 自己做的事件 isTrusted=false，handle() 不會再接
    await tick(30);
    return sel.rangeCount && root.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
  }

  // 直接插入（最近上傳選單用）
  async function insert(t, caret, item) {
    if (t.kind === "pm") {
      caret.range = await pmPaste(t, caret.range, htmlOf(item), pmText(item));
    } else if (t.kind === "rte") {
      const d = t.doc, sel = d.getSelection();
      rteFocus(t, caret);
      d.execCommand("insertHTML", false, htmlOf(item) || attr(item.url));
      caret.range = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    } else {
      areaInsert(t, caret, textOf(t, item));
    }
    document.dispatchEvent(new CustomEvent("azucat-inserted")); // page.js 請巴哈重新抓文章縮圖
  }
  function rteFocus(t, caret) {
    const d = t.doc, sel = d.getSelection();
    d.defaultView.focus(); d.body.focus();
    if (caret.range && d.contains(caret.range.startContainer)) { sel.removeAllRanges(); sel.addRange(caret.range); }
    else if (!sel.rangeCount || !d.body.contains(sel.anchorNode)) { const r = d.createRange(); r.selectNodeContents(d.body); r.collapse(false); sel.removeAllRanges(); sel.addRange(r); } // 沒點過編輯框：放在最後面
  }
  function areaInsert(t, caret, text) {
    const el = t.el, v = el.value;
    const a = Math.min(caret.a, v.length), b = Math.min(caret.b, v.length);
    el.focus(); el.setSelectionRange(a, b);
    let ok = false;
    try { ok = document.execCommand("insertText", false, text); } catch {}
    if (!ok || el.value === v) { el.setRangeText(text, a, b, "end"); el.dispatchEvent(new Event("input", { bubbles: true })); }
    caret.a = caret.b = el.selectionEnd;
  }

  // ---------- 佔位字「azu-cat 上傳中…」：先放、傳好換成圖、失敗拿掉 ----------
  const PH = "azu-cat 上傳中…";
  const labelOf = (i, n) => PH + (n > 1 ? `(${i + 1}/${n})` : "");
  async function placeSlots(t, caret, labels) {
    if (t.kind === "pm") {
      caret.range = await pmPaste(t, caret.range, null, labels.join(" "));
    } else if (t.kind === "rte") {
      rteFocus(t, caret);
      t.doc.execCommand("insertText", false, labels.join(" "));
    } else {
      const v = t.el.value, a = Math.min(caret.a, v.length);
      areaInsert(t, caret, (t.kind === "text" && a > 0 && v[a - 1] !== "\n" ? "\n" : "") + labels.join("\n"));
    }
  }
  // 在編輯框裡找佔位字（同一段字只會在一個文字節點裡；單張的佔位字後面不能接「(」，免得認到多張那批的）
  function findText(root, label) {
    const d = root.ownerDocument, w = d.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      let i = n.data.indexOf(label);
      while (i >= 0 && n.data[i + label.length] === "(") i = n.data.indexOf(label, i + 1);
      if (i >= 0) { const r = d.createRange(); r.setStart(n, i); r.setEnd(n, i + label.length); return r; }
    }
    return null;
  }
  function findArea(v, label) {
    let i = v.indexOf(label);
    while (i >= 0 && v[i + label.length] === "(") i = v.indexOf(label, i + 1);
    return i;
  }
  // 換成圖（item 是 null 就是拿掉）。找不到佔位字（被刪掉了）回 false
  async function fillSlot(t, label, item) {
    if (t.kind === "pm") {
      const root = pmEl(t), r = findText(root, label);
      if (!r) return false;
      // 先刪掉佔位字、游標收成一點再貼：巴哈（tiptap）選取文字時貼上網址，會把選取的字變成連結，而不是換成圖
      const sel = document.getSelection();
      root.focus({ preventScroll: true }); sel.removeAllRanges(); sel.addRange(r);
      await tick(30);
      document.execCommand("delete"); // ProseMirror 會把這次刪除當成使用者按 Delete
      await tick(30);
      if (item) await pmPaste(t, null, htmlOf(item), pmText(item));
    } else if (t.kind === "rte") {
      // 舊版編輯器是一般的可編輯 iframe，直接換掉那段字就好（巴哈送出時才讀內容）
      const r = t.doc.body && findText(t.doc.body, label);
      if (!r) return false;
      r.deleteContents();
      if (item) r.insertNode(r.createContextualFragment(htmlOf(item) || attr(item.url)));
    } else {
      const el = t.el, i = findArea(el.value, label);
      if (i < 0) return false;
      let a = i, b = i + label.length;
      if (!item && el.value[b] === "\n") b++; // 拿掉時連換行一起拿掉
      else if (!item && a > 0 && el.value[a - 1] === "\n") a--;
      // 游標自己算：在佔位字後面的跟著挪、在佔位字裡面的放到換上去的字後面（setRangeText 的 "preserve" 會把整段選起來）
      const s0 = el.selectionStart, e0 = el.selectionEnd, txt = item ? textOf(t, item) : "", delta = txt.length - (b - a);
      const adj = (x) => (x >= b ? x + delta : x > a ? a + txt.length : x);
      el.setRangeText(txt, a, b);
      el.setSelectionRange(adj(s0), adj(e0));
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (item) document.dispatchEvent(new CustomEvent("azucat-inserted"));
    return true;
  }

  // ---------- 交給背景程式上傳（一個檔一條連線） ----------
  const readUrl = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error("讀不了這個檔案")); r.readAsDataURL(f); });
  function connect(onMsg, onFail) {
    let port;
    try { port = chrome.runtime.connect({ name: "azucat-upload" }); }
    catch { throw new Error("擴充功能剛更新過，請重新整理這一頁再試"); }
    port.onMessage.addListener(onMsg);
    port.onDisconnect.addListener(() => onFail(new Error("擴充功能剛更新過或被關掉了，請重新整理這一頁再試")));
    return port;
  }
  // job：{ file } 或 { url }（轉存別站的圖）
  function send(job, onStage) {
    return new Promise((res, rej) => {
      let done = false, port;
      const fin = (f, v) => { if (done) return; done = true; try { port.disconnect(); } catch {} f(v); };
      try {
        port = connect((m) => {
          if (m.stage === "done") fin(res, m);
          else if (m.stage === "error") fin(rej, new Error(m.error));
          else if (m.stage === "ready") pushVideo(port, job.file, onStage).catch((e) => fin(rej, e));
          else onStage(m.stage, m);
        }, (e) => fin(rej, e));
      } catch (e) { return rej(e); }
      if (job.url) port.postMessage({ fetchUrl: job.url });
      else if (isVideo(job.file)) makeCover(job.file).then((c) => port.postMessage({ video: { name: job.file.name, type: job.file.type || (/\.webm$/i.test(job.file.name) ? "video/webm" : "video/mp4"), size: job.file.size, cover: c } })).catch((e) => fin(rej, e));
      else readUrl(job.file).then((dataUrl) => port.postMessage({ dataUrl })).catch((e) => fin(rej, e));
    });
  }
  // 影片很大，一次傳不過去（擴充內部訊息最多 64 MB），切成 4 MB 一段送給背景程式
  const CHUNK = 4 * 1048576;
  async function pushVideo(port, file, onStage) {
    const n = Math.max(1, Math.ceil(file.size / CHUNK));
    for (let i = 0; i < n; i++) {
      const d = await readUrl(file.slice(i * CHUNK, (i + 1) * CHUNK));
      port.postMessage({ chunk: d.slice(d.indexOf(",") + 1), i });
      onStage("read", { pct: Math.round(((i + 1) / n) * 100) });
    }
    port.postMessage({ end: true, chunks: n });
  }

  // ---------- 影片封面：截一格畫面、疊播放鍵（跟網站首頁同一套；讀不了畫面就用深灰底＋播放鍵） ----------
  const COVER_EDGE = 1280, COVER_MAX = 1048576;
  function waitEv(el, ev, ms) { return new Promise((ok, no) => { const t = setTimeout(() => no(new Error("timeout")), ms); el.addEventListener(ev, () => { clearTimeout(t); ok(); }, { once: true }); el.addEventListener("error", () => { clearTimeout(t); no(new Error("decode")); }, { once: true }); }); }
  async function seekTo(v, t) { if (Math.abs(v.currentTime - t) < 0.001 && !v.seeking && v.readyState >= 2) return; const p = waitEv(v, "seeked", 15000); v.currentTime = t; await p; }
  function withPlay(c) {
    const g = c.getContext("2d");
    const r = Math.max(24, Math.min(c.width, c.height) * 0.13), cx = c.width / 2, cy = c.height / 2;
    g.fillStyle = "rgba(0,0,0,0.55)"; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
    g.lineWidth = Math.max(2, r * 0.08); g.strokeStyle = "rgba(255,255,255,0.9)"; g.stroke();
    g.fillStyle = "#fff"; g.beginPath(); g.moveTo(cx - r * 0.32, cy - r * 0.45); g.lineTo(cx - r * 0.32, cy + r * 0.45); g.lineTo(cx + r * 0.5, cy); g.closePath(); g.fill();
    return c;
  }
  async function encode(c) {
    const toBlob = (t, q) => new Promise((ok) => c.toBlob(ok, t, q));
    let b = await toBlob("image/webp", 0.85);
    if (!b || b.type !== "image/webp") b = await toBlob("image/jpeg", 0.85);
    if (b && b.size > COVER_MAX) b = await toBlob("image/jpeg", 0.6);
    return b && b.size <= COVER_MAX ? readUrl(b) : null;
  }
  async function makeCover(file) {
    const url = URL.createObjectURL(file), v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto";
    try {
      const p = waitEv(v, "loadeddata", 15000); v.src = url; await p;
      if (!v.videoWidth || !v.videoHeight) throw new Error("size");
      if (!Number.isFinite(v.duration)) { try { await seekTo(v, 1e7); } catch {} } // 有些 WebM 沒寫長度：跳到最後才知道
      const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
      await seekTo(v, d ? Math.min(1, d / 3) : 0); // 第 1 秒或三分之一處，避開全黑的第一格
      const s = Math.min(1, COVER_EDGE / Math.max(v.videoWidth, v.videoHeight)), c = document.createElement("canvas");
      c.width = Math.round(v.videoWidth * s); c.height = Math.round(v.videoHeight * s);
      c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
      const dataUrl = await encode(withPlay(c));
      if (dataUrl) return { dataUrl, w: v.videoWidth, h: v.videoHeight, auto: true };
    } catch {} finally { v.removeAttribute("src"); v.load(); URL.revokeObjectURL(url); }
    // 這個瀏覽器讀不了影片畫面（例如 iPhone 的 H.265）：用深灰底＋播放鍵當封面，點下去一樣連到播放頁
    const c = document.createElement("canvas"); c.width = 640; c.height = 360;
    const g = c.getContext("2d"); g.fillStyle = "#2b2b2b"; g.fillRect(0, 0, 640, 360);
    return { dataUrl: await encode(withPlay(c)), w: 0, h: 0, auto: false };
  }

  // ---------- 輪播（2026-12-01）：背景程式先給前 5 張的縮圖 → 在這裡用 canvas 畫封面 → 交回背景程式建立輪播 ----------
  // 封面照巴哈原生輪播（<bahamut-swiper-image>）在文章裡剛打開的樣子畫（2026-12-09 讀巴哈的 bahamut_swiper_image_element.js）：
  // 1px #999 圓角 3px 外框；上面一張大圖（寬最多 100%、高最多 480）；左右 50px 半透明灰圓形箭頭（第一張時左邊變淡）；
  // 右上角「1 / N」灰色膠囊；下面高 120 的縮圖列（電腦一次 4.5 張、間距 5），第一張有 2px #00b0b6 框。
  // 寬照巴哈電腦版文章內容寬 688 px，畫成 2 倍大才清楚；背景透明（深色模式也跟巴哈一樣只看到框）
  const BW = 688, BS = 2, BMAIN = 480, BTH = 120;
  async function bitmapOf(dataUrl) {
    if (!dataUrl) return null;
    try { // 不用 <img src=data:…>：巴哈頁面的 CSP 可能擋 data: 圖片，自己解 base64 比較穩
      const s = atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), u = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
      return await createImageBitmap(new Blob([u], { type: "image/jpeg" }));
    } catch { return null; }
  }
  const contain = (im, w, h) => { const k = Math.min(w / im.width, h / im.height); return [im.width * k, im.height * k]; };
  function rrect(g, x, y, w, h, r) { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); }
  function chevron(g, cx, cy, dir) { // Swiper 的箭頭字（18px 粗體）
    g.lineWidth = 2.6; g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = "#fff"; g.beginPath();
    g.moveTo(cx - 3.5 * dir, cy - 8); g.lineTo(cx + 3.5 * dir, cy); g.lineTo(cx - 3.5 * dir, cy + 8); g.stroke();
  }
  function videoTag(g, x, y, h) { g.fillStyle = "rgba(0,0,0,0.6)"; g.fillRect(x, y + h - 20, 38, 20); g.fillStyle = "#fff"; g.font = "bold 12px 'Microsoft JhengHei',sans-serif"; g.textBaseline = "middle"; g.fillText("影片", x + 7, y + h - 10); }
  async function albumCover(thumbs, items) {
    const n = items.length, IN = BW - 2;
    const ims = await Promise.all(thumbs.slice(0, 5).map(bitmapOf));
    // 大圖區的高：巴哈是每張「寬最多 100%、高最多 480」，整排一樣高（最高的那張）；這裡只拿得到前 5 張，用它們算
    const hm = Math.round(Math.max(160, ...ims.filter(Boolean).map((im) => contain(im, IN, BMAIN)[1])));
    const H = 1 + 10 + hm + 10 + BTH + 10 + 1;
    const c = document.createElement("canvas"); c.width = BW * BS; c.height = H * BS;
    const g = c.getContext("2d"); g.scale(BS, BS); g.imageSmoothingQuality = "high";
    const x0 = 1, y0 = 11;
    // 大圖（第 1 張，置中）
    if (ims[0]) { const [w, h] = contain(ims[0], IN, BMAIN), x = x0 + (IN - w) / 2, y = y0 + (hm - h) / 2; g.drawImage(ims[0], x, y, w, h); if (items[0].kind === "video") videoTag(g, x, y, h); }
    else { g.fillStyle = "#d0d0d0"; g.fillRect(x0 + IN / 2 - 120, y0 + hm / 2 - 80, 240, 160); }
    // 左右箭頭：Swiper 的位置是大圖區正中間往下 3 px（高 50、margin-top 用預設 44 的一半）、離邊 10 px
    const cy = y0 + hm / 2 + 3;
    for (const [cx, dir, a] of [[x0 + 10 + 25, -1, 0.35], [x0 + IN - 10 - 25, 1, 1]]) {
      g.globalAlpha = a; g.fillStyle = "rgba(50,50,50,0.5)"; g.beginPath(); g.arc(cx, cy, 25, 0, Math.PI * 2); g.fill(); chevron(g, cx, cy, dir); g.globalAlpha = 1;
    }
    // 右上角「1 / N」
    g.font = "14px 'Microsoft JhengHei','PingFang TC',sans-serif"; g.textBaseline = "middle";
    const t = `1 / ${n}`, tw = g.measureText(t).width, pw = tw + 24, ph = 25, px = x0 + IN - 8 - pw, py = y0 + 8;
    g.fillStyle = "rgba(50,50,50,0.5)"; rrect(g, px, py, pw, ph, ph / 2); g.fill();
    g.fillStyle = "#fafafa"; g.fillText(t, px + 12, py + ph / 2 + 0.5);
    // 縮圖列：一格寬 =（寬 − 間距 5 × 3.5）÷ 4.5，圖 120×120 置中整張縮進去；第 5 格只露出一半
    const y1 = y0 + hm + 10, sw = (IN - 5 * 3.5) / 4.5;
    g.save(); g.beginPath(); g.rect(x0, y1, IN, BTH); g.clip();
    for (let i = 0; i < Math.min(5, n); i++) {
      const sx = x0 + i * (sw + 5);
      if (ims[i]) { const [w, h] = contain(ims[i], BTH, BTH), x = sx + (sw - w) / 2, y = y1 + (BTH - h) / 2; g.drawImage(ims[i], x, y, w, h); if (items[i] && items[i].kind === "video") videoTag(g, x, y, h); }
      else { g.fillStyle = "#d0d0d0"; g.fillRect(sx + (sw - BTH) / 2, y1, BTH, BTH); }
      if (i === 0) { g.lineWidth = 2; g.strokeStyle = "#00b0b6"; g.strokeRect(sx + 1, y1 + 1, sw - 2, BTH - 2); }
    }
    g.restore();
    ims.forEach((im) => im && im.close());
    // 外框
    g.lineWidth = 1; g.strokeStyle = "#999"; rrect(g, 0.5, 0.5, BW - 1, H - 1, 3); g.stroke();
    // 存檔：WebP 保留透明；太大才退到白底 JPEG（JPEG 沒有透明，不補白會變黑底）
    const toBlob = (cv, ty, q) => new Promise((ok) => cv.toBlob(ok, ty, q));
    for (const q of [0.85, 0.7]) { const b = await toBlob(c, "image/webp", q); if (b && b.type === "image/webp" && b.size <= COVER_MAX) return readUrl(b); }
    const f = document.createElement("canvas"); f.width = c.width; f.height = c.height;
    const fg = f.getContext("2d"); fg.fillStyle = "#fff"; fg.fillRect(0, 0, f.width, f.height); fg.drawImage(c, 0, 0);
    for (const q of [0.85, 0.6]) { const b = await toBlob(f, "image/jpeg", q); if (b && b.size <= COVER_MAX) return readUrl(b); }
    return null;
  }
  // alive()：巴哈的視窗還在不在。建立途中使用者按 ⊗、取消把視窗關掉（2026-12-13 修）：
  //   封面還沒交給背景程式 → 直接斷線，什麼都沒建立；交出去了 → 叫背景程式不要送出建立，等它回報到底有沒有建好。
  //   關掉以後一律不插入文章；結果用 cancelled 告訴呼叫的人：done 帶 cancelled: true＝輪播已經建好、只是沒插；
  //   錯誤帶 cancelled: "none"＝確定沒建立、"error"＝出錯了（也沒插）
  function sendAlbum(items, onStage, alive = () => true) {
    return new Promise((res, rej) => {
      let done = false, port, sent = false, gave = false, timer = null;
      const fin = (f, v) => { if (done) return; done = true; clearInterval(timer); try { port.disconnect(); } catch {} f(v); };
      const why = (kind, text) => Object.assign(new Error(text), { cancelled: kind });
      const LOST = "擴充功能連線中斷，不確定輪播有沒有建好，可以到 azu-cat 分頁的最近上傳看看";
      const quit = () => {
        if (done || gave) return;
        gave = true;
        if (!sent) return fin(rej, why("none", "已取消，輪播沒有建立"));
        try { port.postMessage({ albumCancel: true }); } catch { fin(rej, why("error", LOST)); }
      };
      const check = () => { if (!gave && !alive()) quit(); return gave; };
      try {
        port = connect((m) => {
          if (m.stage === "done") fin(res, { ...m, cancelled: check() });
          else if (m.stage === "error") fin(rej, check() ? why(m.cancelled ? "none" : "error", m.cancelled ? "已取消，輪播沒有建立" : m.error) : new Error(m.error));
          else if (check()) return;
          else if (m.stage === "thumbs") {
            onStage("cover");
            albumCover(m.thumbs || [], items).then((d) => {
              if (!d) throw new Error("輪播封面圖做不出來，請再試一次");
              if (check()) return;
              sent = true; port.postMessage({ albumCover: d });
            }).catch((e) => fin(rej, check() ? why("none", "已取消，輪播沒有建立") : e));
          }
          else onStage(m.stage, m);
        }, (e) => fin(rej, gave ? (sent ? why("error", LOST) : why("none", "已取消，輪播沒有建立")) : e));
      } catch (e) { return rej(e); }
      timer = setInterval(check, 250); // 等真人驗證的時候不會有訊息進來，要自己看視窗還在不在
      port.postMessage({ album: { ids: items.map((x) => x.id) } });
    });
  }

  // ---------- 一批檔案：放佔位字 → 一個一個傳 → 換成圖 ----------
  async function run(jobs, t, caret) {
    const tooBig = jobs.filter((j) => j.file && isVideo(j.file) && j.file.size > VIDEO_MAX);
    if (tooBig.length) toast(`azu-cat：影片太大，單支最大 95 MB（${tooBig.map((j) => j.file.name).join("、")} 沒有傳）。可以先壓縮影片或剪短再傳`, true);
    jobs = jobs.filter((j) => !tooBig.includes(j));
    if (!jobs.length) return;
    const labels = jobs.map((_, i) => labelOf(i, jobs.length));
    await placeSlots(t, caret, labels);
    let ok = 0, label = "", rehosted = false, lost = 0;
    for (let i = 0; i < jobs.length; i++) {
      const n = jobs.length > 1 ? `（${i + 1}/${jobs.length}）` : "", vid = jobs[i].file && isVideo(jobs[i].file);
      const what = jobs[i].url ? "轉存圖片" : vid ? "上傳影片" : "上傳";
      toast(`azu-cat：${what}中${n}…`, false, true);
      try {
        const r = await send(jobs[i], (stage, m) => {
          if (stage === "ticket") toast("azu-cat：請在跳出的小視窗完成真人驗證（通過一次可以連續傳一批）", false, true);
          else if (stage === "read") toast(`azu-cat：準備影片${n} ${m.pct}%…`, false, true);
          else if (stage === "upload" && vid) toast(`azu-cat：上傳影片中${n}（${(jobs[i].file.size / 1048576).toFixed(1)} MB，大檔要等一下，請不要關掉這一頁）…`, false, true);
          else toast(`azu-cat：${what}中${n}…`, false, true);
        });
        if (!(await fillSlot(t, labels[i], r.item))) lost++;
        ok++; label = r.holdLabel; rehosted ||= !!jobs[i].url;
      } catch (e) {
        for (let k = i; k < jobs.length; k++) await fillSlot(t, labels[k], null);
        toast("azu-cat：" + e.message + (jobs.length > 1 ? `（第 ${i + 1} 個起沒有傳）` : ""), true);
        return;
      }
    }
    const kinds = jobs.some((j) => j.file && isVideo(j.file)) ? (jobs.every((j) => j.file && isVideo(j.file)) ? "支影片" : "個檔案") : "張圖";
    toast(`azu-cat：已插入 ${ok - lost} ${kinds}（保存 ${label}）` + (lost ? `\n有 ${lost} 個的「上傳中」字被刪掉了，沒插入；可以從「最近上傳」再插一次` : "") +
      (rehosted ? "\n轉存別人的作品請確認有授權、標明出處，違反站規的會被下架。" : ""));
  }

  function handle(e, t) {
    if (!e.isTrusted) return; // 網頁自己用程式做出來的貼上不理（免得別人的程式偷偷用你的額度）
    const dt = e.type === "paste" ? e.clipboardData : e.dataTransfer;
    if (on) {
      const files = filesFrom(dt, e.type === "paste");
      if (files.length) {
        e.preventDefault(); e.stopImmediatePropagation(); // 不讓巴哈自己的貼上、拖放也處理一次
        return run(files.map((file) => ({ file })), t, caretOf(t, e));
      }
    }
    if (rehost && !(e.type === "drop" && hasFiles(dt))) {
      const urls = hotFrom(dt);
      if (urls.length) { e.preventDefault(); e.stopImmediatePropagation(); return run(urls.map((url) => ({ url })), t, caretOf(t, e)); }
    }
  }

  // 一般編輯模式：iframe#editor。巴哈有時會重建裡面的文件，所以每秒看一下有沒有掛上
  const hooked = new WeakSet();
  function rteDoc() {
    const f = document.getElementById("editor");
    try { return f && f.tagName === "IFRAME" ? f.contentDocument : null; } catch { return null; }
  }
  function hookRte() {
    const d = rteDoc();
    if (!d || hooked.has(d)) return;
    hooked.add(d);
    const t = { kind: "rte", doc: d };
    d.addEventListener("paste", (e) => handle(e, t), true);
    d.addEventListener("drop", (e) => handle(e, t), true);
    d.addEventListener("dragover", (e) => { if ((on && hasFiles(e.dataTransfer)) || rehost) e.preventDefault(); }, true);
  }
  hookRte();
  setInterval(hookRte, 1000);

  // 新版編輯器（div.ProseMirror）、舊版原始碼模式（textarea#source）和其他文字框（留言、回覆）
  // 掛在整個頁面、而且是最先收到事件的階段，才搶得在巴哈自己的貼上、拖放處理之前
  const pmOf = (e) => { const el = e.target && e.target.closest ? e.target.closest(".ProseMirror") : null; return el && el.isContentEditable ? el : null; };
  const areaOf = (e) => (e.target && e.target.closest ? e.target.closest("textarea") : null);
  const target = (e) => { const pm = pmOf(e); if (pm) return { kind: "pm", el: pm }; const el = areaOf(e); return el ? { kind: el.id === "source" ? "source" : "text", el } : null; };
  document.addEventListener("paste", (e) => { const t = target(e); if (t) handle(e, t); }, true);
  document.addEventListener("drop", (e) => { const t = target(e); if (t) handle(e, t); }, true);
  document.addEventListener("dragover", (e) => { if (on && target(e) && hasFiles(e.dataTransfer)) e.preventDefault(); }, true);

  // ---------- 發文工具列的「azu-cat 傳圖」按鈕＋「最近上傳」小選單 ----------
  // 新版：工具列「插入」旁邊（照抄「插入」按鈕的樣式）；舊版：左側「插入圖片」那一列下面（照抄那一列的樣式）
  // 巴哈重畫工具列時按鈕會不見，所以一直看著頁面，不見了就再掛回去
  function editorTarget() {
    const pm = document.querySelector(".ProseMirror");
    if (pm) {
      if (!pm.isContentEditable) { toast("azu-cat：請先點一下文章編輯框（等板規宣導圖消失、出現游標），再按這個按鈕", true); return null; }
      return { kind: "pm", el: pm };
    }
    const src = document.getElementById("source");
    if (src && src.offsetParent) return { kind: "source", el: src };
    const d = rteDoc();
    if (d) return { kind: "rte", doc: d };
    toast("azu-cat：找不到文章編輯框", true);
    return null;
  }
  let picker = null;
  function pickFiles(t, caret) {
    if (!picker) {
      picker = document.createElement("input");
      picker.type = "file"; picker.multiple = true; picker.hidden = true;
      picker.accept = "image/jpeg,image/png,image/gif,image/webp,image/avif,video/mp4,video/webm";
      document.documentElement.appendChild(picker);
    }
    picker.value = "";
    picker.onchange = () => {
      const files = [...picker.files].filter((f) => isImage(f) || isVideo(f));
      if (files.length < picker.files.length) toast("azu-cat：只收 JPG、PNG、GIF、WebP、AVIF 圖片和 MP4、WebM 影片，其他的檔案沒有傳", true);
      if (files.length) run(files.map((file) => ({ file })), t, caret);
    };
    picker.click();
  }
  function onUploadClick(e) {
    e.preventDefault();
    const t = editorTarget();
    if (t) pickFiles(t, caretOf(t));
  }
  const keep = (e) => e.preventDefault(); // 按下按鈕時不要讓編輯框失去游標位置

  // 最近上傳小選單
  // 最近上傳的一筆：影片、輪播用頁面網址當代表、縮圖用封面；左下角標「影片」「輪播」
  const keyOf = (it) => (linked(it) ? it.page : it.url);
  const titleOf = (it) => (it.kind === "video" ? "影片：" + it.page : it.kind === "album" ? (it.count ? `輪播（${it.count} 張）：` : "輪播：") + it.page : it.url);
  function addTag(b, it) {
    if (!linked(it)) return;
    const tag = document.createElement("span"); tag.textContent = it.kind === "album" ? "輪播" : "影片";
    tag.style.cssText = "position:absolute;left:0;bottom:0;padding:0 4px;background:rgba(0,0,0,.6);color:#fff;font-size:11px"; b.append(tag);
  }
  let menu = null;
  function closeMenu() { if (menu) { menu.remove(); menu = null; document.removeEventListener("mousedown", outside, true); } }
  function outside(e) { if (menu && !menu.contains(e.target) && !e.target.closest?.("[data-azucat-recent]")) closeMenu(); }
  async function openMenu(anchor) {
    if (menu) return closeMenu();
    const t = editorTarget();
    if (!t) return;
    const caret = caretOf(t);
    const { recent = [] } = await chrome.storage.local.get("recent").catch(() => ({}));
    const list = recent.filter((x) => !(x.expires && x.expires < Date.now()) && keyOf(x)).slice(0, 16);
    menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    const r = anchor.getBoundingClientRect();
    menu.style.cssText = `position:fixed;z-index:2147483646;top:${Math.round(r.bottom + 4)}px;left:${Math.round(Math.max(8, Math.min(r.left, innerWidth - 340)))}px;width:328px;max-height:360px;overflow-y:auto;padding:8px;background:#fff;color:#1d1d1f;border:1px solid #c4c4c4;border-radius:4px;box-shadow:0 2px 8px rgba(0,0,0,.18);font:13px/1.5 'Microsoft JhengHei',sans-serif`;
    const head = document.createElement("div");
    head.style.cssText = "margin:0 0 6px;color:#5f6368";
    head.textContent = list.length ? "azu-cat 最近上傳：點一張插入游標位置" : "還沒有用擴充傳過圖。";
    menu.append(head);
    const grid = document.createElement("div");
    grid.style.cssText = "display:grid;grid-template-columns:repeat(4,1fr);gap:6px";
    for (const it of list) {
      const b = document.createElement("button");
      b.type = "button"; b.setAttribute("role", "menuitem");
      b.title = titleOf(it);
      b.style.cssText = "position:relative;padding:0;width:72px;height:72px;border:1px solid #d0d0d0;border-radius:2px;background:#eee;cursor:pointer;overflow:hidden";
      const src = linked(it) ? it.cover : it.url;
      let dead = false;
      // 縮圖載不到＝網站上已經刪掉（或封面不見了）：標「已失效」、點了不插入
      const gone = () => { dead = true; b.textContent = "已失效"; b.style.cursor = "default"; b.style.color = "#5f6368"; b.style.fontSize = "12px"; b.title = "這個檔案在 azu-cat 上已經刪除或到期：" + b.title; };
      if (src) { const im = document.createElement("img"); im.onerror = gone; im.src = src; im.alt = ""; im.referrerPolicy = "no-referrer"; im.style.cssText = "width:100%;height:100%;object-fit:cover;display:block"; b.append(im); }
      addTag(b, it);
      b.addEventListener("mousedown", keep);
      b.addEventListener("click", async () => { if (dead) return; closeMenu(); await insert(t, caret, it); toast(`azu-cat：已插入${it.kind === "video" ? "影片" : it.kind === "album" ? "輪播" : "圖片"}`); });
      grid.append(b);
    }
    menu.append(grid);
    document.documentElement.appendChild(menu);
    // 下面放不下就放到按鈕上面，最後夾在畫面裡（按鈕捲到畫面外時也看得到）
    const h = menu.offsetHeight;
    let top = r.bottom + 4;
    if (top + h > innerHeight - 8) top = r.top - 4 - h;
    menu.style.top = Math.round(Math.max(8, Math.min(top, innerHeight - h - 8))) + "px";
    document.addEventListener("mousedown", outside, true);
  }
  addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); }, true);

  // 新版：「插入」按鈕的 class 照抄（巴哈自己的樣式），前面加 azu-cat 貓頭、字是 azu-cat 的紫色；再放一個小箭頭開最近上傳
  const CAT_ICON = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABBmlDQ1BJQ0MgUHJvZmlsZQAAeJxjYGCSYAACFgMGhty8kqIgdyeFiMgoBQYkkJhcXMCAGzAyMHy7BiIZGC7r4lGHC3CmpBYnA+kPQFxSBLQcaGQKkC2SDmFXgNhJEHYPiF0UEuQMZC8AsjXSkdhJSOzykoISIPsESH1yQRGIfQfItsnNKU1GuJuBJzUvNBhIRwCxDEMxQxCDO4MTGX7ACxDhmb+IgcHiKwMD8wSEWNJMBobtrQwMErcQYipAP/C3MDBsO1+QWJQIFmIBYqa0NAaGT8sZGHgjGRiELzAwcEVj2oGICxx+VQD71Z0hHwjTGXIYUoEingx5DMkMekCWEYMBgyGDGQCSpUCz8yM2qAAACtBJREFUeNo91smOZFdCgOH/DHeKG3NG5Fhjutquqbtsuq22bBAL1Fa3EEiwAokFb8AWCR4DsWOJ6E3jDSBks2rbQLfttstD2eWsclVWDpFTZETcuHHncw4LS/wv8f3ik/dyd/hpyeRRRjmv0KbBGsH4VkiWC8raQ2iJ50HUBs8zNJVESIvwFEHbR2qokwKqhiq3VDmgJAaJH3mUlSBfWsplRafjaPckW3ckfqzQZWrpr0PsBzz/bUOVCYQUrFKHChVaOKLYYCrHxk0fFUiSc4f2FS4XKCmolUFhKdKKxaSiLi2tUYuwFbCa1SRzgddSxGsexsBs7qi+lYy3JbopLWvrkvNLw3DHp8kV55MapEMLgwwEnb7EWVjfFWzd9nnycUOVCvK5YL6weLWlSUtWswYpHLdf7VCXkqOjhnki0LEm7AnKTFCkAmMFhZPkiUHPDyypaiguctAKfMXOrYDlssY0hqjt8CNHfzugvebhjGCwpZkfO5ra0fEk+VlNvoL+KGK8IQmUz9JA7NfUQ8nwiuXoqcXKkKhlEMKSpxWrFYhf/v3MibKiNxAMNwKOn5bEoQYJaW7RLceV+z7as5i6RAeOoBcRdyOOH9dcnjQsnucEQrK6rGh3BMNRSCoaglATbEhOnpdIKfjq14Z2x0M0NdZJGiPQwjmME6xSuP37Pk44ZqcWtKHrS4J1Hx05gqjmpTfGZPOax+9PWRzXxL2I7LymbknS04pFUpMmFjxFa9uy+SDk8rCh25XM9w1bQ0mRrWhKh/IVOlBIvyXRLQ+DIuxLbrwR0tnQRCNNuK7obXhIGnbutBFa0Bpqfvxn20jZkJ6ldIYKTzuyVUOr6xENIioa6rJmdgDJc0V6JBBKMl4z9HzB6nwOdUHctUivJWhKhww12cwx2NVs7nr0xz7jOz6D64L2GLy2Jp1W7H+6pC4tD/5kA9PUlKsGFQp6mxq/BUFHMLjh43dDnHOIuGE1LdCNIFtaLs8yon6I39Y4J9AqUAgfVCDIFhZXw87vac4+b1gmQM/htwTOQlVKTvYMtl7y0htd7rw94vB3K6Kuon9FU6wc0ldIX6LxsEWNZxoQhsO9FNeUbL0Ws/MgZnrYcLxn0VXuMAaMhSx3JAeG9qZAK9jaUZS1RQQAkqa0zI8KBush1jo6GwFb9y1nj1foGqKBTxBriswhjMPEmqIJ2XotZHBqQFUIT7A4N6QLgVQSjXEEkaUpNGkB8yOLywXRpiOdLwk7EV4nQvkQxrD7esTN17sAOOvobQf0tgKSiwJTQDatyRYlxkCeCrKkwVSKzZcjzg4N0wOD9CXGQGsIukgbRtc18zOHc+AcdG4qXnw6w2WKrLdktBvjnEc8VNx6s4+1DmscUgkQAgT0N2PA0d02bNztkCeGOm/wQ837/zRhciAIuyFRr6YuLV5bE/UluinBNo6XX1doB7aB2ZMarGTz/gARgnU588OU0Y0eAIrvczicdQCYxoAQSCn58r0Zi4uG66/FdNcETkpqE7J4WlOlNe2BYrihsVh01NUMtgWtWEItyDUI66Eihw1KPF8y3cvJ5g3ttYj//ZdjyoVl7XrI/Z+P8WOFc6C0wjpLvmg43Ut56a0N1q54fPLOBN1qsTysmD5d0Rkp7r3eI8st5+c1sjeW5AkcPHO4FnTGAteytLttTvcWhLHH1t0B5bJhurfEKzWepzh9klItDVJJhIPLFxlSSKKe4tU/HbH9imb/43PyPCA5dVzsJQzGij/4izVGtzQXxzVhR6LRcPpCEHZg/5Fl7Ypk+yboPEAXLY6+WLD+couwp8gua978qy1EW4EHi5MV331wxvaDAZ+8M2H/owV//Hcvs3WnTZ4U1MQIJQnIePUPh1y7HzC6q3j2YYkpC6I4QEtP4oQFCdZAmUG2BKoardtk5wuqqzV3f7ZDkRZcHlbYA8nwrkfQ8QkHFcWy4md/8xIf/uMBn79zijMNn/9nQrff4+YPPHpv9bGNAQUXXxlefJYRjCCfWbQOBHFfIHFIYylmhksnEJ6gOK9QOqJYWXo4wnZIriqqwqC0QGmP7XsDrLXkScFbf32V828TPvjnU27cX2dwXeBsTu+VHlXiuPid4+TrimcPE1TksXlbob0QPO0oL0uMg962ZLzjcfCFJcsc8VBy+BDEsqKYOvKpwVSC8rKktenov+xhneGrdw/orEU8+eCC0c6Q+3/ehgqmX9c458hPBftfrTh+VGCtxJMgPI14+F7mjh9VpGcNYWDY/WlAMjEYK1jb1axmhiZX9AaK/liymoAtBWv3BF4XWmNFclYQxAq/pVldlux/vMA4RacbsbYRoCLBi99UfPjLM/LU4rU00bhFZ8NHr2aWKnOUSUWwLvnm/QxXOm7/UUxy1jC65mFqSRiDiAvahFx8W3A2WWGeC6KuT9BWaF+gfEFvM+bmmz6TLwsevz9jbRjT32nz23eXWO0Rdi1eW7F536cpQM7PLGUGypNUJVRLTVV4fPYfBdkMypXj6UcJk0cVybElTxqKVcUP3trgyoMhF99l+JFieVry2b8es1pUmMox3m2hgO++qXj4m5ow9mmPQtbvhVz5UUBvbIk6oJUEU9YIBXWqKGvB4qLBDwSXT2rqWcPoZkhxKmgGPg7D9g87/Nc/PCedOq4/iPFjRdD1EGi++vcJUTdg738WBB2f9Qcjls8MKxR+xzG+IcEpVlNBnjh0VUB3QzE/cHQjD1GmuJYkGvgMxpb+dkxdGYyuIdAIp7Ci5sZP1jh9XDCflEhP0hmHdDdCVouK+UHBL/72Fvmy4cNf1dTGUawslxcOXzdYa6hykL5CByGUS4dZQWUyRG4YDTS9lwyrxFAVNbVwGAnWCFZpjRUNTnw/IV4gcc7+vw3XftLn8MtjPvrVlNZmj4tnDe1AoLVANIaTvQodQNiSKOeQVW4ol4Iwkjx/vMQYSTQy4BsQimJhOXxUMj2Ek6c1MvBIzmuKZY1rKlQAQax5+G9HHH+RUqSOn/7lVY6+WHD8TYEfe+QlRLHlynVNu6vRSiAE2NqiXeBhrEX5DQ0BpXDEG4JkosjOCk4WBUndodVqqFcGFQqu3ukxn2T4fsNwJ8CPNO01n0fvnlHk4PmC1bSitQ06EJiVwWtBlRisMFz/UcDx1wV5CtoawWwJdSpRvQ69W47ktCA5gXgYkheW5cESOdQ0lUDvKaSAnbtthluSs6cXtEYB7ZHPvbd7lLngya/n/PDn6xD6VKmj3vCoU4OJDLs3OzhraJ1p5k8supw3dHqgx7D/SLF+W7PYb7icOfA8mjxFGEu2aOh4knZHMD8S5Kuaa3cEtoq4fJZx9bUhAFlSIJWgzBxRz5AvGybfVLSvRMyfW5LzGiUF8xOLH2m0MIaruzB5IVBKMD2yGNHheFaxLAy3dmP29wu6a3DtVUVVCxbThuKZ4eJxTdyyrN/UhO0Vfht6WzHXfxySLmqkFLQ6itNHLyhTSWc7ZjGpKGqLcQrrQHvKkC8FWaIYX1NEPcH5C4vwPIzWzJMGlEYG319xlTrKy4rVeUlha5Z+w/Q7uPgu55W3+yynS2xjafUDpBLMD3ImT2pUTxP2FNMTSXJQIZRGaIXGwuoS4pYgWhcoH+K+YOcW1KXgaKLQvYAsc5y9sDR5RTmvEE0DtqGqvsfp4sDCfzeIWDA9Lqhmc3yvAenoXx+g4pDFRcN8pnEqQGqBHyn+D0D1uCSXuA++AAAAAElFTkSuQmCC";
  const CHEVRON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -960 960 960" width="14" height="14" fill="currentColor" style="transform:rotate(90deg)"><path d="M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z"/></svg>';
  function mountNew() {
    const ins = document.querySelector('button[aria-label="插入"]');
    if (!ins || !ins.parentElement || ins.parentElement.querySelector("[data-azucat-tool]")) return;
    const up = document.createElement("button");
    up.type = "button"; up.className = ins.className; up.dataset.azucatTool = "upload";
    up.setAttribute("aria-label", "azu-cat 傳圖"); up.title = "選圖片或影片傳到 azu-cat，插到游標位置（可以多選）";
    const cat = document.createElement("img"); cat.src = CAT_ICON; cat.alt = ""; cat.width = 16; cat.height = 16; cat.style.cssText = "margin-right:4px;vertical-align:-3px;display:inline-block";
    up.append(cat, "azu-cat 傳圖");
    up.addEventListener("mousedown", keep); up.addEventListener("click", onUploadClick);
    const rc = document.createElement("button");
    rc.type = "button"; rc.className = ins.className; rc.dataset.azucatTool = "recent"; rc.dataset.azucatRecent = "1";
    rc.setAttribute("aria-label", "azu-cat 最近上傳"); rc.title = "azu-cat 最近上傳";
    rc.innerHTML = CHEVRON; rc.style.marginLeft = "-4px";
    rc.addEventListener("mousedown", keep); rc.addEventListener("click", (e) => { e.preventDefault(); openMenu(rc); });
    ins.after(up, rc);
  }
  // 舊版：左側「插入圖片」那一列（a.add_item_insert）。圖示用 azu-cat 的貓頭、字用 azu-cat 的紫色，一看就知道是擴充的
  function oldRow(text, tool, fn, title) {
    const a = document.createElement("a");
    a.className = "add_item_insert click-effect"; a.dataset.azucatTool = tool; a.setAttribute("role", "button"); a.tabIndex = 0;
    if (tool === "recent") a.dataset.azucatRecent = "1";
    const d = document.createElement("div"), im = document.createElement("img"), h = document.createElement("h6");
    im.src = CAT_ICON; im.alt = ""; im.width = 30; im.height = 30; h.textContent = text; if (title) a.title = title;
    d.append(im, h); a.append(d);
    a.addEventListener("mousedown", keep); a.addEventListener("click", (e) => { e.preventDefault(); fn(a, e); });
    a.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); fn(a, e); } });
    return a;
  }
  function mountOld() {
    const first = [...document.querySelectorAll("a.add_item_insert")].find((a) => (a.textContent || "").trim() === "插入圖片");
    if (!first || !first.parentElement || first.parentElement.querySelector("[data-azucat-tool]")) return;
    first.after(oldRow("azu-cat 傳圖", "upload", (a, e) => onUploadClick(e)), oldRow("最近上傳", "recent", (a) => openMenu(a), "azu-cat 最近上傳")); // 左側欄很窄，「azu-cat 最近上傳」會擠成兩行
  }
  // ---------- azu-cat 的紫色：看旁邊巴哈按鈕的字是深是淺（巴哈有深色、淺色模式），配淺紫或深紫 ----------
  const lum = (c) => { const m = String(c).match(/\d+(\.\d+)?/g); if (!m) return 0; const [r, g, b] = m.map(Number); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; };
  const purpleBy = (ref) => (ref && lum(getComputedStyle(ref).color) > 0.55 ? "#c7a6ef" : "#6a3db5");
  function recolor() {
    const ins = document.querySelector('button[aria-label="插入"]');
    for (const el of document.querySelectorAll('button[data-azucat-tool]')) { const c = purpleBy(ins); if (el.dataset.azucatColor !== c) { el.dataset.azucatColor = c; el.style.color = c; } }
    for (const a of document.querySelectorAll('a[data-azucat-tool]')) {
      const ref = [...a.parentElement.querySelectorAll("a.add_item_insert:not([data-azucat-tool]) h6")][0], h = a.querySelector("h6"), c = purpleBy(ref);
      if (h && h.dataset.azucatColor !== c) { h.dataset.azucatColor = c; h.style.color = c; }
    }
  }

  // ---------- 巴哈自己的「插入圖片」視窗加一個「azu-cat」分頁 ----------
  // 習慣用巴哈內建視窗的人不用換習慣：在同一個視窗裡把圖傳到 azu-cat、或從最近上傳挑幾張，按「插入圖片」照點的順序插到游標位置。
  // 挑 2 張以上還可以按「做成輪播插入」（2026-12-01）：插入一張巴哈輪播樣子的封面，點下去到 azu-cat 輪播頁左右滑看。
  // 新版「插入輪播圖片」的視窗（標題「挑選圖片」）也加 azu-cat 分頁，做的是 azu-cat 的輪播：
  // 巴哈自己的輪播只收自己圖床（https://truth.bahamut.com.tw/）的網址，azu-cat 的圖放不進去。
  const ALBUM_MAX = 50;
  // 巴哈「小屋圖片」分頁的樣式（2026-12-09 在真的巴哈新版「挑選圖片」視窗讀的 class 和算出來的值）：
  // 新版巴哈頁面有這些 class 就直接套（深色模式、滑鼠移上去變色都跟巴哈一樣）；沒有（舊版頁面）就把一樣的數值寫在元素上
  const HUT = {
    grid: ["grid grid-cols-2 tablet:grid-cols-3 desktop:grid-cols-4 big-screen:grid-cols-6 gap-2", "display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px"],
    scroll: ["flex-1 min-h-0 overflow-y-auto overscroll-y-contain select-none", "flex:1 1 auto;min-height:150px;max-height:min(420px,50vh);overflow-y:auto;overscroll-behavior-y:contain;user-select:none"],
    cell: ["duration-300 ease-out select-none text-base rounded relative aspect-square overflow-hidden border p-0 border-primary-border hover:border-primary-light",
      "position:relative;display:block;aspect-ratio:1;overflow:hidden;padding:0;border:1px solid rgb(229,229,229);border-radius:4px;background:transparent;cursor:pointer;color:inherit;font:inherit;user-select:none;transition:border-color .3s ease-out"],
    on: ["duration-300 ease-out select-none text-base rounded relative aspect-square overflow-hidden border p-0 border-primary", "rgb(17,126,150)"], // 選起來的框（[1] 是沒有 class 時的框線顏色）
    img: ["h-full w-full object-contain", "position:absolute;inset:0;display:block;width:100%;height:100%;object-fit:contain"], // 兩種都用絕對定位（有 class 時另外補 position）：原圖尺寸不會把視窗撐寬
    no: ["absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-primary-light text-xs text-white",
      "position:absolute;right:4px;top:4px;display:flex;width:20px;height:20px;align-items:center;justify-content:center;border-radius:50%;background:rgb(17,170,193);color:#fff;font-size:12px;line-height:1"],
    more: ["mt-2 w-full py-2 text-sm text-tertiary-text", "display:block;margin-top:8px;width:100%;padding:8px 0;border:0;background:transparent;color:rgb(140,140,140);font-size:14px;cursor:pointer"],
  };
  // 頁面上有沒有巴哈新版的 class（放一個試試看的元素量）
  function hasHut(host) {
    const t = document.createElement("div");
    t.className = "aspect-square border border-primary-border"; t.style.cssText = "position:absolute;visibility:hidden;width:10px";
    host.append(t);
    const c = getComputedStyle(t), ok = c.aspectRatio.replace(/\s/g, "") === "1/1" && c.borderTopWidth === "1px";
    t.remove(); return ok;
  }
  const hut = (el, k, tw) => { if (tw) { el.className = HUT[k][0]; el.style.cssText = ""; } else { el.removeAttribute("class"); el.style.cssText = HUT[k][1]; } };
  // 巴哈新版「挑選圖片」視窗的寬度是「裡面的東西要多寬就多寬」（最多畫面 90%）。小屋縮圖長邊固定 120 px，
  // 所以小屋格子是 120 + 邊框 = 122 px、6 張一排（2026-12-09 在真的巴哈量：插入圖片視窗 812 px、輪播挑圖視窗 672 px 時縮成 98.7 px）。
  // azu-cat 的格子放一個一樣 120 px 寬的隱形撐子，圖本身不撐寬，視窗就跟切到小屋分頁時一樣寬
  const HUT_SIDE = 120;
  function hutSizer() {
    const s = document.createElement("span");
    s.dataset.azucatSizer = "1"; s.setAttribute("aria-hidden", "true");
    s.style.cssText = `display:block;width:${HUT_SIDE}px;max-width:100%;height:0;pointer-events:none`;
    return s;
  }
  // 文字、按鈕這些不能撐寬視窗（巴哈視窗只照格子的寬度），太長就折行
  const noWiden = (el) => { el.style.contain = "inline-size"; return el; };
  // 縮圖清楚：原圖（長邊最多 1920）直接縮到 100 px 左右會糊，改成用高品質縮放畫成「格子大小 × 螢幕倍率」的小圖
  // （圖在 i.azu-cat.com，畫出來的圖讀不回來，但可以顯示；不用另外的縮圖服務、伺服器不多花錢）
  async function sharpen(b, im) {
    try {
      const side = b.clientWidth, nw = im.naturalWidth, nh = im.naturalHeight;
      if (!side || !nw || !nh || !im.isConnected) return;
      const k = Math.min(1, side * Math.min(3, window.devicePixelRatio || 1) / Math.max(nw, nh));
      if (k > 0.75) return; // 原圖本來就不大，直接用
      const w = Math.max(1, Math.round(nw * k)), h = Math.max(1, Math.round(nh * k));
      const bmp = await createImageBitmap(im, { resizeWidth: w, resizeHeight: h, resizeQuality: "high" });
      const c = document.createElement("canvas");
      c.width = w; c.height = h; c.getContext("2d").drawImage(bmp, 0, 0); bmp.close();
      if (im.className) c.className = im.className; c.style.cssText = im.style.cssText; c.dataset.azucatThumb = w + "x" + h;
      if (im.isConnected) im.replaceWith(c);
    } catch {}
  }
  const albumable = (it) => it && it.kind !== "album" && /^[A-Za-z0-9]{10}$/.test(it.id || "");
  function makePanel(onChange, mode) {
    const st = { picked: [], busy: false };
    const box = document.createElement("div");
    box.dataset.azucatPanel = mode || "image";
    box.style.cssText = "display:none;flex-direction:column;gap:8px;padding-top:12px;min-height:0;overflow-y:auto;font-size:14px;line-height:1.5";
    const drop = document.createElement("div");
    drop.style.cssText = "padding:18px 12px;text-align:center;border:1px dashed color-mix(in srgb,currentColor 40%,transparent);border-radius:4px";
    const t1 = document.createElement("div"), pickBtn = document.createElement("button"), t2 = document.createElement("div");
    t1.textContent = "把圖片、影片拖到這裡，或 ";
    pickBtn.type = "button"; pickBtn.textContent = "選擇檔案"; pickBtn.dataset.azucatPick = "1";
    pickBtn.style.cssText = "padding:2px 10px;border:1px solid currentColor;border-radius:3px;background:transparent;color:inherit;font:inherit;cursor:pointer";
    // 「編輯後上傳」（1.4.0）：選完先一張一張旋轉、裁切、打碼（editor.js），按「完成」才傳；原本的「選擇檔案」照舊選了就傳
    const editBtn = document.createElement("button");
    editBtn.type = "button"; editBtn.textContent = "編輯後上傳"; editBtn.dataset.azucatEditPick = "1"; editBtn.title = "選好圖片後先旋轉、裁切、打馬賽克或蓋圖案，再上傳";
    editBtn.style.cssText = pickBtn.style.cssText + ";margin-left:6px;border-color:#6a3db5;color:#fff;background:#6a3db5";
    t1.append(pickBtn, editBtn);
    t2.textContent = mode === "album"
      ? "會傳到 azu-cat.com，做成 azu-cat 的輪播：插入一張巴哈輪播樣子的封面，點下去在 azu-cat 左右滑看全部（2～50 張；影片要先登入、單支最大 95 MB）"
      : "會傳到 azu-cat.com；影片要先登入、單支最大 95 MB";
    t2.style.cssText = "font-size:12px;opacity:.75;margin-top:4px";
    drop.append(t1, t2);
    const msg = document.createElement("div");
    msg.dataset.azucatMsg = "1"; msg.style.cssText = "font-size:13px;min-height:20px;white-space:pre-line";
    // 兩種清單（2026-12-09）：「我的 azu-cat 檔案」＝帳號裡全部的檔（像巴哈的「小屋圖片」，往下捲才載下一頁）；
    // 「這台電腦最近上傳」＝擴充自己記的（沒登入傳的也在）。上次看哪個就開哪個，第一次是「我的 azu-cat 檔案」
    const views = document.createElement("div");
    views.style.cssText = "display:flex;align-items:center;gap:14px;font-size:13px";
    const viewBtn = (text, v) => {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = text; b.dataset.azucatView = v;
      b.addEventListener("click", (e) => { if (!e.isTrusted || st.view === v) return; st.view = v; chrome.storage.local.set({ pickView: v }).catch(() => {}); render(); });
      views.append(b); return b;
    };
    viewBtn("我的 azu-cat 檔案", "mine"); viewBtn("這台電腦最近上傳", "recent");
    const head = document.createElement("div");
    head.style.cssText = "font-size:13px;opacity:.85";
    // 縮圖牆照巴哈小屋圖片的樣式（HUT），只有這一塊捲動（上面的上傳區不動）
    const scroller = document.createElement("div");
    scroller.dataset.azucatScroll = "1";
    const grid = document.createElement("div");
    grid.dataset.azucatGrid = "1";
    st.tw = null; // 有沒有巴哈新版的 class：第一次畫的時候量
    const foot = document.createElement("div");
    foot.dataset.azucatFoot = "1"; foot.style.cssText = "font-size:12px;opacity:.85;padding:8px 0;text-align:center;white-space:pre-line";
    scroller.append(grid, foot);
    for (const el of [drop, msg, views, head, foot]) noWiden(el);
    box.append(drop, msg, views, head, scroller);
    const say = (text, bad) => { msg.textContent = text; msg.style.color = bad ? "#d93025" : ""; };
    st.view = "mine";
    // 安全（2026-12-09 審查）：清單會畫進巴哈的頁面，巴哈的程式（含廣告）讀得到。所以要使用者自己點過 azu-cat 分頁
    // （isTrusted，網頁用程式 click() 不算）才列；往下捲載下一頁也要剛剛有真的滾輪、按鍵、觸控，網頁用程式改捲動位置不會一直載
    st.armed = false;
    let lastAct = 0;
    const userNow = () => Date.now() - lastAct < 1500;
    const viewReady = chrome.storage.local.get("pickView").then((r) => { if (r.pickView === "recent") st.view = "recent"; }).catch(() => {});
    // 「我的 azu-cat 檔案」：背景程式拿 /api/mine 一頁一頁的（一頁 50 個）
    const mine = { files: [], page: 0, pages: 1, total: 0, loading: false, state: "", err: "", loginUrl: "" };
    const fitMine = (x) => mode !== "album" || albumable(x); // 輪播模式不列輪播（輪播裡不能再放輪播）
    async function loadMine(reset) {
      if (mine.loading || !st.armed) return;
      if (!reset && mine.page && !userNow()) return;
      if (reset) Object.assign(mine, { files: [], page: 0, pages: 1, total: 0, state: "", err: "" });
      if (mine.page >= mine.pages) return;
      mine.loading = true; if (st.view === "mine") status();
      let r = null;
      try { r = await chrome.runtime.sendMessage({ type: "azucat-mine", page: mine.page + 1 }); }
      catch (e) { if (/context invalidated/i.test(String(e && e.message))) r = { error: "擴充剛更新過，請重新整理這一頁再試" }; }
      mine.loading = false;
      if (!r || r.error) { mine.state = "error"; mine.err = (r && r.error) || "連不上 azu-cat.com，請確認網路"; }
      else if (r.login) { mine.state = "login"; mine.loginUrl = r.loginUrl; }
      else {
        const have = new Set(mine.files.map(keyOf)), add = (r.files || []).filter((x) => keyOf(x) && !have.has(keyOf(x)));
        mine.files.push(...add); mine.page = r.page; mine.pages = r.pages; mine.total = r.total; mine.state = "";
        if (st.view === "mine" && box.isConnected) for (const it of add.filter(fitMine)) grid.append(cell(it));
      }
      if (st.view === "mine" && box.isConnected) { status(); paint(); fillUp(); }
    }
    // 第一頁不夠撐出捲軸（或格子很寬）就再載一頁；分頁藏起來時（高度 0）不載，免得一次把全部載完
    function fillUp() {
      if (st.view !== "mine" || mine.state || mine.loading || mine.page >= mine.pages || !scroller.clientHeight) return;
      if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 200) loadMine();
    }
    scroller.addEventListener("scroll", fillUp, { passive: true });
    box.addEventListener("pointerdown", (e) => { if (e.isTrusted && !st.armed) { st.armed = true; render(); } }); // 分頁是被網頁程式打開的，使用者在裡面點一下也算
    for (const ev of ["wheel", "pointerdown", "keydown", "touchmove"]) scroller.addEventListener(ev, (e) => { if (e.isTrusted) { lastAct = Date.now(); setTimeout(fillUp, 50); } }, { passive: true });
    // 去 azu-cat 登入完切回這一頁：自動重新讀
    const onBack = () => {
      if (!box.isConnected) return document.removeEventListener("visibilitychange", onBack); // 巴哈的視窗關掉了
      if (!document.hidden && st.view === "mine" && mine.state === "login") loadMine(true);
    };
    document.addEventListener("visibilitychange", onBack);
    function status() {
      foot.textContent = "";
      if (st.view !== "mine") return;
      const btn = (text, fn) => { const b = document.createElement("button"); b.type = "button"; b.textContent = text; b.style.cssText = "margin-left:6px;padding:1px 8px;border:1px solid currentColor;border-radius:3px;background:transparent;color:inherit;font:inherit;cursor:pointer"; b.addEventListener("click", fn); return b; };
      if (mine.loading) foot.textContent = "載入中…";
      else if (mine.state === "login") {
        const a = document.createElement("a");
        a.href = mine.loginUrl; a.target = "_blank"; a.rel = "noopener"; a.textContent = "到 azu-cat.com 登入"; a.dataset.azucatLogin = "1";
        a.style.cssText = "color:#6a3db5;text-decoration:underline";
        foot.append("登入 azu-cat 才看得到你的圖。", a, btn("登入好了，重新讀取", () => loadMine(true)), "\n沒登入傳的圖在「這台電腦最近上傳」。");
        foot.style.opacity = "1";
        return;
      } else if (mine.state === "error") foot.append(mine.err, btn("再試一次", () => loadMine(mine.page === 0)));
      else if (!mine.total) foot.textContent = "你在 azu-cat 還沒有檔案（到期、刪掉的不列）。";
      else if (mine.page >= mine.pages) foot.textContent = `共 ${mine.total} 個檔案，都列出來了` + (mode === "album" ? "（輪播不能放進輪播，沒有列）" : "");
      else { // 跟巴哈小屋一樣的「顯示更多...」（往下捲到底也會自己載）
        const more = document.createElement("button");
        more.type = "button"; more.textContent = "顯示更多..."; more.dataset.azucatMore = "1"; hut(more, "more", st.tw);
        more.addEventListener("click", (e) => { if (e.isTrusted) { lastAct = Date.now(); loadMine(); } });
        foot.append(more);
      }
      foot.style.opacity = ".85";
    }
    // 選取只改框線和號碼，不整個重畫（捲到下面的位置不會跳回最上面）
    function paint() {
      for (const b of grid.children) {
        const n = st.picked.findIndex((p) => keyOf(p) === b.dataset.azucatItem);
        b.setAttribute("aria-pressed", n >= 0 ? "true" : "false");
        if (st.tw) b.className = n >= 0 ? HUT.on[0] : HUT.cell[0];
        else b.style.borderColor = n >= 0 ? HUT.on[1] : "rgb(229,229,229)";
        let no = b.querySelector("[data-azucat-no]");
        if (n < 0) { if (no) no.remove(); continue; }
        if (!no) { no = document.createElement("span"); no.dataset.azucatNo = "1"; hut(no, "no", st.tw); b.append(no); }
        no.textContent = String(n + 1);
      }
    }
    function cell(it) {
      const b = document.createElement("button");
      b.type = "button"; b.dataset.azucatItem = keyOf(it);
      b.title = titleOf(it);
      hut(b, "cell", st.tw);
      const src = linked(it) ? it.cover : it.url;
      let dead = false;
      const gone = () => { dead = true; b.textContent = "已失效"; if (st.tw) b.append(hutSizer()); b.style.fontSize = "12px"; b.style.cursor = "default"; b.title = "這個檔案在 azu-cat 上已經刪除或到期：" + b.title; };
      if (st.tw) b.append(hutSizer());
      if (src) {
        const im = document.createElement("img"); im.onerror = gone; im.onload = () => sharpen(b, im); im.loading = "lazy"; im.referrerPolicy = "no-referrer"; im.alt = "";
        hut(im, "img", st.tw); if (st.tw) { im.style.position = "absolute"; im.style.inset = "0"; }
        im.src = src; b.append(im);
      }
      addTag(b, it);
      b.addEventListener("click", () => {
        if (dead || st.busy) return;
        const i = st.picked.findIndex((p) => keyOf(p) === keyOf(it));
        if (i >= 0) st.picked.splice(i, 1);
        else if (mode === "album" && st.picked.length >= ALBUM_MAX) return say(`輪播最多 ${ALBUM_MAX} 張`, true);
        else st.picked.push(it);
        paint(); onChange();
      });
      return b;
    }
    // 捲軸放到視窗右邊的留白裡（Windows 的捲軸佔 15 px）：不然 azu-cat 分頁會比小屋分頁寬一條捲軸，格子也會變小
    function gutter() {
      if (!st.tw || !scroller.offsetWidth) return;
      const sbw = Math.max(0, scroller.offsetWidth - scroller.clientWidth);
      scroller.style.marginRight = sbw ? -sbw + "px" : "";
      box.style.paddingRight = sbw ? sbw + "px" : "";
      box.style.marginRight = sbw ? -sbw + "px" : "";
    }
    let gen = 0;
    async function render() {
      const my = ++gen;
      await viewReady;
      const { recent = [] } = st.view === "recent" ? await chrome.storage.local.get("recent").catch(() => ({})) : {};
      if (my !== gen) return;
      if (!st.armed) { grid.textContent = ""; head.textContent = ""; foot.textContent = ""; return; } // 不是使用者自己點開的：什麼都不列
      if (st.tw === null) { st.tw = hasHut(box); hut(grid, "grid", st.tw); hut(scroller, "scroll", st.tw); grid.dataset.azucatGrid = st.tw ? "baha" : "inline"; if (st.tw) scroller.style.scrollbarGutter = "stable"; }
      gutter();
      const purple = purpleBy(box);
      for (const b of views.children) {
        const on = b.dataset.azucatView === st.view;
        b.setAttribute("aria-pressed", on ? "true" : "false");
        b.style.cssText = `padding:2px 0;border:0;border-bottom:2px solid ${on ? purple : "transparent"};background:transparent;color:inherit;font:inherit;cursor:pointer;opacity:${on ? 1 : 0.7}`;
      }
      grid.textContent = "";
      if (st.view === "mine") {
        head.textContent = mode === "album" ? "照順序點選要放進輪播的（2～50 張）" : "點選要插入的（可以多選，照點的順序插入）";
        for (const it of mine.files.filter(fitMine)) grid.append(cell(it));
        paint(); status();
        if (!mine.page && !mine.loading || mine.state === "login") loadMine(true);
        else fillUp();
        return;
      }
      const list = recent.filter((x) => !(x.expires && x.expires < Date.now()) && keyOf(x) && (mode !== "album" || albumable(x))).slice(0, mode === "album" ? 60 : 30);
      head.textContent = !list.length ? "還沒有用擴充傳過圖。"
        : mode === "album" ? "azu-cat 最近上傳：照順序點選要放進輪播的（2～50 張）" : "azu-cat 最近上傳：點選要插入的（可以多選，照點的順序插入）";
      for (const it of list) grid.append(cell(it));
      paint(); status();
    }
    async function upload(files) {
      if (st.busy) return;
      const ok = files.filter((f) => isImage(f) || isVideo(f));
      const big = ok.filter((f) => isVideo(f) && f.size > VIDEO_MAX);
      const jobs = ok.filter((f) => !big.includes(f));
      const notes = [];
      if (ok.length < files.length) notes.push("只收 JPG、PNG、GIF、WebP、AVIF 圖片和 MP4、WebM 影片，其他的檔案沒有傳");
      if (big.length) notes.push(`影片太大，單支最大 95 MB（${big.map((f) => f.name).join("、")} 沒有傳）`);
      if (!jobs.length) return say(notes.join("\n"), true);
      st.busy = true; onChange();
      try {
        for (let i = 0; i < jobs.length; i++) {
          const n = jobs.length > 1 ? `（${i + 1}/${jobs.length}）` : "";
          say(`上傳中${n}…`);
          const r = await send({ file: jobs[i] }, (stage, m) => {
            if (stage === "ticket") say("請在跳出的小視窗完成真人驗證（通過一次可以連續傳一批）");
            else if (stage === "read") say(`準備影片${n} ${m.pct}%…`);
            else if (stage === "upload" && isVideo(jobs[i])) say(`上傳影片中${n}（${(jobs[i].size / 1048576).toFixed(1)} MB，請不要關掉這一頁）…`);
          });
          if (mode !== "album" || st.picked.length < ALBUM_MAX) st.picked.push(r.item);
          // 「我的 azu-cat 檔案」：登入傳的放到最前面；沒登入傳的不在帳號裡，切到「這台電腦最近上傳」才看得到剛選起來的那張
          if (r.item.login && mine.page && !mine.files.some((x) => keyOf(x) === keyOf(r.item))) { mine.files.unshift(r.item); mine.total++; }
          if (!r.item.login && st.view === "mine") st.view = "recent";
          await render();
        }
        const next = mode === "album" ? (st.picked.length >= 2 ? "按「插入圖片」排順序、做成輪播" : "輪播要 2 張以上，再傳或再點幾張") : "按「插入圖片」插入";
        say([`傳好了，已幫你選起來，${next}`, ...notes].join("\n"), notes.length > 0);
      } catch (e) {
        say(e.message + "\n" + notes.join("\n"), true);
      } finally { st.busy = false; onChange(); }
    }
    // 編輯畫面放在這個分頁「裡面」（巴哈的視窗會擋掉視窗外面的點擊）；編輯時把分頁原本的內容藏起來
    const edHost = document.createElement("div");
    edHost.dataset.azucatEdHost = "1"; edHost.style.cssText = "display:none;height:min(560px,66vh);min-height:420px";
    box.append(edHost);
    const ownStore = { // 「自己的圖」：存在擴充自己的空間（不會存到巴哈網站上）
      async get() { try { return (await chrome.storage.local.get("ownStamp")).ownStamp || null; } catch { return null; } },
      async set(v) { try { v ? await chrome.storage.local.set({ ownStamp: v }) : await chrome.storage.local.remove("ownStamp"); } catch {} },
    };
    async function editThenUpload(files) {
      if (st.busy || !window.AzuEditor) return;
      const ok = files.filter((f) => isImage(f) || isVideo(f)), out = [], notes = [];
      if (ok.length < files.length) notes.push("只收 JPG、PNG、GIF、WebP、AVIF 圖片和 MP4、WebM 影片，其他的檔案沒有傳");
      st.busy = true; onChange();
      const kids = [...box.children].filter((x) => x !== edHost), shown = kids.map((x) => x.style.display);
      kids.forEach((x) => { x.style.display = "none"; }); edHost.style.display = "block";
      let skipped = 0;
      try {
        for (const f of ok) {
          const why = isVideo(f) ? "影片" : await AzuEditor.editable(f);
          if (why) { out.push(f); notes.push(`${f.name}：${why === "影片" ? "影片不能編輯" : why}，照原檔傳`); continue; }
          let r = null;
          try { r = await AzuEditor.open(f, { host: edHost, store: ownStore }); }
          catch (e) { notes.push(`${f.name}：${e.message}`); continue; }
          if (r) { out.push(r.file); if (r.note) notes.push(`${f.name}：${r.note}`); } else skipped++;
        }
      } finally {
        edHost.style.display = "none"; edHost.textContent = "";
        kids.forEach((x, i) => { x.style.display = shown[i]; });
        st.busy = false; onChange();
      }
      if (!box.isConnected) return; // 編輯到一半巴哈的視窗被關掉：整批當作不傳（不要把已經編好的偷偷傳上去）
      if (skipped) notes.push(`按了「取消」的 ${skipped} 張沒有傳`);
      if (!out.length) return say(notes.join("\n") || "沒有要傳的圖", true);
      await upload(out);
      if (notes.length) say(msg.textContent + "\n" + notes.join("\n"), false);
    }
    const finEd = document.createElement("input");
    finEd.type = "file"; finEd.multiple = true; finEd.hidden = true; finEd.dataset.azucatEditFile = "1";
    finEd.accept = "image/jpeg,image/png,image/gif,image/webp,image/avif,video/mp4,video/webm";
    box.append(finEd);
    finEd.addEventListener("change", (e) => { if (!e.isTrusted) return; /* 跟貼上、拖拉一樣：網頁自己用程式塞檔案、做出來的事件不理（2026-12-05 安全審查） */ const fs = [...finEd.files]; finEd.value = ""; if (fs.length) editThenUpload(fs); });
    editBtn.addEventListener("click", () => { if (!st.busy) finEd.click(); });
    const fin = document.createElement("input");
    fin.type = "file"; fin.multiple = true; fin.hidden = true; fin.dataset.azucatFile = "1";
    fin.accept = "image/jpeg,image/png,image/gif,image/webp,image/avif,video/mp4,video/webm";
    box.append(fin);
    fin.addEventListener("change", (e) => { if (!e.isTrusted) return; const fs = [...fin.files]; fin.value = ""; if (fs.length) upload(fs); });
    pickBtn.addEventListener("click", () => fin.click());
    drop.addEventListener("dragover", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) { e.preventDefault(); e.stopPropagation(); drop.style.borderStyle = "solid"; } });
    drop.addEventListener("dragleave", () => { drop.style.borderStyle = "dashed"; });
    drop.addEventListener("drop", (e) => { if (!e.isTrusted || !e.dataTransfer || !e.dataTransfer.files.length) return; e.preventDefault(); e.stopPropagation(); drop.style.borderStyle = "dashed"; upload([...e.dataTransfer.files]); });
    return { box, st, render, say, paint };
  }
  // 按「插入圖片」：關掉巴哈的視窗（按它自己的「取消」），再照順序插到游標位置（巴哈關視窗後游標還在原處）
  async function insertPicked(items, cancelBtn, note) {
    cancelBtn.click();
    await tick(250);
    const t = editorTarget();
    if (!t) return;
    const caret = t.kind === "pm" ? { range: null } : caretOf(t);
    for (const it of items) await insert(t, caret, it);
    const v = items.filter((x) => x.kind === "video").length;
    toast(note || `azu-cat：已插入 ${items.length} ${v === items.length ? "支影片" : v ? "個檔案" : "張圖"}`);
  }
  // 選好的做成輪播：背景程式拿縮圖 → 這裡拼封面 → 建立輪播 → 關視窗、插入封面（點下去到輪播頁）
  // 進度寫在分頁裡；失敗就留在視窗裡顯示原因，選好的不清掉
  // alive()：巴哈的視窗還在不在；建立途中被關掉就不插入（見 sendAlbum），右下角說清楚有沒有留下輪播
  async function insertAlbum(p, cancel, sync, off, say = p.say, alive = () => p.box.isConnected) {
    const items = p.st.picked.slice();
    if (p.st.busy) return;
    if (items.length < 2) return say("輪播要 2 張以上", true);
    if (items.length > ALBUM_MAX) return say(`輪播最多 ${ALBUM_MAX} 張`, true);
    const bad = items.filter((x) => !albumable(x));
    if (bad.length) return say("輪播裡不能放輪播，也不能放這個版本之前傳的舊紀錄；把有「輪播」標記的取消選取再試", true);
    p.st.busy = true; sync();
    const dropped = () => { p.st.picked.length = 0; p.st.busy = false; say(""); off(); };
    try {
      const r = await sendAlbum(items, (stage) => {
        if (stage === "ticket") say("請在跳出的小視窗完成真人驗證");
        else if (stage === "cover") say("畫輪播封面中…");
        else if (stage === "album") say("建立輪播中…");
      }, alive);
      if (r.cancelled) {
        dropped();
        const it = r.item, mine = it.login ? "、azu-cat.com 的「我的檔案」" : "";
        return toast(`azu-cat：視窗關掉了，文章裡沒有插入東西。\n不過輪播在關掉前已經建好（共 ${it.count || items.length} 張${r.holdLabel ? "，保存 " + r.holdLabel : ""}），留在 azu-cat 分頁的最近上傳${mine}，要用可以再插入；不要的話在工具列的梓喵圖床小視窗按「刪除」`, false, 20000);
      }
      p.st.picked.length = 0; p.st.busy = false; say("");
      off();
      await insertPicked([r.item], cancel, `azu-cat：已${p.st.editing ? "更新" : "插入"}輪播（共 ${r.item.count || items.length} 張${r.holdLabel ? "，保存 " + r.holdLabel : ""}）`);
    } catch (e) {
      if (!e.cancelled) return say(e.message, true);
      dropped();
      toast(e.cancelled === "none" ? "azu-cat：視窗關掉了，已取消：輪播沒有建立，文章裡也沒有插入東西" : `azu-cat：視窗關掉了，文章裡沒有插入東西（${e.message}）`, e.cancelled !== "none");
    } finally { p.st.busy = false; sync(); }
  }

  // 「插入輪播圖片」編輯畫面（2026-12-10）：照巴哈原生輪播「挑選圖片 → 插入輪播圖片」的第二步做，在同一個視窗裡換內容。
  // 編號縮圖可以拖曳排序（手機長按後拖）、右上 ✕ 刪除、鍵盤 Tab 選圖 → Enter 抓 → 方向鍵移 → Enter 放（Esc 取消）、
  // 「挑選圖片」格回去挑、「共 N 張」、取消、套用。class 和文字都照 2026-12-10 在真的巴哈讀到的（巴哈的 CSS 本來就有這些 class，
  // 深色模式也跟著巴哈）；巴哈頁面沒有這些 class 時，下面的 :where() 規則補上版面（優先度 0，有巴哈的 class 時不會蓋掉顏色）
  const ED = {
    dlg: ["w-[90%]", "max-w-[min(90%,120rem)]", "sm:max-w-[40rem]", "tablet:max-w-[56rem]", "desktop:max-w-[67.5rem]"],
    body: "flex flex-1 min-h-0 flex-col px-5",
    hint: "mb-3 text-sm text-tertiary-text",
    ul: "relative grid grid-cols-2 tablet:grid-cols-4 desktop:grid-cols-6 gap-2 content-start flex-1 min-h-0 overflow-y-auto overscroll-y-contain pr-2 max-h-[min(34rem,calc(80vh_-_12rem))] select-none [-webkit-touch-callout:none]",
    li: "relative touch-pan-y",
    card: "relative aspect-square overflow-hidden rounded bg-f2-bg border transition-[box-shadow,opacity] duration-150 ease-out motion-reduce:transition-none outline-none focus-visible:border focus-visible:border-primary-light cursor-grab hover:border-primary-light",
    idle: " border-primary-border", grab: " border-primary ring-2 ring-primary ring-offset-2 ring-offset-base-bg shadow-floating", dim: " border-primary-border opacity-40",
    img: "h-full w-full object-cover",
    no: "absolute left-1 top-1 flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-2xs font-medium text-white bg-primary-light",
    del: "absolute right-1 top-1 flex h-7 w-7 tablet:h-6 tablet:w-6 items-center justify-center rounded-full bg-pure-black/60 text-white opacity-90 transition-opacity duration-150 motion-reduce:transition-none hover:bg-pure-black/80 hover:opacity-100 focus-visible:opacity-100",
    add: "ease-out select-none text-base flex aspect-square w-full flex-col items-center justify-center gap-1 p-0 rounded border border-dashed border-primary-border text-tertiary-text transition-colors duration-150 motion-reduce:transition-none hover:border-primary-light hover:bg-primary-light/10 hover:text-primary-light dark:hover:bg-primary/10",
    foot: "flex items-center mt-3 gap-2 justify-end px-5 pb-5",
  };
  const ED_X = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 -960 960 960" class="h-4 w-4 fill-current" style="width:16px;height:16px;fill:currentColor"><path d="M480-424 284-228q-11 11-28 11t-28-11-11-28 11-28l196-196-196-196q-11-11-11-28t11-28 28-11 28 11l196 196 196-196q11-11 28-11t28 11 11 28-11 28L536-480l196 196q11 11 11 28t-11 28-28 11-28-11z"/></svg>';
  const ED_PLUS = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 -960 960 960" class="h-6 w-6 fill-current" style="width:24px;height:24px;fill:currentColor"><path d="M440-440H240q-17 0-28.5-11.5T200-480t11.5-28.5T240-520h200v-200q0-17 11.5-28.5T480-760t28.5 11.5T520-720v200h200q17 0 28.5 11.5T760-480t-11.5 28.5T720-440H520v200q0 17-11.5 28.5T480-200t-28.5-11.5T440-240z"/></svg>';
  let edCss = null, edSeq = 0;
  function edStyle() {
    if (edCss && edCss.isConnected) return;
    edCss = document.createElement("style");
    edCss.textContent = "[data-azucat-hid]{display:none!important}"
      + ":where([data-azucat-ed-ul]){display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.5rem;align-content:start;overflow-y:auto;overscroll-behavior-y:contain;margin:0;padding:0 .5rem 0 0;list-style:none;max-height:min(34rem,calc(80vh - 12rem));user-select:none;-webkit-touch-callout:none}"
      + "@media (min-width:768px){:where([data-azucat-ed-ul]){grid-template-columns:repeat(4,minmax(0,1fr))}:where([data-azucat-ed-del]){width:1.5rem;height:1.5rem}}"
      + "@media (min-width:1280px){:where([data-azucat-ed-ul]){grid-template-columns:repeat(6,minmax(0,1fr))}}"
      + ":where([data-azucat-ed-li]){position:relative;touch-action:pan-y}"
      + ":where([data-azucat-ed-card]){position:relative;aspect-ratio:1/1;overflow:hidden;border:1px solid rgb(229,229,229);border-radius:.25rem;cursor:grab}"
      + ":where([data-azucat-ed-card] img,[data-azucat-ed-card] canvas){display:block;width:100%;height:100%;object-fit:cover}"
      + ":where([data-azucat-ed-no]){position:absolute;left:.25rem;top:.25rem;display:flex;height:1.25rem;min-width:1.25rem;align-items:center;justify-content:center;border-radius:9999px;padding:0 .25rem;font-size:11px;color:#fff;background:rgb(17,170,193)}"
      + ":where([data-azucat-ed-del]){position:absolute;right:.25rem;top:.25rem;display:flex;width:1.75rem;height:1.75rem;align-items:center;justify-content:center;border:0;border-radius:9999px;padding:0;color:#fff;background:rgba(0,0,0,.6);cursor:pointer}"
      + ":where([data-azucat-ed-add]){display:flex;width:100%;aspect-ratio:1/1;flex-direction:column;align-items:center;justify-content:center;gap:.25rem;padding:0;border:1px dashed rgb(229,229,229);border-radius:.25rem;background:transparent;color:rgb(140,140,140);cursor:pointer}"
      + ":where([data-azucat-ed-foot]){display:flex;align-items:center;justify-content:flex-end;gap:.5rem;margin-top:.75rem;padding:0 1.25rem 1.25rem}"
      + ":where([data-azucat-ed-body]){display:flex;flex:1;min-height:0;flex-direction:column;padding:0 1.25rem}";
    document.documentElement.appendChild(edCss);
  }
  // dlg：巴哈的視窗；h2、main、foot：巴哈的標題、內容區、底下那排（編輯時藏起來，旁邊放我們的）；cancel、bahaIns：取消、插入圖片（拿來抄 class）
  // back()：回挑圖分頁；apply(say)：建立輪播並插入；changed()：選的東西變了（挑圖分頁的號碼、按鈕跟著變）
  function albumEditor({ dlg, h2, main, foot, cancel, bahaIns, p, back, apply, changed }) {
    const id = "azucat-ed-" + ++edSeq;
    const mk = (tag, cls, attr) => { const e = document.createElement(tag); if (cls) e.className = cls; if (attr) e.setAttribute("data-azucat-" + attr, ""); return e; };
    const head = h2.cloneNode(true);
    head.removeAttribute("id"); head.id = id + "-title"; head.setAttribute("data-azucat-ed", "");
    for (const n of [...head.childNodes]) if (!(n.nodeType === 1 && n.localName === "svg")) n.remove(); // 留巴哈標題前面的小圖示，字換掉
    const headText = document.createTextNode("插入輪播圖片"); // 鉛筆進來的是「編輯輪播圖片」（巴哈 i18n 的 editTitle）
    head.append(headText);
    const body = mk("div", ED.body, "ed-body"); body.setAttribute("data-azucat-ed", "");
    const hint = mk("p", ED.hint); hint.id = id + "-hint";
    const kbHint = mk("span", "block text-xs"); kbHint.style.display = "block"; kbHint.style.fontSize = "12px";
    hint.append("拖曳圖片可調整順序（手機請長按後拖曳），點右上角 ✕ 可刪除。", kbHint);
    kbHint.textContent = "鍵盤：Tab 選到圖片 → Enter 抓取 → 方向鍵移動 → Enter 放下（Esc 取消）。";
    const ul = mk("ul", ED.ul, "ed-ul"); ul.setAttribute("aria-label", "輪播圖片");
    const live = mk("p", "sr-only"); live.setAttribute("aria-live", "polite");
    live.style.cssText = "position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0";
    const msg = mk("p", "", "ed-msg"); msg.style.cssText = "margin:8px 0 0;font-size:12px;min-height:0;white-space:pre-line";
    body.append(hint, ul, live, msg);
    const addLi = mk("li", "relative");
    const add = mk("button", ED.add, "ed-add"); add.type = "button"; add.innerHTML = ED_PLUS;
    const addT = mk("span", "text-xs"); addT.textContent = "挑選圖片"; addT.style.fontSize = "12px"; add.append(addT); addLi.append(add);
    const bar = mk("div", ED.foot, "ed-foot"); bar.setAttribute("data-azucat-ed", "");
    const left = mk("div", "mr-auto flex items-center"); left.style.marginRight = "auto";
    const count = mk("span", "text-xs text-tertiary-text", "ed-count"); count.style.fontSize = "12px"; left.append(count);
    const no = mk("button", cancel.className, "ed-cancel"); no.type = "button"; no.textContent = "取消";
    const ok = mk("button", bahaIns.className, "ed-apply"); ok.type = "button"; ok.textContent = "套用";
    bar.append(left, no, ok);
    let isOpen = false, added = [], drag = null, kb = null, gone = null;
    const lis = () => [...ul.querySelectorAll("[data-azucat-ed-li]")];
    const say = (text, bad) => { msg.textContent = text; msg.style.color = bad ? "#d93025" : ""; };
    const tell = (t) => { live.textContent = t; };
    const total = () => p.st.picked.length;
    // 卡片的樣子：抓著的那張（拖曳或鍵盤）亮框，其他變淡（照巴哈）
    function look(on) {
      lis().forEach((li, i) => {
        const c = li.firstElementChild;
        c.className = ED.card + (on ? (li === on ? ED.grab : ED.dim) : ED.idle);
        c.style.opacity = on && li !== on ? "0.4" : "";
        c.setAttribute("aria-label", `第 ${i + 1} 張圖片` + (li === on ? "，已抓取" : ""));
        li.dataset.cardIndex = String(i);
        li.querySelector("[data-azucat-ed-no]").textContent = String(i + 1);
        li.querySelector("[data-azucat-ed-del]").setAttribute("aria-label", `刪除第 ${i + 1} 張圖片`);
      });
    }
    // 照畫面上的順序更新選的清單（拖曳、鍵盤放下之後）
    function commit() {
      const by = new Map(p.st.picked.map((it) => [keyOf(it), it]));
      const next = lis().map((li) => by.get(li.dataset.azucatKey)).filter(Boolean);
      if (next.length === p.st.picked.length) p.st.picked.splice(0, p.st.picked.length, ...next);
      changed();
    }
    function card(it, i) {
      const li = mk("li", ED.li, "ed-li"); li.dataset.azucatKey = keyOf(it);
      const c = mk("div", ED.card + ED.idle, "ed-card"); c.tabIndex = 0;
      c.setAttribute("aria-roledescription", "可排序圖片"); c.setAttribute("aria-describedby", hint.id); c.title = titleOf(it);
      const src = linked(it) ? it.cover : it.url;
      const broken = () => { c.textContent = ""; const s = mk("span"); s.textContent = "圖片無法載入"; s.style.cssText = "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:12px;opacity:.7"; c.append(s, n, x); };
      const n = mk("span", ED.no, "ed-no"); n.setAttribute("aria-hidden", "true");
      const x = mk("button", ED.del, "ed-del"); x.type = "button"; x.dataset.noDrag = "true"; x.innerHTML = ED_X;
      if (src) {
        const im = mk("img", ED.img); im.alt = ""; im.draggable = false; im.loading = "lazy"; im.referrerPolicy = "no-referrer";
        im.onerror = broken; im.onload = () => sharpen(c, im); im.src = src; c.append(im);
      }
      c.append(n, x); addTag(c, it); li.append(c);
      x.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); if (!p.st.busy && !drag && !kb) remove(li); });
      c.addEventListener("pointerdown", (e) => down(e, li));
      c.addEventListener("contextmenu", (e) => { if (drag) e.preventDefault(); }); // 手機長按拖的時候不要跳出圖片選單
      c.addEventListener("keydown", (e) => grab(e, li));
      return li;
    }
    function render(focus) {
      ul.textContent = "";
      p.st.picked.forEach((it, i) => ul.append(card(it, i)));
      ul.append(addLi);
      look(null); sync();
      if (focus != null) { const l = lis(); (l[Math.min(focus, l.length - 1)]?.firstElementChild || add).focus(); }
    }
    function sync() {
      if (!isOpen) return;
      const n = total();
      count.textContent = n < 2 ? `共 ${n} 張（輪播要 2 張以上）` : `共 ${n} 張`;
      ok.disabled = n < 2 || p.st.busy; no.disabled = p.st.busy; add.disabled = p.st.busy;
      ok.style.opacity = ok.disabled ? ".5" : ""; ok.style.cursor = ok.disabled ? "not-allowed" : "";
      for (const b of ul.querySelectorAll("[data-azucat-ed-del]")) b.disabled = p.st.busy;
    }
    function remove(li) {
      const i = lis().indexOf(li);
      if (i < 0) return;
      p.st.picked.splice(i, 1); changed();
      render(i); say("");
      tell(`已刪除第 ${i + 1} 張圖片，共 ${total()} 張`);
    }
    // 滑鼠：按住移動 4 px 才算拖（單純點一下不會動）；手機：長按 0.4 秒才開始拖，還沒到就移動＝要捲動，不拖
    function down(e, li) {
      if (p.st.busy || kb || drag || e.button > 0 || e.target.closest("[data-no-drag]")) return;
      const touch = e.pointerType === "touch" || e.pointerType === "pen";
      drag = { li, pid: e.pointerId, sx: e.clientX, sy: e.clientY, on: false, touch, timer: 0 };
      if (touch) drag.timer = setTimeout(() => { if (drag && !drag.on) start(); }, 400);
      else { e.preventDefault(); try { e.target.setPointerCapture(e.pointerId); } catch {} } // 不要選到字、不要拖出圖片；拖到視窗外放開也收得到
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", abort, true);
      window.addEventListener("touchmove", hold, { capture: true, passive: false });
    }
    function start() { drag.on = true; drag.li.style.pointerEvents = "none"; look(drag.li); }
    function hold(e) { if (drag && drag.on) e.preventDefault(); } // 拖的時候畫面不要跟著捲
    function move(e) {
      if (!drag || e.pointerId !== drag.pid) return;
      if (!drag.on) {
        const d = Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy);
        if (drag.touch) { if (d > 8) stop(); return; }
        if (d < 4) return;
        start();
      }
      e.preventDefault();
      const t = document.elementFromPoint(e.clientX, e.clientY)?.closest?.("[data-azucat-ed-li]");
      if (!t || t === drag.li || t.parentElement !== ul) return;
      const l = lis(), a = l.indexOf(drag.li), b = l.indexOf(t);
      if (b > a) t.after(drag.li); else t.before(drag.li);
      look(drag.li);
    }
    function up(e) {
      if (!drag || e.pointerId !== drag.pid) return;
      const was = drag.on, li = drag.li;
      stop();
      if (was) { commit(); look(null); tell(`已放下，目前在第 ${lis().indexOf(li) + 1} 個位置`); }
    }
    function abort(e) { if (!drag || e.pointerId !== drag.pid) return; const was = drag.on; stop(); if (was) render(); } // 被系統打斷：回到原本的順序
    function stop() {
      if (!drag) return;
      clearTimeout(drag.timer); drag.li.style.pointerEvents = "";
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", abort, true);
      window.removeEventListener("touchmove", hold, { capture: true });
      drag = null;
    }
    // 鍵盤：在圖片上按 Enter（或空白鍵）抓起來，抓著的時候整個視窗的按鍵先給這裡處理（巴哈的 Esc 不會把視窗關掉）
    function grab(e, li) {
      if (kb || drag || p.st.busy || e.target !== li.firstElementChild || e.isComposing) return;
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault(); e.stopPropagation();
      kb = { li, from: lis().indexOf(li) };
      look(li);
      tell(`已抓取第 ${kb.from + 1} 張圖片，共 ${total()} 張。方向鍵移動，Enter 放下，Esc 取消。`);
      window.addEventListener("keydown", kbKey, true);
    }
    function cols() { const l = lis(); if (!l.length) return 1; const top = l[0].offsetTop; let n = 0; for (const x of l) { if (x.offsetTop !== top) break; n++; } return Math.max(1, n); }
    function kbKey(e) {
      if (!kb) return window.removeEventListener("keydown", kbKey, true);
      if (!dlg.isConnected || !isOpen) { kb = null; return window.removeEventListener("keydown", kbKey, true); }
      const k = e.key, li = kb.li;
      if (k === "Tab") { drop(); return; } // Tab 走開＝放下，焦點照常移動
      const step = { ArrowLeft: -1, ArrowUp: -cols(), ArrowRight: 1, ArrowDown: cols() }[k];
      if (step === undefined && k !== "Enter" && k !== " " && k !== "Escape") return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.repeat && (k === "Enter" || k === " ")) return;
      if (step !== undefined) {
        const l = lis(), a = l.indexOf(li), b = Math.max(0, Math.min(l.length - 1, a + step));
        if (b !== a) { if (b > a) l[b].after(li); else l[b].before(li); }
        look(li); li.firstElementChild.focus();
        tell(`已移到第 ${b + 1} 個位置，共 ${total()} 張`);
      } else if (k === "Escape") {
        const from = kb.from; kb = null; window.removeEventListener("keydown", kbKey, true);
        render(from); tell("已取消，順序回復原狀");
      } else drop();
    }
    function drop() {
      if (!kb) return;
      const li = kb.li; kb = null; window.removeEventListener("keydown", kbKey, true);
      commit(); look(null); li.firstElementChild.focus();
      tell(`已放下，目前在第 ${lis().indexOf(li) + 1} 個位置`);
    }
    // 沒抓著圖的時候按 Esc：跟巴哈一樣回上一步（挑圖），不關視窗
    function esc(e) {
      if (!dlg.isConnected) return close();
      if (e.key !== "Escape" || kb || e.isComposing) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (p.st.busy) return; // 建立輪播中：不回上一步、也不讓巴哈關視窗
      if (drag) { const was = drag.on; stop(); if (was) render(); return; }
      back();
    }
    add.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); if (!p.st.busy) back(); });
    no.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); if (!p.st.busy) cancel.click(); });
    ok.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); if (!ok.disabled) apply(say); });
    function open(title) {
      if (title) headText.data = title;
      if (!isOpen) {
        isOpen = true; edStyle();
        added = ED.dlg.filter((c) => !dlg.classList.contains(c)); dlg.classList.add(...added);
        dlg.setAttribute("data-azucat-edit", "");
        for (const el of [h2, main, foot]) el.setAttribute("data-azucat-hid", "");
        h2.before(head); main.after(body); foot.after(bar);
        window.addEventListener("keydown", esc, true);
        // 巴哈自己把視窗拿掉（右上 ⊗、React 重畫）：馬上收掉按鍵、拖曳的監聽
        gone = new MutationObserver(() => { if (!dlg.isConnected) close(); });
        gone.observe(document.body, { childList: true, subtree: true });
      }
      say(""); render(); tell(`共 ${total()} 張`);
      (lis()[0]?.firstElementChild || add).focus();
    }
    function close() {
      if (!isOpen) return;
      isOpen = false; stop();
      if (kb) { kb = null; window.removeEventListener("keydown", kbKey, true); }
      window.removeEventListener("keydown", esc, true);
      if (gone) { gone.disconnect(); gone = null; }
      dlg.removeAttribute("data-azucat-edit"); if (added.length) dlg.classList.remove(...added); added = [];
      for (const el of [h2, main, foot]) el.removeAttribute("data-azucat-hid");
      head.remove(); body.remove(); bar.remove();
    }
    return { open, close, sync, get isOpen() { return isOpen; } };
  }

  // 新版（React，Base UI 的 Tabs）：分頁、內容區都是 React 管的，不能拿掉，只蓋住：開 azu-cat 分頁時用 CSS 把巴哈的內容藏起來
  let dlgCss = null;
  function dlgStyle() {
    if (dlgCss && dlgCss.isConnected) return;
    dlgCss = document.createElement("style");
    dlgCss.textContent = '[data-azucat-on] > [role="tabpanel"]{display:none!important}[data-azucat-on] > [data-azucat-panel]{display:flex!important;flex:1}[data-azucat-on-old] > :not(ul):not([data-azucat-panel]){display:none!important}[data-azucat-on-old] > [data-azucat-panel]{display:flex!important}';
    document.documentElement.appendChild(dlgCss);
  }
  // 新版兩種視窗：標題「上傳圖片」＝插入圖片（image）；「挑選圖片」「插入輪播圖片」＝插入輪播（album）
  const DLG_MODE = { "上傳圖片": "image", "挑選圖片": "album", "插入輪播圖片": "album" };
  function mountDlgNew() {
    for (const dlg of document.querySelectorAll('[role="dialog"]')) {
      const h2 = dlg.querySelector("h2"), list = dlg.querySelector('[role="tablist"]');
      const mode = h2 && DLG_MODE[(h2.textContent || "").trim()];
      if (!mode || !list || list.querySelector("[data-azucat-tab]")) continue;
      const tabs = [...list.querySelectorAll('[role="tab"]')], root = list.closest(".group") ? list.closest(".group").parentElement : list.parentElement.parentElement;
      const foot = dlg.querySelector('[data-dialog-footer]') || dlg;
      const fb = [...foot.querySelectorAll("button")];
      const cancel = fb.find((b) => b.textContent.trim() === "取消");
      const bahaIns = fb.find((b) => b.textContent.trim() === "插入圖片") || fb.filter((b) => b !== cancel && b.textContent.trim()).pop();
      if (!tabs.length || !root || !bahaIns || !cancel) continue;
      dlgStyle();
      const tab = document.createElement("button");
      tab.type = "button"; tab.setAttribute("role", "tab"); tab.setAttribute("aria-selected", "false"); tab.dataset.azucatTab = mode;
      tab.className = (tabs.find((x) => !x.hasAttribute("data-active")) || tabs[0]).className;
      tab.textContent = "azu-cat";
      const n = tabs.length + 1;
      for (const x of [...tabs, tab]) x.style.width = 100 / n + "%";
      const bar = list.querySelector('[role="presentation"]');
      list.insertBefore(tab, bar);
      const mine = bahaIns.cloneNode(false);
      mine.removeAttribute("id"); mine.removeAttribute("disabled"); mine.dataset.azucatInsert = mode; mine.style.display = "none";
      bahaIns.after(mine);
      // 插入圖片的視窗：挑 2 張以上多一個「做成輪播插入」
      const asAlbum = mode === "image" ? bahaIns.cloneNode(false) : null;
      if (asAlbum) { asAlbum.removeAttribute("id"); asAlbum.removeAttribute("disabled"); asAlbum.dataset.azucatAlbum = "1"; asAlbum.style.display = "none"; asAlbum.textContent = "做成輪播插入"; asAlbum.title = "把選好的做成 azu-cat 輪播：插入一張巴哈輪播樣子的封面，點下去左右滑看全部"; mine.before(asAlbum); }
      const p = makePanel(() => sync(), mode);
      root.append(p.box);
      let saved = null;
      // 輪播：跟巴哈一樣先挑圖，按「插入圖片」到第二步「插入輪播圖片」排順序、刪掉不要的，按「套用」才建立 azu-cat 輪播。
      // 「插入圖片」視窗的「做成輪播插入」也一樣先到這一步（2026-12-10 使用者錄影：以前按了直接插，沒經過排序視窗）
      const ed = albumEditor({
        dlg, h2, main: dlg.querySelector("[data-dialog-body]") || root, foot: foot === dlg ? cancel.parentElement : foot, cancel, bahaIns, p,
        back: () => { ed.close(); p.paint(); sync(); tab.focus(); },
        apply: (say) => insertAlbum(p, cancel, sync, () => { ed.close(); off(); }, say, () => dlg.isConnected && dlg.getClientRects().length > 0),
        changed: () => { p.paint(); sync(); },
      });
      // 進第二步前先擋掉不能做成輪播的（輪播裡放輪播、太多張），錯誤寫在挑圖分頁裡
      function openEd() {
        const items = p.st.picked;
        if (!items.length || p.st.busy) return;
        if (items.length > ALBUM_MAX) return p.say(`輪播最多 ${ALBUM_MAX} 張`, true);
        if (items.some((x) => !albumable(x))) return p.say("輪播裡不能放輪播，也不能放這個版本之前傳的舊紀錄；把有「輪播」標記的取消選取再試", true);
        p.say(""); ed.open();
      }
      function sync() {
        const n = p.st.picked.length;
        ed.sync();
        if (mode === "album") {
          mine.textContent = n ? `插入圖片（${n}）` : "插入圖片";
          mine.disabled = !n || p.st.busy;
        } else {
          mine.textContent = n ? `插入圖片（${n}）` : "插入圖片";
          mine.disabled = !n || p.st.busy;
          const on = root.hasAttribute("data-azucat-on") && n >= 2;
          asAlbum.style.display = on ? "" : "none"; asAlbum.disabled = !on || p.st.busy;
        }
      }
      function on() {
        if (root.hasAttribute("data-azucat-on")) return;
        const act = tabs.find((x) => x.hasAttribute("data-active"));
        saved = { act, bar: bar && ["width", "transform", "background-color"].map((k) => [k, bar.style.getPropertyValue(k), bar.style.getPropertyPriority(k)]) };
        if (act) act.removeAttribute("data-active");
        root.setAttribute("data-azucat-on", "");
        tab.setAttribute("data-active", ""); tab.setAttribute("aria-selected", "true"); tab.style.color = purpleBy(tabs[0]);
        // 巴哈（Base UI）會自己重算 --active-tab-left，蓋掉設定的值；直接用百分比把指示條釘在最後一格（azu-cat 分頁）
        if (bar) { bar.style.setProperty("width", 100 / n + "%", "important"); bar.style.setProperty("transform", `translateX(${(n - 1) * 100}%)`, "important"); bar.style.setProperty("background-color", tab.style.color, "important"); }
        bahaIns.style.display = "none"; mine.style.display = "";
        sync(); p.render();
      }
      function off() {
        if (!root.hasAttribute("data-azucat-on")) return;
        root.removeAttribute("data-azucat-on");
        tab.removeAttribute("data-active"); tab.setAttribute("aria-selected", "false"); tab.style.color = "";
        if (bar && saved && saved.bar) for (const [k, v, pr] of saved.bar) { if (v) bar.style.setProperty(k, v, pr); else bar.style.removeProperty(k); }
        if (saved && saved.act) saved.act.setAttribute("data-active", "");
        bahaIns.style.display = ""; mine.style.display = "none";
        if (asAlbum) asAlbum.style.display = "none";
      }
      tab.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); if (e.isTrusted && !p.st.armed) { p.st.armed = true; if (root.hasAttribute("data-azucat-on")) p.render(); } on(); });
      list.addEventListener("click", (e) => { if (e.target.closest('[role="tab"]') && !e.target.closest("[data-azucat-tab]")) off(); }, true); // 先還原，巴哈自己的切換再接手
      mine.addEventListener("click", async (e) => {
        e.preventDefault(); e.stopPropagation();
        if (mode === "album") return openEd();
        if (!p.st.picked.length || p.st.busy) return;
        const items = p.st.picked.splice(0);
        off();
        await insertPicked(items, cancel);
      });
      if (asAlbum) asAlbum.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); if (p.st.picked.length >= 2) openEd(); });
      cancel.addEventListener("click", () => { if (p.st.busy) return; p.st.picked.length = 0; ed.close(); off(); });
      // 編輯器裡按輪播的鉛筆打開的：直接到 azu-cat 分頁、帶入這個輪播的每張，進「編輯輪播圖片」排序畫面
      // 只接剛剛（3 秒內）程式點「插入輪播圖片」打開的那個視窗；過了就丟掉，使用者之後自己開的視窗不會被帶入
      if (pendingEdit && Date.now() - pendingEdit.at > 3000) pendingEdit = null;
      if (mode === "album" && pendingEdit) {
        const pe = pendingEdit; pendingEdit = null;
        p.st.armed = true; p.st.editing = true; // 是使用者自己按鉛筆來的
        on();
        p.st.picked.splice(0, p.st.picked.length, ...pe.items);
        p.paint(); sync();
        ed.open("編輯輪播圖片");
      }
    }
  }

  // 舊版（jQuery 的 dialogify）：分頁是 ul.tab-menu 的 li，內容是 .tab-wrapper 底下各自 display:none 切換。舊版沒有輪播視窗
  function mountDlgOld() {
    for (const dlg of document.querySelectorAll("dialog.dialogify")) {
      const title = dlg.querySelector(".dialogify_title"), ul = dlg.querySelector("ul.tab-menu"), wrap = dlg.querySelector(".tab-wrapper");
      if (!dlg.open) { const r = wrap && wrap.hasAttribute("data-azucat-on-old"); if (r && dlg.azucatOff) dlg.azucatOff(); continue; }
      if (!title || !ul || !wrap || (title.textContent || "").trim() !== "插入圖片" || ul.querySelector("[data-azucat-tab]")) continue;
      const box = dlg.querySelector(".btn-box");
      const btns = box ? [...box.querySelectorAll("button")] : [];
      const bahaIns = btns.find((b) => b.textContent.trim() === "插入圖片"), cancel = btns.find((b) => b.textContent.trim() === "取消");
      if (!bahaIns || !cancel) continue;
      dlgStyle();
      const items = [...ul.querySelectorAll(":scope > li")];
      const li = document.createElement("li"), a = document.createElement("a");
      li.className = "tab-menu__azucat"; li.dataset.azucatTab = "1"; a.href = "javascript:;"; a.textContent = "azu-cat"; li.append(a);
      const hr = ul.querySelector(":scope > hr");
      ul.insertBefore(li, hr);
      for (const x of [...items, li]) if (getComputedStyle(x).display !== "none") x.style.width = "25%";
      // 底線（hr）巴哈用 CSS 照三個分頁的位置擺，多一個分頁就對不上，改成照目前選的分頁自己擺
      const placeHr = () => {
        const cur = li.classList.contains("active") ? li : items.find((x) => x.classList.contains("active"));
        if (!hr || !cur) return;
        const ul0 = ul.getBoundingClientRect(), r = cur.getBoundingClientRect();
        hr.style.setProperty("left", Math.round(r.left - ul0.left - ul.clientLeft) + "px", "important");
        hr.style.setProperty("width", Math.round(r.width) + "px", "important");
      };
      placeHr();
      const mine = document.createElement("button");
      mine.type = "button"; mine.className = "btn btn-insert btn-primary"; mine.dataset.azucatInsert = "1"; mine.style.display = "none";
      const asAlbum = document.createElement("button");
      asAlbum.type = "button"; asAlbum.className = "btn btn-insert btn-primary"; asAlbum.dataset.azucatAlbum = "1"; asAlbum.style.display = "none";
      asAlbum.textContent = "做成輪播插入"; asAlbum.title = "把選好的做成 azu-cat 輪播：插入一張巴哈輪播樣子的封面，點下去左右滑看全部";
      bahaIns.after(asAlbum, mine);
      const p = makePanel(() => sync());
      p.box.style.minHeight = "260px";
      wrap.append(p.box);
      let prev = null;
      function sync() {
        const n = p.st.picked.length;
        mine.textContent = n ? `插入圖片（${n}）` : "插入圖片";
        mine.disabled = !n || p.st.busy; mine.classList.toggle("is-disabled", mine.disabled);
        const show = wrap.hasAttribute("data-azucat-on-old") && n >= 2;
        asAlbum.style.display = show ? "" : "none"; asAlbum.disabled = !show || p.st.busy; asAlbum.classList.toggle("is-disabled", asAlbum.disabled);
      }
      function on() {
        if (wrap.hasAttribute("data-azucat-on-old")) return;
        prev = items.find((x) => x.classList.contains("active"));
        for (const x of items) x.classList.remove("active");
        li.classList.add("active"); a.style.color = purpleBy(title); placeHr();
        if (hr) for (const k of ["background-color", "border-color"]) hr.style.setProperty(k, a.style.color, "important");
        wrap.setAttribute("data-azucat-on-old", "");
        bahaIns.style.display = "none"; mine.style.display = "";
        sync(); p.render();
      }
      function off() {
        if (!wrap.hasAttribute("data-azucat-on-old")) return;
        wrap.removeAttribute("data-azucat-on-old");
        li.classList.remove("active"); a.style.color = "";
        if (hr) for (const k of ["background-color", "border-color"]) hr.style.removeProperty(k);
        if (prev && !items.some((x) => x.classList.contains("active"))) prev.classList.add("active");
        bahaIns.style.display = ""; mine.style.display = "none"; asAlbum.style.display = "none";
      }
      dlg.azucatOff = () => { if (p.st.busy) return; p.st.picked.length = 0; off(); };
      li.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); if (e.isTrusted && !p.st.armed) { p.st.armed = true; if (wrap.hasAttribute("data-azucat-on-old")) p.render(); } on(); });
      ul.addEventListener("click", (e) => { const x = e.target.closest("li"); if (x && x !== li) off(); setTimeout(placeHr, 0); }, true);
      mine.addEventListener("click", async (e) => {
        e.preventDefault(); e.stopPropagation();
        if (!p.st.picked.length || p.st.busy) return;
        const its = p.st.picked.splice(0);
        off();
        await insertPicked(its, cancel);
      });
      asAlbum.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); insertAlbum(p, cancel, sync, off, p.say, () => dlg.isConnected && dlg.open); });
      cancel.addEventListener("click", () => dlg.azucatOff());
    }
  }

  // 編輯器裡的 azu-cat 輪播（2026-12-10）：巴哈原生輪播在編輯器裡是「一排 72 px 高的縮圖＋綠色『輪播 · N 張』、外面一圈虛線」（.swiper-preview），
  // 我們插的是「封面圖＋連結」。只用 CSS 把編輯器裡的封面顯示成一樣的樣子：封面只露出底下那排縮圖（縮成 72 px 高）、下面加「輪播 · N 張」。
  // 只改編輯器裡看到的，文件內容、發出去的文章都不變（文章裡還是 6576470 那張原生樣子的大封面）。
  // 認法：連結是 /s/代號、裡面的圖是 /u/同一個代號（輪播封面的檔名就是輪播代號），一般圖片不會被改到
  const albumN = new Map(); // 輪播代號 → 張數（undefined＝查詢中、null＝查不到）
  let albumCss = null, albumKey = "";
  // 輪播裡的每張（背景程式讀 azu-cat 輪播頁）：同一個輪播只問一次，讀不到下次再問
  const albumInfoP = new Map();
  function albumInfo(id) {
    if (!albumInfoP.has(id)) {
      const p = Promise.resolve().then(() => chrome.runtime.sendMessage({ type: "azucat-album", id })).then((r) => (r && Array.isArray(r.items) && r.items.length ? r : null), () => null);
      albumInfoP.set(id, p);
      p.then((r) => { if (!r) setTimeout(() => albumInfoP.delete(id), 60000); }); // 讀不到：1 分鐘內不再問（文章頁畫面一直變也不會一直打 azu-cat）
    }
    return albumInfoP.get(id);
  }
  async function albumCount(id) {
    let n = null;
    try { const { recent = [] } = await chrome.storage.local.get("recent"); const r = recent.find((x) => x.kind === "album" && x.id === id); if (r && r.count > 0) n = r.count; } catch {}
    if (!n) { const r = await albumInfo(id); if (r && r.n > 0) n = r.n; }
    albumN.set(id, n); albumLook();
  }
  // 連結可能是巴哈的轉址（…/redir.php?url=原網址）：解開再看
  function hrefOf(a) {
    let h = a.getAttribute("href") || "";
    try { const u = new URL(h, location.href), q = u.searchParams.get("url"); if (q && /redir/i.test(u.pathname)) h = q; } catch {}
    return h;
  }
  // 這張圖是不是 azu-cat 輪播的封面：外面的連結是 /s/代號、圖是 /u/同一個代號（輪播封面的檔名就是輪播代號）
  function albumIdOf(im) {
    const a = im && im.closest("a");
    if (!a) return null;
    const m = /\/s\/([A-Za-z0-9]{10})\/?$/.exec(hrefOf(a).split(/[?#]/)[0]);
    if (!m) return null;
    // 文章頁的圖先放佔位圖、真的網址在 data-src（巴哈用 lazysizes），三個都看
    return ["src", "data-src", "data-original"].some((k) => (im.getAttribute(k) || "").includes("/u/" + m[1] + ".")) ? m[1] : null;
  }
  // 插進去的一整段：封面連結，後面有「換行＋同一個網址的文字連結」就一起算
  function albumBlock(im) {
    const a = im.closest("a"), br = a.nextSibling, b = br && br.nodeName === "BR" ? br.nextSibling : null;
    return [a, b && b.nodeName === "A" && hrefOf(b) === hrefOf(a) ? b : a];
  }
  function albumLook() {
    const pm = document.querySelector(".ProseMirror");
    const ids = [];
    if (pm) for (const im of pm.querySelectorAll('a[href*="/s/"] img[src*="/u/"]')) {
      const id = albumIdOf(im);
      if (id && !ids.includes(id)) ids.push(id);
    }
    for (const id of ids) if (!albumN.has(id)) { albumN.set(id, undefined); albumCount(id); }
    const key = ids.map((id) => id + ":" + albumN.get(id)).join(",");
    if (key === albumKey && (!ids.length || (albumCss && albumCss.isConnected))) return;
    albumKey = key;
    if (!albumCss || !albumCss.isConnected) { albumCss = document.createElement("style"); albumCss.dataset.azucatAlbumLook = "1"; document.documentElement.append(albumCss); }
    albumCss.textContent = ids.map((id) => {
      const a = `.ProseMirror a[href$="/s/${id}"]`, im = `img[src*="/u/${id}."]`, n = albumN.get(id);
      return `${a}:has(${im}){display:inline-block;margin:6px 0;padding:2px 4px;outline:1px dashed #999;text-decoration:none;line-height:0}`
        // 封面 688 寬（畫 2 倍）、最底下是 10 px 留白＋1 px 外框，縮圖列高 120：縮成 0.6 倍＝縮圖列 72 px 高，往下推 6.6 px 把留白藏掉
        + `${a} ${im}{display:block;width:min(413px,100%)!important;max-width:100%!important;height:auto!important;aspect-ratio:413/72;object-fit:cover;object-position:left 0 bottom -6.6px;border-radius:4px}`
        + `${a}:has(${im})::after{content:"輪播 · ${n ? n + " 張" : "azu-cat"}";display:block;width:fit-content;margin-top:4px;padding:1px 8px;border-radius:10px;background:#33aa77;color:#fff;font-size:12px;line-height:1.5;font-weight:400}`;
    }).join("");
  }

  // 選到 azu-cat 輪播時的工具列（2026-12-10）：巴哈跳出的是一般圖片的（編輯圖片、對齊、編輯尺寸、刪除），
  // 原生輪播只有兩顆：鉛筆（回「插入輪播圖片」重新排序）、垃圾桶（整個輪播刪掉）。巴哈的那幾顆先藏起來，換上我們的兩顆，
  // class 和圖示抄巴哈的按鈕（深色模式也跟著巴哈）；選到別的就還原。只認使用者自己按的（網頁程式代按不理）
  let barCss = null;
  function selectedAlbum() {
    const pm = document.querySelector('.ProseMirror[contenteditable="true"]');
    const im = pm && pm.querySelector(".is-selected img, img.ProseMirror-selectednode");
    return im && albumIdOf(im) ? im : null;
  }
  function unbar(bar) {
    delete bar.dataset.azucatBar;
    for (const b of bar.querySelectorAll("[data-azucat-bar-btn]")) b.remove();
    for (const c of bar.querySelectorAll("[data-azucat-bar-hid]")) c.removeAttribute("data-azucat-bar-hid");
  }
  function albumBar() {
    const im = selectedAlbum(), id = im && albumIdOf(im);
    const ref = document.querySelector('button[aria-label="編輯圖片"]'), bar = ref && ref.parentElement;
    for (const b of document.querySelectorAll("[data-azucat-bar]")) if (b !== bar || !id) unbar(b);
    if (!bar || !id || (bar.dataset.azucatBar === id && bar.querySelector("[data-azucat-bar-btn]"))) return;
    if (!barCss || !barCss.isConnected) { barCss = document.createElement("style"); barCss.textContent = "[data-azucat-bar-hid]{display:none!important}"; document.documentElement.append(barCss); }
    unbar(bar);
    bar.dataset.azucatBar = id;
    const del = [...bar.children].find((b) => b.getAttribute("aria-label") === "刪除") || ref;
    for (const c of bar.children) c.setAttribute("data-azucat-bar-hid", "");
    const mk = (label, from, run) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = from.className; b.title = label; b.setAttribute("aria-label", label); b.dataset.azucatBarBtn = label;
      const svg = from.querySelector("svg"); if (svg) b.append(svg.cloneNode(true)); else b.textContent = label;
      b.addEventListener("mousedown", (e) => e.preventDefault()); // 跟巴哈一樣：按工具列不讓編輯框失去焦點、選取
      b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); if (!e.isTrusted) return; const cur = selectedAlbum() || (im.isConnected ? im : null); if (cur) run(cur); });
      return b;
    };
    bar.append(mk("編輯", ref, editAlbum), mk("刪除", del, deleteAlbum));
  }
  let barTimer = 0;
  new MutationObserver(() => { if (!barTimer) barTimer = requestAnimationFrame(() => { barTimer = 0; try { albumBar(); } catch {} }); })
    .observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });

  // 把編輯框的選取範圍設成整段輪播（封面＋下一行網址），ProseMirror 讀到後就是選取這一段
  async function selectBlock(im) {
    const root = im.closest(".ProseMirror"), [a, end] = albumBlock(im), r = document.createRange(), sel = document.getSelection();
    r.setStartBefore(a); r.setEndAfter(end);
    root.focus({ preventScroll: true });
    sel.removeAllRanges(); sel.addRange(r);
    await tick(40); // selectionchange 是非同步的
    return root;
  }
  // 垃圾桶：整段刪掉（跟使用者選起來按 Backspace 一樣，交給 ProseMirror 自己刪，能復原）
  async function deleteAlbum(im) {
    const root = await selectBlock(im);
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", code: "Backspace", keyCode: 8, which: 8, bubbles: true, cancelable: true }));
    await tick(40);
    if (root.contains(im)) toast("azu-cat：刪不掉，請直接按鍵盤的 Backspace 刪除（整段已經選起來了）", true);
  }
  // 鉛筆：跟原生一樣回「插入輪播圖片」視窗排順序、刪掉或加圖；按「套用」後建立新的輪播，換掉這一段（選取範圍就是這一段，插入時直接取代）
  let pendingEdit = null;
  async function editAlbum(im) {
    const id = albumIdOf(im), info = await albumInfo(id);
    if (!info) return toast("azu-cat：讀不到這個輪播裡有哪些圖（可能已經刪除或到期），請稍後再試", true);
    const items = info.items.filter(albumable);
    if (items.length < 2) return toast("azu-cat：這個輪播能用的圖少於 2 張，不能再編輯", true);
    await selectBlock(im);
    pendingEdit = { items: items.slice(0, ALBUM_MAX), at: Date.now() };
    // 打開巴哈自己的「插入 → 插入輪播圖片」（跟使用者點選單一樣），視窗出來時 mountDlgNew 會接手、直接進排序畫面
    const ins = [...document.querySelectorAll('button[aria-label="插入"]')].find((b) => b.getClientRects().length);
    if (ins) {
      ins.click();
      for (let i = 0; i < 20; i++) {
        await tick(50);
        const mi = [...document.querySelectorAll('[role="menuitem"]')].find((x) => x.textContent.trim() === "插入輪播圖片");
        if (mi) { pendingEdit.at = Date.now(); mi.click(); return; }
      }
    }
    pendingEdit = null; // 打不開就不留著（不然之後自己開的輪播視窗會被帶入這些圖）
    toast("azu-cat：打不開巴哈的「插入輪播圖片」視窗，請再按一次鉛筆", true);
  }

  // 文章頁（2026-12-10）：裝了梓喵圖床的人看文章時，azu-cat 輪播的封面換成可以左右滑的輪播（照巴哈原生輪播：大圖、左右箭頭、右上「1 / N」、下面縮圖列）。
  // 沒裝擴充的人看到的還是封面＋連結（巴哈文章不能放程式）。圖和影片直接從 azu-cat 載入，只換畫面、不改文章
  const CHEV_L = '<svg viewBox="0 -960 960 960" aria-hidden="true"><path d="M560-240 320-480l240-240 56 56-184 184 184 184-56 56Z"/></svg>';
  const CHEV_R = '<svg viewBox="0 -960 960 960" aria-hidden="true"><path d="M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z"/></svg>';
  const SW_CSS = ":host{display:block;max-width:688px;margin:4px 0;line-height:normal}"
    + ".sw{position:relative;border:1px solid #999;border-radius:3px;padding:10px 0;box-sizing:border-box;user-select:none;font-family:'Microsoft JhengHei','PingFang TC',sans-serif}"
    + ".main{position:relative}"
    + ".track{display:flex;align-items:center;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none;outline:none;overscroll-behavior-x:contain}"
    + ".track::-webkit-scrollbar,.th::-webkit-scrollbar{display:none}.track.drag{scroll-snap-type:none;cursor:grabbing}"
    + ".slide{flex:0 0 100%;display:flex;justify-content:center;align-items:center;scroll-snap-align:center;min-height:160px}"
    + ".slide img,.slide video{display:block;max-width:100%;max-height:480px;object-fit:contain;-webkit-user-drag:none}"
    + ".nav{position:absolute;top:50%;margin-top:-22px;width:50px;height:50px;border:0;border-radius:50%;background:rgba(50,50,50,.5);color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0}"
    + ".nav:disabled{opacity:.35;cursor:default}.prev{left:10px}.next{right:10px}.nav svg{width:28px;height:28px;fill:currentColor}"
    + ".no{position:absolute;right:8px;top:8px;height:25px;line-height:25px;padding:0 12px;border-radius:12.5px;background:rgba(50,50,50,.5);color:#fafafa;font-size:14px;pointer-events:none}"
    + ".th{display:flex;gap:5px;overflow-x:auto;margin-top:10px;scrollbar-width:none}"
    + ".th button{flex:0 0 calc((100% - 17.5px) / 4.5);height:120px;padding:0;border:2px solid transparent;background:none;cursor:pointer;display:flex;align-items:center;justify-content:center;box-sizing:border-box}"
    + ".th button[aria-current=true]{border-color:#00b0b6}.th img{max-width:100%;max-height:100%;object-fit:contain;display:block}.th .v{font-size:12px;color:#666}";
  function albumSwiper(im, info) {
    const [a, end] = albumBlock(im), items = info.items, n = items.length;
    const host = document.createElement("div");
    host.dataset.azucatSw = info.id; host.setAttribute("role", "region"); host.setAttribute("aria-label", `輪播圖片（共 ${n} 張）`);
    const sh = host.attachShadow({ mode: "open" });
    const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; return e; };
    const sw = el("div", "sw"), main = el("div", "main"), track = el("div", "track"), th = el("div", "th");
    const prev = el("button", "nav prev", CHEV_L), next = el("button", "nav next", CHEV_R), no = el("span", "no");
    prev.type = next.type = "button"; prev.setAttribute("aria-label", "上一張"); next.setAttribute("aria-label", "下一張");
    track.tabIndex = 0; track.setAttribute("aria-label", "輪播圖片：手機左右滑，電腦按左右鍵或兩邊的箭頭");
    no.setAttribute("aria-live", "polite");
    const thumbs = items.map((it, i) => {
      const s = el("div", "slide"), alt = `第 ${i + 1} 張（共 ${n} 張）`;
      if (it.kind === "video") { const v = el("video"); v.controls = true; v.playsInline = true; v.preload = "none"; if (it.cover) v.poster = it.cover; v.src = it.src; v.setAttribute("aria-label", alt); s.append(v); }
      else { const g = el("img"); g.alt = alt; g.draggable = false; if (i > 1) g.loading = "lazy"; g.src = it.url; s.append(g); }
      track.append(s);
      const b = el("button"); b.type = "button"; b.setAttribute("aria-label", `看第 ${i + 1} 張`);
      const src = it.kind === "video" ? it.cover : it.url;
      if (src) { const g = el("img"); g.alt = ""; g.loading = "lazy"; g.draggable = false; g.src = src; b.append(g); } else b.append(Object.assign(el("span", "v"), { textContent: "影片" }));
      b.addEventListener("click", () => go(i));
      th.append(b);
      return b;
    });
    main.append(track, prev, next, no); sw.append(main, th);
    const st = el("style"); st.textContent = SW_CSS;
    sh.append(st, sw);
    let cur = -1;
    function show(k) {
      if (k === cur) return;
      cur = k; no.textContent = `${k + 1} / ${n}`; prev.disabled = k === 0; next.disabled = k === n - 1;
      thumbs.forEach((b, j) => b.setAttribute("aria-current", String(j === k)));
      const b = thumbs[k], l = b.offsetLeft - th.offsetLeft; // 縮圖列跟著捲（只捲縮圖列，不捲整頁）
      if (l < th.scrollLeft || l + b.offsetWidth > th.scrollLeft + th.clientWidth) th.scrollTo({ left: Math.max(0, l - (th.clientWidth - b.offsetWidth) / 2), behavior: "smooth" });
      for (const v of track.querySelectorAll("video")) if (v !== track.children[k].querySelector("video")) v.pause();
    }
    function go(k) { k = Math.max(0, Math.min(n - 1, k)); track.scrollTo({ left: k * track.clientWidth, behavior: "smooth" }); show(k); }
    track.addEventListener("scroll", () => { if (!drag) show(Math.round(track.scrollLeft / Math.max(1, track.clientWidth))); }, { passive: true });
    prev.addEventListener("click", () => go(cur - 1)); next.addEventListener("click", () => go(cur + 1));
    track.addEventListener("keydown", (e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); go(cur + (e.key === "ArrowLeft" ? -1 : 1)); } });
    // 滑鼠拖著滑（手機、觸控板本來就能滑）
    let drag = null;
    track.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse" || e.button !== 0 || e.target.closest("video")) return; drag = { x: e.clientX, s: track.scrollLeft, k: cur, moved: false }; track.setPointerCapture(e.pointerId); });
    track.addEventListener("pointermove", (e) => { if (!drag) return; const dx = e.clientX - drag.x; if (Math.abs(dx) > 4) { drag.moved = true; track.classList.add("drag"); } if (drag.moved) track.scrollLeft = drag.s - dx; });
    const up = (e) => {
      if (!drag) return;
      const d = drag; drag = null;
      if (!d.moved) return track.classList.remove("drag");
      const dx = e.clientX - d.x, w = Math.max(1, track.clientWidth);
      go(Math.abs(dx) > w * 0.15 ? d.k + (dx < 0 ? 1 : -1) : d.k);
      // 捲完才把吸附打開（馬上打開的話，瀏覽器會先吸回最近的那張，蓋掉 go 的捲動）
      setTimeout(() => track.classList.remove("drag"), 600);
    };
    track.addEventListener("pointerup", up); track.addEventListener("pointercancel", up);
    a.before(host);
    for (let x = a; x; x = x === end ? null : x.nextSibling) if (x.nodeType === 1) x.style.display = "none"; else if (x.nodeType === 3 && !x.textContent.trim()) x.textContent = "";
    show(0);
  }
  const swIds = new Set(); // 一頁最多換 30 個輪播（文章是別人寫的，塞一堆假封面也不會讓擴充一直去 azu-cat 抓）
  function albumArticle() {
    for (const im of document.querySelectorAll('a img[src*="/u/"], a img[data-src*="/u/"]')) {
      if (im.dataset.azucatSw || im.closest('[contenteditable="true"], .ProseMirror')) continue;
      const id = albumIdOf(im);
      if (!id || (!swIds.has(id) && swIds.size >= 30)) continue;
      swIds.add(id);
      im.dataset.azucatSw = "1";
      albumInfo(id).then((info) => { if (info && im.isConnected) albumSwiper(im, { ...info, id }); }); // 讀不到就維持封面＋連結
    }
  }
  let mountTimer = 0;
  function mount() { clearTimeout(mountTimer); mountTimer = setTimeout(() => { for (const f of [mountNew, mountOld, recolor, mountDlgNew, mountDlgOld, albumLook, albumArticle]) try { f(); } catch {} }, 150); }
  mount();
  new MutationObserver(mount).observe(document.documentElement, { childList: true, subtree: true });
})();
