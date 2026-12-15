/** Track acknowledged submissions and their confirmation dialogs across course frames. */
(function () {
  'use strict';
  if (globalThis.CAuto?.SiteScope && !globalThis.CAuto.SiteScope.eligible) return;
  const NS = globalThis.CAuto, U = NS.utils;
  if (NS.SubmissionTracker) return;
  const Q = '.TiMu,.questionLi,.question,.question-item,.questionItem,.question-box,[data-question-id]';
  const MODAL = '[role="dialog"],.layui-layer,.layui-layer-dialog,.confirmBox,.popDiv,.popBox,[class*="modal"],[class*="dialog"],[class*="Dialog"]';
  const SUCCESS = /^(?:.*[：:，,！!。\s])?(?:提交成功|交卷成功|作业已提交|测验已提交|已交卷|已提交)(?:[！!。，,：:\s].*)?$/;
  const FAILURE = /提交失败|交卷失败|未作答|未答完|网络错误|网络异常|请完成全部|请先作答/;
  const BUTTON = /^(?:提交|提交答案|提交作业|交卷|确认提交|确认交卷)$/;
  const CONFIRM = /(?:确认|确定|是否).{0,12}(?:提交|交卷)|(?:提交|交卷).{0,12}(?:确认|确定)/;
  let local = null, submitted = null, sequence = 0, timer = null, observer = null, polling = false;
  const relays = new Map(), accepted = new Set();
  const automatic = () => NS.QuizSolver.moocReady() && NS.config.enabled && NS.config.quizMode === 'ai' && NS.config.autoSubmitQuiz === true;
  const records = () => (local ? [local] : []).concat(Array.from(relays.values()));
  function send(target, action, data) { try { globalThis.CASitePolicy.post(target, { __caSubmit: 1, action, ...data }); } catch (_) {} }
  function report(reason, dispatched = false) {
    const state = { reason, submitted: dispatched };
    NS.QuizSolver.lastSubmissionState = state;
    window.dispatchEvent(new CustomEvent('ca-quiz-submit-state', { detail: state }));
  }
  function key(groups) { return groups.map(g => [g.container, g.stem]); }
  function matches(record) {
    const groups = NS.QuizSolver.capture();
    return record && record.href === location.href && record.keys.length === groups.length && record.keys.every(([el, stem], i) => el.isConnected && groups[i].container === el && groups[i].stem === stem);
  }
  function statuses() {
    return Array.from(document.querySelectorAll('[role="status"],[role="alert"],.layui-layer-content,.tip,.tips,.success,.result,span,p,div,h1,h2,h3')).filter(el =>
      el.childElementCount <= 1 && !el.closest(Q + ',#__ca_panel_host__') && U.isVisible(el) && U.rawText(el).length < 160);
  }
  function dialogs() {
    const candidates = new Set(document.querySelectorAll(MODAL));
    // Chaoxing's outer portal uses #popok without role=dialog or a modal class.
    for (const button of document.querySelectorAll('#popok')) {
      let el = button.parentElement;
      for (let i = 0; el && i < 7 && !/^(BODY|HTML)$/.test(el.tagName); i++, el = el.parentElement) {
        const text = U.rawText(el);
        if (text.length <= 500 && CONFIRM.test(text)) { candidates.add(el); break; }
      }
    }
    const seen = new Set(), result = [];
    for (const el of candidates) {
      const text = U.rawText(el);
      if (!U.isVisible(el) || text.length > 500 || !CONFIRM.test(text) || FAILURE.test(text) || el.closest(Q + ',#__ca_panel_host__')) continue;
      const button = Array.from(el.querySelectorAll('#popok,button,a,[role="button"],input[type="button"],input[type="submit"]')).find(node =>
        U.isVisible(node) && !node.disabled && !node.closest('[disabled],.disabled,[aria-disabled="true"]') &&
        /^(确定|确认|确认提交|确认交卷|提交|交卷)$/.test((U.rawText(node) || node.value || '').replace(/\s+/g, '')));
      if (button && !seen.has(button)) { seen.add(button); result.push({ el, button, text }); }
    }
    return result;
  }
  function makeRecord(data) {
    return { ...data, href: location.href, until: Date.now() + 60000, started: Date.now(), ready: false,
      baseline: new Map(statuses().map(el => [el, U.rawText(el)])),
      dialogs: new Map(dialogs().map(item => [item.el, item.text])), confirmed: new Set() };
  }
  function current(record) {
    if (record.href !== location.href) return false;
    return record === local || (record.frame.isConnected && record.frame.contentWindow === record.source && record.src === record.frame.src);
  }
  function cancel(record, origin) {
    if (local === record) {
      local = null;
      if (record.auto) report(automatic() ? 'submission-cancelled' : 'switch-off');
    }
    relays.delete(record.id);
    if (record.source && record.source !== origin) send(record.source, 'cancel', { id: record.id });
    if (window !== window.top && window.parent !== origin) send(window.parent, 'cancel', { id: record.id });
  }
  function finish(record) {
    if (accepted.has(record.id)) return;
    accepted.add(record.id);
    if (accepted.size > 100) accepted.delete(accepted.values().next().value);
    if (local === record) {
      submitted = { href: location.href, keys: record.keys };
      local = null;
      NS.QuizSolver.cancelPending();
      if (window === window.top) NS.ui.setQuestionPresence(false);
      else try { globalThis.CASitePolicy.post(window.top, { __ca: 1, kind: 'quiz-presence', active: false }); } catch (_) {}
    }
    if (record.source) { send(record.source, 'accepted', { id: record.id }); relays.delete(record.id); }
    if (window !== window.top) send(window.parent, 'success', { id: record.id });
    window.dispatchEvent(new CustomEvent('ca-quiz-submitted', { detail: { id: record.id, kind: record.kind } }));
  }
  function dispatchOriginal(record) {
    if (!record.button || record.dispatched) return;
    if (!current(record) || !automatic() || !matches(record) || !record.button.isConnected || record.button.disabled || !record.canClick()) { cancel(record); return; }
    record.dispatched = true;
    if (U.clickEl(record.button)) report('submitted', true);
    else cancel(record);
  }
  function ready(record) {
    if (!record.auto || !current(record) || !automatic()) { cancel(record); return; }
    // One shared outer dialog must belong to one active automatic submission.
    if (window === window.top && records().some(other => other !== record && other.auto && other.ready && current(other))) return;
    record.ready = true;
    if (record.source) send(record.source, 'ready', { id: record.id });
    else dispatchOriginal(record);
  }
  function beginMessage(record) {
    record.lastBegin = Date.now();
    send(window.parent, 'begin', { id: record.id, kind: record.kind, auto: record.auto });
  }
  function confirm(record) {
    if (!record.auto || !record.ready || !automatic() || record.confirmed.size >= 2) return;
    for (const item of dialogs()) {
      if (record.dialogs.get(item.el) === item.text || record.confirmed.has(item.button)) continue;
      record.confirmed.add(item.button);
      U.clickEl(item.button);
      break;
    }
  }
  function poll() {
    if (polling) return;
    polling = true;
    try {
      const now = Date.now();
      for (const record of records()) {
        if (now > record.until || !current(record)) { cancel(record); continue; }
        const changed = statuses().filter(el => record.baseline.get(el) !== U.rawText(el));
        if (changed.some(el => FAILURE.test(U.rawText(el)))) { cancel(record); continue; }
        if (changed.some(el => SUCCESS.test(U.rawText(el))) || (record.source && !record.completed && NS.TaskPoint.completionFor(record.frame))) { finish(record); continue; }
        if (record.auto && !record.ready) {
          if (!automatic() || now - record.started > 15000) { cancel(record); continue; }
          if (window === window.top) { if (record.source || record.button) ready(record); }
          else if (!record.lastBegin || now - record.lastBegin >= 750) beginMessage(record);
        }
        confirm(record);
      }
      if (!local && !relays.size && timer) { clearInterval(timer); timer = null; observer.disconnect(); observer = null; }
    } finally { polling = false; }
  }
  function start() {
    if (timer) return;
    timer = setInterval(poll, 250);
    observer = new MutationObserver(poll);
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['class', 'style', 'title', 'hidden', 'aria-hidden', 'aria-disabled', 'disabled'] });
  }
  function begin(auto = false) {
    if (NS.SiteScope && !NS.SiteScope.active) return null;
    const groups = NS.QuizSolver.capture();
    if (!groups.length || NS.SubmissionTracker.isSubmitted()) return null;
    if (local && matches(local)) return local.id;
    local = makeRecord({ id: Date.now() + ':' + (++sequence) + ':' + Math.random().toString(36).slice(2), keys: key(groups), auto,
      kind: document.querySelector('video') ? 'video' : 'page' });
    if (window !== window.top) beginMessage(local);
    start();
    return local.id;
  }
  NS.SubmissionTracker = {
    begin, isSubmitted: () => !!matches(submitted), isPending: () => !!local,
    isWaiting: () => !!(local && local.auto && !local.ready),
    inspect: () => ({ pending: !!local, waitingForParent: !!(local && local.auto && !local.ready), relays: relays.size,
      confirmations: records().reduce((count, record) => count + record.confirmed.size, 0) }),
    prepareAutoSubmit(button, canClick) {
      if (!automatic() || !begin(true) || local.dispatched) return false;
      local.button = button; local.canClick = canClick;
      if (window === window.top) ready(local);
      return !!local;
    },
    cancel() {
      for (const record of records()) cancel(record);
      if (timer) clearInterval(timer); timer = null;
      if (observer) observer.disconnect(); observer = null;
    },
  };
  document.addEventListener('click', event => {
    const el = event.target.closest?.('button,a,[role="button"],input[type="submit"],input[type="button"],span,div');
    if (el && !el.closest('#__ca_panel_host__,nav,aside,[class*="comment"],[class*="discuss"]') && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && BUTTON.test((U.rawText(el) || el.value || '').replace(/\s+/g, ''))) begin();
  }, true);
  document.addEventListener('submit', () => begin(), true);
  window.addEventListener('message', event => {
    if (!globalThis.CASitePolicy?.samePlatform(event.origin, location.href) || event.source === window) return;
    if (NS.SiteScope && !NS.SiteScope.active) return;
    const data = event.data;
    if (!data || data.__caSubmit !== 1 || typeof data.id !== 'string' || data.id.length > 120) return;
    const record = local?.id === data.id ? local : relays.get(data.id);
    if (window !== window.top && event.source === window.parent) {
      if (data.action === 'ready' && record && current(record)) ready(record);
      else if (data.action === 'cancel' && record) cancel(record, event.source);
      else if (data.action === 'accepted') {
        if (record && current(record)) finish(record);
        else if (!record && !local && !relays.size && !accepted.has(data.id)) {
          const groups = NS.QuizSolver.capture();
          if (groups.length && groups.every(g => !g.fields?.some(el => !el.readOnly && !el.disabled) && !g.options.some(o => o.input && !o.input.disabled))) {
            submitted = { href: location.href, keys: key(groups) };
            try { globalThis.CASitePolicy.post(window.top, { __ca: 1, kind: 'quiz-presence', active: false }); } catch (_) {}
          }
        }
      }
      return;
    }
    const frame = Array.from(document.querySelectorAll('iframe')).find(el => el.contentWindow === event.source);
    if (!frame || !NS.Navigator.isCourseContentFrame(frame)) return;
    if (data.action === 'begin' && !accepted.has(data.id)) {
      if (record) {
        if (record.source !== event.source || !current(record)) return;
        if (record.ready) send(record.source, 'ready', { id: record.id });
        else if (window !== window.top) beginMessage(record);
        else if (record.auto) ready(record);
        return;
      }
      const relay = makeRecord({ id: data.id, kind: data.kind === 'video' ? 'video' : 'page', auto: data.auto === true,
        frame, source: event.source, src: frame.src, completed: !!NS.TaskPoint.completionFor(frame) });
      relays.set(relay.id, relay); start();
      if (window !== window.top) beginMessage(relay);
      else if (relay.auto) ready(relay);
    } else if (record && record.source === event.source) {
      if (data.action === 'success' && current(record)) finish(record);
      else if (data.action === 'cancel') cancel(record, event.source);
    }
  });
  window.addEventListener('pagehide', () => NS.SubmissionTracker.cancel());
})();
