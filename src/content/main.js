/**
 * main.js — 控制器（状态机）
 * 状态流转：IDLE → PLAYING → FINISHED → (QUIZ) → NAVIGATING → PLAYING …
 * 职责：串联视频监听、题目跳过、任务点跳转，并做防重入与失败重试。
 */
(function () {
  'use strict';
  if (globalThis.CAuto?.SiteScope && !globalThis.CAuto.SiteScope.eligible) return;

  const NS = globalThis.CAuto;
  const U = NS.utils;
  const V = NS.VideoWatcher;
  if (NS.controller) return;

  const isTop = window.top === window.self;

  const state = {
    phase: 'IDLE',
    submissionRoute: null,
    submissionNotBefore: 0,
    submissionWaiting: '',
    busy: false,
    quizTrying: false,
    quizCheckedAt: 0,
    quizWarnedAt: 0,
    fingerprint: '',
    lastVideo: null,
    navTimer: null,
    hasRemote: false,
    hwBusy: false,
    hwCheckedAt: 0,
    hwKey: '',
    hwExpanded: '',
    remoteNextAt: 0,
    lastPlaybackAt: 0, // 最近一次收到子 frame「播放中」信号的时间
    holdUntil: 0, // 作业处理期间冻结顶层的自动跳页
    lastMuteAllAt: 0, // 上次全量静音的时间
    lastTaskDoneReportAt: 0, // 子 frame 上次上报完成标记的时间（节流）
    remoteTaskDoneAt: 0, // 顶层上次处理完成上报的时间（节流）
  };

  // ---------- 状态输出：顶层直接渲染，子 frame 统一转发 ----------
  function emit(kind, payload) {
    if (isTop) {
      if (kind === 'log') NS.ui.log(payload.text, payload.level);
      else if (kind === 'phase') NS.ui.setPhase(payload.phase, payload.text);
      else if (kind === 'progress') NS.ui.progress(payload.ratio);
      else if (kind === 'meta') NS.ui.setMeta(payload.text);
      return;
    }
    try {
      globalThis.CASitePolicy.post(window.top, Object.assign({ __ca: 1, kind }, payload));
    } catch (e) {
      /* 跨域受限时静默 */
    }
  }

  const log = (text, level) => emit('log', { text, level });

  function setPhase(phase, text) {
    state.phase = phase;
    emit('phase', { phase, text });
  }

  function fmtTime(sec) {
    const total = Math.max(0, Math.floor(sec || 0));
    const s = total % 60;
    const m = Math.floor(total / 60) % 60;
    const h = Math.floor(total / 3600);
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  function formatMeta(info) {
    if (!info.hasVideo) return '未检测到视频';
    if (info.paused && !V.userPaused && V.foregroundBlocked()) return '平台要求前台观看，返回课程窗口后自动继续';
    const dur = info.duration && isFinite(info.duration) ? fmtTime(info.duration) : '--:--';
    const pct = Math.round((info.ratio || 0) * 100);
    return `${info.paused ? '已暂停' : '播放中'} ${fmtTime(info.current)} / ${dur}（${pct}%）`;
  }

  /** 页面里是否存在大尺寸 iframe —— 课程播放器绝大多数是这种形态 */
  function hasLargeIframe() {
    const frames = document.querySelectorAll('iframe');
    for (let i = 0; i < frames.length && i < 20; i += 1) {
      const rect = frames[i].getBoundingClientRect();
      if (rect.width > 300 && rect.height > 200) return true;
    }
    return false;
  }

  // ---------- 跨 frame 协调 ----------
  // 典型课程页：视频在 iframe 内，"下一节"按钮在父页面。
  // 子 frame 只上报"播完"，跳转动作交给顶层执行；顶层同时做一次防重复判断。
  function postToTop(kind, payload) {
    if (isTop) return;
    try {
      globalThis.CASitePolicy.post(window.top, Object.assign({ __ca: 1, kind }, payload));
    } catch (e) {
      /* 跨域受限时静默 */
    }
  }

  function frameSnapshot() {
    const frames = document.querySelectorAll('iframe');
    const list = [];
    for (let i = 0; i < frames.length && i < 20; i += 1) {
      list.push(frames[i].src || frames[i].getAttribute('src') || '');
    }
    return { href: location.href, frames: list };
  }

  function snapshotChanged(before) {
    if (!before) return false;
    if (location.href !== before.href) return true;
    const now = frameSnapshot().frames;
    if (now.length !== before.frames.length) return true;
    for (let i = 0; i < now.length; i += 1) {
      if (now[i] !== before.frames[i]) return true;
    }
    return false;
  }

  // ---------- 主循环 ----------
  const initialTaskLists = new WeakSet();
  const emptyChapter = { key: '', since: 0, attempted: false, startedAt: Date.now() };
  function confirmedEmpty(info) {
    return info.empty && info.ready && !info.blocked && info.mediaCount === 0 && !questionsPending();
  }
  async function maybeAdvanceEmptyChapter() {
    if (!isTop || !NS.playbackEnabled() || state.busy || state.hwBusy || state.quizTrying) return;
    // Scope automation to an actual course chapter, not empty widgets on ordinary websites.
    if (!/\/(?:mycourse\/studentstudy|knowledge\/cards)(?:[/?]|$)/i.test(location.pathname + location.search)) return;
    const info = NS.PlaybackOrder.emptyChapterInfo();
    if (!confirmedEmpty(info)) { emptyChapter.key = ''; emptyChapter.since = 0; return; }
    const now = Date.now();
    if (emptyChapter.key !== info.key) { emptyChapter.key = info.key; emptyChapter.since = now; emptyChapter.attempted = false; return; }
    if (emptyChapter.attempted || now - emptyChapter.since < 2500 || now - emptyChapter.startedAt < 3500) return;
    emptyChapter.attempted = true;
    state.busy = true;
    setPhase('NAVIGATING');
    log('确认当前章节暂无内容，自动进入下一节');
    try {
      const result = await NS.Navigator.goNext(null, { once: true, canClick: () => {
        const current = NS.PlaybackOrder.emptyChapterInfo(true);
        return NS.playbackEnabled() && current.key === info.key && confirmedEmpty(current);
      } });
      if (!result.ok && result.reason === 'content-changed') emptyChapter.attempted = false;
      else if (!result.ok) log(result.reason === 'no-candidate' ? '当前空章节没有可用的下一节，停止自动翻页' : '空章节下一节未切换，请手动检查', 'err');
      else log('已离开空章节', 'ok');
    } catch (err) { log('空章节切换失败：' + err.message, 'err'); } finally { state.busy = false; setPhase('IDLE'); }
  }
  const materialAdvance={key:'',since:0,attempted:false,startedAt:Date.now()};
  function materialPending(){const m=NS.PlaybackOrder.materialInfo();return m.count>0&&(m.pending||m.blocked||!m.ready);}
  function completedMaterial(info){return info.count>0&&!info.pending&&!info.blocked&&info.ready&&!info.mediaPending&&!questionsPending();}
  async function maybeAdvanceMaterial(){
    if(!isTop||!NS.playbackEnabled()||state.busy||state.hwBusy||state.quizTrying||state.submissionRoute)return;
    if(!/\/mycourse\/studentstudy\/?$/i.test(location.pathname))return;
    const info=NS.PlaybackOrder.materialInfo();
    if(!completedMaterial(info)){materialAdvance.key='';materialAdvance.since=0;return;}
    const now=Date.now();
    if(materialAdvance.key!==info.key){materialAdvance.key=info.key;materialAdvance.since=now;materialAdvance.attempted=false;return;}
    if(materialAdvance.attempted||now-materialAdvance.since<1500||now-materialAdvance.startedAt<2500)return;
    materialAdvance.attempted=true;state.busy=true;setPhase('NAVIGATING');log('本页阅读任务点已完成，进入后续未完成页面','ok');
    try{const r=await NS.Navigator.goNextUnfinished(null,{canClick:()=>{
      const current=NS.PlaybackOrder.materialInfo();return NS.playbackEnabled()&&current.key===info.key&&completedMaterial(current);
    }});
      if(r.reason==='content-changed')materialAdvance.attempted=false;
      else if(!r.ok)log(r.reason==='no-unfinished'?'后面没有未完成页面，停止自动翻页':'阅读任务完成，但下一节未切换：'+r.reason,'err');
    }finally{state.busy=false;setPhase('IDLE');}
  }
  const introAdvance={key:'',since:0,attempted:false};
  async function maybeAdvanceIntro(){
    if(!isTop||!NS.playbackEnabled()||state.busy||state.hwBusy||state.quizTrying||state.submissionRoute||questionsPending())return;
    if(!/\/mycourse\/studentstudy\/?$/i.test(location.pathname))return;
    const material=NS.PlaybackOrder.materialInfo(),info=NS.Navigator.inspectIntroChapter();
    if(!info.eligible||material.count||material.mediaPending||!material.ready||material.blocked||NS.PlaybackOrder.count()){introAdvance.key='';return;}
    if(introAdvance.key!==info.key){introAdvance.key=info.key;introAdvance.since=Date.now();introAdvance.attempted=false;return;}
    if(introAdvance.attempted||Date.now()-introAdvance.since<3000)return;
    introAdvance.attempted=true;state.busy=true;setPhase('NAVIGATING');log('学习目标等文字说明已显示，继续后续未完成页面');
    try{const r=await NS.Navigator.goNextUnfinished(null,{canClick:()=>NS.playbackEnabled()&&NS.Navigator.inspectIntroChapter().key===info.key&&!questionsPending()&&!NS.PlaybackOrder.hasPending()});
      if(!r.ok)log('说明页未切换：'+r.reason,'err');
    }finally{state.busy=false;setPhase('IDLE');}
  }
  function tick() {
    if (NS.SiteScope && !NS.SiteScope.active) { V.restoreMute(); return; }
    if (!NS.config.enabled) {
      if (state.phase !== 'OFF') setPhase('OFF');
      return;
    }
    if(state.phase==='OFF')setPhase('IDLE');
    if (!NS.playbackEnabled()) {
      if (NS.config.quizMode !== 'skip') maybeHandleHomework();
      return;
    }
    if (NS.QuizSolver.hasMoocQuestions()) { maybeHandleHomework(); return; }
    if (state.busy) return;
    maybeAdvanceSubmittedChapter();
    if (state.busy) return;
    maybeAdvanceIntro();
    if(state.busy)return;
    maybeAdvanceMaterial();
    if(state.busy)return;
    maybeAdvanceEmptyChapter();
    if (state.busy) return;
    if (NS.config.stayInPage) {
      const group = NS.TaskPoint.currentGroup();
      if (group.length && !initialTaskLists.has(group[0].el.parentElement)) {
        initialTaskLists.add(group[0].el.parentElement);
        const first = group.find((item) => !item.done);
        if (first && !first.active) {
          state.busy = true;
          log('从本页第一个未完成任务点开始播放');
          goNextTaskPoint(first).finally(() => { state.busy = false; });
          return;
        }
      }
    }

    const video = V.scan();
    if (!video) {
      // 无视频不代表没事做：作业 / 测验型任务点整页都是题目，必须单独处理
      maybeHandleHomework();

      // 视频在 iframe 内时顶层自己找不到 video，靠子页面消息维持状态
      if (!state.hasRemote && state.phase !== 'IDLE' && state.phase !== 'QUIZ' && state.phase !== 'NAVIGATING') {
        setPhase('IDLE');
        emit('meta', { text: '未检测到视频' });
        emit('progress', { ratio: 0 });
      } else if (isTop && !NS.ui.mounted() && hasLargeIframe()) {
        // 页面嵌了大尺寸 iframe：视频多半在里面，先把面板挂出来
        NS.ui.mount();
        NS.ui.setMeta('视频在子页面中，等待信号');
      }

      return;
    }

    // 仅在识别到视频后才挂载浮层，避免在普通页面右下角常驻
    if (isTop && !NS.ui.mounted()) NS.ui.mount();

    if (video !== state.lastVideo) {
      state.lastVideo = video;
      state.fingerprint = '';
    }

    const info = V.progressInfo();
    emit('meta', { text: formatMeta(info) });

    // 每 3 秒全量压一次音量：声音可能来自非主视频的 audio / 残留 video 元素
    if (Date.now() - state.lastMuteAllAt > 3000) {
      state.lastMuteAllAt = Date.now();
      V.muteAll();
    }

    // 刷新页面或中途进入时视频已停在结尾，补一次完成判定（事件可能已错过）
    if (video.ended) {
      V.checkFinish(true);
      return;
    }

    // 暂停态：题目已消失且视频恢复播放时自动接续
    if (state.phase === 'PAUSED') {
      if (!video.paused) setPhase('PLAYING');
      else if (!V.userPaused && !NS.QuizGuard.detect()) V.ensurePlaying(video);
      return;
    }

    if (state.phase !== 'PLAYING' && state.phase !== 'IDLE') return;

    // 视频被题目挡住且已暂停 —— 尝试跳过（只跳不答）
    if (video.paused && !video.ended) {
      maybeSkipQuiz();
      return;
    }

    if (state.phase !== 'PLAYING') setPhase('PLAYING');
  }

  // ---------- 作业 / 测验页（整页是题目，没有视频） ----------
  /** 判断当前页是不是「作业 / 测验」型任务点：URL、标题、题目数量三重信号 */
  function isHomeworkPage(groups) {
    if (NS.QuizSolver.hasMoocQuestions() || (!NS.playbackEnabled() && groups.length)) return true;
    if (/\/work\/|\/exam\/|doHomeWork|doWorkNew|workId=|workAnswerId=/i.test(location.href)) return true;
    if (/作业|考试|测验|练习/.test(document.title || '')) return true;
    return groups.length >= 2;
  }

  /** 请求翻到下一节：顶层自己点，子 frame 交给顶层点 */
  function goNextSection(options = {}) {
    if (!NS.playbackEnabled()) return;
    if (isTop) {
      setPhase('NAVIGATING');
      goNextWithRetry('', options).then((ok) => {
        if (ok) log('已跳到下一节', 'ok');
        else {
          log('未找到可用的下一节按钮', 'err');
          setPhase('PAUSED', '需手动');
        }
      });
      return;
    }
    postToTop('nav-next', { payload: { reason: 'homework', scroll: options.scroll, quizMode: options.quizMode } });
  }

  /** 作业页常延后渲染题目：先整页滚一遍触发加载，再回到原位 */
  async function expandLazyContent(canContinue) {
    const href = location.href;
    const pageRoot = document.scrollingElement || document.documentElement;
    const roots = [pageRoot].concat(U.deepQueryAll('main,section,div', 30000).filter((el) =>
      el !== pageRoot && U.isVisible(el) && el.scrollHeight > el.clientHeight + 200 &&
      /auto|scroll/.test(window.getComputedStyle(el).overflowY)));
    const saved = roots.map((el) => [el, el.scrollTop, el.scrollLeft]);
    const found = new Map();
    const collect = () => {
      U.clearQueryCache();
      NS.QuizSolver.capture().forEach((g) => {
        const qid = g.options.map((o) => o.el && o.el.getAttribute('qid')).find(Boolean);
        const key = qid || (g.number ? 'number:' + g.number : JSON.stringify([g.stem, g.options.map((o) => o.text)]));
        found.set(key, g);
      });
    };
    const started = Date.now();
    try {
      for (const root of roots) {
        let y = 0;
        for (let step = 0; step < 240 && Date.now() - started < 20000; step += 1) {
          if (!canContinue()) return [];
          root.scrollTop = y;
          await U.sleep(120);
          if (!canContinue()) return [];
          collect();
          const bottom = Math.max(0, root.scrollHeight - root.clientHeight);
          if (y >= bottom || y >= 120000) {
            await U.sleep(250);
            if (!canContinue()) return [];
            collect();
            if (root.scrollHeight - root.clientHeight <= bottom) break;
          }
          y = Math.min(y + Math.max(400, root.clientHeight * 0.8), root.scrollHeight - root.clientHeight);
        }
      }
    } finally {
      if (location.href === href) saved.forEach(([el, top, left]) => { el.scrollTop = top; el.scrollLeft = left; });
    }
    const groups = Array.from(found.values());
    if (groups.every((g) => g.number)) groups.sort((a, b) => a.number - b.number);
    return groups;
  }

  /** 作业处理期间冻结顶层自动跳页：正在做题时绝不能被「下一节」打断 */
  const holds = new Map();
  function setHold(source, active) {
    if (active) holds.set(source, Date.now() + 120000);
    else holds.delete(source);
    state.holdUntil = Math.max(0, ...holds.values());
  }
  function questionsPending() {
    for (const [source, until] of holds) {
      if (until <= Date.now() || source.closed) setHold(source, false);
    }
    return Date.now() < state.holdUntil || NS.ui.hasQuestions();
  }
  function postHoldToTop() {
    if (isTop) {
      setHold(window, true);
      return;
    }
    try {
      globalThis.CASitePolicy.post(window.top, { __ca: 1, kind: 'hold' });
    } catch (e) {
      /* 跨域受限时静默 */
    }
  }

  /** 处理整页作业：按模式作答 / 跳过，然后翻页 */
  async function maybeHandleHomework() {
    if (!NS.config.enabled || state.hwBusy || !NS.QuizSolver.moocReady()) return;
    if (Date.now() - state.hwCheckedAt < 2000) return;
    state.hwCheckedAt = Date.now();

    if (NS.SubmissionTracker?.isSubmitted() || NS.SubmissionTracker?.isPending()) return;
    // 快速预检：不像作业页就立刻退出。
    // 绝不能在普通网页上做全页扫描或滚动，那会让页面"自己动起来"。
    const looksLikeWork = NS.QuizSolver.hasMoocQuestions() ||
      (!NS.playbackEnabled() && !!document.querySelector('.TiMu,.questionLi,.question-item,[data-question-id],.question,.question-box,.questionItem')) ||
      /\/work\/|\/exam\/|doHomeWork|doWorkNew|workId=|workAnswerId=/i.test(location.href) ||
      /作业|考试|测验|练习/.test(document.title || '') ||
      !!document.querySelector('[qid]');
    if (!looksLikeWork) return;

    let groups = NS.QuizSolver.capture();
    if (!isHomeworkPage(groups)) return;

    const mode = NS.config.quizMode || 'skip';
    if (mode === 'skip') {
      if (!groups.length) return; // Wait for real questions rather than skipping a loading placeholder.
      const key = 'skip:' + location.href;
      if (state.hwKey === key) return;
      state.hwKey = key;
      log('按设置跳过本次作业，进入下一节', 'ok');
      goNextSection({ scroll: false, quizMode: 'skip' });
      return;
    }

    // Only a mode that handles questions needs to expand lazy-loaded content.
    const href = location.href;
    const canContinue = () => NS.config.enabled && (NS.config.quizMode || 'skip') === mode && location.href === href;
    // Only expand standalone homework. Mixed lesson pages can contain a separately scrolling reader.
    const expandQuiz = () => NS.playbackEnabled() || (groups.length > 0 &&
      /\/work\/|doHomeWork|doWorkNew/i.test(location.href) && !document.querySelector('video,iframe,embed,object'));
    if (state.hwExpanded !== href && expandQuiz() && !globalThis.CASitePolicy?.isMooc(location.href)) {
      state.hwBusy = true;
      try {
        const expanded = await expandLazyContent(() => expandQuiz() && canContinue());
        if (!expandQuiz() || !canContinue()) return;
        state.hwExpanded = href;
        if (expanded.length) groups = expanded;
      } finally { state.hwBusy = false; }
    }
    if (!canContinue()) return;

    // 同一页同一批题目只处理一次，避免每轮轮询都重跑
    if (!groups.length) return;
    const key = JSON.stringify([location.href, groups.map((g) => [g.stem, g.options.map((o) => o.text)])]);
    if (state.hwKey === key) return;
    state.hwKey = key;

    state.hwBusy = true;
    postHoldToTop();
    try {
      if (!NS.ui.mounted()) NS.ui.mount();
      log(`检测到作业页，共 ${groups.length} 题`);

      if (mode === 'ai') {
        setPhase('QUIZ', '作答中');
        const r = await runAiAnswer(groups);

        if (r.cancelled) return;
        if (!r.ok) {
          setPhase('PAUSED', '需手动');
          return;
        }

        setPhase('PAUSED', r.submitted ? '等待提交成功' : '待检查');
        return;
      }

      if (mode === 'manual') {
        showQuizPanel({
          stem: groups[0].stem,
          options: groups[0].options.map((o) => (o.letter ? o.letter + '. ' : '') + o.text),
        });
        setPhase('PAUSED', '等待作答');
        return;
      }

      // Skip mode exits before lazy expansion above.
    } finally {
      state.hwBusy = false;
      if (isTop) setHold(window,false); else postToTop('release-hold', {});
    }
  }

  /** 顶层收到子 frame 的翻页请求 */
  async function handleRemoteNext(options = {}) {
    if (!NS.playbackEnabled()) return;
    if (Date.now() - state.remoteNextAt < 4000) return; // 多道题可能连发，做一次节流
    state.remoteNextAt = Date.now();

    setPhase('NAVIGATING');
    const ok = await goNextWithRetry('', options);
    if (ok) log('已跳到下一节', 'ok');
    else {
      log('未找到可用的下一节按钮', 'err');
      setPhase('PAUSED', '需手动');
    }
  }

  // ---------- 题目处理 ----------
  function showQuizPanel(info) {
    if (isTop) {
      NS.ui.mount();
      NS.ui.showQuiz(info);
      return;
    }
    try {
      chrome.runtime.sendMessage({type:'CA_PANEL', kind:'quiz', data:info}, () => { void chrome.runtime.lastError; });
    } catch (e) {
      /* 忽略 */
    }
  }

  function broadcastToFrames(message) {
    const frames = document.querySelectorAll('iframe');
    for (let i = 0; i < frames.length && i < 20; i += 1) {
      try {
        globalThis.CASitePolicy.post(frames[i].contentWindow, message);
      } catch (e) {
        /* 跨域时跳过 */
      }
    }
  }

  function copyText(text, okMsg) {
    try {
      navigator.clipboard.writeText(text).then(
        () => log(okMsg || '已复制到剪贴板', 'ok'),
        () => log('复制失败，请手动选中文本', 'err')
      );
    } catch (e) {
      log('复制失败，请手动选中文本', 'err');
    }
  }

  // ---------- AI 作答 ----------
  /** 最近一次 AI 给出的答案，供「复制全部」使用 */
  let lastAnswerRows = [];

  /** 答案面板挂在顶层，子 frame 拿到的答案通过消息转发上去 */
  function showAnswersPanel(rows) {
    if (isTop) {
      NS.ui.mount();
      NS.ui.hideQuiz();
      NS.ui.showAnswers(rows);
      return;
    }
    try {
      chrome.runtime.sendMessage({type:'CA_PANEL', kind:'answers', data:rows}, () => { void chrome.runtime.lastError; });
    } catch (e) {
      /* 跨域受限时静默 */
    }
  }

  /**
   * AI 作答。
   * AI 直接填入答案，并保留浮层给用户检查；
   * 提交始终由用户在课程页面完成。
   */
  // 防重复调用：同一批题目 60 秒内直接复用上次结果，接口按次计费，不能反复刷
  let lastAiCallAt = 0;
  let lastAiFingerprint = '';
  let lastAiResult = null;

  let aiPending = null;
  function runAiAnswer(prepared) {
    if (aiPending) return aiPending;
    aiPending = runAiAnswerNow(prepared).finally(() => { aiPending = null; });
    return aiPending;
  }
  async function runAiAnswerNow(prepared) {
    const pre = prepared || NS.QuizSolver.capture();
    const fingerprint = JSON.stringify([location.href, NS.config.autoSubmitQuiz, pre.map((g) =>
      [g.stem, g.type, g.options.map((o) => [o.letter, o.text]), g.hasImage])]);

    if (lastAiResult && fingerprint === lastAiFingerprint && Date.now() - lastAiCallAt < 60000) {
      // 面板可能被用户收起了，重新亮出来
      if (lastAiResult.shown && lastAiResult.rows) showAnswersPanel(lastAiResult.rows);
      return lastAiResult;
    }

    postHoldToTop();
    const holdTimer = setInterval(postHoldToTop, 20000);
    let result;
    try { result = await doRunAiAnswer(pre); } finally {
      clearInterval(holdTimer);
      if (!state.hwBusy) {
        if (isTop) setHold(window,false); else postToTop('release-hold',{});
      }
    }
    if (result.ok) {
      lastAiCallAt = Date.now();
      lastAiFingerprint = fingerprint;
      lastAiResult = result;
    }
    return result;
  }

  function submissionMessage(reason) {
    return ({'mooc-limit':'平台提示操作受限，已停止填入和提交。请复制答案，稍后核对保存情况','mooc-hidden':'标签页已切换，未提交，请手动核对','preparing':'正在协调外层页面的提交确认','submission-cancelled':'提交流程已取消，未继续确认', 'submitted':'已点击提交，等待平台确认','switch-off':'自动提交开关关闭，未提交，请检查后在页面手动提交',
      'manual-mode':'当前为手动作答模式，未提交','disabled':'插件已暂停，未提交',
      'incomplete':'还有题目未填好，不提交','selection-changed':'选中结果未通过核验，不提交',
      'questions-changed':'题目已变化，已停止提交','no-button':'未找到可用提交按钮，等待按钮加载后重试',
      'button-unavailable':'未找到可用提交按钮，已停止重试，请手动检查',
      'pending':'已发起提交，等待平台确认','not-ready':'等待本页答题完成'})[reason] || '未提交，请检查页面';
  }
  function reportSubmissionState(result) {
    if (result.reason==='not-ready') return;
    log(submissionMessage(result.reason), result.reason==='submitted'?'ok':undefined);
    if (result.submitted) { if(lastAiResult) lastAiResult.submitted=true; setPhase('PAUSED','等待提交成功'); }
  }
  window.addEventListener('ca-quiz-submit-state',event=>reportSubmissionState(event.detail));

  async function doRunAiAnswer(prepared) {
    const result = await NS.QuizSolver.solveAuto(prepared);
    if (result.cancelled) return { ok: false, cancelled: true };
    if (!result.ok) {
      log('自动填入失败：' + (result.error || result.reason), 'err');
      return { ok: false };
    }
    const rows = result.groups.map((g,i) => {
      const item = result.answers.find((answer) => Number(answer.index) === i + 1) || {};
      const applied = result.applied.find((answer) => answer.index === i + 1);
      return { index: g.number || i + 1, answer: String(item.answer || '待核对'), image: !!g.hasImage,
        unfilled: !applied, reason: item.reason || (!applied ? '尚未填入，请人工核对' : '') };
    });
    lastAnswerRows = rows;
    showAnswersPanel(rows);
    const missing = rows.filter(row=>row.unfilled).map(row=>row.index);
    if (missing.length) log('未核实填入的题号为 '+missing.join('、'),'err');
    if (result.submitReason === 'mooc-limit') {
      log(submissionMessage(result.submitReason),'err');
      return {ok:false,shown:true,rows};
    }
    log('已填入 ' + result.applied.length + '/' + result.groups.length + ' 题；' + submissionMessage(result.submitReason), 'ok');
    if (!result.complete) log('仍有题目缺少可靠答案或勾选未验证，请人工核对', 'err');
    return { ok: true, submitted: result.submitted, shown: true, count: result.applied.length, rows };
  }

  /** 从题干编号估算页面实际题数：识别数 < 最大题号 = 有题漏抓 */
  function estimateQuestionCount(groups) {
    let max = 0;
    (groups || []).forEach((g) => {
      const m = String(g.stem || '').match(/^(\d{1,3})\s*[【〔(（.、．]/);
      if (m) max = Math.max(max, Number(m[1]));
    });
    return max;
  }

  /** 复制 AI 答案清单 */
  function copyAnswers() {
    if (!lastAnswerRows.length) {
      log('还没有答案可复制', 'err');
      return;
    }
    const text = lastAnswerRows
      .map((r) => `${r.index}. ${r.answer}${r.reason ? '（' + r.reason + '）' : ''}`)
      .join('\n');
    copyText(text, '答案已复制');
  }


  /**
   * 题目处理分发：skip 跳过 / manual 人工 / ai 自动作答
   * @returns {{ok:boolean, action?:string, manual?:boolean}}
   */
  async function handleQuizBlock(blocked) {
    const mode = NS.config.quizMode || 'skip';

    if (mode === 'skip') {
      const r = await NS.QuizGuard.trySkip(blocked);
      return r.ok ? { ok: true, action: 'skip' } : { ok: false };
    }

    const groups = NS.QuizSolver.capture();
    if (!groups.length) {
      // 抓不到结构化题目（填空、拖拽等）就退回跳过
      const r = await NS.QuizGuard.trySkip(blocked);
      return r.ok ? { ok: true, action: 'skip' } : { ok: false };
    }

    if (mode === 'ai') {
      setPhase('QUIZ', '作答中');
      const r = await runAiAnswer();
      if (r.cancelled) return { ok: false, manual: true };
      if (!r.ok) return { ok: false };
      // 只给答案模式：等你照着自己勾，不解除暂停
      if (r.shown) {
        setPhase('PAUSED', r.submitted ? '等待提交成功' : '待检查');
        return { ok: false, manual: true };
      }
      return { ok: true, action: 'ai' };
    }

    // manual：把题目抛到浮层，等用户输入
    showQuizPanel({
      stem: groups[0].stem,
      options: groups[0].options.map((o) => (o.letter ? o.letter + '. ' : '') + o.text),
    });
    setPhase('PAUSED', '等待作答');
    return { ok: false, manual: true };
  }

  /** 执行浮层题目面板的动作 */
  function handleQuizAction(action, value) {
    const groups = NS.QuizSolver.capture();

    if (action === 'quiz-retry') {
      if (!groups.length) return;
      lastAiResult = null;
      state.hwKey = '';
      state.hwExpanded = '';
      if (!V.video) { state.hwCheckedAt = 0; maybeHandleHomework(); }
      else runAiAnswer(groups);
      return;
    }

    if (action === 'quiz-copy') {
      if (!groups.length) {
        log('没有抓到题目', 'err');
        return;
      }
      copyText(NS.QuizSolver.describe(groups), '题目已复制，粘贴给 AI 即可');
      return;
    }

    if (action === 'quiz-skip') {
      NS.ui.hideQuiz();

      // 作业页没有「跳过」入口，直接翻页
      if (!V.video) {
        log('跳过本次作业，进入下一节', 'ok');
        goNextSection();
        return;
      }

      const blocked = NS.QuizGuard.detect();
      if (!blocked) return;
      NS.QuizGuard.trySkip(blocked).then((r) => {
        if (r.ok) {
          log('已跳过题目');
          V.userPaused = false;
          setPhase('PLAYING');
          V.ensurePlaying();
        } else {
          log('跳过失败，需要手动处理', 'err');
        }
      });
      return;
    }

    if (!groups.length) {
      log('没有抓到题目，无法填入', 'err');
      return;
    }

    if (action === 'quiz-fill') {
      const picked = NS.QuizSolver.fill(groups[0], value);
      if (!picked.length) {
        log('答案没匹配到任何选项，请检查格式', 'err');
        return;
      }
      log(`已填入：${picked.join('/')}`, 'ok');

      log('请在课程页面检查后手动提交', 'ok');
      return;
    }

    if (action === 'quiz-submit') {
      log('请在课程页面手动提交，插件仅填入答案', 'ok');
    }
  }

  /** 作答完成后解除暂停，接着播 */
  function resumeAfterQuiz() {
    if (!NS.playbackEnabled()) return;
    if (isTop) {
      NS.ui.hideQuiz();
    } else {
      // 面板渲染在顶层，子 frame 要通知它收起
      try {
        globalThis.CASitePolicy.post(window.top, { __ca: 1, kind: 'quiz-hide' });
      } catch (e) {
        /* 忽略 */
      }
    }
    V.userPaused = false;
    setPhase('PLAYING');
    V.ensurePlaying();
  }

  /** 顶层把面板操作转发给真正持有题目的子 frame */
  function dispatchQuizAction(action) {
    const value = NS.ui.quizValue();

    if (!isTop) {
      handleQuizAction(action, value);
      return;
    }

    // 顶层自己没题目时不要在本地执行，否则会打出误导性的「没抓到题目」日志
    const hasLocal = NS.QuizSolver.capture().length > 0;
    if (hasLocal) handleQuizAction(action, value);

    broadcastToFrames({ __ca: 1, kind: 'quiz-action', action, value });
  }

  // ---------- 题目拦截处理 ----------
  async function maybeSkipQuiz() {
    if (state.quizTrying) return;
    // 节流：避免视频暂停期间每轮都做一次全页扫描
    if (Date.now() - state.quizCheckedAt < 1500) return;
    state.quizCheckedAt = Date.now();

    const blocked = NS.QuizGuard.detect();
    if (!blocked) return;

    state.quizTrying = true;
    setPhase('QUIZ', '题目');
    try {
      const result = await handleQuizBlock(blocked);
      if (result.ok) {
        log(result.action === 'ai' ? '已自动作答' : '已跳过题目弹窗');
        // 弹窗造成的暂停会被误记为"用户暂停"，这里显式复位，否则跳过后不会续播
        V.userPaused = false;
        NS.ui.hideQuiz();
        setPhase('PLAYING');
        V.ensurePlaying();
      } else if (result.manual) {
        log('题目需要你处理，见右下角面板', 'err');
        // 不切到 PAUSED 的话，下一轮 tick 又会调一次 AI —— 接口会被反复刷
        setPhase('PAUSED', '等待处理');
      } else if (Date.now() - state.quizWarnedAt > 30000) {
        state.quizWarnedAt = Date.now();
        log('题目无法自动处理，需要你手动操作', 'err');
        setPhase('PAUSED', '需手动');
      }
    } finally {
      state.quizTrying = false;
    }
  }

  // ---------- 播放完成后的接续流程 ----------
  async function handleFinish(payload) {
    if (!NS.playbackEnabled()) return;

    if (state.busy) return;

    const fingerprint = `${location.href}|${payload.src}|${Math.round(payload.duration)}`;
    if (fingerprint === state.fingerprint) return;
    state.fingerprint = fingerprint;
    state.busy = true;

    try {
      setPhase('FINISHED');
      emit('progress', { ratio: 1 });
      log(payload.reason === 'task-done' ? '当前视频任务点已完成，立即切换' : '本段播放完成');

      // 1) 题目处理：跳过 / 人工 / AI
      const blocked = NS.QuizGuard.detect();
      if (blocked) {
        setPhase('QUIZ', '题目');
        const result = await handleQuizBlock(blocked);
        if (result.ok) {
          log(result.action === 'ai' ? '已自动作答' : '已跳过题目');
          await U.sleep(800);
        } else if (result.manual) {
          log('题目需要你处理，见右下角面板', 'err');
          setPhase('PAUSED', '等待作答');
          return;
        } else {
          log('题目无法自动处理，已暂停', 'err');
          setPhase('PAUSED', '需手动');
          return;
        }
      }

      if (NS.config.stayInPage) {
        await U.sleep(payload.reason === 'task-done' ? 100 : 1200);
        NS.PlaybackOrder.update();
        if (NS.PlaybackOrder.hasPending()) {
          V.scan(true);
          log('本页还有视频，按页面顺序继续播放', 'ok');
          return;
        }
      }
      NS.TaskPoint.markCurrentComplete();
      if (!isTop) {
        postToTop('finish', { payload: { src: payload.src, duration: payload.duration, reason: payload.reason } });
        return;
      }

      if (questionsPending()) { setPhase('PAUSED', '待检查题目'); return; }
      if(materialPending()){setPhase('PAUSED','等待读完本页资料');return;}

      // 2) 部分平台播完会自动跳转，先观望 2.5 秒
      const before = NS.Navigator.snapshot();
      const beforeFrames = frameSnapshot();
      await U.sleep(payload.reason === 'task-done' ? 250 : 2500);

      let moved = NS.Navigator.changed(before) || snapshotChanged(beforeFrames);
      if (moved) log('页面已自动切换');

      // 3) 本页还有未完成任务点 —— 先在本页刷完，不急着翻页
      if (!moved && NS.config.stayInPage && NS.TaskPoint.hasPending()) {
        moved = await goNextTaskPoint();
        if (moved) log('已切换到本页下一个任务点', 'ok');
      }

      // 4) 仍未移动 —— 翻到下一节
      if (!moved) {
        setPhase('NAVIGATING');
        const ok = await goNextWithRetry();
        if (!ok) {
          log('未找到可用的下一节按钮，已暂停', 'err');
          setPhase('PAUSED', '需手动');
          return;
        }
      }

      // 3) 等待新视频加载就绪
      const ready = await U.waitFor(
        () => {
          if (isTop && confirmedEmpty(NS.PlaybackOrder.emptyChapterInfo())) return { emptyChapter: true };
          const v = V.scan(true);
          if (!v) return null;
          if (v.readyState < 1) return null;
          const src = v.currentSrc || v.src || '';
          if (src && src === payload.src) return null;
          return v;
        },
        Number(NS.config.navigateTimeout) || 20000,
        600
      );

      if (ready && ready.emptyChapter) { log('下一节暂无内容，将自动继续'); return; }
      if (!ready) {
        log('等待新视频超时，继续监听页面', 'err');
      } else {
        V.reset();
        state.lastVideo = ready;
        state.fingerprint = '';
        log('下一段已就绪，继续播放');
      }
    } finally {
      state.busy = false;
      if (state.phase !== 'PAUSED') setPhase('PLAYING');
    }
  }

  // ---------- 顶层：父页面上的任务点完成标记 ----------

  /** 持有任务列表的 frame 响应顶层广播：点击本页下一个未完成任务点 */
  function tryHandoffNextTask() {
    if (isTop || !NS.playbackEnabled() || !NS.config.stayInPage) return;
    try {
      NS.TaskPoint.markCurrentComplete();
      const item = NS.TaskPoint.findNextItem();
      if (!item) return;
      log(`切换到本页下一个任务点：${item.text.slice(0, 14)}`, 'ok');
      U.clickEl(item.el);
      // 点击后视频 iframe 会换内容，顶层靠 snapshotChanged 感知并跳过「下一节」
    } catch (e) {
      /* 忽略 */
    }
  }

  // ---------- 顶层：接子 frame 的播完通知 ----------
  async function onRemoteFinish(payload) {
    if (!isTop || !NS.playbackEnabled() || questionsPending() || materialPending()) return;
    if (payload.reason === 'task-done') {
      await U.waitFor(() => !NS.PlaybackOrder.hasPending(), 1800, 100);
    } else await U.sleep(1600);
    if (NS.config.stayInPage && NS.PlaybackOrder.hasPending()) return;

    NS.ui.mount();
    setPhase('FINISHED');
    emit('progress', { ratio: 1 });
    log(payload.reason === 'task-done' ? '子页面当前视频任务点已完成' : '子页面视频播放完成');

    // 一页多视频：先给「持有任务列表的子 frame」一个切换机会（广播会逐层转发），
    // 切换成功的表现是 iframe 内容变化，snapshotChanged 能感知；2.5 秒没人响应才点「下一节」。
    broadcastToFrames({ __ca: 1, kind: 'finish-handoff' });

    const before = frameSnapshot();

    if (state.navTimer) clearTimeout(state.navTimer);
    state.navTimer = setTimeout(async () => {
      state.navTimer = null;
      if (snapshotChanged(before)) {
        log('本页已切换到下一个任务点', 'ok');
        setPhase('PLAYING');
        return;
      }
      await topLevelGoNext();
    }, payload.reason === 'task-done' ? 300 : 2500);
  }

  async function topLevelGoNext() {
    if (!NS.playbackEnabled() || state.busy || questionsPending() || materialPending()) return;
    if (NS.config.stayInPage && NS.PlaybackOrder.hasPending()) return;
    state.busy = true;
    setPhase('NAVIGATING');
    try {
      NS.TaskPoint.markCurrentComplete();
      // 顶层自己有任务列表时（少见但可能），优先本页切换
      if (NS.config.stayInPage && NS.TaskPoint.hasPending()) {
        const moved = await goNextTaskPoint();
        if (moved) {
          log('已在父页面切换到下一个任务点', 'ok');
          setPhase('PLAYING');
          return;
        }
      }

      const ok = await goNextWithRetry('父页面');
      if (ok) {
        await autoConfirmDialog();
      } else {
        log('父页面未找到可用的下一节按钮', 'err');
        setPhase('PAUSED', '需手动');
      }
    } finally {
      state.busy = false;
      if (state.phase !== 'PAUSED') setPhase('PLAYING');
    }
  }

  /** 跳转后若弹出「是否继续学习」之类的确认框，自动点确认 */
  async function autoConfirmDialog() {
    const target = await U.waitFor(
      () => {
        const dialogs = U.deepQueryAll(
          '[class*="dialog"],[class*="Dialog"],[class*="modal"],[class*="Modal"],[class*="popup"],[role="dialog"]',
          4000
        );
        for (let i = 0; i < dialogs.length; i += 1) {
          const dialog = dialogs[i];
          if (!U.isVisible(dialog)) continue;
          if (!/继续|确定|是否|确认/.test(U.rawText(dialog))) continue;

          const buttons = dialog.querySelectorAll('button,a,[role="button"],span,div');
          for (let j = 0; j < buttons.length; j += 1) {
            const btn = buttons[j];
            if (btn.childElementCount > 0) continue; // 只取叶子节点，避免父容器文本累积
            const text = U.rawText(btn);
            if (!text || text.length > 6) continue;
            if (!/^(确定|确认|继续|继续学习|知道了|好的)$/.test(text)) continue;
            if (!U.isVisible(btn)) continue;
            return btn;
          }
        }
        return null;
      },
      2500,
      300
    );

    if (target && NS.playbackEnabled()) {
      U.clickEl(target);
      log('已确认跳转提示');
      await U.sleep(600);
    }
  }

  /** 切到本页下一个未完成任务点（同页多视频场景） */
  async function goNextTaskPoint(preferred) {
    if (!NS.playbackEnabled()) return;
    const item = preferred || NS.TaskPoint.findNextItem();
    if (!item) return false;

    const beforeFrames = frameSnapshot();
    const beforeNav = NS.Navigator.snapshot();

    log(`本页还有未完成任务点：${item.text.slice(0, 14)}`);
    U.clickEl(item.el);

    const changed = await U.waitFor(
      () => (snapshotChanged(beforeFrames) || NS.Navigator.changed(beforeNav) || NS.TaskPoint.listItems().some((candidate) => candidate.el === item.el && candidate.active) ? true : null),
      8000,
      500
    );
    if (!changed || !NS.playbackEnabled()) return false;

    await U.sleep(900);

    if (!NS.playbackEnabled()) return false;
    // 强制重新绑定新视频：保证完成判定、静音设置对新媒体生效
    V.detach();
    V.video = null;
    V.scan(true);
    V.reset();
    return true;
  }

  async function goNextWithRetry(tag, options = {}) {
    if(!NS.playbackEnabled())return false;
    const max = Number(NS.config.maxRetries) || 3;
    const prefix = tag ? tag : '';
    for (let attempt = 1; attempt <= max; attempt += 1) {
      const pending = state.submissionRoute;
      const unfinished = pending && !NS.Navigator.changed(pending);
      const canClick = () => NS.playbackEnabled() && (!options.quizMode || NS.config.quizMode === options.quizMode);
      const result = unfinished ? await NS.Navigator.goNextUnfinished(V.video, {...options,canClick:()=>canClick() && !questionsPending() && !NS.Navigator.changed(pending)}) : await NS.Navigator.goNext(V.video,{...options,canClick});
      if (unfinished) { state.submissionRoute=null; if(!result.ok) {log(result.reason==='no-unfinished'?'后面没有未完成页面，已停止': '提交成功，但切换未完成页面失败：'+result.reason,'err');return false;} }
      if (result.ok) {
        log(`已点击「${result.label || '下一节'}」`, 'ok');
        return true;
      }
      log(`${prefix}第 ${attempt} 次跳转失败：${result.reason}`, 'err');
      if (attempt < max) await U.sleep(1200 * attempt);
    }
    return false;
  }

  // ---------- 用户手动操作 ----------
  async function forceNext() {
    if (!NS.playbackEnabled()) return;
    if (state.busy) return;
    state.busy = true;
    NS.QuizSolver.cancelPending();
    broadcastToFrames({ __ca: 1, kind: 'cancel-quiz' });
    setPhase('NAVIGATING');
    try {
      const result = await NS.Navigator.goNext(V.video, {canClick:NS.playbackEnabled});
      if (result.ok) log(`已跳转：${result.label || '下一节'}`, 'ok');
      else log(`手动跳转失败：${result.reason}`, 'err');
    } finally {
      state.busy = false;
      if (state.phase !== 'PAUSED') setPhase('PLAYING');
    }
  }

  function toggleEnabled() {
    // 暂停态点击视为「继续」
    if (NS.playbackEnabled() && state.phase === 'PAUSED') {
      state.phase = 'PLAYING';
      V.userPaused = false;
      V.ensurePlaying(V.video);
      NS.patchConfig({ enabled: true });
      setPhase('PLAYING');
      return;
    }
    NS.patchConfig({ enabled: !NS.config.enabled });
  }

  // Keep a successful submission pending while other live questions/media settle.
  async function maybeAdvanceSubmittedChapter() {
    const before=state.submissionRoute;
    if(!isTop||!before||!NS.playbackEnabled()||Date.now()<state.submissionNotBefore)return;
    if(NS.Navigator.changed(before)){state.submissionRoute=null;state.submissionWaiting='page-changed';return;}
    if(state.busy||state.hwBusy||state.quizTrying){state.submissionWaiting='busy';return;}
    if(questionsPending()){state.submissionWaiting='other-questions';return;}
    if(NS.PlaybackOrder.hasPending()){state.submissionWaiting='media';return;}
    if(materialPending()){state.submissionWaiting='reading';return;}
    state.busy=true;state.submissionWaiting='navigating';
    try{setPhase('NAVIGATING');const ok=await goNextWithRetry();state.submissionWaiting=ok?'done':'needs-manual';setPhase(ok?'IDLE':'PAUSED',ok?'已进入未完成页面':'需手动检查');}
    finally{state.busy=false;}
  }
  // A click is not success. A graded review page also survives replacement of the work iframe.
  window.addEventListener('ca-quiz-submitted',async event=>{
    setHold(window, false);
    if (!NS.playbackEnabled()) { log('已提交，留在当前页','ok'); return; }
    log(event.detail.reviewed?'平台已进入已批阅页面，继续未完成任务':'平台已确认题目提交成功','ok');
    if(event.detail.kind==='video'&&V.video){resumeAfterQuiz();return;}
    if(!isTop||!NS.playbackEnabled())return;
    if(!state.submissionRoute||NS.Navigator.changed(state.submissionRoute)){
      state.submissionRoute=NS.Navigator.snapshot();state.submissionNotBefore=Date.now()+500;
    }
    await U.sleep(550);await maybeAdvanceSubmittedChapter();
  });

  function syncCourseTabMute() {
    if (!isTop || NS.SiteScope && !NS.SiteScope.active) return;
    try { chrome.runtime.sendMessage({ type: 'CA_SYNC_COURSE_TAB' }, () => { void chrome.runtime.lastError; }); } catch (_) {}
  }

  // ---------- 启动 ----------
  async function boot() {
    await NS.loadConfig();
    syncCourseTabMute();
    NS.PlaybackOrder.start();
    let hadLocalQuestions = false;
    const reportQuestions = () => {
      NS.SubmittedReview?.report();
      const active = !NS.SubmissionTracker?.isSubmitted() && NS.QuizSolver.capture().length > 0;
      if (!active && hadLocalQuestions) {
        NS.QuizSolver.cancelPending(); state.hwKey = ''; state.hwExpanded = '';
        lastAiResult = null; lastAnswerRows = [];
        setHold(window, false);
        if (state.phase === 'QUIZ' || state.phase === 'PAUSED') setPhase(V.video ? 'PLAYING' : 'IDLE');
      }
      hadLocalQuestions = active;
      if (isTop) NS.ui.setQuestionPresence(active);
      else postToTop('quiz-presence', { active });
    };
    reportQuestions();
    setInterval(reportQuestions, 1000);
    window.addEventListener('pagehide', () => { NS.QuizSolver.cancelPending(); postToTop('quiz-presence', { active: false }); });

    V.onFinish = handleFinish;
    V.onVideoChange = (v) => {
      state.lastVideo = v;
      state.fingerprint = '';
    };

    NS.onUserAction = (action) => {
      if (!NS.playbackEnabled() && ['next','ans-skip','quiz-skip'].includes(action)) return;
      if (action === 'next') forceNext();
      else if (action === 'ans-copy') copyAnswers();
      else if (action === 'ans-hide') NS.ui.hideAnswers();
      else if (action === 'ans-retry') dispatchQuizAction('quiz-retry');
      else if (action === 'ans-skip') {
        NS.ui.hideAnswers();
        if (!V.video) {
          goNextSection();
        } else {
          V.userPaused = false;
          setPhase('PLAYING');
          V.ensurePlaying();
        }
      } else if (action.indexOf('quiz-') === 0) dispatchQuizAction(action);
      else toggleEnabled();
    };

    let previousQuizMode = NS.config.quizMode;
    let allowedToSubmit=NS.config.enabled && NS.config.quizMode==='ai' && NS.config.autoSubmitQuiz===true;
    NS.onConfigChange(() => {
      if (!NS.config.enabled || previousQuizMode !== NS.config.quizMode) { holds.clear(); state.holdUntil = 0; }
      if (!NS.playbackEnabled()) {
        V.detach(); V.video = null; V.lastScanAt = 0; V.restoreMute();
        clearTimeout(state.navTimer); state.navTimer = null;
        state.submissionRoute = null;
      }
      if (!NS.config.enabled || previousQuizMode !== NS.config.quizMode) {
        state.hwKey = ''; lastAiResult = null;
        NS.QuizSolver.cancelPending();
        previousQuizMode = NS.config.quizMode;
      }
      syncCourseTabMute();
      if (!NS.config.enabled || !NS.config.mute) V.restoreMute();
      if (!NS.config.enabled){setPhase('OFF');if(state.navTimer){clearTimeout(state.navTimer);state.navTimer=null;}}
      else if(state.phase==='OFF'){setPhase('IDLE');NS.PlaybackOrder.update();tick();}
      const allowed=NS.config.enabled && NS.config.quizMode==='ai' && NS.config.autoSubmitQuiz===true;
      if (allowed && !allowedToSubmit) reportSubmissionState(NS.QuizSolver.trySubmitReady());
      allowedToSubmit=allowed;
    });

    // 接收子 frame 的播完通知（仅顶层实际处理）
    window.addEventListener('message', (event) => {
      const data = event.data;
      if (NS.SiteScope && !NS.SiteScope.active) return;
      if (!data || data.__ca !== 1) return;
      // 只信任同一课程平台下的框架，防止嵌入的第三方 iframe 伪造翻页/作答指令
      if (!event.source || event.source === window || !globalThis.CASitePolicy || !globalThis.CASitePolicy.samePlatform(event.origin, location.href)) return;

      if (isTop) {
        state.hasRemote = true;
        if (data.kind === 'finish') onRemoteFinish(data.payload || {});
        else if (data.kind === 'nav-next') handleRemoteNext({ scroll: data.payload?.scroll !== false, quizMode: data.payload?.quizMode === 'skip' ? 'skip' : undefined });
        // 子 frame 报告「播放中」：这是自动跳页的必要条件，作业页没有视频，永远不该跳
        else if (data.kind === 'meta' && /播放中/.test(String(data.text || ''))) {
          state.lastPlaybackAt = Date.now();
        }
        // 子 frame 看到「任务点已完成」标记：提前跳转的主通道
        // Unscoped completion messages cannot identify the current video and are ignored.
        // 子 frame 正在处理作业：冻结顶层的自动跳页一段时间
        else if (data.kind === 'hold') {
          setHold(event.source, true);
        } else if (data.kind === 'release-hold' || (data.kind === 'quiz-presence' && !data.active)) setHold(event.source, false);
        return;
      }

      // 子 frame：接收顶层转发过来的题目面板操作（只接受父框架下发的指令）
      if (event.source !== window.parent) return;
      if (data.kind === 'cancel-quiz') { NS.QuizSolver.cancelPending(); broadcastToFrames(data); }
      else if (data.kind === 'quiz-action') {
        if (NS.QuizSolver.capture().length) handleQuizAction(data.action, data.value);
        else broadcastToFrames(data);
      }
      // 同页多视频：顶层播完广播，持有任务列表的 frame 负责切下一个，并继续传给更深的子 frame
      else if (data.kind === 'finish-handoff') {
        tryHandoffNextTask();
        broadcastToFrames(data);
      }
    });

    const interval = Math.max(600, Number(NS.config.pollInterval) || 1500);
    setInterval(tick, interval);

    // 进度条单独高频刷新，避免主循环跑太勤
    setInterval(() => {
      if (!NS.config.enabled) return;
      const info = V.progressInfo();
      emit('progress', { ratio: info.ratio });
    }, 600);
  }

  NS.controller = { version:chrome.runtime.getManifest?.()?.version || '', state, forceNext, toggleEnabled, tick };
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (message?.type === 'CA_PANEL_DISPLAY') {
      if (!isTop || sender?.id !== chrome.runtime.id || sender.tab || !NS.config.enabled ||
          message.page !== location.href || (NS.SiteScope && !NS.SiteScope.active)) return;
      if (message.kind === 'answers' && Array.isArray(message.data)) {
        lastAnswerRows = message.data;
        showAnswersPanel(lastAnswerRows);
      } else if (message.kind === 'quiz') showQuizPanel(message.data);
      return;
    }
    if (!message || message.type !== 'CA_AI_PROGRESS' || !NS.QuizSolver.isRequestCurrent(message.requestId)) return;
    log('模型处理进度：' + message.done + '/' + message.total + ' 题');
  });
  if (NS.SiteScope) NS.SiteScope.whenActive(boot); else boot();
})();
