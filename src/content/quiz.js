/**
 * quiz.js — 题目拦截处理层（只跳过，不答题）
 * 职责：识别挡住播放的答题弹窗，尝试通过「跳过 / 关闭 / 关闭图标」关掉它。
 * 红线：绝不点击「提交 / 确定 / 开始答题」，避免产生空白作答记录。
 * 跳不过去时返回 needManual，由控制器暂停并提示用户手动处理。
 */
(function () {
  'use strict';
  if (globalThis.CAuto?.SiteScope && !globalThis.CAuto.SiteScope.eligible) return;

  const NS = globalThis.CAuto;
  const U = NS.utils;
  if (NS.QuizGuard) return;

  // 常见弹窗/答题容器的类名特征，覆盖面优先于精确性，后续再由文本与面积过滤
  const MODAL_SELECTOR = [
    '[class*="dialog"]',
    '[class*="Dialog"]',
    '[class*="modal"]',
    '[class*="Modal"]',
    '[class*="popup"]',
    '[class*="Popup"]',
    '[role="dialog"]',
    '[class*="mask"]',
    '[class*="Mask"]',
    '[class*="layer"]',
    '[class*="Layer"]',
    '[class*="quiz"]',
    '[class*="Quiz"]',
    '[class*="question"]',
    '[class*="Question"]',
    '[class*="exam"]',
    '[class*="Exam"]',
    '[class*="test"]',
    '[class*="Test"]',
  ].join(',');

  const SUBMIT_TEXT = /提交|确定|保存|开始答题|交卷/;
  const mine = {
    _clicked: new WeakMap(),

    /** 弹窗是否真的遮住了播放区域（大面积的定位元素才算） */
    coversScreen(el) {
      const style = window.getComputedStyle(el);
      if (style.position !== 'fixed' && style.position !== 'absolute') return false;
      const rect = el.getBoundingClientRect();
      const area = rect.width * rect.height;
      const screen = window.innerWidth * window.innerHeight;
      return area > screen * 0.2;
    },

    /** 识别当前是否存在题目拦截，返回描述对象或 null */
    detect() {
      // 1. 可见的选项组（radio / checkbox）——最可靠的题目信号
      const controls = U.deepQueryAll('input[type="radio"],input[type="checkbox"]', 8000).filter(U.isVisible);
      if (controls.length >= 2) {
        const node = U.commonAncestor(controls);
        if (node) return { type: 'choice', node, controls };
      }

      // 2. 整页式题目（作业 / 测验页）：没有 input，选项是自定义 DOM
      //    这类页面不遮挡屏幕，纯几何判断会漏，必须靠题目结构识别
      if (NS.QuizSolver) {
        const groups = NS.QuizSolver.capture();
        if (groups.length) {
          return { type: 'inline', node: groups[0].container, groups };
        }
      }

      // 3. 含"题"字的大面积弹窗
      const modals = U.deepQueryAll(MODAL_SELECTOR, 6000);
      for (let i = 0; i < modals.length; i += 1) {
        const el = modals[i];
        const text = U.rawText(el);
        if (!text || !/题|答题|测验|考试|练习/.test(text)) continue;
        if (!this.coversScreen(el)) continue; // 纯几何判断，开销低于 getComputedStyle
        if (!U.isVisible(el)) continue;
        return { type: 'modal', node: el };
      }
      return null;
    },

    /** 在同一元素上 10 秒内不重复点击，避免抖动 */
    recentlyClicked(el) {
      const at = this._clicked.get(el);
      return !!at && Date.now() - at < 10000;
    },

    /** 在弹窗范围内寻找可用的跳过/关闭入口 */
    findSkipTarget(scope) {
      const pool = [];
      const collect = (root) => {
        if (!root || !root.querySelectorAll) return;
        let list;
        try {
          list = root.querySelectorAll('button,a,[role="button"],span,div,i');
        } catch (e) {
          return;
        }
        for (let i = 0; i < list.length; i += 1) pool.push(list[i]);
      };

      collect(scope);
      if (scope !== document) collect(document); // 弹窗偶尔挂在 body 下，做全局兜底

      const scored = [];
      const seen = new Set();

      for (let i = 0; i < pool.length; i += 1) {
        const el = pool[i];
        if (seen.has(el)) continue;
        seen.add(el);
        if (!U.isVisible(el)) continue;

        // 用 textContent 粗筛：innerText 会触发重排，批量调用会拖慢页面
        const text = U.rawText(el);
        if (!text || text.length > 8) continue;
        if (SUBMIT_TEXT.test(text)) continue; // 红线：绝不提交

        let score = 0;
        if (/跳过/.test(text)) score = 100;
        else if (/关闭/.test(text)) score = 80;
        else if (/取消|稍后|下次|暂不|以后再说|不用了|不了/.test(text)) score = 60;
        else if (/^[×✕✖xX]$/.test(text)) score = 90;
        else continue;

        const rect = el.getBoundingClientRect();
        if (rect.width < 60 && rect.height < 60) score += 10; // 小尺寸多为关闭图标
        scored.push({ el, score, text });
      }

      // 关闭图标兜底：aria-label / class 含 close
      const closers = U.deepQueryAll('[aria-label*="关闭"],[aria-label*="close"],[class*="close"],[class*="Close"]', 4000);
      for (let i = 0; i < closers.length; i += 1) {
        const el = closers[i];
        if (seen.has(el) || !U.isVisible(el)) continue;
        if (scope && scope !== document && !scope.contains(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width > 90 || rect.height > 90) continue;
        scored.push({ el, score: 50, text: 'close-icon' });
      }

      scored.sort((a, b) => b.score - a.score);
      return scored.length ? scored[0] : null;
    },

    /** 尝试跳过当前题目拦截 */
    async trySkip(info) {
      const scope = (info && info.node) || document;
      const target = this.findSkipTarget(scope);
      if (!target) return { ok: false, needManual: true, reason: 'no-skip-entry' };
      if (this.recentlyClicked(target.el)) return { ok: false, needManual: true, reason: 'already-tried' };

      this._clicked.set(target.el, Date.now());
      U.clickEl(target.el);
      await U.sleep(700);

      const still = this.detect();
      if (still) return { ok: false, needManual: true, reason: 'still-blocked' };
      return { ok: true, action: target.text };
    },
  };

  NS.QuizGuard = mine;
})();
