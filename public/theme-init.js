/**
 * 首帧主题引导（由 index.html 的 head 同步加载，早于首帧）。
 *
 * 为什么外置而不是内联：CSP 的 script-src 只留 'self'，内联脚本会把 'unsafe-inline' 逼回来。
 * ⚠️ 必须保持 classic 同步脚本（不能加 type="module" / defer / async）：它要在
 * tokens.css 进 bundle 之前把 data-theme 写进 <html>，否则深色用户首帧白闪。
 * ⚠️ 画布色/主题键共 5 个落点，改要一起改：useTheme.ts · tokens.css ·
 * preload/index.ts · 本文件 + index.html（style） · main/index.ts 的 backgroundColor。
 */
try {
  var t = localStorage.getItem('ff-theme')
  document.documentElement.dataset.theme = t === 'light' ? 'light' : 'dark'
} catch (e) {
  document.documentElement.dataset.theme = 'dark'
}
