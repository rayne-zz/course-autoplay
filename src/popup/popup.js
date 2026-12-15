/**
 * popup.js — 扩展弹窗逻辑
 * 职责：配置读写 + 一键导出当前页面诊断信息（用于精确适配站点）。
 */
'use strict';

function redactDiagnostic(key,value) {
  if (typeof value !== 'string') return value;
  if (/^(url|pageUrl|src|currentSrc|poster)$/i.test(key) && !/^https?:\/\//i.test(value)) return value ? '[地址已隐藏]' : '';
  if (/^(heading|title|text|stem|answer|key)$/i.test(key)) return value ? '[已隐藏]' : '';
  if (/^(apiKey|token|password|cookie|authorization)$/i.test(key)) return '[已隐藏]';
  return value.replace(/(?:https?:\/\/|blob:|data:)[^\s|"<>]+/gi, raw => {
    try {
      const u = new URL(raw);
      if (!/^https?:$/.test(u.protocol)) return '[媒体地址已隐藏]';
      if (/^(src|currentSrc|poster)$/i.test(key)) return u.origin + '/…';
      return u.origin + u.pathname.replace(/(?:[\w-]*\d{5,}[\w-]*|[\w-]{28,})/g,'…');
    } catch { return '[地址已隐藏]'; }
  }).replace(/\b(enc|cpi|personid|utenc|token|uid|userid|clazzid|courseid|chapterid|signature|sessionid|access_token)=([^&\s|]+)/gi,'$1=[已隐藏]');
}
const BUILD_VERSION=chrome.runtime.getManifest?.()?.version || '';
const DEFAULTS = {
  autoPlay: true,
  enabled: true,
  mute: true,
  rate: 1,
  quizMode: 'ai',
  aiShowOnly: false,
  quizWorkflowVersion: 2,
  autoReadMaterials: true,
  autoSubmitPolicyVersion: 1,
  autoSubmitQuiz: false,
};

const $ = (id) => document.getElementById(id);

function readSettings() {
  return new Promise((resolve) => {
    chrome.storage.local.get({ settings: {} }, (res) => {
      const next = Object.assign({}, DEFAULTS, res.settings || {});
      if (!res.settings || res.settings.quizWorkflowVersion !== 2) next.quizMode = 'ai';
      next.aiShowOnly = false; next.autoSubmitQuiz = !!(res.settings && res.settings.autoSubmitPolicyVersion === 1 && res.settings.autoSubmitQuiz === true); next.autoSubmitPolicyVersion = 1; next.quizWorkflowVersion = 2;
      if (!res.settings || res.settings.quizWorkflowVersion !== 2 || res.settings.aiShowOnly !== false || res.settings.autoSubmitPolicyVersion !== 1) chrome.storage.local.set({ settings: next });
      resolve(next);
    });
  });
}

function readAiConfig() {
  return new Promise((resolve) => {
    chrome.storage.local.get({ ai: {} }, (res) => {
      resolve(res.ai || {});
    });
  });
}

/** 常见接口预设：一键填好地址与模型名，用户只需补 Key */
const PRESETS = {
  // DeepSeek V4.1：模型 ID 是 deepseek-flash，base 不带 /v1
  // 注意旧名 deepseek-chat 已于 2026-07 下线，填了会直接报模型不存在
  deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  // 本地 Ollama：完全离线、不花钱，Key 留占位即可
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', apiKey: 'ollama' },
};

async function saveAiConfig() {
  const ai = {
    baseUrl: $('aiBase').value.trim(),
    apiKey: $('aiKey').value.trim(),
    model: $('aiModel').value.trim(),
    inputMode: $('aiInputMode').value,
  };
  try {
    const u = new URL(ai.baseUrl);
    const local = ['localhost','127.0.0.1','[::1]'].includes(u.hostname);
    if (u.username || u.password || u.search || u.hash ||
        !(u.protocol === 'https:' || (local && u.protocol === 'http:'))) throw new Error('请填写 HTTPS 接口根地址，本机可用 HTTP');
    if (chrome.permissions && !['api.deepseek.com','api.openai.com'].includes(u.hostname)) {
      const allowed = await chrome.permissions.request({origins:[u.protocol+'//'+u.hostname+'/*']});
      if (!allowed) throw new Error('未授权访问接口，设置未保存');
    }
  } catch (error) {
    $('aiHint').classList.add('bad');
    $('aiHint').textContent = error.message;
    return false;
  }
  return new Promise((resolve) => {
    chrome.storage.local.set({ ai }, () => {
      $('aiBase').dataset.saved = ai.baseUrl;
      $('aiHint').classList.remove('bad');
      $('aiHint').textContent = '已保存';
      setTimeout(() => {
        if ($('aiHint').textContent === '已保存') $('aiHint').textContent = '';
      }, 1600);
      resolve();
    });
  });
}

function applyPreset(name) {
  const p = PRESETS[name];
  if (p && $('aiBase').value.trim() !== p.baseUrl) $('aiKey').value = '';
  if (!p) return;
  $('aiBase').value = p.baseUrl;
  $('aiModel').value = p.model;
  $('aiInputMode').value = 'auto';
  if (p.apiKey && !$('aiKey').value.trim()) $('aiKey').value = p.apiKey;
  $('aiHint').textContent = name === 'ollama' ? '本地模型需先在本机运行 Ollama' : '已填入，补上 Key 后点测试';
}

/** 用一道小题走完整链路（存配置 → 后台请求 → 解析），验证 Key/模型/网络是否真的可用 */
async function testAi() {
  if (await saveAiConfig() === false) return;
  $('aiHint').classList.remove('bad');
  $('aiHint').textContent = '测试中…';

  const res = await new Promise((resolve) => {
    chrome.runtime.sendMessage(
      {
        type: 'CA_ASK',
        payload: {
          questions: [
            { index: 1, type: 'single', stem: '连通性测试：1+1 等于几？', options: ['A. 1', 'B. 2', 'C. 3', 'D. 4'] },
          ],
        },
      },
      (reply) => {
        if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
        else resolve(reply || { ok: false, error: '后台无响应' });
      }
    );
  });

  if (!res.ok) {
    $('aiHint').classList.add('bad');
    const msg = '失败：' + String(res.error || '');
    $('aiHint').textContent = msg.slice(0, 70);
    $('aiHint').title = msg;
    return;
  }

  const data = res.data || {};
  const answers = data.answers || [];

  // 后台纠正过模型名时回填输入框，避免下次又填错
  if (data.model && data.model !== $('aiModel').value.trim()) {
    $('aiModel').value = data.model;
    chrome.storage.local.get({ ai: {} }, (r) => {
      chrome.storage.local.set({ ai: Object.assign({}, r.ai || {}, { model: data.model }) });
    });
  }

  $('aiHint').classList.remove('bad');
  const head = answers.length
    ? '连通 ✓ 答 ' + answers.map((a) => a.answer).join(',')
    : '连通 ✓ 但未解析出答案';
  const note = data.note ? data.note + '；' : '';
  $('aiHint').textContent = note + head;
  $('aiHint').title = note + head;
}

function writeSettings(patch) {
  chrome.storage.local.get({ settings: {} }, (res) => {
    const previous = res.settings || {};
    const next = Object.assign({}, DEFAULTS, previous, { autoSubmitQuiz: previous.autoSubmitPolicyVersion === 1 && previous.autoSubmitQuiz === true }, patch,
      { aiShowOnly: false, autoSubmitPolicyVersion: 1, quizWorkflowVersion: 2 });
    chrome.storage.local.set({ settings: next });
  });
}

async function sync() {
  const s = await readSettings();
  $('autoPlay').checked = s.autoPlay !== false;
  syncPlaybackControls();
  $('enabled').checked = !!s.enabled;
  $('mute').checked = !!s.mute;
  $('quizMode').value = s.quizMode || 'skip';
  $('rate').value = String(s.rate || 1);
  $('autoSubmitQuiz').checked = s.autoSubmitQuiz === true;
  $('autoReadMaterials').checked = s.autoReadMaterials !== false;
  $('autoSubmitQuiz').disabled = $('quizMode').value !== 'ai';

  const ai = await readAiConfig();
  $('aiBase').value = ai.baseUrl || '';
  $('aiBase').dataset.saved = $('aiBase').value;
  $('aiKey').value = ai.apiKey || '';
  $('aiModel').value = ai.model || '';
  $('aiInputMode').value = ai.inputMode || 'auto';
}

function syncPlaybackControls() {
  for (const id of ['mute','rate','autoReadMaterials']) $(id).disabled = !$('autoPlay').checked;
}
function bind() {
  $('aiBase').addEventListener('input', () => {
    if ($('aiBase').value.trim() !== $('aiBase').dataset.saved) $('aiKey').value = '';
  });
  $('autoPlay').addEventListener('change', e => { syncPlaybackControls(); writeSettings({autoPlay:e.target.checked}); });
  $('enabled').addEventListener('change', (e) => writeSettings({ enabled: e.target.checked }));
  $('mute').addEventListener('change', (e) => writeSettings({ mute: e.target.checked }));
  $('quizMode').addEventListener('change', (e) => { writeSettings({ quizMode: e.target.value }); $('autoSubmitQuiz').disabled = e.target.value !== 'ai'; });
  $('autoSubmitQuiz').addEventListener('change', e => writeSettings({autoSubmitQuiz:e.target.checked}));
  $('autoReadMaterials').addEventListener('change', e => writeSettings({autoReadMaterials:e.target.checked}));
  $('rate').addEventListener('change', (e) => writeSettings({ rate: Number(e.target.value) || 1 }));
  $('saveAi').addEventListener('click', saveAiConfig);
  $('testAi').addEventListener('click', testAi);
  document.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
  });
  $('reloadCourse').addEventListener('click', reloadCourse);
  $('diag').addEventListener('click', runDiagnose);
  $('copy').addEventListener('click', copyResult);
}

