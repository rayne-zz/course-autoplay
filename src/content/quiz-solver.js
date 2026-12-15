/**
 * quiz-solver.js — 题目抓取与作答
 * 职责：
 *   1. capture() 把页面上的题目解析成结构化数据（题干、选项、题型）；
 *   2. fill() 按答案文本（选项字母或选项内容）勾选；
 *   3. solveAuto() 串联「抓题 → 请求大模型 → 填入 →（可选）提交」；
 *   4. submit() 只点明确的提交按钮，找不到就不提交。
 * 说明：请求大模型走 background，避免页面 CORS 与密钥暴露。
 */
(function () {
  'use strict';
  if (globalThis.CAuto?.SiteScope && !globalThis.CAuto.SiteScope.eligible) return;

  const NS = globalThis.CAuto;
  const U = NS.utils;
  if (NS.QuizSolver) return;

  let filledSubmission=null, submitRetryTimer=null;
  function forgetFilledSubmission() { clearTimeout(submitRetryTimer); submitRetryTimer=null; filledSubmission=null; }
  let activeJob = null;
  let requestSeq = 0;
  function cancelledError() { const error = new Error('题目已切换，旧请求已取消'); error.cancelled = true; return error; }
  function cancelPending() {
    forgetFilledSubmission();
    const job = activeJob;
    if (!job) return;
    job.cancelled = true; clearInterval(job.timer); activeJob = null;
    try { chrome.runtime.sendMessage({ type: 'CA_CANCEL_ASK', requestId: job.id }, () => { void chrome.runtime.lastError; }); } catch (_) {}
  }
  function beginJob(groups) {
    cancelPending();
    const href = location.href;
    const snapshots = groups.filter((g) => g.container && g.container.isConnected).map((g) => [g.container, g.currentStem ? g.stem : U.rawText(g.container), g.currentStem]);
    const job = { id: Date.now() + ':' + (++requestSeq), cancelled: false,
      documentCurrent() { return location.href === href && snapshots.every(([el]) => el.isConnected); },
      isCurrent() { return !this.cancelled && location.href === href && snapshots.length > 0 && snapshots.every(([el,text,currentStem]) => el.isConnected && (currentStem ? currentStem() : U.rawText(el)) === text); },
      check() { if (!this.isCurrent()) { if (activeJob === this) cancelPending(); throw cancelledError(); } },
    };
    activeJob = job;
    job.timer = setInterval(() => { if (!job.isCurrent() && activeJob === job) cancelPending(); }, 500);
    return job;
  }
  function finishJob(job) { clearInterval(job.timer); if (activeJob === job) activeJob = null; }
  if (typeof window.addEventListener === 'function') window.addEventListener('pagehide', cancelPending);

  const nodeIds = new WeakMap();
  let nodeSeq = 0;

  function nodeId(node) {
    if (!node) return 0;
    if (!nodeIds.has(node)) {
      nodeSeq += 1;
      nodeIds.set(node, nodeSeq);
    }
    return nodeIds.get(node);
  }

  const OPTION_PREFIX = /^\s*([A-Za-z])\s*[、．.，,)）:：]\s*/;
  const SUBMIT_TEXT = /^(提交|提交答案|提交作业|交卷|确认提交|确认交卷)$/;
  const TRUE_WORDS = ['对', '正确', '是', '√', 'true'];
  const FALSE_WORDS = ['错', '错误', '否', '×', 'false'];

  /** 自定义选项节点的候选范围：li 覆盖超星等主流结构，class 关键字兜住 div 实现 */
  const OPTION_NODE_SELECTOR =
    'li,[class*="answer"],[class*="Answer"],[class*="option"],[class*="Option"],[class*="checkAnswer"]';

  /** 从题干里推断题型 */
  function typeFromStem(stem) {
    const explicit = String(stem).match(/单项选择题|单选题|多项选择题|多选题|不定项选择题|判断题/);
    const type = explicit ? explicit[0] : '';
    return /多项|多选|不定项/.test(type) ? 'multi' : /判断题/.test(type) ? 'judge' : 'single';
  }

  const mooc = globalThis.CASitePolicy?.isMooc(location.href);
  function moocLimited() {
    if (!mooc) return false;
    const alerts = '[role="dialog"],[role="alert"],[aria-modal="true"],.ant-message-notice,.ant-notification-notice,.ant-modal-content,.m-dialog,.m-popover,.m-toast,.m-notice,.m-modal,.u-dialog,.j-dialog,.m-layer';
    return Array.from(document.querySelectorAll(alerts)).some(el =>
      !el.closest('section [contenteditable],.m-question,.m-choiceQuestion,.j-question') &&
      !el.querySelector('input[type=radio],input[type=checkbox],[contenteditable=true]') &&
      /并发限制|操作过于频繁|请求过于频繁/.test(el.textContent || '') && U.isVisible(el));
  }
  function moocReady() { return !mooc || (!document.hidden && !moocLimited()); }

  // Each selection may start an independent save on the course site.
  async function fillMooc(solver, groups, answers, job) {
    const applied = [];
    const matches = item => JSON.stringify(solver.verify(item.group).slice().sort()) === JSON.stringify(item.picked.slice().sort());
    const stopped = () => ({ok:true, groups, answers, applied:applied.filter(matches), complete:false, submitReason:'mooc-limit'});
    let nextWrite = 0, settleUntil = 0;
    async function ready() {
      for (;;) {
        if (job.cancelled || !job.documentCurrent() || !NS.config.enabled || NS.config.quizMode !== 'ai') throw cancelledError();
        if (moocLimited()) return false;
        if (!document.hidden && Date.now() >= nextWrite) return true;
        await U.sleep(200);
      }
    }
    async function apply(i,group) {
      const answer = answers.find(a => Number(a.index) === i+1)?.answer;
      const writes = [];
      const picked = solver.fill(group,String(answer || ''),fn => writes.push(fn));
      if (!picked.length) return true;
      for (const write of writes) {
        if (!await ready()) return false;
        job.check();
        write();
        const now = Date.now();
        nextWrite = now + (group.type === 'text' ? 1200 : 800);
        settleUntil = now + 1200;
      }
      if (!await ready()) return false;
      const item = {index:i+1,picked,group};
      if (matches(item)) applied.push(item);
      return true;
    }
    for (const [i,group] of groups.entries()) {
      if (!await apply(i,group)) return stopped();
      NS.ui?.log?.('页面已核对 '+(i+1)+'/'+groups.length+' 题');
    }
    // Check for late resets. Retry a blank choice once, preserving any existing selection.
    for (const [i,group] of groups.entries()) {
      if (group.type === 'text' || solver.verify(group).length) continue;
      const old = applied.findIndex(item=>item.index===i+1);
      if (old >= 0) applied.splice(old,1);
      if (!await apply(i,group)) return stopped();
    }
    nextWrite = settleUntil; // Keep the full observation window before submission.
    if (!await ready()) return stopped();
    job.check();
    for (let i=applied.length-1;i>=0;i--) if (!matches(applied[i])) applied.splice(i,1);
    const complete = solver.completionState(groups,applied) === 'complete';
    filledSubmission={href:location.href,groups,applied,clicked:false,retries:0};
    const submission=solver.trySubmitReady();
    return {ok:true,applied,submitted:submission.submitted,submitReason:submission.reason,complete,groups,answers};
  }
  const moocRoots = '.m-choiceQuestion,.m-fillBlankQuestion,.m-judgeQuestion,.m-question,.j-question,.u-question,.m-quizQuestion,.m-blankQuestion,.m-shortAnswerQuestion,.j-quizQuestion';
  const QUESTION_SELECTOR = (mooc ? moocRoots + ',' : '') + '.TiMu,.questionLi,.question,.question-item,.questionItem,.question-box,[data-question-id]';
  const TITLE_SELECTOR = (mooc ? '.j-title,.qtit,.j-stem,.questionTitle,.j-richTxt,' : '') + '.Zy_TItle,.mark_name,.question-title,[class*="title"],[class*="Title"],[class*="stem"],[class*="Stem"],[class*="subject"],[class*="Subject"]';
  // Some MOOC layouts use generated class names. Require a numbered question
  // and a local group of controls so the answer card cannot become a question.
  const choiceSelector = 'input[type="radio"],input[type="checkbox"],[role="radio"],[role="checkbox"]';
  const editorSelector = 'textarea,[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]';
  function essayPrompt(box,field) {
    if (!box.contains(field)) return '';
    const range=document.createRange();
    range.setStart(box,0);
    const toolbar=box.querySelector('[role="toolbar"],.ql-toolbar,.w-e-toolbar,[data-w-e-toolbar],[class*="toolbar" i]');
    range.setEndBefore(toolbar && (toolbar.compareDocumentPosition(field)&4) ? toolbar : field);
    const copy=range.cloneContents();
    copy.querySelectorAll('script,style,button,svg,[hidden]').forEach(n=>n.remove());
    copy.querySelectorAll('br,p,div,li,header').forEach(n=>n.after('\n'));
    return copy.textContent.split(/默认字号|默认字体|请输入答案|上传附件/)[0].replace(/[ \t]*\n\s*/g,'\n').trim();
  }
  function essayGroups() {
    if (!mooc || !/^\/mooc\/main\/newExam\/?$/.test(location.pathname)) return [];
    const fields=Array.from(document.querySelectorAll(editorSelector)).filter(e=>
      U.isVisible(e) && !e.disabled && !e.readOnly && !e.closest('aside,nav,[role="toolbar"],[aria-disabled="true"]') &&
      !e.parentElement.closest(editorSelector));
    const result=[];
    for (const field of fields) {
      for(let box=field.parentElement;box && box!==document.body;box=box.parentElement) {
        if(fields.some(other=>other!==field && box.contains(other))) break;
        const stem=essayPrompt(box,field);
        if(!/^\d+\s*[.．、)）]?\s*【?(问答|论述|简答|主观)/.test(stem)) continue;
        result.push({key:'essay:'+nodeId(field),container:box,stem,type:'text',options:[],fields:[field],
          essay:true,hasImage:false,currentStem:()=>essayPrompt(box,field)});
        break;
      }
    }
    return result;
  }

  const antSelector = '.ant-checkbox-group,.ant-radio-group';
  function antGroups() {
    if (!mooc || !/^\/mooc\/main\/newExam\/?$/.test(location.pathname)) return [];
    return Array.from(document.querySelectorAll(antSelector)).filter(box =>
      !box.closest('aside,nav,.m-discuss,.m-comment') &&
      box.querySelector('[class*="__optionBody__"] input:not(:disabled)') &&
      (U.isVisible(box) || U.isVisible(box.querySelector('[class*="__optionBody__"]'))));
  }
  // Ant labels contain the control only. Index and content are siblings.
  function captureAnt(box) {
    const inputs = Array.from(box.querySelectorAll('input[type="checkbox"],input[type="radio"]'));
    if (inputs.length < 2 || inputs.length > 8) return null;
    const options = inputs.map((input,i) => {
      const row = input.closest('[class*="__optionBody__"]');
      const mark = U.rawText(row?.querySelector('[class*="__optionIndex__"]'));
      const content = row?.querySelector('[class*="__optionContent__"]');
      const letter = mark.match(/^[A-H]/i)?.[0].toUpperCase() || String.fromCharCode(65+i);
      return {kind:'input',input,letter,text:U.textOf(content) || (content?.querySelector('img') ? '[图片选项]' : '')};
    });
    if (options.some(o=>!o.text) || new Set(options.map(o=>o.letter)).size!==options.length) return null;
    let candidate = null;
    for (let node=box.parentElement; node && node!==document.body; node=node.parentElement) {
      if (node.querySelectorAll(antSelector).length!==1 || node.querySelector('aside,nav')) break;
      const range = document.createRange();
      range.setStart(node,0);
      range.setEndBefore(box);
      const stem = range.toString().replace(/\s+/g,' ').trim();
      if (!stem || /答题卡|剩余时间/.test(stem)) continue;
      const number = questionNumber(stem);
      if (!candidate || number) candidate = {container:node,stem,number};
      if (number) break;
    }
    if (!candidate) return null;
    return {...candidate,key:'ant:'+nodeId(box),type:inputs[0].type==='checkbox'?'multi':typeFromStem(candidate.stem),
      options,hasImage:imageOf(candidate.container,candidate.stem)};
  }
  function moocRoot(el) {
    if (!mooc || el.closest('aside,nav,.m-discuss,.m-comment,#__ca_panel_host__')) return null;
    for (let box=el.parentElement, depth=0; box && depth<8 && box!==document.body; box=box.parentElement,depth++) {
      const nodes = box.querySelectorAll(choiceSelector);
      if (nodes.length > 8) break;
      if (nodes.length < 2) continue;
      const head = U.rawText(box).slice(0,80);
      if (/^\s*\d{1,4}[.．、)）]\s*(?:单选|多选|判断)/.test(head) &&
          !/答题卡|剩余时间/.test(head) && U.isVisible(box)) return box;
    }
    return null;
  }
  function questionRoot(el) { return el.closest(QUESTION_SELECTOR) || moocRoot(el); }
  function questionNumber(stem) {
    const match = String(stem).match(/^\s*(?:第\s*)?(\d{1,4})\s*(?:题|[、.．:：)）【(（])/);
    return match ? Number(match[1]) : null;
  }
  function imageOf(container, stem) {
    return IMAGE_HINT.test(stem) || !!container.querySelector('img,canvas,svg');
  }
  function titleOf(container) {
    const title = container.querySelector(TITLE_SELECTOR);
    return title ? U.textOf(title) : '';
  }

  /** 从容器文本里剥掉选项文本，剩下的就是题干 */
  function stemOf(container, optionTexts) {
    // 优先读取独立题干，不能全局删除选项文字：如「是/否」会破坏题干本身。
    const title = titleOf(container);
    if (title) return title;
    let text = U.rawText(container);
    for (let i = 0; i < optionTexts.length; i += 1) {
      const t = optionTexts[i];
      if (t) text = text.split(t).join(' ');
    }
    return text
      .replace(/\s+/g, ' ')
      .trim()
      ;
  }

  /**
   * 策略 A：原生表单控件（radio / checkbox）
   * 适用于标准表单实现的题目
   */
  function captureNative() {
    const controls = U.deepQueryAll('input[type="radio"],input[type="checkbox"]', 30000).filter((input) =>
      U.isVisible(input) || U.isVisible(input.closest('label') || input.parentElement));
    if (controls.length < 2) return [];

    const byKey = new Map();
    for (let i = 0; i < controls.length; i += 1) {
      const input = controls[i];
      const root = questionRoot(input);
      let key = input.name ? nodeId(root || input.form || document) + ':' + input.name : '';
      if (mooc && root && !root.matches(QUESTION_SELECTOR)) key = 'mooc:' + nodeId(root);
      if (!key) {
        const host = root || input.closest('ul,ol,[class*="option"],[class*="Option"]') || input.parentElement;
        key = 'node:' + nodeId(host);
      }
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(input);
    }

    const groups = [];
    byKey.forEach((inputs, key) => {
      if (inputs.length < 2) return;

      let container = questionRoot(inputs[0]) || U.commonAncestor(inputs) || inputs[0].parentElement;
      if (!container) return;
      for (let depth = 0; depth < 5 && !(mooc && container.matches(QUESTION_SELECTOR)) && !titleOf(container); depth += 1) {
        const parent = container.parentElement;
        if (!parent || controls.some((el) => !inputs.includes(el) && parent.contains(el))) break;
        container = parent;
      }

      const options = inputs.map((input, i) => {
        const labelEl = (mooc && input.closest('.j-option,.option,.u-option,li')) || input.closest('label') || (input.labels && input.labels[0]) || input.parentElement;
        const raw = U.textOf(labelEl);
        const matched = raw.match(OPTION_PREFIX);
        return {
          kind: 'input',
          input,
          letter: matched ? matched[1].toUpperCase() : String.fromCharCode(65 + i),
          text: (matched ? raw.slice(matched[0].length) : raw).trim(),
        };
      });

      // 题干：优先取标题节点，否则用容器文本减去各选项文本
      let stem = '';
      const titleEl = container.querySelector(TITLE_SELECTOR);
      if (titleEl) {
        stem = U.textOf(titleEl);
      } else {
        stem = stemOf(container, options.map((o) => o.text));
      }

      groups.push({
        key,
        type: inputs[0].type === 'checkbox' ? 'multi' : typeFromStem(stem),
        container,
        options,
        stem: stem.replace(/\s+/g, ' ').trim(),
        hasImage: imageOf(container, stem),
      });
    });

    return groups;
  }

  /**
   * 策略 B：自定义 DOM 选项（超星学习通等，完全没有 input）
   * 原理：同一个父节点下出现多个「A、xxx / B、xxx」形态的兄弟节点，即为一道题的选项组。
   * 这样不依赖具体 class 名，站点改版也能扛住一部分。
   */
  /** 容器里是否还装着「别的题」的选项 —— 用来避免把多道题合并成一道 */
  function containsForeignOption(container, ownEls, allEls) {
    for (let i = 0; i < allEls.length; i += 1) {
      const el = allEls[i];
      if (ownEls.indexOf(el) >= 0) continue;
      if (container.contains(el)) return true;
    }
    return false;
  }

  /** 判断题的新版形态：选项本身就是「对 / 错」，没有 A/B 前缀 */
  const JUDGE_TRUE_TEXT = /^(对|正确|是|√|✓|true)$/i;
  const JUDGE_FALSE_TEXT = /^(错|错误|否|×|✗|false)$/i;

  /** 图片题特征：题干明说「如图」或题目容器里真有 <img>。AI 看不到图，这类题答案不可信 */
  const IMAGE_HINT = /如图|下图|图中|右图|左图|上图|示意图|阴影部分/;

  function letterFromChild(el) {
    const kids = el.children;
    if (!kids) return '';
    const max = Math.min(kids.length, 3);
    for (let i = 0; i < max; i += 1) {
      const t = U.rawText(kids[i]).trim();
      if (/^[A-Ha-h]$/.test(t)) return t.toUpperCase();
    }
    return '';
  }

  function captureDom() {
    const nodes = U.deepQueryAll(OPTION_NODE_SELECTOR + ',[role="radio"],[role="checkbox"],label', 30000);
    const candidates = [];

    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i];
      if (!U.isVisible(el)) continue;

      const text = U.rawText(el);
      if (!text || text.length > 12000) continue;

      let letter = '';
      let body = '';
      const matched = text.match(OPTION_PREFIX);
      if (matched) {
        letter = matched[1].toUpperCase();
        body = text.slice(matched[0].length).trim();
      } else {
        const childLetter = letterFromChild(el);
        if (childLetter) {
          letter = childLetter;
          body = text.replace(/^\s*[A-Ha-h]\s*/, '').trim();
        } else {
          // 判断题的新版形态：没有 A/B 前缀，选项本身就是「对 / 错」
          const trimmed = text.trim();
          if (trimmed.length <= 4 && (JUDGE_TRUE_TEXT.test(trimmed) || JUDGE_FALSE_TEXT.test(trimmed))) {
            letter = JUDGE_TRUE_TEXT.test(trimmed) ? '对' : '错';
            body = trimmed;
          }
        }
      }
      if (letter && !body && el.querySelector('img,canvas,svg')) body = '[图片选项]';
      if (!letter || !body) continue;

      const parent = el.parentElement;
      if (!parent) continue;

      // 同一题的所有选项共享 qid（超星），这是最可靠的分组键。
      // 只按父节点分组时，整页题目若共用一个容器就会被并成一道题。
      const qidEl = el.getAttribute('qid') ? el : el.closest('[qid]');
      const qid = qidEl ? qidEl.getAttribute('qid') : '';

      candidates.push({
        el,
        parent,
        qid,
        letter,
        text: body,
      });
    }

    const buckets = new Map();
    // 先排除列表容器和同一选项的嵌套副本，再分组，否则外层容器会污染分组与题干。
    const leaves = candidates.filter((c) => !candidates.some((o) => o !== c && c.el.contains(o.el) && o.letter !== c.letter));
    const actual = leaves.filter((c) => !leaves.some((o) => o !== c && o.el.contains(c.el) && o.letter === c.letter));
    actual.forEach((item) => {
      const root = questionRoot(item.el);
      const key = root ? 'root:' + nodeId(root) : item.qid ? 'q:' + item.qid : 'p:' + nodeId(item.parent);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = new Map();
        buckets.set(key, bucket);
      }
      // 嵌套结构下同字母会重复，保留文本更短的（更贴近真实选项）
      const prev = bucket.get(item.letter);
      if (!prev || item.text.length < prev.text.length) bucket.set(item.letter, item);
    });

    // 选项列表容器（ul）的文本同样以「A、」开头，会被误当成一个选项。
    // 判据：如果一个节点内部还装着「别的字母」的候选，它就是容器而不是选项。
    const allEls = actual.map((c) => c.el);
    const groups = [];

    buckets.forEach((bucket, key) => {
      if (bucket.size < 2) return;

      // 字母选项按 A-H 排；判断题的「对/错」保持 DOM 顺序（localeCompare 对中文不可靠）
      const options = Array.from(bucket.values()).sort((a, b) => {
        if (/^[A-H]$/.test(a.letter) && /^[A-H]$/.test(b.letter)) {
          return a.letter.localeCompare(b.letter);
        }
        return 0;
      });
      const ownEls = options.map((o) => o.el);

      // 向上找题干容器；一旦某层开始包含别的题的选项就停，防止多题被合并
      let container = questionRoot(options[0].el) || options[0].parent;
      let stem = titleOf(container);
      if (mooc && !stem && moocRoot(options[0].el) === container) stem = stemOf(container,options.map(o=>o.text));
      let cur = container;

      for (let depth = 0; !stem && depth < 8; depth += 1) {
        const next = cur.parentElement;
        if (!next) break;
        if (containsForeignOption(next, ownEls, allEls)) break;

        cur = next;
        container = next;
        const text = stemOf(cur, options.map((o) => o.text));
        if (text.length >= 6) {
          stem = text;
          break;
        }
      }

      if (!stem) return; // 找不到题干，多半是导航列表

      const hasImage =
        IMAGE_HINT.test(stem) ||
        (() => {
          try {
            return !!container.querySelector('img,canvas,svg');
          } catch (e) {
            return false;
          }
        })();

      groups.push({
        key,
        type: typeFromStem(stem),
        container,
        options: options.map((o) => ({ kind: 'dom', el: o.el, letter: o.letter, text: o.text })),
        stem,
        hasImage,
      });
    });

    return groups;
  }

  /**
   * 检测字体加密（超星等站点的反爬手段）。
   * 注意：光有 font-cxsecret 的 class 不算数 —— 有些页面只有标记没挂字体，
   * 文字其实是明文。必须真的存在 font-cxsecret 的 @font-face 才判定为加密。
   */
  function detectFontEncryption() {
    try {
      for (let i = 0; i < document.styleSheets.length; i += 1) {
        let rules;
        try {
          rules = document.styleSheets[i].cssRules;
        } catch (e) {
          continue; // 跨域样式表直接跳过
        }
        if (!rules) continue;
        for (let j = 0; j < rules.length; j += 1) {
          const rule = rules[j];
          // CSSRule.FONT_FACE_RULE === 5
          if (rule.type === 5 && /cxsecret/i.test(rule.style.fontFamily || '')) return true;
        }
      }
    } catch (e) {
      /* 忽略 */
    }
    return false;
  }

  /** 选中态 class 特征（超星用 check_answer / answer_p，其他平台多用 active/selected） */
  const CHOSEN_CLASS = /\b(active|selected|checked|cur|check_answer|answer_p|answer_select|on)\b/i;

  /** 选项当前是否已处于选中状态 */
  function isChosen(opt) {
    if (!opt) return false;
    if (opt.kind === 'input' && opt.input) return !!opt.input.checked;
    const el = opt.el;
    if (!el) return false;
    if (el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true') return true;
    if (CHOSEN_CLASS.test(String(el.className || ''))) return true;
    const inner = el.querySelector('a,span,i');
    return !!inner && CHOSEN_CLASS.test(String(inner.className || ''));
  }

  /** 点击一个选项：内层可点击元素优先，避免点到大容器毫无反应 */
  function clickOption(opt) {
    if (!opt) return;
    if (opt.kind === 'input' && opt.input) {
      U.clickEl(opt.input.closest('label') || opt.input);
      return;
    }
    const el = opt.el;
    if (!el) return;
    const inner = el.querySelector('a,button,label,input,[role="button"]');
    U.clickEl(inner && U.isVisible(inner) ? inner : el);
  }

  const solver = {
    /**
     * 抓取当前可见题目，返回题目组数组。
     * 先试原生表单（结构最可靠），抓不到再走自定义 DOM（超星等整页作业）。
     */
    hasMoocQuestions() {
      if (!mooc) return false;
      if (antGroups().length || essayGroups().length) return true;
      if (Array.from(document.querySelectorAll(QUESTION_SELECTOR)).some(el =>
        U.isVisible(el) && !el.closest('aside,nav,.m-discuss,.m-comment') &&
        el.querySelector('input:not(:disabled),textarea:not(:disabled),.j-option,.option,.u-option,[role="radio"],[role="checkbox"]'))) return true;
      return Array.from(document.querySelectorAll(choiceSelector)).some(el =>
        !el.disabled && U.isVisible(el.closest('label') || el.parentElement) && moocRoot(el));
    },
    capture() {
      if (mooc && !this.hasMoocQuestions()) return [];
      const ant = antGroups();
      const parsed = ant.map(captureAnt).filter(Boolean).concat(essayGroups());
      if (ant.length && !document.querySelector('textarea,input[type="text"],[contenteditable="true"]') &&
          Array.from(document.querySelectorAll(choiceSelector)).every(el=>el.closest(antSelector))) return parsed;
      const native = captureNative().filter(g=>!ant.length || !g.options.some(o=>ant.includes(o.input.closest(antSelector))));
      native.push(...parsed);
      const dom = captureDom().filter((g) => !native.some((n) =>
        n.container === g.container || g.options.some((o) => n.options.some((p) => o.el.contains(p.input)))));
      const groups = native.concat(dom);
      if (mooc) {
        const containers = new Set(document.querySelectorAll(QUESTION_SELECTOR));
        for (const el of document.querySelectorAll('[role="radio"],[role="checkbox"]')) {
          const box = questionRoot(el);
          if (box) containers.add(box);
        }
        for (const container of containers) {
          if (!U.isVisible(container) || container.querySelector(QUESTION_SELECTOR) ||
              groups.some(g => container.contains(g.container))) continue;
          const nodes = Array.from(container.querySelectorAll('.j-option,.u-option,.option,[role="radio"],[role="checkbox"]'))
            .filter(el => U.isVisible(el) && !el.querySelector('.j-option,.u-option,.option,[role="radio"],[role="checkbox"]'));
          if (nodes.length < 2 || nodes.length > 8) continue;
          const options = nodes.map((el,i) => ({kind:'dom',el,letter:String.fromCharCode(65+i),text:U.textOf(el).replace(OPTION_PREFIX,'').trim()}));
          const stem = stemOf(container,options.map(o=>o.text));
          if (stem) groups.push({key:'mooc:'+nodeId(container),container,stem,options,hasImage:imageOf(container,stem),
            type:nodes[0].matches('[role="checkbox"]') ? 'multi' : typeFromStem(stem)});
        }
      }
      // 填空/简答题也保留在清单里，不能因没有 A/B 选项而消失。
      U.deepQueryAll(QUESTION_SELECTOR, 30000).forEach((container) => {
        if (!U.isVisible(container) || groups.some((g) => (g.essay && g.container.contains(container)) || g.container === container || container.contains(g.container))) return;
        const fields = Array.from(container.querySelectorAll('textarea,input[type="text"],[contenteditable="true"]')).filter(U.isVisible);
        const stem = titleOf(container);
        if (!stem) return;
        groups.push({ key: 'text:' + nodeId(container), container, stem, type: 'text', options: [], fields,
          hasImage: imageOf(container, stem) });
      });
      groups.sort((a, b) => {
        if (!a.container.compareDocumentPosition) return 0;
        const pos = a.container.compareDocumentPosition(b.container);
        return pos & 4 ? -1 : pos & 2 ? 1 : 0;
      });
      groups.forEach((g) => { g.number = questionNumber(g.stem); });
      if (mooc) return groups.filter(g => (parsed.includes(g) || g.container.matches(QUESTION_SELECTOR) ||
        (g.options.length && moocRoot(g.options[0].input || g.options[0].el) === g.container)) &&
        !g.container.closest('aside,nav,.m-discuss,.m-comment') &&
        (g.options.some(o => o.input ? !o.input.disabled : !o.el.matches('.disabled,[aria-disabled="true"]')) ||
         g.fields?.some(e => !e.disabled && !e.readOnly)));
      return groups;
    },

    /** 页面是否启用了字体加密 —— 加密时读到的文字是假字，需提醒用户 */
    fontEncrypted: detectFontEncryption,

    /** 判断题同义词匹配：答案是「对」而选项写「正确/√」时也能命中 */
    isJudgeMatch(answer, optionText) {
      const isTrue = TRUE_WORDS.indexOf(answer) >= 0;
      const isFalse = FALSE_WORDS.indexOf(answer) >= 0;
      if (!isTrue && !isFalse) return false;
      const pool = isTrue ? TRUE_WORDS : FALSE_WORDS;
      for (let i = 0; i < pool.length; i += 1) {
        if (optionText.indexOf(U.normalize(pool[i])) >= 0) return true;
      }
      return false;
    },

    /** 按答案文本勾选，返回实际选中的选项标识 */
    cancelPending,
    isRequestCurrent(id) { return !!activeJob && activeJob.id === id && activeJob.isCurrent(); },

    moocReady,
    fill(group, answerText, perform = fn => fn()) {
      if (!group.container || !group.container.isConnected) return [];
      const validated = globalThis.CAnswer.resolve({ ...group, hasImage: false }, answerText);
      if (!validated) return [];
      if (group.type === 'text') {
        const fields = group.fields || [];
        const values = fields.length === 1 ? [validated] : validated.split('||').map((value) => value.trim());
        if (fields.some((field) => !field.isConnected || field.disabled || field.readOnly)) return [];
        if (!fields.length || values.length !== fields.length || values.some((value) => !value)) return [];
        fields.forEach((field, i) => perform(() => {
          if (!field.isConnected || field.disabled || field.readOnly) return;
          if (group.essay) {
            if (field.isContentEditable) {
              if (field.textContent.trim() || field.querySelector('img,video,math,svg')) return;
              field.focus({preventScroll:true});
              const sel=window.getSelection();
              if (!field.contains(sel.anchorNode) || !field.contains(sel.focusNode) || field.textContent.trim()) return;
              sel.collapseToStart();
              document.execCommand('insertText',false,values[i]);
              return;
            }
            if (field.value.trim()) return;
          }
          if (field.isContentEditable) field.textContent = values[i];
          else {
            const setter = Object.getOwnPropertyDescriptor(field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set;
            setter.call(field, values[i]);
          }
          field.dispatchEvent(new Event('input', { bubbles: true }));
          field.dispatchEvent(new Event('change', { bubbles: true }));
        }));
        return values;
      }
      const letters = validated.split(',');
      const selected = group.options.filter((o) => letters.includes(o.letter));
      group.options.forEach((opt) => {
        const wanted = selected.includes(opt);
        if ((wanted || group.type === 'multi') && wanted !== isChosen(opt)) perform(() => {
          if (wanted !== isChosen(opt)) clickOption(opt);
        });
      });
      return selected.map((o) => o.letter);
    },

    /** 校验勾选结果：返回实际处于选中态的选项字母 */
    verify(group) {
      if (group.type === 'text') return (group.fields || []).map((field) => String(field.isContentEditable ? (group.essay ? field.innerText : field.textContent) : field.value).trim());
      return group.options.filter(isChosen).map((o) => o.letter);
    },

    /** Check the live form again; cached AI answers alone never authorize a click. */
    completionState(groups, applied) {
      U.clearQueryCache();
      const fresh = this.capture();
      if (fresh.length !== groups.length || fresh.some((g,i) => g.container !== groups[i].container || g.stem !== groups[i].stem ||
          g.type !== groups[i].type || JSON.stringify(g.options.map(o=>[o.letter,o.text])) !== JSON.stringify(groups[i].options.map(o=>[o.letter,o.text])))) return 'questions-changed';
      if (antGroups().some(box=>!groups.some(g=>g.options.some(o=>o.input && box.contains(o.input))))) return 'incomplete';
      const visible = Array.from(document.querySelectorAll(QUESTION_SELECTOR)).filter(el=>U.isVisible(el) && !el.querySelector(QUESTION_SELECTOR));
      const covered = visible.every(el=>groups.some(g=>g.container===el || g.container.contains(el) || el.contains(g.container)));
      const ids = new Set(U.deepQueryAll('[qid]',30000).map(el=>el.getAttribute('qid')).filter(Boolean));
      if (mooc && Array.from(document.querySelectorAll(choiceSelector)).some(el => {
        const box = moocRoot(el);
        return box && !groups.some(g=>g.container.contains(el));
      })) return 'incomplete';
      const declared = document.body?.innerText?.match(/(?:共\s*|题量\s*[：:]?\s*)(\d+)\s*(?:道)?题/);
      if (declared && Number(declared[1]) > groups.length) return 'incomplete';
      if (!covered || ids.size > groups.length || applied.length !== groups.length) return 'incomplete';
      if (!applied.every(item=>this.verify(item.group).slice().sort().join(',')===item.picked.slice().sort().join(','))) return 'selection-changed';
      return 'complete';
    },

    /** Prefer an actual control, never a plain wrapper containing the word 提交. */
    findSubmitButton(scope) {
      const root=scope || document;
      if (root !== document && (!root.isConnected || root.ownerDocument !== document)) return null;
      U.clearQueryCache();
      const candidates=[];
      const questionGroups=this.capture();
      for (const el of U.deepQueryAll('button,a,[role="button"],input[type="submit"],input[type="button"],[onclick],.btnSubmit',12000)) {
        if (!el.isConnected || !U.isVisible(el)) continue;
        if (el.disabled || el.getAttribute('aria-disabled')==='true' || el.closest('[disabled],.disabled,[aria-disabled="true"]')) continue;
        if (el.closest('#__ca_panel_host__,[class*="comment"],[class*="discuss"],nav,aside') || el.getRootNode().host?.id==='__ca_panel_host__') continue;
        const text=(U.rawText(el) || el.value || '').replace(/\s+/g,'');
        if (!SUBMIT_TEXT.test(text)) continue;
        const form=el.form || el.closest('form');
        if (form && !questionGroups.some(g=>form.contains(g.container))) continue;
        const inside=root===document || root.contains(el) || form===root;
        // Chaoxing puts a.btnSubmit.workBtnIndex beside the question form.
        // A submit belonging to a different form (e.g. comments) is not a fallback.
        if (!inside && form && form!==root) continue;
        const score=(el.matches('.btnSubmit,.workBtnIndex')?100:0)+(inside?20:0)+(el.matches('button,input,[role="button"]')?10:0);
        candidates.push({el,score});
      }
      candidates.sort((a,b)=>b.score-a.score);
      return candidates[0]?.el || null;
    },

    submit(scope) {
      const el=this.findSubmitButton(scope);
      if (!el) return false;
      if (NS.SubmissionTracker?.prepareAutoSubmit) {
        const record=filledSubmission;
        return NS.SubmissionTracker.prepareAutoSubmit(el,()=>moocReady() && record && record===filledSubmission && record.href===location.href &&
          this.completionState(record.groups,record.applied)==='complete');
      }
      if (NS.SubmissionTracker && !NS.SubmissionTracker.begin(true)) return false;
      return U.clickEl(el);
    },

    lastSubmissionState: {submitted:false,reason:'not-ready'},
    /** Reuse only this document's filled answers when the user turns the switch on. */
    trySubmitReady() {
      const record=filledSubmission;
      const result=(reason,submitted=false)=>this.lastSubmissionState={reason,submitted};
      if (!NS.config.enabled) return result('disabled');
      if (NS.config.quizMode!=='ai') return result('manual-mode');
      if (NS.config.autoSubmitQuiz!==true) return result('switch-off');
      if (!record) return result('not-ready');
      if (!moocReady()) { forgetFilledSubmission(); return result(document.hidden ? 'mooc-hidden' : 'mooc-limit'); }
      if (record.href!==location.href || record.groups.some(g=>!g.container.isConnected)) { forgetFilledSubmission(); return result('questions-changed'); }
      if (record.clicked || NS.SubmissionTracker?.isPending() || NS.SubmissionTracker?.isSubmitted()) return result('pending');
      const valid=this.completionState(record.groups,record.applied);
      if (valid!=='complete') return result(valid);
      const firstForm=record.groups[0].container.closest('form');
      const form=firstForm && record.groups.every(g=>firstForm.contains(g.container)) ? firstForm : document;
      if (this.submit(form)) { record.clicked=true; clearTimeout(submitRetryTimer); submitRetryTimer=null; return result(NS.SubmissionTracker?.isWaiting() ? 'preparing' : 'submitted',true); }
      // Rendering the action bar may lag behind the question. Retry only if no click occurred.
      if (!submitRetryTimer && record.retries<3) {
        const delay=[1000,2000,3500][record.retries++];
        submitRetryTimer=setTimeout(()=>{
          submitRetryTimer=null;
          if (filledSubmission!==record) return;
          const state=this.trySubmitReady();
          window.dispatchEvent(new CustomEvent('ca-quiz-submit-state',{detail:state}));
        },delay);
      }
      return result(submitRetryTimer ? 'no-button' : 'button-unavailable');
    },

    /** 请求 background 代调大模型 */
    async askAI(groups, job) {
      if (job) job.check();
      const questions = groups.map((g, i) => ({
        index: i + 1,
        type: g.type,
        essay: !!g.essay,
        blankCount: (g.fields || []).length,
        stem: g.stem,
        options: g.options.map((o) => (o.letter ? o.letter + '. ' : '') + o.text),
        hasImage: !!g.hasImage,
        encrypted: this.fontEncrypted() && (g.container.matches('.font-cxsecret') || !!g.container.querySelector('.font-cxsecret')),
      }));

      if (questions.some((q) => q.hasImage || q.encrypted) && NS.QuestionCapture) {
        const caps = await NS.QuestionCapture.capabilities();
        if (caps.vision) {
          for (let i = 0; i < groups.length; i += 1) {
            if (job) job.check();
            const q = questions[i];
            if (!q.hasImage && !q.encrypted) continue;
            try {
              const text = '正在读取第 ' + (groups[i].number || i + 1) + ' 题图片（' + (i + 1) + '/' + groups.length + '）';
              if (window.top === window.self) NS.ui && NS.ui.log(text);
              else globalThis.CASitePolicy.post(window.top, { __ca: 1, kind: 'log', text });
              q.images = await NS.QuestionCapture.capture(groups[i], job);
              if (job) job.check();
              q.visualReady = true;
              groups[i].visualReady = true;
            } catch (err) { q.captureError = err.message; }
          }
        }
      }
      if (job) job.check();
      return new Promise((resolve, reject) => {
        try {
          chrome.runtime.sendMessage({ type: 'CA_ASK', payload: { questions }, requestId: job && job.id }, (res) => {
            if (job && !job.isCurrent()) { reject(cancelledError()); return; }
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
              return;
            }
            if (!res || !res.ok) {
              reject(new Error((res && res.error) || '接口无响应'));
              return;
            }
            const answers = res.data && Array.isArray(res.data.answers) ? res.data.answers : [];
            resolve(answers);
          });
        } catch (err) {
          reject(new Error('扩展后台不可用：' + err.message));
        }
      });
    },

    /** 只取答案、不碰页面：给「AI 出答案、用户自己填」模式用 */
    async askOnly(prepared) {
      const groups = prepared || this.capture();
      if (!groups.length) return { ok: false, reason: 'no-question' };

      const job = beginJob(groups);
      try {
        const answers = await this.askAI(groups, job);
        job.check();
        return { ok: true, groups, answers };
      } catch (err) {
        return { ok: false, cancelled: !!err.cancelled, reason: err.cancelled ? 'stale' : 'api', error: err.message, groups };
      } finally { finishJob(job); }
    },

    /** 自动作答主流程 */
    async solveAuto(prepared) {
      if(NS.SubmittedReview?.isReviewed())return {ok:false,reason:'already-submitted'};
      const groups = prepared || this.capture();
      if (!groups.length) return { ok: false, reason: 'no-question' };

      const job = beginJob(groups);
      let answers;
      try {
        answers = await this.askAI(groups, job);
        job.check();
        if (mooc) return await fillMooc(this,groups,answers,job);
      } catch (err) {
        return { ok: false, cancelled: !!err.cancelled, reason: err.cancelled ? 'stale' : 'api', error: err.message, groups };
      } finally { finishJob(job); }

      const applied = [];
      groups.forEach((group, i) => {
        const item = answers.find((a) => Number(a.index) === i + 1) || {};
        const picked = this.fill(group, String(item.answer || ''));
        if (picked.length) applied.push({ index: i + 1, picked, group });
      });

      if (!applied.length) return { ok: false, reason: 'no-match', groups, answers };

      // 点击是异步生效的，等一下再校验；点了但没选中的，改点选项容器补一次
      await U.sleep(250);
      if (!job.documentCurrent()) return { ok: false, cancelled: true, reason: 'stale' };
      applied.forEach((item) => {
        if (this.verify(item.group).length) return;
        item.group.options.forEach((opt) => {
          if (item.picked.indexOf(opt.letter || '') >= 0 && opt.el) U.clickEl(opt.el);
        });
      });

      // 整页作业的「提交」在页面底部，作用域放宽到整个文档
      await U.sleep(250);
      if (!job.documentCurrent()) return { ok: false, cancelled: true, reason: 'stale' };
      const complete = this.completionState(groups,applied) === 'complete';
      filledSubmission={href:location.href,groups,applied,clicked:false,retries:0};
      const submission=this.trySubmitReady();
      return { ok:true,applied,submitted:submission.submitted,submitReason:submission.reason,complete,groups,answers };
    },

    /** 供 UI 展示的精简题目描述 */
    describe(groups) {
      return groups.map((g, i) => {
        const opts = g.options.map((o) => (o.letter ? o.letter + '. ' : '') + o.text).join('\n');
        return `${i + 1}. [${g.type === 'multi' ? '多选' : '单选'}] ${g.stem}\n${opts}`;
      }).join('\n\n');
    },
  };

  NS.QuizSolver = solver;
})();
