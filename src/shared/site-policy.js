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
  globalThis.CASitePolicy = { official, isMooc, samePlatform, isCourseRoot, isCourseFrame };
})();