/**
 * 注入到页面执行的诊断函数。
 * 注意：该函数会被序列化后注入，不能引用外部变量，必须完全自包含。
 */
async function reloadCourse(){
  const button=$('reloadCourse');button.disabled=true;
  try{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    if(!tab?.id||!globalThis.CASitePolicy?.isCourseRoot(tab.url))throw Error('请先打开学习通或中国大学 MOOC 课程页；当前网页不运行插件');
    $('statusBar').textContent='正在重新加载扩展，随后刷新当前页…';
    await new Promise((resolve,reject)=>chrome.storage.local.set({caReloadCourse:{tabId:tab.id,url:tab.url,at:Date.now()}},()=>chrome.runtime.lastError?reject(Error(chrome.runtime.lastError.message)):resolve()));
    chrome.runtime.reload();
  }catch(error){button.disabled=false;$('statusBar').textContent='重新加载失败：'+error.message;}
}

function collectPageDiag() {
  const result = {
    url: location.href,
    title: document.title,
    frame: window.top === window.self ? 'top' : 'iframe',
    videos: [],
    scope: globalThis.CAuto?.SiteScope?.inspect() || null,
    playback: globalThis.CAuto?.VideoWatcher ? {
      userPaused: globalThis.CAuto.VideoWatcher.userPaused,
      hasPlayed: globalThis.CAuto.VideoWatcher.hasPlayed,
      completed: globalThis.CAuto.VideoWatcher.finishedFired,
      lastPause: globalThis.CAuto.VideoWatcher.lastPause,
      foregroundPolicy: globalThis.CAuto.VideoWatcher.foregroundPolicy,
      allowed: !!globalThis.CAuto.VideoWatcher.video && !!globalThis.CAuto.PlaybackOrder?.canPlay(globalThis.CAuto.VideoWatcher.video),
      hidden: document.hidden, focused: document.hasFocus(), pictureInPicture: !!document.pictureInPictureElement,
    } : null,
    nextCandidates: [],
    activeHint: null,
    iframes: [],
    quizHints: {},
    automation: globalThis.CAuto ? { enabled:globalThis.CAuto.config?.enabled, autoPlay:globalThis.CAuto.config?.autoPlay, quizMode:globalThis.CAuto.config?.quizMode, autoSubmitQuiz:globalThis.CAuto.config?.autoSubmitQuiz, submission:globalThis.CAuto.QuizSolver?.lastSubmissionState || null, confirmation:globalThis.CAuto.SubmissionTracker?.inspect?.() || null, review:globalThis.CAuto.SubmittedReview?.inspect?.() || null, versions:{controller:globalThis.CAuto.controller?.version||null,reader:globalThis.CAuto.Reader?.version||null}, empty:globalThis.CAuto.Navigator?.inspectEmptyChapter?.()||null, intro:globalThis.CAuto.Navigator?.inspectIntroChapter?.()||null, materials:globalThis.CAuto.MaterialTasks?.status?.() || null, reading:globalThis.CAuto.Reader?.inspect?.() || null, navigation:globalThis.CAuto.controller ? {phase:globalThis.CAuto.controller.state.phase, busy:globalThis.CAuto.controller.state.busy, waiting:globalThis.CAuto.controller.state.submissionWaiting, requested:!!globalThis.CAuto.controller.state.submissionRoute, questions:globalThis.CAuto.ui.hasQuestions()} : null } : null,
  };

  // 视频清单
  const vids = document.querySelectorAll('video');
  for (let i = 0; i < vids.length && i < 10; i += 1) {
    const v = vids[i];
    const r = v.getBoundingClientRect();
    const parent = v.parentElement;
    result.videos.push({
      index: i,
      size: Math.round(r.width) + 'x' + Math.round(r.height),
      src: String(v.currentSrc || v.src || '').slice(0, 180),
      duration: isFinite(v.duration) ? Math.round(v.duration) : null,
      paused: v.paused,
      readyState: v.readyState,
      parentClass: parent && typeof parent.className === 'string' ? parent.className.slice(0, 120) : '',
      parentTag: parent ? parent.tagName.toLowerCase() : '',
    });
  }

  // 「下一节」类候选按钮
  const pattern = /下一|下节|下章|下集|下课|继续学习|继续观看|next/i;
  const nodes = document.querySelectorAll('a,button,[role="button"],li,span,div,i');
  const seen = new Set();
  for (let i = 0; i < nodes.length && result.nextCandidates.length < 40; i += 1) {
    const el = nodes[i];
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 20 || !pattern.test(text)) continue;

    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;

    const cls = typeof el.className === 'string' ? el.className : '';
    const signature = el.tagName + '|' + cls + '|' + text;
    if (seen.has(signature)) continue;
    seen.add(signature);

    result.nextCandidates.push({
      tag: el.tagName.toLowerCase(),
      text: text.slice(0, 30),
      cls: cls.slice(0, 120),
      id: el.id || '',
      role: el.getAttribute('role') || '',
      pos: Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height),
    });
  }

  // 章节列表的高亮项（章节树常见结构）
  const active = document.querySelector(
    '[class*="active"],[class*="Active"],[class*="current"],[class*="Current"],[aria-current="true"],[aria-current="step"]'
  );
  if (active) {
    result.activeHint = {
      tag: active.tagName.toLowerCase(),
      cls: typeof active.className === 'string' ? active.className.slice(0, 120) : '',
      text: (active.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40),
      siblingCount: active.parentElement ? active.parentElement.children.length : 0,
    };
  }

  // 题目特征
  result.quizHints = {
    editors:Array.from(document.querySelectorAll('textarea,[contenteditable]:not([contenteditable="false"])')).slice(0,12).map(e=>({tag:e.tagName,cls:e.className,parent:e.parentElement?.className,visible:!!e.getClientRects().length})),
    radioCheckbox: document.querySelectorAll('input[type="radio"],input[type="checkbox"]').length,
    modalLike: document.querySelectorAll(
      '[class*="dialog"],[class*="modal"],[class*="popup"],[role="dialog"],[class*="mask"],[class*="quiz"]'
    ).length,
    submitButtons: Array.from(document.querySelectorAll('a,button,input[type="submit"],input[type="button"],[role="button"]')).filter(el=>/^(提交|提交答案|提交作业|交卷|确认提交|确认交卷)$/.test((el.textContent || el.value || '').replace(/\s+/g,''))).slice(0,10).map(el=>({tag:el.tagName.toLowerCase(),id:el.id,cls:String(el.className || ''),formId:(el.form || el.closest('form'))?.id || '',disabled:!!el.disabled,visible:!!(el.getBoundingClientRect().width && el.getBoundingClientRect().height)})),
    // 按 qid 统计题目数量：能判断「抓到的题数」和「页面真实题数」差多少
    qidCount: (function () {
      const seen = {};
      const list = document.querySelectorAll('[qid]');
      for (let i = 0; i < list.length; i += 1) seen[list[i].getAttribute('qid')] = 1;
      return Object.keys(seen).length;
    })(),
    // 字体加密：必须真有 font-cxsecret 的 @font-face 定义，只有 class 不算（有些页面文字是明文）
    fontEncrypted: (function () {
      try {
        for (let i = 0; i < document.styleSheets.length; i += 1) {
          let rules;
          try {
            rules = document.styleSheets[i].cssRules;
          } catch (e) {
            continue;
          }
          if (!rules) continue;
          for (let j = 0; j < rules.length; j += 1) {
            const r = rules[j];
            if (r.type === 5 && /cxsecret/i.test(r.style.fontFamily || '')) return true;
          }
        }
      } catch (e) {
        /* 忽略 */
      }
      return false;
    })(),
    // 加密字体的位置与样本：判断是内嵌 base64 还是外链，便于后续还原
    fontInfo: (function () {
      try {
        const styles = document.querySelectorAll('style');
        for (let i = 0; i < styles.length; i += 1) {
          const css = styles[i].textContent || '';
          const at = css.indexOf('font-cxsecret');
          if (at < 0) continue;
          const seg = css.slice(at, at + 400);
          const m = seg.match(/base64,([A-Za-z0-9+/=]+)/);
          return {
            found: true,
            cssHead: seg.slice(0, 120),
            base64Head: m ? m[1].slice(0, 60) : '',
            base64Len: m ? m[1].length : 0,
          };
        }
      } catch (e) {
        /* 忽略 */
      }
      return { found: false };
    })(),
  };

  // 选项节点样本：超星这类站点没有 input，必须看真实的标签与 class 才知道该点哪一层
  (function () {
    const samples = [];
    const nodes = document.querySelectorAll(
      'li,[class*="answer"],[class*="Answer"],[class*="option"],[class*="Option"]'
    );
    for (let i = 0; i < nodes.length && samples.length < 8; i += 1) {
      const el = nodes[i];
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!/^[A-Za-z]\s*[、．.，,)）:：]/.test(text)) continue;

      const chain = [];
      let cur = el;
      for (let d = 0; d < 4 && cur; d += 1) {
        const cls =
          typeof cur.className === 'string' ? cur.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
        chain.push(cur.tagName.toLowerCase() + (cls ? '.' + cls : ''));
        cur = cur.parentElement;
      }

      samples.push({
        qid: el.getAttribute('qid') || '',
        path: chain.join(' < '),
        text: text.slice(0, 50),
        html: el.outerHTML.replace(/\s+/g, ' ').slice(0, 400),
      });
    }
    result.quizHints.samples = samples;
  })();

  // 任务点列表样本：同页多视频切换依赖它定位「下一个」，识别失败时看这里
  result.taskItems = (function () {
    const out = [];
    const nodes = document.querySelectorAll(
      '[class*="tab"],[class*="Tab"],[class*="point"],[class*="Point"],[class*="section"],[class*="Section"],[class*="chapter"] li,[class*="Chapter"] li,[class*="catalog"] li,[class*="Catalog"] li,[class*="node"] li,[class*="Node"] li,li[onclick],[onclick]'
    );
    for (let i = 0; i < nodes.length && out.length < 10; i += 1) {
      const el = nodes[i];
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 40) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      out.push({
        tag: el.tagName.toLowerCase(),
        cls: typeof el.className === 'string' ? el.className.slice(0, 80) : '',
        text: text.slice(0, 30),
      });
    }
    return out;
  })();

  // iframe 清单
  const frames = document.querySelectorAll('iframe');
  for (let i = 0; i < frames.length && i < 10; i += 1) {
    const f = frames[i];
    const r = f.getBoundingClientRect();
    result.iframes.push({
      src: String(f.src || '').slice(0, 180),
      size: Math.round(r.width) + 'x' + Math.round(r.height),
      id: f.id || '',
    });
  }

  return result;
}

