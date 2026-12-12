// 看不見的擴充頁：只負責把文字放進剪貼簿（背景程式不能直接複製）
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (!m || m.target !== "offscreen" || m.type !== "copy" || sender.id !== chrome.runtime.id) return;
  const t = document.getElementById("t");
  t.value = String(m.text || "");
  t.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch {}
  reply({ ok });
});
