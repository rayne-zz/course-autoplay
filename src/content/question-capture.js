/* Capture only the rendered question, including encrypted fonts and formulas.
 * Rectangle messages travel through immediate parents to support cross-origin frames. */
(function () {
  'use strict';
  if (globalThis.CAuto?.SiteScope && !globalThis.CAuto.SiteScope.eligible) return;
  const NS = globalThis.CAuto;
  const pending = new Map();
  const topFrame = window.self === window.top;
  let serial = 0;
  const savedViews = new Map();
  function control(rect) {
    if (rect.action === 'begin') {
      if (savedViews.size) throw new Error('正在读取其他题目，请稍后重试');
      const panel = document.getElementById('__ca_panel_host__');
      const scrollers = Array.from(document.querySelectorAll('main,section,div')).filter((el) =>
        el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth);
      savedViews.set(rect.session, { x: scrollX, y: scrollY, panel, visibility: panel && panel.style.visibility,
        scrollers: scrollers.map((el) => [el, el.scrollLeft, el.scrollTop]) });
      const saved = savedViews.get(rect.session);
      saved.timer = setTimeout(() => control({action:'end',session:rect.session}), 30000);
      if (panel) panel.style.visibility = 'hidden';
    } else if (rect.action === 'end') {
      const saved = savedViews.get(rect.session);
      if (!saved) return;
      clearTimeout(saved.timer);
      savedViews.delete(rect.session);
      saved.scrollers.forEach(([el,x,y]) => { el.scrollLeft=x; el.scrollTop=y; });
      window.scrollTo(saved.x,saved.y);
      if (saved.panel) saved.panel.style.visibility=saved.visibility;
    }
  }
  window.addEventListener('pagehide', () => { for (const session of savedViews.keys()) control({action:'end',session}); });
  function message(type, payload) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type, payload }, (reply) => {
        const err = chrome.runtime.lastError;
        if (err || !reply || !reply.ok) reject(new Error(err ? err.message : reply && reply.error || '扩展后台无响应'));
        else resolve(reply.data);
      });
    });
  }
  function toTop(rect) {
    if (rect.action) control(rect);
    if (topFrame) return Promise.resolve({ ...rect, viewportWidth: innerWidth, viewportHeight: innerHeight });
    const id = Date.now() + ':' + (++serial);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('无法定位题目所在的嵌套页面')); }, 3000);
      pending.set(id, { resolve, reject, timer });
      globalThis.CASitePolicy.post(window.parent, { __caCapture: 1, kind: 'locate', id, rect });
    });
  }
  window.addEventListener('message', async (event) => {
    if (!globalThis.CASitePolicy?.samePlatform(event.origin, location.href) || event.source === window) return;
    if (NS.SiteScope && !NS.SiteScope.active) return;
    const data = event.data;
    if (!data || data.__caCapture !== 1) return;
    if (data.kind === 'located' && event.source === window.parent) {
      const item = pending.get(data.id);
      if (!item) return;
      pending.delete(data.id); clearTimeout(item.timer);
      if (data.error) item.reject(new Error(data.error)); else item.resolve(data.rect);
    } else if (data.kind === 'locate') {
      const host = NS.utils.deepQueryAll('iframe,frame', 30000).find((el) => el.contentWindow === event.source);
      if (!host || !data.rect) return;
      try {
        if (data.rect.action) {
          const rect = await toTop(data.rect);
          event.source.postMessage({ __caCapture: 1, kind: 'located', id: data.id, rect }, event.origin);
          return;
        }
        const r = host.getBoundingClientRect();
        const sx = r.width / (host.offsetWidth || r.width), sy = r.height / (host.offsetHeight || r.height);
        const rect = await toTop({ x: r.left + (host.clientLeft + data.rect.x) * sx,
          y: r.top + (host.clientTop + data.rect.y) * sy, width: data.rect.width * sx, height: data.rect.height * sy });
        event.source.postMessage({ __caCapture: 1, kind: 'located', id: data.id, rect }, event.origin);
      } catch (err) { event.source.postMessage({ __caCapture: 1, kind: 'located', id: data.id, error: err.message }, event.origin); }
    }
  });
  async function capture(group, job) {
    if (job) job.check();
    if (!group.container || !group.container.isConnected) throw new Error('题目节点已改变，请重新识别');
    const container = group.container;
    await document.fonts.ready;
    await Promise.all(Array.from(container.querySelectorAll('img')).map((img) => img.decode ? img.decode().catch(() => {}) : null));
    const session = crypto.randomUUID?.() || Date.now() + ':' + (++serial);
    try { await toTop({ action: 'begin', session }); }
    catch (err) { await toTop({action:'end',session}).catch(()=>{}); throw err; }
    const saved = { x: scrollX, y: scrollY };
    const scrollers = [];
    for (let cur = container.parentElement; cur; cur = cur.parentElement) {
      if (cur.scrollHeight > cur.clientHeight || cur.scrollWidth > cur.clientWidth) scrollers.push([cur, cur.scrollLeft, cur.scrollTop]);
    }
    const marker = document.createElement('div');
    marker.setAttribute('data-ca-capture', '1');
    marker.style.cssText = 'position:absolute;pointer-events:none;opacity:0;z-index:-1;';
    document.body.appendChild(marker);
    const images = [];
    let offset = 0;
    try {
      while (offset < container.getBoundingClientRect().height - 1) {
        if (images.length >= 16) throw new Error('题目过长，图片未能完整采集，请人工核对');
        if (job) job.check();
        const card = container.getBoundingClientRect();
        const tileHeight = Math.min(480, card.height - offset);
        Object.assign(marker.style, { left: (card.left + scrollX) + 'px', top: (card.top + scrollY + offset) + 'px',
          width: Math.max(1, card.width) + 'px', height: tileHeight + 'px' });
        marker.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        await NS.utils.sleep(250);
        const current = container.getBoundingClientRect();
        const rect = await toTop({ x: current.left, y: current.top + offset, width: current.width, height: tileHeight });
        if (rect.x < -1 || rect.y < -1 || rect.x + rect.width > rect.viewportWidth + 1 || rect.y + rect.height > rect.viewportHeight + 1) {
          throw new Error('题目区域未完整显示，请最大化课程窗口后点「重新识别」');
        }
        if (job) job.check();
        const result = await message('CA_CAPTURE_QUESTION', { rect });
        images.push(result.image);
        offset += tileHeight;
      }
      if (!images.length) throw new Error('没有采集到题目图片');
      return images;
    } finally {
      marker.remove();
      scrollers.forEach(([el, x, y]) => { el.scrollLeft = x; el.scrollTop = y; });
      window.scrollTo(saved.x, saved.y);
      await toTop({ action: 'end', session }).catch(() => {});
    }
  }
  NS.QuestionCapture = { capture, capabilities: () => message('CA_AI_CAPS'), toTop };
})();
