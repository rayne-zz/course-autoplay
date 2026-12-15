/* Only supported course pages and their own course frames may run automation. */
(function () {
  'use strict';
  if (globalThis.CASitePolicy) return;
  function url(value) { try { return new URL(value); } catch (_) { return null; } }
  function isMooc(value) {
    const u = url(value);
    return u?.protocol === 'https:' && ['https://www.icourse163.org','https://icourse163.org'].includes(u.origin);
  }
  function samePlatform(a,b) {
    return official(a) && official(b) && isMooc(a) === isMooc(b);
  }
  function official(value) {
    if (isMooc(value)) return true;
    const u = url(value);
    return !!u && /^https?:$/.test(u.protocol) && (u.hostname === 'chaoxing.com' || u.hostname.endsWith('.chaoxing.com'));
  }
  function isCourseRoot(value) {
    const u = url(value);
    if (isMooc(value)) return (u.hostname === 'www.icourse163.org' && /^\/mooc\/main\/newExam\/?$/.test(u.pathname)) || /^\/(?:learn|spoc\/learn|newExam)\/.+/i.test(u.pathname);
    return official(value) && /\/(?:mycourse\/studentstudy\/?$|(?:mooc-ans\/)?work\/|(?:exam-ans\/)?exam\/)/i.test(u.pathname);
  }
  function isCourseFrame(value) {
    const u = url(value);
    return isCourseRoot(value) || !isMooc(value) && official(value) && /^\/(?:mooc-ans\/)?(?:knowledge\/cards(?:\/|$)|ananas\/modules\/(?:video|audio|pdf|book|ppt|doc|document|office|read|epub)(?:\/|$)|screen\/(?:v2\/)?file(?:_|\/|$))/i.test(u.pathname);
  }
  // Resolve the actual ancestor or the declared child origin. Never fall back to a wildcard.
  const observed = new WeakMap();
  function rememberChild(event) {
    // A course viewer may redirect to another course host after loading.
    if (event.source && globalThis.CASitePolicy.samePlatform(event.origin, location.href))
      observed.set(event.source, event.origin);
  }
  function post(target, message) {
    if (!target || target === window) return;
    const chain = location.ancestorOrigins;
    let origin;
    if (target === window.parent) origin = chain?.[0];
    else if (target === window.top) origin = chain?.[chain.length-1];
    else {
      const el = Array.from(document.querySelectorAll('iframe,frame')).find(f => f.contentWindow === target);
      if (el) origin = observed.get(target) || url(el.src)?.origin;
    }
    if (!origin) try { origin = target.location.origin; } catch { return; }
    if (globalThis.CASitePolicy.samePlatform(origin, location.href)) target.postMessage(message, origin);
  }
  globalThis.CASitePolicy = { rememberChild, post, official, isMooc, samePlatform, isCourseRoot, isCourseFrame };
})();
