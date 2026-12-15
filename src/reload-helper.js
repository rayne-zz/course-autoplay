/* The popup stores a short-lived explicit request before restarting the extension. */
(function () {
  'use strict';
  const key='caReloadCourse',limit=120000;
  let busy=false;
  function flush(){
    if(busy||!chrome.storage?.local?.get)return;
    busy=true;
    chrome.storage.local.get({[key]:null},result=>{
      const item=result&&result[key];
      if(!item){busy=false;return;}
      chrome.storage.local.remove(key,()=>{
        if(chrome.runtime.lastError){busy=false;return;}
        if(!Number.isInteger(item.tabId)||item.tabId<0||typeof item.url!=='string'||!/^https?:/i.test(item.url)||
          !Number.isFinite(item.at)||Date.now()-item.at>limit||Date.now()<item.at){busy=false;return;}
        if (globalThis.CASitePolicy && !globalThis.CASitePolicy.isCourseRoot(item.url)) { busy=false;return; }
        chrome.tabs.get(item.tabId,tab=>{
          if(chrome.runtime.lastError||!tab||tab.url!==item.url){busy=false;return;}
          chrome.tabs.reload(tab.id,()=>{void chrome.runtime.lastError;busy=false;});
        });
      });
    });
  }
  chrome.runtime.onInstalled?.addListener(flush);
  chrome.runtime.onStartup?.addListener(flush);
  flush();
})();
