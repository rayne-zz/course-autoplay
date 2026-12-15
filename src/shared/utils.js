/**
 * utils.js — 通用工具层
 * 职责：文本归一化、可见性判定、模拟点击、跨 Shadow DOM 查询、轮询等待。
 * 说明：content script 以孤立世界运行，各文件通过 globalThis.CAuto 共享命名空间。
 */
(function () {
  'use strict';

  const NS = (globalThis.CAuto = globalThis.CAuto || {});
  if (NS.utils) return;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** 归一化文本：全角转半角、去空白、去标点、转小写，用于文案匹配 */
  function normalize(input) {
    if (input === null || input === undefined) return '';
    return String(input)
      .replace(/\u3000/g, ' ')
      .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
      .replace(/\s+/g, '')
      .replace(/[，。？！、；：""''（）《》【】…—·,\.\?!;:"'()\[\]<>~\-_\/\\|]/g, '')
      .toLowerCase();
  }

  /** 元素是否可交互（尺寸、display、visibility、opacity 四重判断） */
  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const style = window.getComputedStyle(el);
    if (!style) return false;
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    return true;
  }

  /** 取纯文本（textContent，不触发重排，适合批量粗筛） */
  function rawText(el) {
    if (!el) return '';
    return (el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  /** 取渲染文本（innerText，会触发重排，只对少量最终候选使用） */
  function textOf(el) {
    if (!el) return '';
    const rendered = el.innerText;
    const raw = rendered && rendered.trim() ? rendered : el.textContent;
    return (raw || '').replace(/\s+/g, ' ').trim();
  }

  /** 真实点击：先滚动到视野内，再走原生 click，失败降级为派发 MouseEvent */
  function clickEl(el, options = {}) {
    if (!el) return false;
    try {
      if (options.scroll !== false) el.scrollIntoView({ block: 'center', inline: 'center' });
    } catch (e) {
      /* 某些节点不支持滚动，忽略 */
    }
    const rect = el.getBoundingClientRect();
    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    };
    try {
      if (typeof el.click === 'function') {
        el.click();
        return true;
      }
      el.dispatchEvent(new MouseEvent('click', opts));
      return true;
    } catch (e) {
      return false;
    }
  }

  /** 深度查询：穿透 Shadow DOM 查找节点，带 800ms 缓存避免高频重扫拖慢页面 */
  const deepCache = new Map();

  function deepQueryAll(selector, maxNodes) {
    const limit = maxNodes || 15000;
    const hit = deepCache.get(selector);
    if (hit && Date.now() - hit.at < 800) return hit.nodes;

    const out = [];
    let visited = 0;

    const walk = (root) => {
      if (!root || visited > limit) return;
      let matched;
      try {
        matched = root.querySelectorAll(selector);
      } catch (e) {
        return;
      }
      for (let i = 0; i < matched.length; i += 1) out.push(matched[i]);

      let all;
      try {
        all = root.querySelectorAll('*');
      } catch (e) {
        return;
      }
      for (let i = 0; i < all.length; i += 1) {
        visited += 1;
        if (visited > limit) return;
        const el = all[i];
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };

    walk(document);
    deepCache.set(selector, { at: Date.now(), nodes: out });
    return out;
  }

  /** 轮询等待条件成立，返回条件值或 null */
  function waitFor(predicate, timeout, interval) {
    const step = interval || 300;
    const deadline = Date.now() + (timeout || 10000);
    return new Promise((resolve) => {
      const loop = () => {
        let value = null;
        try {
          value = predicate();
        } catch (e) {
          value = null;
        }
        if (value) {
          resolve(value);
          return;
        }
        if (Date.now() >= deadline) {
          resolve(null);
          return;
        }
        setTimeout(loop, step);
      };
      loop();
    });
  }

  /** 求一组节点的最近公共祖先，用于把选项聚合成一道题 */
  function commonAncestor(nodes) {
    if (!nodes || !nodes.length) return null;
    const chains = nodes.map((node) => {
      const chain = [];
      let cur = node;
      while (cur) {
        chain.unshift(cur);
        const parent = cur.parentElement || (cur.parentNode && cur.parentNode.host) || null;
        cur = parent;
      }
      return chain;
    });

    let common = chains[0];
    for (let i = 1; i < chains.length; i += 1) {
      let j = 0;
      while (j < common.length && j < chains[i].length && common[j] === chains[i][j]) j += 1;
      common = common.slice(0, j);
      if (!common.length) return null;
    }
    return common[common.length - 1] || null;
  }

  /** 生成节点的简短可读路径，便于诊断与调试 */
  function describePath(el, depth) {
    const max = depth || 3;
    const parts = [];
    let cur = el;
    let level = 0;
    while (cur && level < max) {
      let part = cur.tagName ? cur.tagName.toLowerCase() : String(cur.nodeName);
      if (cur.id) part += '#' + cur.id;
      const cls = typeof cur.className === 'string' ? cur.className.trim() : '';
      if (cls) part += '.' + cls.split(/\s+/).slice(0, 3).join('.');
      parts.unshift(part);
      cur = cur.parentElement;
      level += 1;
    }
    return parts.join(' > ');
  }

  NS.utils = {
    sleep,
    normalize,
    isVisible,
    rawText,
    textOf,
    clickEl,
    deepQueryAll,
    clearQueryCache: () => deepCache.clear(),
    waitFor,
    commonAncestor,
    describePath,
  };
})();