/**
 * 注入到页面执行的轻量状态探测。
 * 同样必须自包含；用 DOM 属性判断扩展脚本是否已注入。
 */
function collectStatus() {
  const vids = document.querySelectorAll('video');
  let playing = 0;
  let maxDur = 0;
  let maxTime = 0;
  for (let i = 0; i < vids.length; i += 1) {
    const v = vids[i];
    if (!v.paused) playing += 1;
    if (isFinite(v.duration)) maxDur = Math.max(maxDur, v.duration);
    if (isFinite(v.currentTime)) maxTime = Math.max(maxTime, v.currentTime);
  }
  const root = document.documentElement;
  return {
    installed: !!globalThis.CAuto?.controller,
    isTop: window.top === window.self,
    controllerVersion:globalThis.CAuto?.controller?.version||'',
    readerLoaded:!!globalThis.CAuto?.Reader,
    questionCount:globalThis.CAuto?.QuizSolver?.capture?.().length || 0,
    editorCount:document.querySelectorAll('textarea,[contenteditable]:not([contenteditable="false"])').length,
    choiceCount:document.querySelectorAll('input[type="checkbox"],input[type="radio"]').length,
    quizOnly:globalThis.CAuto?.config?.autoPlay===false,
    reading: globalThis.CAuto?.Reader?.inspect?.() || null,
    materials: globalThis.CAuto?.MaterialTasks?.status?.() || null,
    videos: vids.length,
    playing: playing,
    maxDur: Math.round(maxDur),
    maxTime: Math.round(maxTime),
  };
}

