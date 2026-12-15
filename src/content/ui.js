/**
 * ui.js — 页面内浮层 UI（仅在顶层页面渲染）
 * 职责：状态显示、播放进度、操作按钮、运行日志。
 * 说明：用 Shadow DOM 隔离样式，避免被宿主页面的全局 CSS 污染；iframe 内的状态由 postMessage 汇总到此。
 */
(function () {
  'use strict';
  if (globalThis.CAuto?.SiteScope && !globalThis.CAuto.SiteScope.eligible) return;

  const NS = globalThis.CAuto;
  const U = NS.utils;

  const noop = () => {};
  // 默认空实现，保证非顶层 frame 调用时不报错
  NS.ui = {
    mount: noop,
    setPhase: noop,
    progress: noop,
    setMeta: noop,
    log: noop,
    notify: noop,
    showQuiz: noop,
    hideQuiz: noop,
    quizValue: () => '',
    setQuizValue: noop,
    mounted: () => false,
    setQuestionPresence: noop,
    hasQuestions: () => false,
  };

  if (window.top !== window.self) return; // 只在顶层页面渲染面板

  const HOST_ID = '__ca_panel_host__';
  let shadow = null;
  let els = {};
  let collapsed = false;
  let mounted = false;
  let localQuestions = false;
  const remoteQuestions = new Map();
  function placePanel() {
    const host = shadow?.host;
    if (!host) return;
    const full = document.fullscreenElement;
    const embedded = full?.matches('iframe,video,object,embed');
    const parent = full && full !== document.documentElement && !embedded ? full : document.body || document.documentElement;
    if (host.parentNode !== parent && !host.contains(parent)) parent.appendChild(host);
    // Replaced elements cannot render child controls. Use the browser's top layer.
    if (embedded && host.showPopover && !host.hidden) {
      host.popover = 'manual';
      if (!host.matches(':popover-open')) host.showPopover();
    } else if (host.hasAttribute('popover')) {
      host.hidePopover();
      host.removeAttribute('popover');
    }
  }
  document.addEventListener('fullscreenchange', placePanel);
  function updateVisibility() {
    const now = Date.now();
    for (const [source, at] of remoteQuestions) if (now - at > 3500 || source.closed) remoteQuestions.delete(source);
    const active = localQuestions || remoteQuestions.size > 0;
    const host = shadow?.host;
    if (!host) return;
    for (const button of shadow.querySelectorAll('[data-act="next"],[data-act="quiz-skip"],[data-act="ans-skip"]')) button.hidden = NS.config.autoPlay === false;
    shadow.querySelector('.title').textContent = NS.config.autoPlay === false ? '题目助手' : '自动续播';
    const wasVisible = !host.hidden;
    host.hidden = !active;
    host.style.display = active ? 'block' : 'none';
    placePanel();
    if (!active && wasVisible) {
      els.quiz.classList.add('hide'); els.answers.classList.add('hide');
      els.quizStem.textContent = ''; els.quizOpts.textContent = ''; els.quizInput.value = '';
      els.ansList.textContent = ''; els.ansCount.textContent = ''; els.logs.textContent = '';
    }
  }
  setInterval(updateVisibility, 1000);

  const STYLE = `
    :host { all: initial; }
    * { box-sizing: border-box; margin: 0; padding: 0;
        font-family: -apple-system, "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; }
    .panel { width: 252px; background: #ffffff; border: 1px solid #e4e9f0;
             border-radius: 10px; box-shadow: 0 10px 28px rgba(15,23,42,.16);
             overflow: hidden; color: #0f172a; font-size: 12px; line-height: 1.5; }
    .hd { display: flex; align-items: center; gap: 6px; padding: 8px 10px;
          background: #f7f9fc; border-bottom: 1px solid #edf1f7; user-select: none; }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: #94a3b8; flex: 0 0 auto; }
    .dot.playing { background: #16a34a; }
    .dot.done { background: #2563eb; }
    .dot.warn { background: #f59e0b; }
    .dot.error { background: #dc2626; }
    .title { font-weight: 600; font-size: 12px; color: #1e293b; }
    .phase { margin-left: auto; font-size: 11px; color: #64748b; }
    .fold { width: 18px; height: 18px; border: 0; background: transparent; color: #94a3b8;
            cursor: pointer; font-size: 13px; line-height: 1; border-radius: 4px; }
    .fold:hover { background: #e8edf5; color: #334155; }
    .bd { padding: 10px; display: grid; gap: 8px; }
    .bd.hide { display: none; }
    .bar { height: 4px; background: #eef2f7; border-radius: 2px; overflow: hidden; }
    .bar > i { display: block; height: 100%; width: 0%; background: #2563eb; transition: width .3s ease; }
    .meta { font-size: 11px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .logs { max-height: 84px; overflow-y: auto; display: grid; gap: 3px;
            padding: 6px 8px; background: #fafbfd; border: 1px solid #eef2f7; border-radius: 6px; }
    .logs:empty { display: none; }
    .log { font-size: 11px; color: #64748b; word-break: break-all; }
    .log.err { color: #dc2626; }
    .log.ok { color: #15803d; }
    .ops { display: flex; gap: 6px; }
    .btn { flex: 1; height: 26px; border: 1px solid #dbe3ee; background: #fff; color: #334155;
           border-radius: 6px; font-size: 11px; cursor: pointer; }
    .btn:hover { background: #f2f6fc; border-color: #c3d3ea; }
    .btn.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
    .btn.primary:hover { background: #1d4ed8; }
    .quiz { display: grid; gap: 6px; padding: 8px; background: #fffdf5;
            border: 1px solid #f2e0b4; border-radius: 6px; }
    .quiz.hide { display: none; }
    .quiz-hd { font-size: 11px; font-weight: 600; color: #b45309; }
    .quiz-stem { font-size: 11px; color: #334155; line-height: 1.5; max-height: 62px;
                 overflow-y: auto; word-break: break-all; }
    .quiz-opts { font-size: 11px; color: #64748b; line-height: 1.5; max-height: 62px;
                 overflow-y: auto; white-space: pre-wrap; }
    .quiz-input { height: 24px; border: 1px solid #e6d5ab; border-radius: 5px; padding: 0 6px;
                  font-size: 11px; color: #334155; outline: none; background: #fff; }
    .quiz-input:focus { border-color: #d9b978; }
    .quiz-actions { display: flex; gap: 4px; }
    .quiz-actions .btn { height: 22px; font-size: 10px; padding: 0 4px; flex: 1; }
    .answers { display: grid; gap: 6px; padding: 8px; background: #f0f9ff;
               border: 1px solid #bae6fd; border-radius: 6px; }
    .answers.hide { display: none; }
    .ans-hd { display: flex; justify-content: space-between; align-items: baseline;
              font-size: 11px; font-weight: 600; color: #0369a1; }
    .ans-count { font-weight: 400; font-size: 10px; color: #7dd3fc; }
    .ans-list { display: grid; grid-template-columns: repeat(2, 1fr); gap: 4px;
                max-height: 132px; overflow-y: auto; }
    .ans-row { display: flex; gap: 3px; align-items: baseline; background: #fff;
               border: 1px solid #e0f2fe; border-radius: 4px; padding: 2px 5px; }
    .ans-idx { font-size: 10px; color: #94a3b8; }
    .ans-val { font-size: 11px; font-weight: 600; color: #0f172a; letter-spacing: 0.5px; }
    .ans-img { margin-left: auto; font-size: 9px; color: #b45309;
               border: 1px solid #f0d48a; border-radius: 3px; padding: 0 2px; }
    .hint { font-size: 10px; color: #94a3b8; }
  `;

  const HTML = `
    <style>${STYLE}</style>
    <div class="panel">
      <div class="hd">
        <span class="dot"></span>
        <span class="title">自动续播</span>
        <span class="phase">待机</span>
        <button class="fold" title="折叠">−</button>
      </div>
      <div class="bd">
        <div class="bar"><i></i></div>
        <div class="meta">未检测到视频</div>
        <div class="logs"></div>
        <div class="ops">
          <button class="btn" data-act="toggle">暂停</button>
          <button class="btn primary" data-act="next">下一节</button>
        </div>
        <div class="quiz hide">
          <div class="quiz-hd">检测到题目</div>
          <div class="quiz-stem"></div>
          <div class="quiz-opts"></div>
          <input class="quiz-input" type="text" placeholder="答案，如 A 或 A,C" />
          <div class="quiz-actions">
            <button class="btn primary" data-act="quiz-fill">填入</button>
            <button class="btn" data-act="quiz-copy">复制</button>
            <button class="btn" data-act="quiz-skip">跳过</button>
          </div>
        </div>
        <div class="answers hide">
          <div class="ans-hd"><span>AI 答案（已填入，待检查）</span><span class="ans-count"></span></div>
          <div class="ans-list"></div>
          <div class="quiz-actions">
            <button class="btn primary" data-act="ans-copy">复制全部</button>
            <button class="btn" data-act="ans-retry">重新识别</button>
            <button class="btn" data-act="ans-skip">跳过本题</button>
            <button class="btn" data-act="ans-hide">收起</button>
          </div>
        </div>
        <div class="hint">自动提交以设置开关为准</div>
      </div>
    </div>
  `;

  function mount() {
    if (mounted) { placePanel(); return; }
    if (document.getElementById(HOST_ID)) return;

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;inset:auto 16px 16px auto;margin:0;padding:0;border:0;background:transparent;overflow:visible;z-index:2147483646;';
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = HTML;
    (document.body || document.documentElement).appendChild(host);

    els = {
      dot: shadow.querySelector('.dot'),
      phase: shadow.querySelector('.phase'),
      bar: shadow.querySelector('.bar > i'),
      meta: shadow.querySelector('.meta'),
      logs: shadow.querySelector('.logs'),
      toggle: shadow.querySelector('[data-act="toggle"]'),
      next: shadow.querySelector('[data-act="next"]'),
      fold: shadow.querySelector('.fold'),
      body: shadow.querySelector('.bd'),
      quiz: shadow.querySelector('.quiz'),
      quizStem: shadow.querySelector('.quiz-stem'),
      quizOpts: shadow.querySelector('.quiz-opts'),
      quizInput: shadow.querySelector('.quiz-input'),
      answers: shadow.querySelector('.answers'),
      ansList: shadow.querySelector('.ans-list'),
      ansCount: shadow.querySelector('.ans-count'),
    };

    els.toggle.addEventListener('click', () => {
      if (typeof NS.onUserAction === 'function') NS.onUserAction('toggle');
    });
    els.next.addEventListener('click', () => {
      if (typeof NS.onUserAction === 'function') NS.onUserAction('next');
    });

    // 题目 / 答案面板的动作统一转给控制器
    ['quiz-fill', 'quiz-copy', 'quiz-skip', 'ans-copy', 'ans-retry', 'ans-skip', 'ans-hide'].forEach((act) => {
      const btn = shadow.querySelector('[data-act="' + act + '"]');
      if (!btn) return;
      btn.addEventListener('click', () => {
        if (typeof NS.onUserAction === 'function') NS.onUserAction(act);
      });
    });
    els.fold.addEventListener('click', () => {
      collapsed = !collapsed;
      els.body.classList.toggle('hide', collapsed);
      els.fold.textContent = collapsed ? '+' : '−';
    });

    mounted = true;
    api.log('已就绪，等待题目出现');
    updateVisibility();
  }

  const PHASE_MAP = {
    IDLE: { label: '待机', cls: '' },
    PLAYING: { label: '播放中', cls: 'playing' },
    FINISHED: { label: '已播完', cls: 'done' },
    QUIZ: { label: '题目', cls: 'warn' },
    NAVIGATING: { label: '跳转中', cls: 'done' },
    PAUSED: { label: '已暂停', cls: 'error' },
    OFF: { label: '已关闭', cls: '' },
  };

  const api = {
    mount,
    hasQuestions() { return localQuestions || Array.from(remoteQuestions.values()).some((at) => Date.now() - at <= 3500); },
    setQuestionPresence(active) { localQuestions = !!active; if (active) mount(); updateVisibility(); },

    mounted: () => mounted,

    setPhase(phase, text) {
      if (!mounted) return;
      const meta = PHASE_MAP[phase] || PHASE_MAP.IDLE;
      els.dot.className = 'dot ' + (meta.cls || '');
      els.phase.textContent = text || meta.label;
      if (phase === 'OFF') els.toggle.textContent = '启用';
      else if (phase === 'PAUSED') els.toggle.textContent = '继续';
      else els.toggle.textContent = '暂停';
    },

    progress(ratio) {
      if (!mounted) return;
      const pct = Math.max(0, Math.min(100, (ratio || 0) * 100));
      els.bar.style.width = pct.toFixed(1) + '%';
    },

    setMeta(text) {
      if (!mounted) return;
      els.meta.textContent = text || '';
      els.meta.title = text || '';
    },

    log(message, level) {
      if (!mounted) return;
      const row = document.createElement('div');
      row.className = 'log' + (level ? ' ' + level : '');
      row.textContent = message; // textContent 天然防注入
      els.logs.appendChild(row);
      while (els.logs.childElementCount > 6) els.logs.removeChild(els.logs.firstElementChild);
      els.logs.scrollTop = els.logs.scrollHeight;
    },

    notify(message) {
      api.log(message, 'err');
    },

    /** 展开题目面板（人工作答模式） */
    showQuiz(info) {
      if (!mounted || !els.quiz) return;
      els.quiz.classList.remove('hide');
      els.quizStem.textContent = (info && info.stem) || '';
      els.quizOpts.textContent = ((info && info.options) || []).join('\n');
      els.quizInput.value = (info && info.answer) || '';
    },

    hideQuiz() {
      if (!mounted || !els.quiz) return;
      els.quiz.classList.add('hide');
    },

    /** 展开 AI 答案面板（多题答案清单，由用户自己照着填） */
    showAnswers(rows) {
      if (!mounted || !els.answers || !els.ansList || !els.ansCount) return;
      const list = rows || [];
      els.answers.classList.remove('hide');
      const missing = list.filter(row=>row.unfilled).length;
      shadow.querySelector('.ans-hd span').textContent = missing ? 'AI 答案（请核对）' : 'AI 答案（已填入，待检查）';
      els.ansCount.textContent = missing ? '待核对 '+missing+' 题' : list.length + ' 题';
      els.ansList.textContent = '';

      list.forEach((row) => {
        const cell = document.createElement('div');
        cell.className = 'ans-row';

        const idx = document.createElement('span');
        idx.className = 'ans-idx';
        idx.textContent = row.index;

        const val = document.createElement('span');
        val.className = 'ans-val';
        val.textContent = (row.answer || '?') + (row.unfilled ? ' · 待核对' : '');
        if (row.unfilled) val.style.color = '#b45309';
        val.title = row.reason || '';

        cell.appendChild(idx);
        cell.appendChild(val);

        // 图片题：AI 看不到图，标出来提醒人工核对
        if (row.image) {
          const warn = document.createElement('span');
          warn.className = 'ans-img';
          warn.textContent = '图';
          warn.title = row.reason || '此题含图片，请核对公式和示意图';
          cell.appendChild(warn);
        }

        els.ansList.appendChild(cell);
      });
    },

    hideAnswers() {
      if (!mounted || !els.answers) return;
      els.answers.classList.add('hide');
    },

    quizValue() {
      return mounted && els.quizInput ? els.quizInput.value : '';
    },

    setQuizValue(value) {
      if (mounted && els.quizInput) els.quizInput.value = value || '';
    },
  };

  NS.ui = api;

  // 汇总 iframe 上报的状态
  window.addEventListener('message', (event) => {
    if (NS.SiteScope && !NS.SiteScope.active) return;
    const data = event.data;
    if (!data || data.__ca !== 1) return;
    if (!globalThis.CASitePolicy || !globalThis.CASitePolicy.samePlatform(event.origin, location.href)) return;
    if (data.kind === 'quiz-presence') {
      if (data.active) remoteQuestions.set(event.source, Date.now()); else remoteQuestions.delete(event.source);
      if (data.active) api.mount();
      updateVisibility();
      return;
    }
    api.mount();
    if (data.kind === 'log') api.log(String(data.text || ''), data.level);
    else if (data.kind === 'phase') api.setPhase(data.phase, data.text);
    else if (data.kind === 'progress') api.progress(data.ratio);
    else if (data.kind === 'meta') api.setMeta(data.text);
    else if (data.kind === 'quiz') api.showQuiz(data.info);
    else if (data.kind === 'quiz-hide') api.hideQuiz();
    else if (data.kind === 'answers') api.showAnswers(data.rows || []);
  });
})();
