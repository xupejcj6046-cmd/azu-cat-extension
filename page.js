// 在巴哈頁面本身執行的一小段（content.js 碰不到巴哈的程式）：圖插進文章後，請巴哈重新抓「文章縮圖」
// 只聽 content.js 發的 azucat-inserted 事件，不做別的事
document.addEventListener("azucat-inserted", () => {
  try { window.Forum && Forum.Editor && typeof Forum.Editor.detectThumbnail === "function" && Forum.Editor.detectThumbnail(); } catch (e) {}
});
