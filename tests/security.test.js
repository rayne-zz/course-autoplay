'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
test('仅回环地址允许 HTTP，代理地址不改写，禁止 URL 携带凭据',()=>{
 const box={URL,chrome:{runtime:{onMessage:{addListener(){}}}}};
 vm.runInNewContext(read('src/background.js'),box);
 for(const href of ['http://localhost.invalid','http://localhost@example.test','http://127.0.0.10','https://user:pass@example.test','file:///a','https://example.test/?secret=a']) assert.throws(()=>box.endpoint(href));
 for(const host of ['localhost','127.0.0.1','[::1]'])assert.equal(box.endpoint('http://'+host+':1234/v1').local,true);
 assert.equal(box.isDeepSeek('https://example.test/deepseek/v1'),false);
 assert.equal(box.isDeepSeek('https://api.deepseek.com/v1'),true);
});
test('导出的诊断隐藏网址参数、媒体路径、题目与复合键',()=>{
 const box={URL};const src=read('src/popup/popup.js');
 vm.runInNewContext(src.slice(src.indexOf('function redactDiagnostic'),src.indexOf('const BUILD_VERSION')),box);
 const json=JSON.stringify({pageUrl:'https://example.test/course?token=SECRET#SECRET',src:'https://demo.test/SECRET.mp4',key:'https://example.test/?uid=SECRET|SECRET',text:'SECRET',title:'SECRET',nested:[{url:'https://user:SECRET@example.test/path?enc=SECRET'}]},box.redactDiagnostic);
 assert.ok(!json.includes('SECRET'));assert.ok(json.includes('example.test/course'));
});
test('默认不申请所有网址，图标和脚本齐全',()=>{
 const mf=JSON.parse(read('manifest.json'));
 assert.ok(!mf.host_permissions.some(s=>s.includes('<all_urls>')||s.includes('://*/')));
 for(const f of [...Object.values(mf.icons),...mf.content_scripts[0].js,mf.background.service_worker,mf.action.default_popup])assert.ok(fs.existsSync(path.join(__dirname,'..',f)));
});

test('跨框架答案只转发给本课程顶层，拒绝站外来源和来源不明的能力请求',()=>{
 const handlers=[],sent=[];
 const box={URL,chrome:{runtime:{id:'ext',onMessage:{addListener:fn=>handlers.push(fn)}},tabs:{sendMessage:(...args)=>sent.push(args)}}};
 vm.runInNewContext(read('src/shared/site-policy.js')+read('src/background.js')+'\n'+read('src/visual-background.js'),box);
 const sender={id:'ext',tab:{id:3,url:'https://mooc1.chaoxing.com/mycourse/studentstudy'},frameId:5,url:'https://mooc2.chaoxing.com/work/quiz'};
 const panel={type:'CA_PANEL',kind:'answers',data:[{index:1,answer:'A'}]};
 handlers[0](panel,sender,()=>{});
 handlers[0](panel,{...sender,url:'https://example.test'},()=>{});
 assert.equal(sent.length,1);assert.equal(sent[0][0],3);assert.equal(sent[0][2].frameId,0);
 let reply; handlers[1]({type:'CA_AI_CAPS'},{id:'other'},x=>reply=x);assert.equal(reply.ok,false);
});
