/** Drive ordinary viewer controls and scroll the selected document; completion still comes from the platform. */
(function () {
  'use strict';
  if (globalThis.CAuto?.SiteScope && !globalThis.CAuto.SiteScope.eligible) return;
  const NS=globalThis.CAuto,U=NS.utils;
  if(NS.Reader)return;
  const top=window===window.top,started=Date.now();
  const EXCLUDE='nav,aside,header,footer,[role="navigation"],[class*="toolbar"],[class*="catalog"],[class*="comment"],[class*="discuss"],#__ca_panel_host__';
  let granted=false,grantKey='',holdUntil=0,session=null;
  let state={active:false,local:false,phase:'idle',steps:0,launches:0,atBottom:false};
  function post(target,data){try{globalThis.CASitePolicy.post(target, {__caRead:1,...data});}catch(_){}}
  function content(){return Array.from(document.querySelectorAll('canvas,img,object,embed,[data-page-number],.pdf-page')).filter(el=>{
    if(!U.isVisible(el)||el.closest(EXCLUDE))return false;const r=el.getBoundingClientRect();return r.width>=200&&r.height>=100;
  });}
  function control(pattern){return Array.from(document.querySelectorAll('button,a,[role="button"]')).find(el=>
    U.isVisible(el)&&!el.disabled&&!el.closest('[disabled],.disabled,[aria-disabled="true"]')&&!el.hasAttribute('download')&&el.getAttribute('target')!=='_blank'&&
    pattern.test((el.getAttribute('aria-label')||el.getAttribute('title')||U.rawText(el)).replace(/\s+/g,'')));}
  function scrollable(pages){
    const options=new Set();
    for(const page of pages){
      for(let el=page.parentElement;el&&el!==document.documentElement;el=el.parentElement){
        const style=getComputedStyle(el);
        if(!el.closest(EXCLUDE)&&U.isVisible(el)&&el.clientWidth>=240&&el.clientHeight>=150&&el.scrollHeight>el.clientHeight+4&&/auto|scroll|overlay/.test(style.overflowY)){options.add(el);break;}
      }
    }
    const root=document.scrollingElement;
    if(!options.size&&root&&root.scrollHeight>root.clientHeight+4)options.add(root);
    return Array.from(options).sort((a,b)=>{
      const score=el=>pages.filter(page=>el.contains(page)).length*100000+el.clientWidth*el.clientHeight;
      return score(b)-score(a);
    })[0]||null;
  }
  function pageKey(pages){
    const number=document.querySelector('#pageNumber,input[aria-label*="页码"],input[name*="page"],.page-number,.pageNum');
    return pages.map(el=>el.getAttribute('src')||el.getAttribute('data-page-number')||el.id).join('|')+'|'+(number?(number.value||U.rawText(number)):'');
  }
  function step(key){
    const now=Date.now();
    if(!NS.MaterialTasks.isReaderPage()){state={active:true,local:true,phase:'unsupported-viewer',steps:0,launches:0,atBottom:false};return;}
    if(!session||session.key!==key){session={key,started:now,next:now+700,steps:0,launches:0,activated:false,waiting:0,lastNext:null};}
    state={active:true,local:true,phase:state.local?state.phase:'reading',steps:session.steps,launches:session.launches,atBottom:state.local&&state.atBottom};
    if(document.hidden){state.phase='background';return;}
    if(now<holdUntil){state.phase='user-paused';return;}
    if(now-session.started>600000){state.phase='needs-manual';return;}
    if(now<session.next)return;
    session.next=now+2000;state.phase='reading';state.atBottom=false;
    const pages=content();
    if(!pages.length){
      const button=control(/^(开始阅读|点击阅读|阅读文档|打开文档|进入阅读|立即阅读)$/);
      if(button&&session.launches===0){session.launches++;state.launches=session.launches;U.clickEl(button);state.phase='opening';}
      else state.phase='waiting-content';
      return;
    }
    if(!session.activated){
      session.activated=true;
      const page=pages.find(el=>!el.closest('a,button,[role="button"],[contenteditable="true"]'));
      if(page){try{page.focus({preventScroll:true});page.click();}catch(_){}}
    }
    const target=scrollable(pages);
    if(target){
      const bottom=Math.max(0,target.scrollHeight-target.clientHeight);
      if(target.scrollTop<bottom-3){
        const before=target.scrollTop;
        target.scrollTop=Math.min(bottom,before+Math.max(100,Math.floor(target.clientHeight*0.65)));
        if(target.scrollTop>before){session.steps++;session.waiting=0;state.steps=session.steps;return;}
      }
    }
    const signature=pageKey(pages),next=control(/^(下一页|下一张|nextpage)$/i);
    if(next&&(!session.lastNext||session.lastNext.button!==next||session.lastNext.signature!==signature)){
      session.lastNext={button:next,signature};U.clickEl(next);session.steps++;state.steps=session.steps;state.phase='turning-page';return;
    }
    state.atBottom=true;if(!session.waiting)session.waiting=now;
    state.phase=now-session.waiting>60000?'needs-manual':'waiting-platform';
  }
  NS.Reader={
    version:chrome.runtime.getManifest?.()?.version || '',
    update(summary,children){
      const material=summary.material,target=NS.MaterialTasks?.readTarget();
      const controller=NS.controller?.state;
      const rootAllowed=top&&/\/mycourse\/studentstudy\/?$/i.test(location.pathname)&&Date.now()-started>=1500&&
        !controller?.busy&&!controller?.hwBusy&&!controller?.quizTrying&&!NS.ui.hasQuestions();
      const active=NS.playbackEnabled()&&NS.config.autoReadMaterials!==false&&(top?rootAllowed:granted&&grantKey===material?.key)&&
        material?.count>0&&material.pending&&material.ready&&!material.blocked&&!summary.pending;
      for(const frame of Array.from(document.querySelectorAll('iframe'))){
        if(!NS.Navigator.isCourseContentFrame(frame))continue;
        const child=children.get(frame.contentWindow);
        post(frame.contentWindow,{kind:'grant',allowed:!!(active&&target?.frame===frame),key:child?.material?.key||''});
      }
      if(active&&target?.local)step(material.key);
      else state={...state,active:!!active,local:false,phase:active?'routing':NS.config.autoReadMaterials===false?'off':'idle'};
    },
    inspect:()=>({...state}),
  };
  window.addEventListener('message',event=>{
    if (!globalThis.CASitePolicy?.samePlatform(event.origin, location.href) || event.source === window) return;
    if (NS.SiteScope && !NS.SiteScope.active) return;
    const data=event.data;
    if(top||event.source!==window.parent||!data||data.__caRead!==1||data.kind!=='grant')return;
    granted=data.allowed===true;grantKey=typeof data.key==='string'?data.key:'';
  });
  const pause=event=>{if(event.isTrusted)holdUntil=Date.now()+10000;};
  document.addEventListener('wheel',pause,{capture:true,passive:true});
  document.addEventListener('pointerdown',pause,true);
  document.addEventListener('keydown',pause,true);
})();
