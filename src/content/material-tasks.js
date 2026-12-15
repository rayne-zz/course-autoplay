/** Read-only course materials contribute their own task status, independently of video playback. */
(function () {
  'use strict';
  if (globalThis.CAuto?.SiteScope && !globalThis.CAuto.SiteScope.eligible) return;
  const NS=globalThis.CAuto,U=NS.utils;
  if(NS.MaterialTasks)return;
  const READER=/\/(?:mooc-ans\/)?screen\/(?:v2\/)?file(?:_|[/?]|$)|\/ananas\/modules\/(?:pdf|book|ppt|doc|document|office|read|epub)(?:\/|$)|\.(?:pdf|epub|pptx?)(?:[?#]|$)/i;
  const EXCLUDE='nav,aside,[role="navigation"],[class*="catalog"],[class*="Catalog"],[class*="comment"],#__ca_panel_host__';
  const DONE=/^(?:(?:当前|该|此)?(?:阅读|文档|书籍)?任务点(?:已|已经)?(?:完成|通过)|已完成任务点)(?:[！!。，,.：:]|\s|$)/;
  const signatures=new WeakMap();let readTarget=null;let last={count:0,pending:false,ready:false,blocked:false,key:''};
  function visible(el){return U.isVisible(el)&&!el.closest(EXCLUDE);}
  function markerIn(scope){
    return Array.from(scope.querySelectorAll('[title],[aria-label],.ans-job-finished,[data-task-status],span,p,i,div')).find(el=>{
      if(!visible(el))return false;
      const attrs=[el.getAttribute('title'),el.getAttribute('aria-label')].filter(Boolean);
      const text=typeof el.innerText==='string'?el.innerText.replace(/\s+/g,' ').trim():U.rawText(el);
      return attrs.some(t=>DONE.test(t.trim())) || (text.length<40&&DONE.test(text)) ||
        el.classList.contains('ans-job-finished') || /^(completed|passed)$/.test(el.getAttribute('data-task-status')||'');
    })||null;
  }
  function markerCurrent(target,signature,marker){
    const before=signatures.get(target);
    const stale=!!marker&&!!before&&((before.signature!==signature&&before.marker===marker)||before.stale&&before.marker===marker);
    signatures.set(target,{signature,marker,stale});return !!marker&&!stale;
  }
  NS.MaterialTasks={
    inspect(frames,children){
      const ownPage=NS.Navigator.inspectEmptyChapter();
      const questions=NS.QuizSolver?.capture()||[];
      const quiz=questions.length>0&&!NS.SubmissionTracker?.isSubmitted();
      const work=questions.length>0||/\/(?:work|exam)(?:\/|$)/i.test(location.pathname);
      const errors=Array.from(document.querySelectorAll('p,span,div')).some(el=>el.childElementCount<=1&&visible(el)&&
        U.rawText(el).length<100&&/加载失败|加载出错|网络异常|网络错误|登录失效|登录过期|请先登录|请重新登录|访问受限|验证码/.test(U.rawText(el)));
      const media=Array.from(document.querySelectorAll('video,audio')).some(visible);
      const viewer=!work&&(READER.test(location.href)||window!==window.top&&Array.from(document.querySelectorAll('canvas,img,object,embed')).some(el=>{
        if(!visible(el))return false;const r=el.getBoundingClientRect();return r.width>=300&&r.height>=150;
      }));
      const nested=frames.filter(frame=>NS.Navigator.isCourseContentFrame(frame));
      const internal=nested.every(frame=>/^(blob:|chrome-extension:)/i.test(frame.src)||/\.(pdf|epub)(?:[?#]|$)/i.test(frame.src));
      const local=viewer&&!media&&!quiz&&(!nested.length||READER.test(location.href)&&internal);
      let count=local?1:0,pending=false,ready=ownPage.ready,blocked=quiz||errors;
      let key=location.href;readTarget=null;
      if(local){
        const marker=markerIn(document.body);
        const signature=location.href+'|'+Array.from(document.querySelectorAll('object[data],embed[src]')).map(el=>el.getAttribute('data')||el.src).join('|');
        pending=!markerCurrent(document.body,signature,marker);
        if(pending)readTarget={local:true};
      }
      for(const frame of nested){
        const stored=children.get(frame.contentWindow);
        const fresh=stored&&stored.frameSrc===(frame.src||'')&&Date.now()-stored.at<5000;
        const child=fresh?stored.material:null;
        const known=READER.test(frame.src||'')||/^(pdf|book|ppt|doc|document|office|epub)$/i.test(frame.getAttribute('data-type')||'');
        const reading=known||!!(child&&child.count>0);
        key+='|'+(frame.src||'')+'|'+(child?child.key:'loading');
        if(reading&&!local){
          const evidence=NS.TaskPoint.completionFor(frame);
          const signature=(frame.src||'')+'|'+(frame.getAttribute('data')||'');
          const done=markerCurrent(frame,signature,evidence?.el||null);
          count+=Math.max(1,child?.count||0);
          const needsReading=!done&&(!child||child.pending||!child.count);
          pending=pending||needsReading;
          if(needsReading&&!readTarget)readTarget={local:false,frame};
          blocked=blocked||!!child?.blocked;
          // Native PDF viewers cannot run content scripts, but their own completed attachment can be read.
          ready=ready&&(done||!!child?.ready);
        }else if(!local){
          ready=ready&&!!child?.ready;blocked=blocked||!!child?.blocked;
        }
      }
      last={count,pending,ready:!!ready,blocked:!!blocked,key};return last;
    },
    isReaderPage:()=>READER.test(location.href),
    readTarget:()=>readTarget,
    status:()=>({count:last.count,pending:last.pending,ready:last.ready,blocked:last.blocked}),
  };
})();
