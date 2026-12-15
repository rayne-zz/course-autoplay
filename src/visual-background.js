'use strict';
function supportsVisual(cfg) {
  if (cfg.inputMode === 'vision') return true;
  if (cfg.inputMode === 'text') return false;
  // Unknown model IDs remain text-only until the user explicitly enables images.
  return /deepseek[-\s]*(?:flash|v4(?:\.1)?-flash)|gpt-4o|gpt-4\.1|gpt-[56]|qwen.*vl|gemini|claude/i.test(String(cfg.model || ''));
}
let screenshotQueue = Promise.resolve();
let lastScreenshotAt = 0;
async function captureQuestionImage(payload, sender) {
  if (!sender.tab || !Number.isInteger(sender.tab.id)) throw new Error('只能从课程标签页采集题目');
  // 只允许课程页面内的本扩展脚本触发截图
  if (sender.id !== chrome.runtime.id || !globalThis.CASitePolicy || !CASitePolicy.isCourseFrame(sender.url || sender.tab.url) || !CASitePolicy.samePlatform(sender.url || sender.tab.url, sender.tab.url) ||
      !CASitePolicy.isCourseRoot(sender.tab.url)) throw new Error('只能从课程标签页采集题目');
  const r = payload && payload.rect;
  if (!r || !['x', 'y', 'width', 'height', 'viewportWidth', 'viewportHeight'].every((key) => Number.isFinite(r[key])) ||
      r.width <= 0 || r.height <= 0 || r.x < -1 || r.y < -1 || r.viewportWidth <= 0 || r.viewportHeight <= 0 ||
      r.x + r.width > r.viewportWidth + 1 || r.y + r.height > r.viewportHeight + 1) throw new Error('题目图片区域无效');
  const gap = 650 - (Date.now() - lastScreenshotAt);
  if (gap > 0) await new Promise((resolve) => setTimeout(resolve, gap));
  const tab = await chrome.tabs.get(sender.tab.id);
  if (!tab.active) throw new Error('请保持课程标签页在前台，再点「重新识别」');
  lastScreenshotAt = Date.now();
  let data;
  try { data = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }); }
  catch (err) {
    if (/activeTab|all_urls|permission/i.test(err.message)) throw new Error('请在当前课程页点一次插件图标授权读图，再点「重新识别」');
    throw err;
  }
  const active = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (!active.some((item) => item.id === tab.id)) throw new Error('标签页已切换，本次题目取图已取消');
  const bitmap = await createImageBitmap(await (await fetch(data)).blob());
  try {
    const sx = bitmap.width / r.viewportWidth, sy = bitmap.height / r.viewportHeight;
    const width = Math.max(1, Math.round(r.width * sx)), height = Math.max(1, Math.round(r.height * sy));
    if (width * height > 16000000) throw new Error('题目截图过大，请调整浏览器缩放');
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d').drawImage(bitmap, Math.max(0, r.x * sx), Math.max(0, r.y * sy), width, height, 0, 0, width, height);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    // Only this cropped image leaves the background; the full viewport is discarded.
    return { image: 'data:image/png;base64,' + btoa(binary) };
  } finally { bitmap.close(); }
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message) return false;
  if (message.type === 'CA_AI_CAPS') {
    if (!trustedSender(sender)) { respond({ok:false,error:'请求来源不受信任'}); return false; }
    readAiConfig().then((cfg) => respond({ ok: true, data: { vision: supportsVisual(cfg) } }));
    return true;
  }
  if (message.type !== 'CA_CAPTURE_QUESTION') return false;
  screenshotQueue = screenshotQueue.catch(() => {}).then(() => captureQuestionImage(message.payload, sender));
  screenshotQueue.then((data) => respond({ ok: true, data }), (err) => respond({ ok: false, error: err.message }));
  return true;
});
