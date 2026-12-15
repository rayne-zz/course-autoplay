/* Own only the mute changes made by this extension on actual course tabs. */
(function () {
  'use strict';
  function call(object, method, ...args) {
    return new Promise((resolve, reject) => {
      object[method](...args, result => {
        const error = chrome.runtime.lastError;
        if (error) reject(Error(error.message)); else resolve(result);
      });
    });
  }
  async function settings() {
    const result = await call(chrome.storage.local, 'get', { settings: null });
    return { enabled: result.settings?.enabled !== false && result.settings?.autoPlay !== false, mute: result.settings?.mute !== false };
  }
  async function syncTab(id, cfg) {
    let tab;
    try { tab = await call(chrome.tabs, 'get', id); } catch (_) { return; }
    if (!tab) return;
    const shouldMute = CASitePolicy.isCourseRoot(tab.url) && cfg.enabled && cfg.mute;
    if (shouldMute) {
      if (tab.mutedInfo?.muted) return; // A user-muted tab is not owned by us.
      await call(chrome.tabs, 'update', id, { muted: true });
      return;
    }
    // Keep a later mute explicitly made by the user or another extension.
    if (tab.mutedInfo?.muted && tab.mutedInfo.extensionId === chrome.runtime.id) {
      await call(chrome.tabs, 'update', id, { muted: false });
    }
  }
  async function syncAll() {
    const cfg = await settings(), tabs = await call(chrome.tabs, 'query', {});
    for (const tab of tabs) if (CASitePolicy.isCourseRoot(tab.url) || tab.mutedInfo?.extensionId === chrome.runtime.id) await syncTab(tab.id, cfg);
  }
  // Chrome's mutedInfo identifies our own changes across worker restarts. No extra storage is needed.
  let queue = Promise.resolve().then(syncAll).catch(() => {});
  function enqueue(task) { queue = queue.catch(() => {}).then(task); return queue; }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) enqueue(syncAll).catch(() => {});
  });
  chrome.tabs.onUpdated.addListener((id, changes) => {
    if ('url' in changes || 'mutedInfo' in changes || changes.status === 'complete') enqueue(async () => syncTab(id, await settings())).catch(() => {});
  });
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== 'CA_SYNC_COURSE_TAB') return false;
    if (!sender.tab || sender.frameId !== 0 || !CASitePolicy.isCourseRoot(sender.url || sender.tab.url)) { respond({ ok: false }); return false; }
    enqueue(async () => syncTab(sender.tab.id, await settings())).then(() => respond({ ok: true }), error => respond({ ok: false, error: error.message }));
    return true;
  });
  // Exposed only within the background context for deterministic lifecycle tests.
  globalThis.CACourseTabMute = { sync: () => enqueue(syncAll), idle: () => queue };
})();
