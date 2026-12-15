/**
 * navigator.js — 任务点跳转层
 * 职责：定位「下一节 / 下一个任务点」并点击，随后确认页面确实切换到新内容。
 * 策略优先级：
 *   1. 文案匹配（下一节、继续学习、next…）+ 空间距离打分；
 *   2. 章节列表兜底：找高亮项的下一个兄弟节点。
 */
(function () {
  'use strict';
  if (globalThis.CAuto?.SiteScope && !globalThis.CAuto.SiteScope.eligible) return;

  const NS = globalThis.CAuto;
  const U = NS.utils;
  if (NS.Navigator) return;

  const EXCLUDE = 'nav,aside,header,footer,[role="navigation"],[class*="catalog"],[class*="Catalog"],[class*="comment"],[class*="Comment"],[class*="note"],[class*="Note"],[class*="discuss"],[class*="Discuss"],[class*="chat"],[class*="Chat"],#__ca_panel_host__';
  const EMPTY_TEXT = /^(?:(?:本|该|此)章节)?暂(?:时)?无(?:课程|章节|学习)?内容[。.!！]?$/;
  let emptyCache = { at: 0, href: '', value: null };
  const navigator = {
    isCourseContentFrame(frame) {
      if (!U.isVisible(frame) || frame.closest(EXCLUDE)) return false;
      const address = (frame.getAttribute('src') || '') + ' ' + (frame.id || '');
      return !/javascript:|ueditor|reportFrame|voteIframe|comment|discuss|notes?\//i.test(address);
    },
    inspectEmptyChapter(force) {
      if (!force && emptyCache.href === location.href && Date.now() - emptyCache.at < 700) return emptyCache.value;
      const body = document.body;
      const relevant = (el) => U.isVisible(el) && !el.closest(EXCLUDE);
      const heading = document.querySelector('#chapterTitle,.chapter-title,.chapterTitle,h1,h2');
      const title = heading ? U.rawText(heading) : '';
      const labels = body ? Array.from(body.querySelectorAll('span,div,p,h1,h2,label')).filter((el) =>
        el.childElementCount <= 2 && relevant(el) && U.rawText(el).length <= 100) : [];
      const marker = labels.find((el) => EMPTY_TEXT.test(U.rawText(el)));
      const loading = body && Array.from(body.querySelectorAll('[aria-busy="true"],.loading,.loader,.loading-mask,.el-loading-mask')).some(relevant);
      const error = labels.some((el) => /加载失败|加载出错|网络异常|网络错误|请求失败|登录失效|登录过期|请先登录|请重新登录|访问受限|验证码|正在加载|加载中/.test(U.rawText(el)));
      const activity = body && Array.from(body.querySelectorAll('video,audio,canvas,object,embed,.ans-job-icon,[data-task-status],[title*="任务点"],.TiMu,.questionLi,[qid],input[type="radio"],input[type="checkbox"],input[type="password"],textarea,[contenteditable="true"]')).some(relevant);
      const material = body && Array.from(body.querySelectorAll('article,p,[class*="richtext"],[class*="richText"]')).some((el) =>
        relevant(el) && !EMPTY_TEXT.test(U.rawText(el)) && U.rawText(el).length > 20);
      const imageMaterial = !marker && body && Array.from(body.querySelectorAll('img')).some((el) => {
        if (!relevant(el)) return false;
        const r=el.getBoundingClientRect(); return r.width > 180 && r.height > 90;
      });
      const card=/\/knowledge\/cards\/?$/i.test(location.pathname);
      const text=body&&typeof body.innerText==='string'?body.innerText.trim():'';
      const visibleFrames=body&&Array.from(body.querySelectorAll('iframe')).some(frame=>this.isCourseContentFrame(frame));
      const blank=card&&!text&&!visibleFrames&&!activity&&!material&&!imageMaterial&&!loading&&!error;
      const result = { empty: !!marker||blank, reason:marker?'empty-label':blank?'blank-course-card':'content', ready: document.readyState === 'complete' && !loading,
        blocked: !!(loading || error || activity || material || imageMaterial),
        key: location.href + '|' + title };
      emptyCache = { at: Date.now(), href: location.href, value: result };
      return result;
    },
    /** Plain learning objectives have no attachment task to finish. */
    inspectIntroChapter() {
      const chapter=new URL(location.href).searchParams.get('chapterId');
      const row=chapter?document.getElementById('cur'+chapter):document.querySelector('.posCatalog_select.posCatalog_active');
      const label=U.rawText(row?.querySelector('.posCatalog_name')||row);
      const heading=U.rawText(document.querySelector('#chapterTitle,.chapter-title,.chapterTitle,h1,h2'));
      const intro=/学习目标|学习目的|本章导学|章节导学|课程简介|章节简介|学习要求/.test(heading+' '+label);
      const text=[],seen=new Set();let blocked=false,ready=true,hasText=false;
      const excluded=EXCLUDE+',#prevNextFocus,[class*="toolbar"]';
      const relevant=el=>U.isVisible(el)&&!el.closest(excluded);
      const visit=(doc,card=false)=>{
        if(!doc||seen.has(doc)){blocked=true;return;}seen.add(doc);
        ready=ready&&doc.readyState==='complete';
        const controls=doc.querySelectorAll('video,audio,canvas,object,embed,.TiMu,.questionLi,[qid],input,textarea,[contenteditable="true"],.ans-job-icon,[data-task-status],[title*="任务点"],[aria-busy="true"],.loading,.loader,.loading-mask');
        if(Array.from(controls).some(relevant))blocked=true;
        if(card&&Array.from(doc.querySelectorAll('button,a,[role="button"]')).some(el=>relevant(el)&&/^(开始|进入|打开|阅读|完成|提交|确认|签到|下一页)/.test(U.rawText(el))))blocked=true;
        const labels=Array.from(doc.querySelectorAll('p,span,li,h1,h2,h3,div')).filter(el=>el.childElementCount===0&&relevant(el)).map(U.rawText).filter(Boolean);
        if(labels.some(value=>value.length<100&&/加载中|正在加载|加载失败|网络异常|网络错误|请先登录|登录失效|验证码/.test(value)))blocked=true;
        if(card&&labels.length){hasText=true;text.push(...labels.slice(0,12));}
        for(const frame of Array.from(doc.querySelectorAll('iframe')).filter(el=>this.isCourseContentFrame(el))){
          try{visit(frame.contentDocument,/\/knowledge\/cards(?:[/?]|$)/i.test(frame.src));}catch(_){blocked=true;}
        }
      };
      if(intro)visit(document);
      return{eligible:!!(intro&&hasText&&ready&&!blocked),key:location.href+'|'+heading+'|'+text.join('|'),heading,blocked,ready};
    },

    /** 采集当前页面快照，用于判断点击后是否真的发生了跳转 */
    snapshot() {
      const v = NS.VideoWatcher.video;
      return {
        href: location.href,
        title: document.title,
        chapterHeading: U.rawText(document.querySelector('#chapterTitle,.chapter-title,.chapterTitle,h1,h2')),
        frames: Array.from(document.querySelectorAll('iframe')).filter((frame) => this.isCourseContentFrame(frame)).map((frame) => frame.src || ''),
        videoEl: v || null,
        src: v ? v.currentSrc || v.src || '' : '',
        duration: v && isFinite(v.duration) ? v.duration : 0,
      };
    },

    /** 跳转判据：URL / 标题 / 视频源 / 视频时长任一变化即视为切换成功 */
    changed(before) {
      if (!before) return false;
      if (location.href !== before.href) return true;
      if (document.title !== before.title) return true;
      if (before.chapterHeading !== undefined && U.rawText(document.querySelector('#chapterTitle,.chapter-title,.chapterTitle,h1,h2')) !== before.chapterHeading) return true;
      if (before.frames && JSON.stringify(Array.from(document.querySelectorAll('iframe')).filter((frame) => this.isCourseContentFrame(frame)).map((frame) => frame.src || '')) !== JSON.stringify(before.frames)) return true;

      const v = NS.VideoWatcher.video;
      if (!v) return false;
      if (before.videoEl && v !== before.videoEl) return true;

      const src = v.currentSrc || v.src || '';
      if (src && before.src && src !== before.src) return true;
      if (v.duration && before.duration && Math.abs(v.duration - before.duration) > 1) return true;
      return false;
    },

    /** Read the course catalog without changing the platform's completion state. */
    unfinishedTarget() {
      const rows = Array.from(document.querySelectorAll('.posCatalog_select'));
      if (!rows.length) return { known:false };
      const chapter = new URL(location.href).searchParams.get('chapterId') || new URL(location.href).searchParams.get('knowledgeId');
      let current = chapter ? rows.findIndex(el => el.id === 'cur'+chapter || el.dataset.chapterId === chapter) : -1;
      if (current < 0) current = rows.findIndex(el => el.classList.contains('posCatalog_active') || el.getAttribute('aria-current') === 'true');
      if (current < 0) return {known:false};
      for (const row of rows.slice(current+1)) {
        if (row.matches('[aria-disabled="true"],.disabled,.locked') || row.querySelector('.icon_lock,.icon_Unlock[title*="未解锁"],.icon_locked,[aria-disabled="true"]')) continue;
        if (row.matches('[data-status="completed"],[data-status="passed"]') || row.querySelector('.icon_Completed,[title="已完成"],[title="任务点已完成"],[data-status="completed"]')) continue;
        const el = row.querySelector('.posCatalog_name,a,button') || row;
        if (!U.isVisible(el) || el.disabled) continue;
        return {known:true,el,text:U.rawText(el)};
      }
      return {known:true,el:null};
    },
    async goNextUnfinished(videoEl, options = {}) {
      const target = this.unfinishedTarget();
      if (!target.known) return this.goNext(videoEl, {once:true,...options});
      if (!target.el) return {ok:false,reason:'no-unfinished'};
      if (options.canClick && !options.canClick()) return {ok:false,reason:'content-changed'};
      const before=this.snapshot(); U.clickEl(target.el, options);
      const changed=await U.waitFor(()=>this.changed(before),6000,200);
      return changed ? {ok:true,via:'unfinished-catalog',label:target.text} : {ok:false,reason:'click-no-effect'};
    },

    /** 文案候选：正则匹配 + 打分排序 */
    findCandidates(videoEl) {
      let re;
      try {
        re = new RegExp(NS.config.nextTextPattern, 'i');
      } catch (e) {
        re = /下一/;
      }

      // 课程页 DOM 普遍偏大（章节树+工具栏），上限放宽到 20000 个节点
      const nodes = U.deepQueryAll('a,button,[role="button"],li,span,div,i', 20000);
      const vRect = videoEl ? videoEl.getBoundingClientRect() : null;
      const vCenter = vRect ? { x: vRect.left + vRect.width / 2, y: vRect.top + vRect.height / 2 } : null;

      const seen = new Set();
      const out = [];

      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        if (seen.has(el)) continue;
        seen.add(el);
        if (el.closest('video')) continue;

        const text = U.rawText(el);
        if (!text || text.length > 20) continue;
        if (!re.test(text)) continue;

        // 排除播放器控制条区域，避免误点进度条/音量
        if (el.closest('[class*="control"],[class*="Control"],[class*="progress"],[class*="volume"],[class*="toolbar"]')) continue;

        // 只保留最内层节点，避免父容器重复计数
        const inner = el.querySelector('a,button,[role="button"]');
        if (inner && re.test(U.rawText(inner))) continue;

        if (!U.isVisible(el)) continue;

        // 禁用态的"下一节"点了没反应，提前排除
        if (el.disabled) continue;
        if (el.getAttribute('aria-disabled') === 'true') continue;
        if (typeof el.className === 'string' && /(^|[\s-])disabled([\s-]|$)/i.test(el.className)) continue;

        let score = 0;
        const tag = el.tagName.toLowerCase();
        if (tag === 'a' || tag === 'button') score += 40;
        if (el.getAttribute('role') === 'button') score += 30;

        const nt = U.normalize(text);
        if (/^(下一节|下节|下一章|下一课|下一集|下一讲|下一个|继续学习|继续观看|next)$/.test(nt)) score += 50;
        if (text.length <= 8) score += 10;
        if (typeof el.className === 'string' && /next/i.test(el.className)) score += 25;

        const rect = el.getBoundingClientRect();
        try {
          const style = window.getComputedStyle(el);
          if (style.position === 'fixed' || style.position === 'sticky') score += 25; // 悬浮导航栏更可信
        } catch (e) {
          /* 忽略 */
        }

        if (vCenter && vRect) {
          const dist = Math.hypot(rect.left + rect.width / 2 - vCenter.x, rect.top + rect.height / 2 - vCenter.y);
          score += Math.max(0, 60 - dist / 20);
          if (rect.top > vRect.bottom) score += 15; // 视频下方的"下一节"更可信
        } else if (rect.top > window.innerHeight * 0.65) {
          score += 30; // 父页面没有视频时，靠页面下部的按钮不可信度更低
        }

        out.push({ el, score, text, via: 'text' });
      }

      out.sort((a, b) => b.score - a.score);
      return out;
    },

    /** 兜底策略：章节列表里高亮项的下一个兄弟节点 */
    findActiveSibling() {
      const actives = U.deepQueryAll(
        '[class*="active"],[class*="Active"],[class*="current"],[class*="Current"],[aria-current="true"],[aria-current="step"]',
        5000
      );

      for (let i = 0; i < actives.length; i += 1) {
        const el = actives[i];
        if (!U.isVisible(el)) continue;
        if (el.closest('nav,[role="navigation"],[class*="menu"],[class*="tab"],[class*="header"]')) continue;

        const parent = el.parentElement;
        if (!parent) continue;

        const children = Array.from(parent.children);
        if (children.length < 2 || children.length > 40) continue;

        const idx = children.indexOf(el);
        const next = children[idx + 1];
        if (!next || !U.isVisible(next)) continue;

        const text = U.rawText(next);
        if (!text || text.length > 80) continue;

        return { el: next, text, via: 'sibling' };
      }
      return null;
    },

    /**
     * 执行跳转：依次点击高置信候选并等待页面变化。
     * @returns {{ok: boolean, via?: string, label?: string, reason?: string}}
     */
    async goNext(videoEl, options = {}) {
      const before = this.snapshot();
      if (globalThis.CASitePolicy?.isMooc(location.href)) {
        const next = Array.from(document.querySelectorAll('.j-next,.j-nextUnit,.j-nextLesson,.u-next,button,a,[role="button"]')).find(el =>
          U.isVisible(el) && !el.closest('aside,.disabled,[disabled],[aria-disabled="true"],.m-question,.m-discuss') &&
          /^(下一节|下一个视频|下一课时|下一讲|下一单元|下一个单元|下一课)$/.test((U.rawText(el)||el.title||el.getAttribute('aria-label')||'').trim()));
        if (!next || (options.canClick && !options.canClick())) return {ok:false,reason:'no-candidate'};
        U.clickEl(next,options);
        return {ok:!!await U.waitFor(()=>this.changed(before),6000,300),via:'mooc',label:'下一节'};
      }
      const candidates = this.findCandidates(videoEl);

      const tries = options.once ? candidates.filter((item) => /^(下一节|下节|下一章|下一课|下一个|next)$/i.test(U.rawText(item.el))).slice(0, 1) : candidates.slice(0, 3);
      const sibling = this.findActiveSibling();
      if (sibling && !options.once) tries.push(sibling); // 章节列表兜底放在最后

      if (!tries.length) return { ok: false, reason: 'no-candidate' };

      for (let i = 0; i < tries.length; i += 1) {
        const item = tries[i];
        if (options.canClick && !options.canClick()) return { ok: false, reason: 'content-changed' };
        U.clickEl(item.el, options);

        const changed = await U.waitFor(() => (this.changed(before) ? true : null), 6000, 400);
        if (changed) return { ok: true, via: item.via, label: item.text };
      }

      return { ok: false, reason: 'click-no-effect' };
    },
  };

  NS.Navigator = navigator;
})();
