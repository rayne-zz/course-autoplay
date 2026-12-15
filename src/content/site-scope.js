/* Course context is inherited only through an actual course parent frame. */
(function () {
  'use strict';
  const NS = globalThis.CAuto = globalThis.CAuto || {}, policy = globalThis.CASitePolicy;
  if (NS.SiteScope) return;
  const top = window === window.top, callbacks = [], token = Math.random().toString(36).slice(2);
  let eligible = !!policy && (top ? policy.isCourseRoot(location.href) : policy.isCourseFrame(location.href));
  if (!top && Array.from(location.ancestorOrigins || []).some(origin => !policy.samePlatform(origin,location.href))) eligible = false;
  let active = eligible && top, timer = null;
  // Same-origin course frames can validate the actual top-level course immediately.
  if (eligible && !top) try { active = policy.isCourseRoot(window.top.location.href); } catch (_) {}
  function activate() {
    if (active || !eligible) return;
    active = true;
    if (timer) clearInterval(timer); timer = null;
    for (const callback of callbacks.splice(0)) callback();
  }
  const scope = NS.SiteScope = {
    get eligible() { return eligible; }, get active() { return active && (top ? policy.isCourseRoot(location.href) : policy.isCourseFrame(location.href)); },
    whenActive(callback) { if (active) callback(); else if (eligible) callbacks.push(callback); },
    inspect() { return { eligible, active, reason: active ? 'course' : eligible ? 'waiting-course-parent' : 'unsupported-page' }; },
  };
  if (!eligible) return;
  window.addEventListener('message', event => {
    const data = event.data;
    if (!data || data.__caScope !== 1) return;
    if (!top && event.source === window.parent && data.kind === 'grant' && data.token === token && policy.samePlatform(event.origin,location.href)) {
      activate(); return;
    }
    if (!scope.active || data.kind !== 'request' || typeof data.token !== 'string' || data.token.length > 100 || !policy.isCourseFrame(data.href) || !policy.samePlatform(event.origin,location.href)) return;
    const frame = Array.from(document.querySelectorAll('iframe,frame')).find(el => el.contentWindow === event.source);
    if (!frame || !policy.isCourseFrame(frame.src) || new URL(data.href).origin !== event.origin) return;
    policy.rememberChild(event);
    event.source.postMessage({ __caScope: 1, kind: 'grant', token: data.token }, event.origin);
  });
  if (!active) {
    const request = () => globalThis.CASitePolicy.post(window.parent, { __caScope: 1, kind: 'request', token, href: location.href });
    let attempts = 0;
    request();
    timer = setInterval(() => {
      if (++attempts >= 60) { clearInterval(timer); timer = null; return; }
      request();
    }, 500);
  }
  window.addEventListener('pagehide', () => { if (timer) clearInterval(timer); timer = null; callbacks.length = 0; });
})();
