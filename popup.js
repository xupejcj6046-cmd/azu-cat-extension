// 工具列小視窗：登入狀態、上傳設定、最近上傳
import { BASE } from "./config.js";

const $ = (s) => document.querySelector(s);
const LONG = ["90d", "180d", "365d", "keep"];
const fmtDate = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const say = (t, bad) => { $("#msg").textContent = t; $("#msg").className = bad ? "err" : "muted"; };
const open = (url) => chrome.tabs.create({ url });
// 轉存功能要讀的網域（background.js、content.js 各有一份同樣的清單，三邊要一起改）
const HOT_ORIGINS = ["https://i.pximg.net/*", "https://pbs.twimg.com/*", "https://*.sinaimg.cn/*", "https://*.hdslb.com/*"];

async function init() {
  const s = { hold: "", mode: "compress", edge: 1920, bahaPaste: true, rehost: false, ...(await chrome.storage.local.get(["hold", "mode", "edge", "bahaPaste", "rehost"])) };
  $("#baha").checked = s.bahaPaste !== false;
  // 轉存：預設關。打開時跟 Chrome 要那幾個網域的讀取權限（一定要在按下去的當下要），沒給就不打開
  $("#rehost").checked = s.rehost === true && await chrome.permissions.contains({ origins: HOT_ORIGINS }).catch(() => false);
  $("#rehost").onchange = async () => {
    const box = $("#rehost");
    if (!box.checked) return chrome.storage.local.set({ rehost: false });
    const ok = await chrome.permissions.request({ origins: HOT_ORIGINS }).catch(() => false);
    box.checked = ok;
    await chrome.storage.local.set({ rehost: ok });
    if (!ok) say("沒有給權限，轉存沒有打開", true);
  };
  $("#q").value = s.mode === "original" ? "original" : String(s.edge || 1920);
  $("#baha").onchange = () => chrome.storage.local.set({ bahaPaste: $("#baha").checked });
  $("#q").onchange = () => { const v = $("#q").value; chrome.storage.local.set(v === "original" ? { mode: "original" } : { mode: "compress", edge: Number(v) }); };

  let me = null;
  try { const res = await fetch(BASE + "/api/me", { credentials: "include", cache: "no-store" }); if (res.ok) me = await res.json(); } catch {}
  const who = $("#who");
  who.textContent = "";
  if (!me) who.append("連不上 azu-cat.com，請確認網路。");
  else if (me.user) who.append(`已登入：${me.user.name}。傳的圖會在網站的「我的檔案」。`);
  else {
    who.append("沒登入：只能選 30 天以內。要選更久或永久，請先 ");
    const a = document.createElement("a"); a.href = "#"; a.textContent = "到 azu-cat.com 登入"; a.onclick = (e) => { e.preventDefault(); open(BASE + "/"); };
    who.append(a, "，登入後重開這個小視窗。");
  }
  // 保存時間：選項照網站給的；沒登入時長期的灰掉
  const sel = $("#hold");
  // 與背景程式 pickHold 的自動期限一致，圖片和影片的永久空間分開計算。
  const duration = kind => {
    if (!me) return "未取得期限";
    if (!me.user || me.longOpen === false) return "30 天";
    return me.keepOpen && !me.keepOpen[kind] ? "365 天" : "永久";
  };
  const image = duration("image"), video = duration("video");
  const auto = document.createElement("option");
  auto.value = "";
  auto.textContent = image === video ? "自動（" + image + "）" : "自動（圖片 " + image + "、影片 " + video + "）";
  sel.append(auto);
  sel.disabled = !me;
  for (const h of me?.holds || []) {
    const o = document.createElement("option"); o.value = h.code; o.textContent = h.label + (h.login && !me.user ? "（要登入）" : "");
    if (h.code === "keep" && image !== video) o.textContent = "永久（圖片 " + image + "、影片 " + video + "）";
    o.disabled = !!(h.login && !me.user) || (h.code === "keep" && me.keepOpen && !me.keepOpen.image) || (LONG.includes(h.code) && me.longOpen === false);
    sel.append(o);
  }
  sel.value = [...sel.options].some((o) => o.value === s.hold && !o.disabled) ? s.hold : "";
  sel.onchange = () => chrome.storage.local.set({ hold: sel.value });

  const { ticket } = await chrome.storage.session.get("ticket");
  $("#tk").textContent = ticket && ticket.left > 0 && ticket.exp > Date.now()
    ? `真人驗證：還可以傳 ${ticket.left} 張（${Math.max(1, Math.round((ticket.exp - Date.now()) / 60000))} 分鐘內）。`
    : "下次上傳會先跳出一個小視窗做真人驗證，通過一次可以連續傳一批。";

  $("#clear").onclick = async () => { if (confirm("只清掉這個小視窗裡的紀錄，網站上的檔案不會刪。要清空嗎？")) { await chrome.storage.local.set({ recent: [] }); show(); } };
  show();
}

async function copy(text, what) {
  try { await navigator.clipboard.writeText(text); say(`已複製${what}`); } catch { say("複製失敗", true); }
}
async function show() {
  const { recent = [] } = await chrome.storage.local.get("recent");
  const ul = $("#list"); ul.textContent = "";
  $("#empty").hidden = recent.length > 0;
  for (const it of recent) {
    const gone = it.expires && it.expires < Date.now();
    const li = document.createElement("li"); if (gone) li.className = "gone";
    const vid = it.kind === "video", alb = it.kind === "album"; // album＝輪播（2026-12-01）：跟影片一樣有封面、有自己的頁面
    const img = document.createElement("img"); img.src = vid || alb ? it.cover || "" : it.url; img.alt = vid ? "影片" : alb ? "輪播" : ""; img.loading = "lazy"; img.referrerPolicy = "no-referrer";
    const box = document.createElement("div");
    const meta = document.createElement("div"); meta.className = "meta";
    meta.textContent = `${vid ? "影片・" : alb ? `輪播 ${it.count || ""} 張・` : it.from ? "轉存・" : ""}${fmtDate(it.created)} 上傳・` + (gone ? "已到期刪除" : it.expires ? `${fmtDate(it.expires)} 刪除` : "永久");
    const btns = document.createElement("div"); btns.className = "btns";
    const b = (label, fn) => { const x = document.createElement("button"); x.type = "button"; x.textContent = label; x.onclick = fn; btns.append(x); };
    if (!gone) {
      if (vid) b("複製播放頁網址", () => copy(it.page, "播放頁網址"));
      else if (alb) b("複製輪播頁網址", () => copy(it.page, "輪播頁網址"));
      else b("複製網址", () => copy(it.url, "網址"));
      b("複製巴哈代碼", () => copy(it.bbcode, "巴哈代碼"));
      b(vid ? "看影片" : alb ? "看輪播" : "看圖", () => open(it.page || it.url));
      if (it.deleteUrl) b("刪除", () => open(it.deleteUrl));
    }
    box.append(meta, btns);
    li.append(img, box); ul.append(li);
  }
}
init();
