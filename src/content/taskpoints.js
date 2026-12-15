/**
 * taskpoints.js — 任务点感知层
 * 职责：
 *   1. 判断当前任务点是否已完成（页面出现「任务点已完成」标记即算，不必等视频播完）；
 *   2. 一页存在多个任务点时，找出当前项之后第一个未完成项（先刷完本页再翻页）。
 * 设计：只做保守判断——找不到明确的「当前项」就不做同页切换，直接交给「下一节」。
 */
(function () {
  'use strict';
  if (globalThis.CAuto?.SiteScope && !globalThis.CAuto.SiteScope.eligible) return;

  const NS = globalThis.CAuto;
  const U = NS.utils;
  if (NS.TaskPoint) return;

  const DONE_TEXT = /^(?:(?:当前|该|此)?(?:视频)?任务点(?:已|已经)?(?:完成|通过)|已完成任务点)(?:[！!。，,.：:]|\s|$)/;
  const DONE_CLASS = /(^|[\s-])(done|complete|completed|finished|passed|success)([\s-]|$)/i;
  // 超星的当前项样式不止 active 一种：spanCurrent（下划线导航）、cur、focus 都见过
  const ACTIVE_CLASS = /(^|[\s-])(active|current|cur|selected|playing|now|focus|spanCurrent|on)([\s-]|$)/i;
  const NAV_TEXT = /^(上一节|下一节|上一页|下一页|上一个|下一个|返回|更多|收起|展开)$/;

  const taskPoint = {
    _cache: { at: 0, value: false },
    _completedItems: new WeakSet(),

    /** Only an indicator within this video's own attachment may finish it. */
    completionFor(target) {
      if (!target || !target.isConnected) return null;
      const markerIn = (scope) => {
        const nodes = [scope].concat(Array.from(scope.querySelectorAll('[title],[aria-label],[alt],.ans-job-icon,.ans-job-finished,.job-finished,[data-task-status],span,div,p,i,em')));
        for (const el of nodes) {
          if (!U.isVisible(el) || el.closest('nav,[role="navigation"],[class*="catalog"],[class*="Catalog"],[class*="chapter-list"]')) continue;
          const cls = String(el.className || '');
          const attributes = ['title','aria-label','alt'].map((name) => el.getAttribute(name) || '');
          const text = typeof el.innerText === 'string' ? el.innerText.replace(/\s+/g, ' ').trim() : U.rawText(el);
          const label = attributes.find((value) => DONE_TEXT.test(value.trim())) ||
            (text.length < 40 && DONE_TEXT.test(text) ? text : '');
          const knownIcon = /(^|\s)(ans-job-finished|job-finished|jobFinish)(\s|$)/.test(cls);
          const status = el.getAttribute('data-task-status');
          if (label || knownIcon || status === 'completed' || status === 'passed') return { el, scope, label: label || cls || status };
        }
        return null;
      };
      let scope = target.parentElement;
      for (let depth = 0; scope && depth < 8; depth += 1, scope = scope.parentElement) {
        if (/^(BODY|HTML)$/.test(scope.tagName)) break;
        const others = Array.from(scope.querySelectorAll('video,iframe,frame')).filter((el) =>
          el !== target && !target.contains(el) && U.isVisible(el));
        if (others.length) break;
        const evidence = markerIn(scope);
        if (evidence) return evidence;
      }
      // Dedicated player documents may put their sole status next to <body>'s video.
      if (target.tagName === 'VIDEO' && /\/ananas\/modules\/video\//i.test(location.href) &&
          document.querySelectorAll('video').length === 1) return markerIn(document.body);
      return null;
    },

    /** 页面是否已出现「任务点已完成」标记（1.2 秒缓存，避免每轮全页扫） */
    isCompleted(scope) {
      if (scope) {
        return Array.from(scope.querySelectorAll('span,div,p,i,em,li')).some((el) =>
          U.isVisible(el) && U.rawText(el).length <= 14 && DONE_TEXT.test(U.rawText(el)));
      }
      const now = Date.now();
      if (now - this._cache.at < 1200) return this._cache.value;
      this._cache.at = now;

      const body = document.body;
      if (!body) {
        this._cache.value = false;
        return false;
      }

      const raw = body.textContent || '';
      if (!DONE_TEXT.test(raw)) {
        this._cache.value = false;
        return false;
      }

      // 命中关键词后再确认是可见元素，排除隐藏模板与注释节点
      let value = false;
      const nodes = U.deepQueryAll('span,div,p,i,em,li', 20000);
      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        if (el.childElementCount > 3) continue;
        const text = U.rawText(el);
        if (!text || text.length > 14 || !DONE_TEXT.test(text)) continue;
        if (U.isVisible(el)) {
          value = true;
          break;
        }
      }

      this._cache.value = value;
      return value;
    },

    /** 收集页面内可能代表任务点/小节条目的节点 */
    listItems() {
      const selector = [
        '[class*="tab"]',
        '[class*="Tab"]',
        '[class*="point"]',
        '[class*="Point"]',
        '[class*="section"]',
        '[class*="Section"]',
        '[class*="chapter"] li',
        '[class*="Chapter"] li',
        '[class*="catalog"] li',
        '[class*="Catalog"] li',
        '[class*="node"] li',
        '[class*="Node"] li',
        'li[onclick]',
        '[onclick]',
      ].join(',');

      const nodes = U.deepQueryAll(selector, 14000);
      const seen = new Set();
      const items = [];

      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        if (seen.has(el)) continue;
        seen.add(el);
        if (!U.isVisible(el)) continue;

        const text = U.rawText(el);
        if (!text || text.length > 40) continue;
        if (NAV_TEXT.test(text)) continue; // 排除翻页按钮，只留内容条目

        const cls = typeof el.className === 'string' ? el.className : '';
        items.push({
          el,
          text,
          cls,
          done: this._completedItems.has(el) || DONE_CLASS.test(cls) || DONE_TEXT.test(text),
          active: ACTIVE_CLASS.test(cls),
        });
      }

      return items;
    },

    /** 当前任务点的同级标签；章节目录不参与同页重排。 */
    currentGroup() {
      const items = this.listItems();
      const active = items.find((item) => {
        if (!item.active || !item.el.parentElement) return false;
        const parentClass = String(item.el.parentElement.className || '');
        const action = item.el.getAttribute('onclick') || '';
        const taskAction = /changeDisplayContent|changeCard|changeTask|changeVideo/i.test(action);
        const taskLabel = /视频|任务点|测验|作业|预习|课件|课程|学习|第.*[讲节]/.test(item.text);
        // spanCurrent also marks editor tools such as 下划线; tabCatalog is the sidebar toolbar.
        if (/^(目录|讨论|笔记|标注|下划线|高亮|批注)$/.test(item.text)) return false;
        return taskAction || taskLabel && /tab|point|spanCurrent/i.test(item.cls + ' ' + parentClass);
      });
      if (!active) return [];
      const siblings = items.filter((item) => item.el.parentElement === active.el.parentElement);
      return siblings.length >= 2 ? siblings : [];
    },

    /**
     * 找当前任务点之后第一个未完成项。
     * 没有明确的「当前项」时返回 null —— 宁可直接翻页，也不乱点。
     */
    findNextItem() {
      const items = this.currentGroup();
      if (!items.length) return null;

      let activeIdx = -1;
      for (let i = 0; i < items.length; i += 1) {
        if (items[i].active) {
          activeIdx = i;
          break;
        }
      }
      if (activeIdx < 0) return null;

      const active = items[activeIdx];
      const siblings = items.filter((item) => item.el.parentElement === active.el.parentElement);
      for (let i = 0; i < siblings.length; i += 1) {
        if (siblings[i].el !== active.el && !siblings[i].done) return siblings[i];
      }
      return null;
    },

    markCurrentComplete() {
      this.currentGroup().filter((item) => item.active).forEach((item) => this._completedItems.add(item.el));
    },

    /** 本页是否还有未完成项（供控制器判断优先级） */
    hasPending() {
      return !!this.findNextItem();
    },

    /** 标记刷新：换页后旧缓存作废 */
    reset() {
      this._cache.at = 0;
      this._cache.value = false;
    },
  };

  NS.TaskPoint = taskPoint;
})();