function fmt(sec) {
  const total = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(total / 60);
  const s = String(total % 60).padStart(2, '0');
  return m + ':' + s;
}

async function refreshStatus() {
  const bar = $('statusBar');
  const setBar = (text, cls) => {
    bar.textContent = text;
    bar.className = 'statusbar ' + (cls || '');
  };

  try {
    const installedVersion=chrome.runtime.getManifest?.().version;
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (!tab || !tab.id) {
      setBar('未找到当前标签页', 'warn');
      return;
    }
    if (!globalThis.CASitePolicy?.isCourseRoot(tab.url)) {
      setBar('仅在学习通或中国大学 MOOC 课程页生效，当前网页不运行插件', 'warn');
      return;
    }

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: collectStatus,
    });

    let installed = 0;
    let videos = 0;
    let playing = 0;
    let dur = 0;
    let time = 0;

    results.forEach((item) => {
      const s = item && item.result;
      if (!s) return;
      if (s.installed) installed += 1;
      videos += s.videos;
      playing += s.playing;
      dur = Math.max(dur, s.maxDur);
      time = Math.max(time, s.maxTime);
    });

    if(installedVersion&&installedVersion!==BUILD_VERSION){setBar('扩展仍加载 '+installedVersion+'，源码为 '+BUILD_VERSION+'；请点下方重新加载并刷新','warn');return;}
    const installedFrames=results.map(item=>item?.result).filter(s=>s?.installed);
    if(installedFrames.some(s=>s.controllerVersion!==BUILD_VERSION||!s.readerLoaded)){setBar('页面仍是旧脚本或阅读模块未加载；请点下方重新加载并刷新','warn');return;}
    if (installed === 0) {
      setBar('脚本未注入，请在课程页按 F5 刷新后重试', 'err');
      return;
    }
    if(videos===0){
      const states=results.map(item=>item?.result).filter(Boolean);
      const questions=states.reduce((sum,s)=>sum+(s.questionCount||0),0);
      if(questions){setBar('已识别 '+questions+' 道题'+(states.some(s=>s.quizOnly)?' · 仅处理题目':''),'ok');return;}
      if(states.some(s=>(s.choiceCount>=2 || s.editorCount) && s.quizOnly)){setBar('检测到答题控件，但尚未识别题目，请导出诊断','warn');return;}
      const reader=states.map(s=>s.reading).find(s=>s&&s.local&&s.active);
      if(reader){const labels={'reading':'正在逐屏阅读文档','opening':'正在打开文档','turning-page':'正在翻页','waiting-content':'等待文档正文加载','waiting-platform':'已到页尾，等待平台记录完成','unsupported-viewer':'当前预览结构需要手动阅读','needs-manual':'平台仍未记完成，请检查阅读要求','background':'自动阅读已暂停，请回到课程标签页','user-paused':'检测到手动操作，稍后继续阅读'};setBar(labels[reader.phase]||'文档阅读处理中',reader.phase==='needs-manual'?'warn':'ok');return;}
      if(states.some(s=>s.materials?.count>0)){setBar('已检测到文档任务，请检查自动阅读开关和课程任务点状态','warn');return;}
    }
    if (videos === 0) {
      setBar(`${results.length} 个框架已注入，但没找到视频元素`, 'warn');
      return;
    }

    const stateText = playing > 0 ? '播放中' : '已暂停或已结束';
    setBar(`${results.length} 个框架 · ${videos} 个视频 · ${stateText} ${fmt(time)}/${fmt(dur)}`, playing > 0 ? 'ok' : 'warn');
  } catch (err) {
    setBar('探测失败：' + (err && err.message ? err.message : String(err)), 'err');
  }
}

