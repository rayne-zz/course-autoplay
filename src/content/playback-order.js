/* Parent frames bind platform completion markers to the exact selected video
 * branch. Completion travels down that branch; normal finish/inventory travels up. */
(function () {
  'use strict';
  if (globalThis.CAuto?.SiteScope && !globalThis.CAuto.SiteScope.eligible) return;
  const NS = globalThis.CAuto, V = NS.VideoWatcher;
  const children = new Map(), signals = new WeakMap(), nodeIds = new WeakMap();
  const frameToken = Math.random().toString(36).slice(2);
  const isTop = window.top === window.self, startedAt = Date.now();
  let nodeSeq = 0, granted = isTop, grantedAt = 0, selected = null, timer = null;
  let summary = { count: 0, pending: false, token: '' };
  let inheritedCompletion = '';
  let inheritedForeground = false, foregroundActive = true;
  let focusPending = false, focusQueryAt = 0, browserForeground = { active: false, at: 0 };
  function refreshWindowFocus(now) {
    if (!isTop || document.hidden || document.hasFocus() || focusPending || now - focusQueryAt < 500 || !chrome.runtime?.sendMessage) return;
    focusPending = true; focusQueryAt = now;
    try { chrome.runtime.sendMessage({ type: 'CA_WINDOW_FOCUS' }, reply => {
      focusPending = false;
      if (chrome.runtime.lastError) return;
      if (reply?.ok && typeof reply.data?.foreground === 'boolean') browserForeground = { active: reply.data.foreground, at: Date.now() };
    }); } catch (_) { focusPending = false; }
  }
  function tokenFor(el) {
    if (!nodeIds.has(el)) nodeIds.set(el, ++nodeSeq);
    return frameToken + ':' + nodeIds.get(el) + ':' + V.sourceOf(el);
  }
  function post(target, kind, payload) {
    try { globalThis.CASitePolicy.post(target, { __caOrder: 1, kind, ...payload }); } catch (_) {}
  }
  function frames() { return NS.utils.deepQueryAll('iframe,frame', 30000).filter((el) => el.isConnected); }
  // Background timer throttling is not a revocation. Keep ownership until an explicit grant changes it.
  function ownTurn() { return isTop || granted; }
  function finishSelected() {
    if (!selected || !selected.token || !NS.playbackEnabled() || !NS.config.jumpOnTaskDone || !ownTurn()) return false;
    if (selected.local) return V.completeTaskPoint(selected.el);
    post(selected.el.contentWindow, 'task-complete', { token: selected.token });
    return true;
  }
  function update(forceEmpty) {
    if (!NS.playbackEnabled()) return summary;
    const now = Date.now(), nested = frames();
    refreshWindowFocus(now);
    const foregroundRequired = inheritedForeground || V.requiresForeground();
    if (isTop) foregroundActive = !document.hidden && (document.hasFocus() || browserForeground.active && now - browserForeground.at < 1500);
    V.foregroundPolicy = { required: foregroundRequired, active: foregroundActive };
    const entries = V.listVideos().map((el) => ({ el, count: 1, pending: !V.isCompleted(el), local: true,
      token: V.isCompleted(el) ? '' : tokenFor(el) }));
    nested.forEach((el) => {
      const state = children.get(el.contentWindow);
      if (!state || state.frameSrc !== (el.src || '') || !NS.utils.isVisible(el)) return;
      entries.push({ el, count: state.count, pending: state.pending, local: false, token: state.token });
    });
    for (const source of children.keys()) if (!nested.some((el) => el.contentWindow === source)) children.delete(source);
    entries.sort((a,b) => { const pos = a.el.compareDocumentPosition(b.el); return pos & 4 ? -1 : pos & 2 ? 1 : 0; });
    selected = entries.find((entry) => entry.pending) || null;
    summary = { count: entries.reduce((n,entry) => n + entry.count, 0), pending: !!selected, token: selected ? selected.token : '' };
    const ordered = NS.config.stayInPage !== false;
    const active = !!NS.playbackEnabled() && now - startedAt >= 1500 && ownTurn();
    // Grants are sent before completion, so a cross-origin player can validate ownership.
    nested.forEach((el) => post(el.contentWindow, 'grant', { allowed: active && !!selected && selected.el === el,
      foregroundRequired, foregroundActive }));
    if (NS.playbackEnabled() && ordered) {
      V.listVideos().forEach((v) => {
        if (active && selected && selected.local && selected.el === v) return;
        if (!v.paused && !v.ended) V.pauseForAutomation(v, 'queue');
      });
      if (active && selected && selected.local && V.video === selected.el) V.ensurePlaying();
    }
    if (NS.playbackEnabled() && NS.config.jumpOnTaskDone && NS.TaskPoint) {
      entries.forEach((entry) => {
        const evidence = NS.TaskPoint.completionFor(entry.el);
        if (!evidence) { signals.delete(entry.el); return; }
        if (!active || entry !== selected || !entry.token) return;
        let record = signals.get(entry.el);
        if (!record || record.marker !== evidence.el) {
          record = { marker: evidence.el, token: entry.token, consumed: false };
          signals.set(entry.el, record);
        }
        // A persistent old marker cannot complete a newly reused video/frame source.
        if (record.token !== entry.token) record.consumed = true;
        if (record.consumed) return;
        if (finishSelected() && entry.local) record.consumed = true;
      });
    }
    if (inheritedCompletion && selected && selected.token === inheritedCompletion && active) finishSelected();
    if (!selected || selected.token !== inheritedCompletion) inheritedCompletion = '';
    const ownPage = NS.Navigator && NS.Navigator.inspectEmptyChapter ? NS.Navigator.inspectEmptyChapter(forceEmpty === true) :
      { empty: false, blocked: true, ready: false, key: location.href };
    const page = { ...ownPage, key: ownPage.key };
    nested.filter((el) => NS.Navigator && NS.Navigator.isCourseContentFrame(el)).forEach((el) => {
      const state = children.get(el.contentWindow);
      page.key += '|' + (el.src || '') + '|' + (state && state.page ? state.page.key : 'loading');
      if (!state || state.frameSrc !== (el.src || '') || now - state.at > 5000 || !state.page) { page.ready = false; return; }
      page.empty = page.empty || state.page.empty;
      page.blocked = page.blocked || state.page.blocked;
      page.ready = page.ready && state.page.ready;
    });
    summary.page = page;
    summary.material = NS.MaterialTasks ? NS.MaterialTasks.inspect(nested,children) : {count:0,pending:false,ready:false,blocked:false,key:location.href};
    if(NS.Reader)NS.Reader.update(summary,children);
    if (!isTop) post(window.parent, 'inventory', summary);
    return summary;
  }
  window.addEventListener('message', (event) => {
    if (!globalThis.CASitePolicy?.samePlatform(event.origin, location.href) || event.source === window) return;
    if (NS.SiteScope && !NS.SiteScope.active) return;
    const data = event.data;
    if (!data || data.__caOrder !== 1) return;
    if (data.kind === 'grant' && !isTop && event.source === window.parent) {
      granted = data.allowed === true; grantedAt = Date.now();
      inheritedForeground = data.foregroundRequired === true;
      if (typeof data.foregroundActive === 'boolean') foregroundActive = data.foregroundActive;
      V.foregroundPolicy = { required: inheritedForeground || V.requiresForeground(), active: foregroundActive };
    } else if (data.kind === 'inventory' && frames().some((el) => el.contentWindow === event.source)) {
      globalThis.CASitePolicy.rememberChild(event);
      children.set(event.source, { count: Math.max(0,Number(data.count) || 0), pending: data.pending === true,
        token: typeof data.token === 'string' ? data.token : '', at: Date.now(),
        frameSrc: (frames().find((el) => el.contentWindow === event.source).src || ''),
        material: data.material && typeof data.material.key==='string' ? {count:Math.max(0,Math.min(1000,Number(data.material.count)||0)),pending:data.material.pending===true,ready:data.material.ready===true,blocked:data.material.blocked===true,key:data.material.key} : null,
        page: data.page && typeof data.page.key === 'string' ? { empty: data.page.empty === true, blocked: data.page.blocked === true, ready: data.page.ready === true, key: data.page.key } : null });
    } else if (data.kind === 'task-complete' && !isTop && event.source === window.parent &&
               typeof data.token === 'string' && data.token && selected && data.token === selected.token && ownTurn()) {
      inheritedCompletion = data.token;
      finishSelected();
    }
  });
  NS.PlaybackOrder = {
    start() { if (!timer) { update(); timer = setInterval(update, 500); } },
    update,
    hasPending() { return update().pending; },
    count() { return update().count; },
    materialInfo() { const s=update();return {...s.material,mediaPending:s.pending}; },
    emptyChapterInfo(force) { const value = update(force); return { ...value.page, mediaCount: value.count }; },
    canPlay(v) {
      if (NS.config.stayInPage === false) return true;
      return Date.now() - startedAt >= 1500 && ownTurn() && !!selected && selected.local && selected.el === v;
    },
  };
})();
