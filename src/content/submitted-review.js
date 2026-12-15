/** Recover successful course submissions when the work iframe reloads its graded view. */
(function () {
  'use strict';
  if (globalThis.CAuto?.SiteScope && !globalThis.CAuto.SiteScope.eligible) return;
  const NS=globalThis.CAuto,U=NS.utils;
  if(NS.SubmittedReview)return;
  const QUESTIONS='.TiMu,.questionLi,.question,.question-item,.questionItem,.question-box,[data-question-id]';
  const links=new Map(),accepted=new Set();
  let own=null,cache={href:'',at:0,value:null};
  function context(address){
    try{const url=new URL(address,location.href),p=new Map(Array.from(url.searchParams,([k,v])=>[k.toLowerCase(),v]));
      return{course:p.get('courseid')||'',chapter:p.get('chapterid')||p.get('knowledgeid')||'',answer:p.get('workanswerid')||'',path:url.pathname};
    }catch(_){return{course:'',chapter:'',answer:'',path:''};}
  }
  function evidence(){
    const now=Date.now();
    if(cache.href===location.href&&now-cache.at<250)return cache.value;
    const c=context(location.href);let value=null;
    // submit=true alone is not evidence. This is the platform's explicit graded endpoint.
    if(/\/work\/selectWorkQuestionYiPiYue\/?$/i.test(c.path)&&/查看已批阅作业|已批阅作业/.test(document.title)&&
      [c.course,c.chapter,c.answer].every(v=>/^\d{1,32}$/.test(v))&&document.querySelector(QUESTIONS)){
      const editable=Array.from(document.querySelectorAll(QUESTIONS)).some(root=>Array.from(root.querySelectorAll('input:not([type="hidden"]),textarea,[contenteditable="true"]')).some(el=>U.isVisible(el)&&!el.disabled&&!el.readOnly));
      const submit=Array.from(document.querySelectorAll('button,a,[role="button"],input[type="submit"],input[type="button"]')).some(el=>
        U.isVisible(el)&&!el.disabled&&/^(提交|提交答案|提交作业|交卷|确认提交)$/.test((U.rawText(el)||el.value||'').replace(/\s+/g,'')));
      if(!editable&&!submit)value={course:c.course,chapter:c.chapter,answer:c.answer};
    }
    cache={href:location.href,at:now,value};return value;
  }
  const idFor=m=>'review:'+m.course+':'+m.chapter+':'+m.answer;
  const valid=m=>m&&[m.course,m.chapter,m.answer].every(v=>typeof v==='string'&&/^\d{1,32}$/.test(v));
  function matchesContext(meta,address){const c=context(address);return(!c.course||c.course===meta.course)&&(!c.chapter||c.chapter===meta.chapter)&&(!c.answer||c.answer===meta.answer);}
  function send(target,action,id,meta){try{globalThis.CASitePolicy.post(target, {__caReview:1,action,id,meta});}catch(_){}}
  function current(link){return link.href===location.href&&link.frame.isConnected&&link.frame.contentWindow===link.source&&link.src===link.frame.src;}
  function acknowledge(source,id){send(source,'accepted',id);}
  function clearPresence(){
    if(window===window.top)NS.ui.setQuestionPresence(false);
    else try{globalThis.CASitePolicy.post(window.top, {__ca:1,kind:'quiz-presence',active:false});}catch(_){}
  }
  const previous=NS.SubmissionTracker.isSubmitted.bind(NS.SubmissionTracker);
  NS.SubmissionTracker.isReviewed=()=>!!evidence();
  NS.SubmissionTracker.isSubmitted=()=>!!evidence()||previous();
  NS.SubmittedReview={
    isReviewed:()=>!!evidence(),
    report(){
      const meta=evidence();if(!meta||!NS.config.enabled)return;
      const id=idFor(meta);
      if(!own||own.href!==location.href||own.id!==id){
        own={id,meta,href:location.href,acked:false,until:Date.now()+60000};
        NS.QuizSolver.cancelPending();
        NS.QuizSolver.lastSubmissionState={reason:'reviewed',submitted:true};
        clearPresence();
      }
      if(!own.acked&&Date.now()<own.until&&window!==window.top)send(window.parent,'complete',id,meta);
    },
    inspect:()=>({reviewed:!!evidence(),acknowledged:!!own?.acked,relays:links.size}),
  };
  window.addEventListener('message',event=>{
    if (!globalThis.CASitePolicy?.samePlatform(event.origin, location.href) || event.source === window) return;
    if (NS.SiteScope && !NS.SiteScope.active) return;
    const data=event.data;if(!data||data.__caReview!==1||typeof data.id!=='string'||data.id.length>120)return;
    if(event.source===window.parent&&window!==window.top&&data.action==='accepted'){
      if(own?.id===data.id&&own.href===location.href){own.acked=true;clearPresence();}
      const link=links.get(data.id);if(link&&current(link)){acknowledge(link.source,data.id);links.delete(data.id);}
      return;
    }
    if(data.action!=='complete'||!valid(data.meta)||data.id!==idFor(data.meta))return;
    const frame=Array.from(document.querySelectorAll('iframe')).find(el=>el.contentWindow===event.source);
    if(!frame||!NS.Navigator.isCourseContentFrame(frame)||!matchesContext(data.meta,location.href)||!matchesContext(data.meta,frame.src))return;
    for(const[id,link]of links)if(!current(link)||Date.now()-link.at>60000)links.delete(id);
    if(window===window.top){
      const c=context(location.href);
      if(!NS.config.enabled||!/\/mycourse\/studentstudy\/?$/i.test(c.path)||!c.course||!c.chapter)return;
      acknowledge(event.source,data.id);
      const token=location.href+'|'+data.id;
      if(accepted.has(token))return;
      accepted.add(token);if(accepted.size>50)accepted.delete(accepted.values().next().value);
      window.dispatchEvent(new CustomEvent('ca-quiz-submitted',{detail:{id:data.id,kind:'page',reviewed:true}}));
    }else{
      if(links.size>=50&&!links.has(data.id))return;
      links.set(data.id,{source:event.source,frame,src:frame.src,href:location.href,at:Date.now()});
      send(window.parent,'complete',data.id,data.meta);
    }
  });
  window.addEventListener('pagehide',()=>{own=null;links.clear();});
})();