async function runDiagnose() {
  const output = $('diagOut');
  output.value = '正在采集…';

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (!tab || !tab.id) {
      output.value = '未找到当前标签页';
      return;
    }
    if (!globalThis.CASitePolicy?.isCourseRoot(tab.url)) {
      output.value = '当前网页不运行插件；请打开学习通或中国大学 MOOC 课程页后诊断';
      return;
    }

    const frames = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: collectPageDiag,
    });

    const payload = {
      exportedAt: new Date().toISOString(),
      extensionVersion:chrome.runtime.getManifest?.().version||null,
      popupSourceVersion:BUILD_VERSION,
      pageUrl: tab.url,
      frameCount: frames.length,
      frames: frames
        .filter((item) => item && item.result)
        .map((item) => Object.assign({ frameId: item.frameId }, item.result)),
    };

    output.value = JSON.stringify(payload, redactDiagnostic, 2);
  } catch (err) {
    output.value = '采集失败：' + (err && err.message ? err.message : String(err));
  }
}

async function copyResult() {
  const text = $('diagOut').value.trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    $('copyHint').textContent = '已复制';
    setTimeout(() => {
      $('copyHint').textContent = '';
    }, 1600);
  } catch (e) {
    $('copyHint').textContent = '复制失败，请手动选中';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  bind();
  sync();
  refreshStatus();
});
