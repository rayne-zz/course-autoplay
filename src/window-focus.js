/* Query real browser state; DOM focus alone also changes when the popup/address bar opens. */
(function () {
  'use strict';
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== 'CA_WINDOW_FOCUS') return false;
    if (!sender.tab || sender.frameId !== 0 || !CASitePolicy.isCourseRoot(sender.url || sender.tab.url)) {
      respond({ ok: false, error: '当前页面不是支持的课程页' }); return false;
    }
    chrome.tabs.get(sender.tab.id, tab => {
      if (chrome.runtime.lastError || !tab || !CASitePolicy.isCourseRoot(tab.url)) {
        respond({ ok: false, error: '课程页已切换' }); return;
      }
      if (!tab.active || tab.discarded) { respond({ ok: true, data: { foreground: false } }); return; }
      chrome.windows.get(tab.windowId, win => {
        if (chrome.runtime.lastError || !win) { respond({ ok: false, error: '窗口不可用' }); return; }
        respond({ ok: true, data: { foreground: win.focused === true && win.state !== 'minimized' } });
      });
    });
    return true;
  });
})();
