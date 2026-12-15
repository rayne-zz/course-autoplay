'use strict';
// Runs entirely on local fixtures with mocked media/API calls, never on a course account.
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
let playwright;
try {
  playwright = require('playwright');
} catch (_) {
  try {
    playwright = require(require.resolve('playwright', { paths: [path.dirname(process.execPath)] }));
  } catch (_) {
    playwright = null;
  }
}
// 缺依赖时整组跳过，而不是让 node --test 直接崩掉
let testIndex=0;
const test = (name, fn) => {
  const [part,total] = (process.env.COURSE_TEST_SHARD || '1/1').split('/').map(Number);
  if (!(part>=1 && part<=total && Number.isInteger(total) && Number.isInteger(part))) throw Error('Invalid COURSE_TEST_SHARD');
  if (testIndex++ % total !== part-1) return;
  return nodeTest(name, { skip: playwright ? false : '未安装 playwright（npm i -D playwright 后可运行）' }, fn);
};
const root = path.join(__dirname, '..');
const source = (file) => fs.readFileSync(path.join(root, 'src', file), 'utf8');
const boot = `const attachForTest=Element.prototype.attachShadow;
Element.prototype.attachShadow=function(opts){
 const root=attachForTest.call(this,opts);
 if(this.id==='__ca_panel_host__')window.testPanel=root;
 return root;
};
window.chrome = {runtime:{onMessage:{addListener(){}},sendMessage(){}},storage:{local:{get(d,cb){cb({settings:{pollInterval:600,quizMode:'manual',navigateTimeout:1000}})},set(){}},onChanged:{addListener(){}}}};`;
// Local fixtures use two loopback origins on the same test server.
const localPolicy = source('shared/site-policy.js') + `const originalPlatform=CASitePolicy.samePlatform; CASitePolicy.samePlatform=function(a,b){
  if(originalPlatform(a,b)) return true;
  const local=u=>['localhost','127.0.0.1'].includes(u.hostname) && u.protocol==='http:';
  try { const x=new URL(a),y=new URL(b); return local(x)&&local(y)&&x.port===y.port; } catch {return false}
};`;
const base = ['shared/utils.js', 'shared/config.js', 'shared/answers.js', 'content/video-watcher.js', 'content/playback-order.js', 'content/taskpoints.js', 'content/navigator.js', 'content/quiz.js', 'content/question-capture.js', 'content/quiz-solver.js', 'content/ui.js', 'content/submission-tracker.js', 'content/submitted-review.js', 'content/material-tasks.js', 'content/reader.js'];
const mediaMock = `
for (const v of document.querySelectorAll('video')) {
 let paused = !v.hasAttribute('data-playing'), ended = false, current = 0;
 Object.defineProperties(v, {
  paused:{get:()=>paused}, ended:{get:()=>ended}, duration:{get:()=>100},
  readyState:{get:()=>4}, currentSrc:{get:()=>v.dataset.src || v.id},
  currentTime:{get:()=>current,set:t=>{current=t}},
 });
 v.play=()=>{paused=false;v.dispatchEvent(new Event('play'));return Promise.resolve()};
 v.pause=()=>{if(!paused){paused=true;v.dispatchEvent(new Event('pause'))}};
 v.finish=()=>{current=100;ended=true;paused=true;v.dispatchEvent(new Event('ended'))};
 v.changeSource=(s)=>{v.dataset.src=s;current=0;ended=false;paused=true};
}
window.navCalls=0;
`;
function scripts(code) { return '<script>' + code.replace(/<\/script/gi, '<\\/script') + '</script>'; }
const shell = (body, controller = true) => '<!doctype html><html><head><style>video{width:320px;height:180px}iframe{width:650px;height:300px}.TiMu,.questionLi{padding:8px}li{padding:4px}</style></head><body>' + body + scripts(boot + localPolicy + '\n' + mediaMock + '\n' + base.map(source).join('\n') + '\nCAuto.Navigator.goNext=async()=>{window.navCalls++;return {ok:true}};\n' + (controller ? source('content/main.js') : '')) + '</body></html>';
async function browser() {
  return playwright.chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true });
}
test('真实浏览器：混合原生/自定义/判断/简答，隐藏控件、重复 name、长题干和原题号', async () => {
  const b = await browser();
  try {
    const p = await b.newPage();
    await p.setContent(shell(`
      <div class="TiMu"><h3 class="Zy_TItle">1、【单选题】计算结果为多少？</h3><ul>
       <li><label><input style="display:none" type="radio" name="same">A. -1</label></li><li><label><input style="display:none" type="radio" name="same">B. 1</label></li></ul></div>
      <div class="TiMu"><h3 class="Zy_TItle">2、【单选题】不能跨题合并同名控件</h3><ul>
       <li><label><input type="radio" name="same">A. 甲</label></li><li><label><input type="radio" name="same">B. 乙</label></li></ul></div>
      <div class="questionLi"><h3 class="Zy_TItle">4、【多选题】选择含大写A的内容</h3><ul class="answerList">
       <li class="answerItem" onclick="this.classList.toggle('checked')"><span>A</span><span>A+B和DNA</span></li>
       <li class="answerItem" onclick="this.classList.toggle('checked')"><span>B</span><span>第二选项</span></li></ul></div>
      <div class="TiMu"><h3 class="Zy_TItle">7、【判断题】以下命题是否正确</h3><ul class="answerList"><li onclick="this.classList.toggle('checked')">对</li><li onclick="this.classList.toggle('checked')">错</li></ul></div>
      <div class="TiMu"><h3 class="Zy_TItle">9、【简答题】解释结果</h3><textarea></textarea></div>
      <div class="TiMu"><h3 class="Zy_TItle">10、【单选题】${'完整条件'.repeat(160)}最后必须保留</h3><ul class="answerList"><li>A. 甲</li><li>B. 乙</li></ul></div>
      <div class="TiMu"><h3 class="Zy_TItle">11、【单选题】如图判断<img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='30' height='30'/%3E"></h3><ul class="answerList"><li>A. 甲</li><li>B. 乙</li></ul></div>
    `, false));
    const result = await p.evaluate(() => {
      const S = CAuto.QuizSolver, g = S.capture();
      const first = S.fill(g[0], 'B');
      const multi = S.fill(g[2], 'A,B');
      const again = S.fill(g[2], 'A,B');
      const replacement = S.fill(g[2], 'B');
      return { count: g.length, numbers: g.map((x) => x.number), types: g.map((x) => x.type),
        stems: g.map((x) => x.stem), text: g[2].options[0].text, image: g[6].hasImage,
        first, firstChecked: g[0].options[1].input.checked, multi, again, replacement, chosen: S.verify(g[2]) };
    });
    assert.equal(result.count, 7);
    assert.deepEqual(result.numbers, [1, 2, 4, 7, 9, 10, 11]);
    assert.deepEqual(result.types, ['single', 'single', 'multi', 'judge', 'text', 'single', 'single']);
    assert.equal(result.text, 'A+B和DNA');
    assert.ok(result.stems[5].endsWith('最后必须保留'));
    assert.equal(result.image, true);
    assert.deepEqual(result.first, ['B']);
    assert.equal(result.firstChecked, true);
    assert.deepEqual(result.multi, ['A', 'B']);
    assert.deepEqual(result.again, ['A', 'B']);
    assert.deepEqual(result.chosen, ['B']);
  } finally { await b.close(); }
});
test('真实浏览器：漏答不借用下一题答案，部分作答不提交', async () => {
  const b = await browser();
  try {
    const p = await b.newPage();
    await p.setContent(shell([1, 2, 3].map((n) => `<div class="TiMu"><h3 class="Zy_TItle">${n}、【单选题】请选择正确答案</h3><ul class="answerList"><li onclick="this.classList.add('checked')">A. 甲</li><li onclick="this.classList.add('checked')">B. 乙</li></ul></div>`).join('') + '<button onclick="window.submitted=true">提交</button>', false));
    const r = await p.evaluate(async () => {
      CAuto.config.autoSubmitQuiz = true;
      CAuto.QuizSolver.askAI = async () => [{ index: 2, answer: 'B' }, { index: 3, answer: 'A' }];
      const result = await CAuto.QuizSolver.solveAuto();
      return { complete: result.complete, applied: result.applied.map((a) => [a.index, a.picked]), submitted: !!window.submitted };
    });
    assert.deepEqual(r.applied, [[2, ['B']], [3, ['A']]]);
    assert.equal(r.complete, false);
    assert.equal(r.submitted, false);
  } finally { await b.close(); }
});
test('真实浏览器：同页视频从第一个开始，后来已播放的视频不能抢占，结束后依次切换', async () => {
  const b = await browser();
  try {
    const p = await b.newPage();
    await p.setContent(shell('<span>任务点已完成</span><video id="v1"></video><video id="v2" data-playing style="width:900px;height:500px"></video><video id="v3"></video>'));
    await p.waitForFunction(() => CAuto.VideoWatcher.video?.id === 'v1' && !document.querySelector('#v1').paused);
    assert.equal(await p.evaluate(() => document.querySelector('#v2').paused), true);
    await p.evaluate(() => document.querySelector('#v1').finish());
    await p.waitForFunction(() => CAuto.VideoWatcher.video?.id === 'v2' && !document.querySelector('#v2').paused);
    assert.equal(await p.evaluate(() => window.navCalls), 0);
    await p.evaluate(() => document.querySelector('#v2').finish());
    await p.waitForFunction(() => CAuto.VideoWatcher.video?.id === 'v3' && !document.querySelector('#v3').paused);
    assert.equal(await p.evaluate(() => window.navCalls), 0);
    await p.evaluate(() => document.querySelector('#v3').finish());
    await p.waitForFunction(() => window.navCalls === 1, { timeout: 12000 });
    assert.equal(await p.evaluate(() => window.navCalls), 1);
  } finally { await b.close(); }
});
test('真实浏览器：跨域 iframe 视频按父页面顺序播放，全部完成才翻页', async () => {
  const b = await browser();
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const port = server.address().port;
    if (req.url === '/') res.end(shell(`<iframe src="http://localhost:${port}/one"></iframe><iframe src="http://127.0.0.1:${port}/two"></iframe>`));
    else if (req.url === '/one') res.end(shell('<video id="first"></video>'));
    else res.end(shell('<video id="second" data-playing></video>'));
  });
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const p = await b.newPage();
    await p.goto(`http://127.0.0.1:${server.address().port}/`);
    const first = p.frames().find((f) => f.url().endsWith('/one'));
    const second = p.frames().find((f) => f.url().endsWith('/two'));
    await first.waitForFunction(() => !document.querySelector('video').paused);
    assert.equal(await second.evaluate(() => document.querySelector('video').paused), true);
    await first.evaluate(() => document.querySelector('video').finish());
    await second.waitForFunction(() => !document.querySelector('video').paused);
    assert.equal(await p.evaluate(() => window.navCalls), 0);
    await second.evaluate(() => document.querySelector('video').finish());
    await p.waitForFunction(() => window.navCalls === 1, { timeout: 15000 });
    assert.equal(await first.evaluate(() => window.navCalls), 0);
    assert.equal(await second.evaluate(() => window.navCalls), 0);
  } finally { await b.close(); await new Promise((resolve) => server.close(resolve)); }
});

test('真实浏览器：题目仅有图片选项也保留 A/B/C/D，不漏整题', async () => {
  const b = await browser();
  try {
    const p = await b.newPage();
    const img = '<img width="25" height="25" src="data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'25\' height=\'25\'/%3E">';
    await p.setContent(shell('<div class="TiMu newTiMu"><div class="Zy_TItle">1【单选题】选择正确公式</div><ul class="Zy_ulTop">' + ['A','B','C','D'].map((letter) => `<li qid="405770681" role="radio"><label><span>${letter}</span></label><a>${img}</a></li>`).join('') + '</ul></div>', false));
    const result = await p.evaluate(() => CAuto.QuizSolver.capture().map((g) => ({ stem:g.stem, options:g.options.map((o) => o.letter), image:g.hasImage })));
    assert.equal(result.length, 1);
    assert.deepEqual(result[0].options, ['A','B','C','D']);
    assert.equal(result[0].image, true);
  } finally { await b.close(); }
});
test('真实浏览器：不把超星的目录工具和下划线按钮当成视频任务标签', async () => {
  const b = await browser();
  try {
    const p=await b.newPage();
    await p.setContent(shell('<div class="tabCatalog"><span class="tab active">目录</span><span class="tab">讨论</span></div><div class="tabTools"><span class="spanCurrent tab">下划线</span><span class="tab">高亮</span></div>', false));
    assert.equal(await p.evaluate(() => CAuto.TaskPoint.currentGroup().length), 0);
    assert.equal(await p.evaluate(() => CAuto.TaskPoint.findNextItem()), null);
  } finally { await b.close(); }
});
test('真实浏览器：复用同一 video 换源重新播放；100% 设置不在 99.95% 提前完成', async () => {
  const b=await browser();
  try {
    const p=await b.newPage();
    await p.setContent(shell('<video id="source"></video>', false));
    const result=await p.evaluate(() => {
      const V=CAuto.VideoWatcher, v=document.querySelector('video');
      CAuto.PlaybackOrder=null;
      V.scan(true); V.hasPlayed=true; CAuto.config.completeRatio=1;
      v.currentTime=99.95; V.checkFinish(false);
      const early=V.finishedFired;
      v.finish(); V.checkFinish(true);
      const completed=V.isCompleted(v);
      v.changeSource('second-source'); V.scan(true);
      return {early,completed,doneAfterSourceChange:V.finishedFired,pending:V.hasPending()};
    });
    assert.deepEqual(result, {early:false,completed:true,doneAfterSourceChange:false,pending:true});
  } finally { await b.close(); }
});
test('真实浏览器：任务标签初始在第二个时先回第一个，顺序完成后不循环重播', async () => {
  const b=await browser();
  try {
    const p=await b.newPage();
    await p.setContent(shell('<div class="video-tabs"><span class="video-tab" onclick="selectTask(0)">视频1</span><span class="video-tab active" onclick="selectTask(1)">视频2</span></div><video id="tabvideo" data-src="task2"></video>' + scripts(`window.switches=[];window.selectTask=(index)=>{window.switches.push(index);document.querySelectorAll('.video-tab').forEach((el,i)=>el.classList.toggle('active',i===index));document.querySelector('video').changeSource('task'+(index+1));};`)));
    await p.waitForFunction(() => switches[0]===0 && !document.querySelector('video').paused);
    await p.evaluate(() => document.querySelector('video').finish());
    await p.waitForFunction(() => switches.join(',')==='0,1' && !document.querySelector('video').paused, null, {timeout:15000});
    await p.evaluate(() => document.querySelector('video').finish());
    await p.waitForFunction(() => navCalls===1, null, {timeout:15000});
    assert.deepEqual(await p.evaluate(() => switches),[0,1]);
  } finally { await b.close(); }
});
test('真实浏览器：超过旧 20000px 上限且继续增长的作业页能收集后续题目', async () => {
  const b=await browser();
  try {
    const p=await b.newPage();
    const question=(n)=>`<div class="TiMu"><div class="Zy_TItle">${n}、【单选题】懒加载识别测试题目</div><ul class="answerList"><li>A.甲</li><li>B.乙</li></ul></div>`;
    await p.setContent(shell(question(1)+question(2)+'<div style="height:22000px"></div>'));
    await p.evaluate((last) => {
      document.title='作业测试';CAuto.config.quizMode='ai';
      window.addEventListener('scroll',()=>{if(scrollY>20000&&!window.lazyAdded){window.lazyAdded=true;document.body.insertAdjacentHTML('beforeend',last)}});
      CAuto.QuizSolver.askAI=async(groups)=>{window.collected=groups.map((g)=>g.number);return groups.map((g,i)=>({index:i+1,answer:'A'}))};
      CAuto.ui.showAnswers=(rows)=>{window.answerRows=rows};
    },question(3));
    await p.waitForFunction(()=>window.collected?.length===3,null,{timeout:30000});
    assert.deepEqual(await p.evaluate(()=>collected),[1,2,3]);
    await p.waitForFunction(()=>window.answerRows?.length===3);
    assert.equal(await p.evaluate(()=>answerRows.length),3);
  } finally { await b.close(); }
});

test('真实浏览器：跨域 iframe 长题目分片截图、后台裁剪，只在内存中处理', async () => {
  const b=await browser();
  const server=http.createServer((req,res)=>{
    res.setHeader('Content-Type','text/html; charset=utf-8');
    const port=server.address().port;
    if(req.url==='/')res.end(shell(`<div style="height:1200px"></div><iframe style="width:700px;height:3200px" src="http://localhost:${port}/visual"></iframe><div style="height:1500px"></div>`,false));
    else res.end(shell('<div style="height:800px"></div><div class="TiMu" style="width:500px;height:1250px;background:rgb(0,150,0)"><h3 class="Zy_TItle">1、【单选题】截图测试：题干、公式、选项</h3><ul class="answerList"><li>A. -1</li><li>B. 1</li></ul><div style="margin-top:950px">题目底部内容</div></div><div style="height:1800px"></div>',false));
  });
  await new Promise((r)=>server.listen(0,r));
  try {
    const p=await b.newPage({viewport:{width:1200,height:800}});
    await p.exposeFunction('takeLocalTestScreenshot',async()=> 'data:image/png;base64,'+(await p.screenshot({type:'png'})).toString('base64'));
    await p.exposeFunction('cropLocalTestScreenshot',async(payload)=>p.evaluate((data)=>captureQuestionImage(data,{id:chrome.runtime.id,tab:{id:7,url:'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1'}}),payload));
    await p.goto(`http://127.0.0.1:${server.address().port}/`);
    const f=p.frames().find((item)=>item.url().endsWith('/visual'));
    await p.addScriptTag({content:source('shared/site-policy.js')+source('visual-background.js')});
    await p.evaluate(()=>{
      chrome.tabs={get:async()=>({id:7,active:true,windowId:1}),query:async()=>[{id:7}],captureVisibleTab:async()=>takeLocalTestScreenshot()};
    });
    await p.evaluate(()=>window.scrollTo(0,200));
    const beforeScroll=await p.evaluate(()=>scrollY);
    const result=await f.evaluate(async()=>{
      chrome.runtime.sendMessage=(m,cb)=>{cropLocalTestScreenshot(m.payload).then((data)=>cb({ok:true,data}),(err)=>cb({ok:false,error:err.message}))};
      const group=CAuto.QuizSolver.capture()[0];
      const images=await CAuto.QuestionCapture.capture(group);
      const sizes=[];
      for(const data of images){const bitmap=await createImageBitmap(await(await fetch(data)).blob());sizes.push([bitmap.width,bitmap.height]);bitmap.close()}
      return {count:images.length,sizes,removed:!document.querySelector('[data-ca-capture]')};
    });
    assert.equal(result.count,3);
    assert.deepEqual(result.sizes.map((size)=>size[0]),[516,516,516]);
    assert.equal(result.sizes.reduce((sum,size)=>sum+size[1],0),1266);
    assert.equal(result.removed,true);
    assert.equal(await p.evaluate(()=>scrollY),beforeScroll);
  } finally {await b.close();await new Promise((r)=>server.close(r))}
});

test('真实浏览器：旧设置迁移后自动填入，全部答完也不提交，无题后隐藏', async () => {
  const b=await browser();
  try {
    const p=await b.newPage();
    const oldBoot=boot.replace("quizMode:'manual'","quizMode:'ai',aiShowOnly:true,autoSubmitQuiz:true").replace('addListener(){}','addListener(fn){(window.runtimeListeners ||= []).push(fn)}');
    await p.setContent(shell('<div class="TiMu"><h3 class="Zy_TItle">1、【单选题】选择答案</h3><ul class="answerList"><li onclick="this.classList.add(\'checked\')">A.甲</li><li onclick="this.classList.add(\'checked\')">B.乙</li></ul></div><button onclick="window.submitted=true">提交</button>').replace(boot,oldBoot));
    await p.evaluate(()=>{document.title='作业';window.migrated={mode:CAuto.config.quizMode,showOnly:CAuto.config.aiShowOnly,submit:CAuto.config.autoSubmitQuiz};CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}]});
    await p.waitForFunction(()=>document.querySelectorAll('li.checked').length===1);
    await p.waitForFunction(()=>window.testPanel?.querySelector('.ans-list').textContent.includes('B'));
    const r=await p.evaluate(()=>({migrated,submitted:!!window.submitted,selected:document.querySelector('li.checked').textContent,visible:!document.getElementById('__ca_panel_host__').hidden,submitButton:!!window.testPanel.querySelector('[data-act="quiz-submit"]')}));
    assert.deepEqual(r,{migrated:{mode:'ai',showOnly:false,submit:false},submitted:false,selected:'B.乙',visible:true,submitButton:false});
    assert.equal(await p.locator('#__ca_panel_host__').isVisible(),true);
    await p.evaluate(()=>{document.querySelector('.TiMu').remove();document.title='视频';history.replaceState({},'','#video');(window.runtimeListeners||[]).forEach((fn)=>fn({type:'CA_AI_PROGRESS',requestId:'old',done:9,total:12}))});
    await p.waitForFunction(()=>document.getElementById('__ca_panel_host__').hidden);
    assert.equal(await p.locator('#__ca_panel_host__').isVisible(),false);
    assert.equal(await p.evaluate(()=>window.testPanel.querySelector('.ans-list').textContent),'');
    assert.equal(await p.evaluate(()=>window.testPanel.querySelector('.logs').textContent),'');
  }finally{await b.close()}
});

test('真实浏览器：仅播放视频时不显示浮层',async()=>{
  const b=await browser();try{const p=await b.newPage();await p.setContent(shell('<video id="only"></video>'));await p.waitForFunction(()=>!document.querySelector('video').paused);assert.equal(await p.evaluate(()=>{const host=document.getElementById('__ca_panel_host__');return !host||host.hidden}),true)}finally{await b.close()}
});

test('真实浏览器：接口返回前换题，旧答案不填入复用选项',async()=>{
  const b=await browser();try{
    const p=await b.newPage();await p.setContent(shell('<div class="TiMu"><h3 class="Zy_TItle">1、【单选题】旧题目</h3><ul class="answerList"><li onclick="this.classList.add(\'checked\')">A.甲</li><li onclick="this.classList.add(\'checked\')">B.乙</li></ul></div>',false));
    const r=await p.evaluate(async()=>{CAuto.QuizSolver.askAI=async()=>{await new Promise((r)=>{window.ready=r});return [{index:1,answer:'A'}]};const job=CAuto.QuizSolver.solveAuto();document.querySelector('.Zy_TItle').textContent='1、【单选题】新的题目';window.ready();const r=await job;return{cancelled:r.cancelled,selected:document.querySelectorAll('.checked').length}});
    assert.deepEqual(r,{cancelled:true,selected:0});
  }finally{await b.close()}
});

test('真实浏览器：简答和多个填空填入并触发输入事件，不提交',async()=>{
  const b=await browser();try{
    const p=await b.newPage();await p.setContent(shell('<div class="TiMu"><h3 class="Zy_TItle">1、【简答题】写出结果</h3><textarea oninput="window.inputs=(window.inputs||0)+1"></textarea></div><div class="TiMu"><h3 class="Zy_TItle">2、【填空题】两个结果</h3><input type="text"><input type="text"></div><button onclick="window.submitted=true">提交</button>',false));
    const r=await p.evaluate(async()=>{CAuto.config.autoSubmitQuiz=false;CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'结果为 -2'},{index:2,answer:'1||-1'}];const r=await CAuto.QuizSolver.solveAuto();return{complete:r.complete,submitted:!!window.submitted,events:window.inputs,values:Array.from(document.querySelectorAll('textarea,input')).map((el)=>el.value)}});
    assert.deepEqual(r,{complete:true,submitted:false,events:1,values:['结果为 -2','1','-1']});
  }finally{await b.close()}
});

test('真实浏览器：子页面的题目消失后顶层浮层隐藏',async()=>{
  const b=await browser();const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(req.url==='/'?shell(`<iframe src="http://localhost:${server.address().port}/quiz"></iframe>`):shell('<div class="TiMu"><h3 class="Zy_TItle">1、【单选题】待检查</h3><ul class="answerList"><li>A.甲</li><li>B.乙</li></ul></div>'))});await new Promise((r)=>server.listen(0,r));
  try{const p=await b.newPage();await p.goto(`http://127.0.0.1:${server.address().port}/`);await p.waitForFunction(()=>{const h=document.getElementById('__ca_panel_host__');return h&&!h.hidden});const f=p.frames().find((f)=>f.url().endsWith('/quiz'));await f.evaluate(()=>{CAuto.QuizSolver.cancelPending();document.querySelector('.TiMu').remove()});await p.waitForFunction(()=>document.getElementById('__ca_panel_host__').hidden)}finally{await b.close();await new Promise((r)=>server.close(r))}
});

test('真实浏览器：设置弹窗迁移旧偏好，自动提交默认关闭且仅 AI 模式可用',async()=>{
  const b=await browser();try{
    const p=await b.newPage();const errors=[];p.on('pageerror',(err)=>errors.push(err.message));
    await p.setContent(fs.readFileSync(path.join(root,'src/popup/popup.html'),'utf8').replace(/<script[\s\S]*?<\/script>/g,''));
    await p.addScriptTag({content:boot+'chrome.tabs={query:async()=>[]};chrome.storage.local.set=(data,cb)=>{window.saved=data;if(cb)cb()};'});
    await p.addScriptTag({content:source('shared/site-policy.js')+source('popup/popup.js')});
    await p.evaluate(()=>document.dispatchEvent(new Event('DOMContentLoaded')));
    await p.waitForFunction(()=>document.getElementById('quizMode').value==='ai');
    assert.equal(await p.locator('#autoSubmitQuiz').count(),1);
    assert.equal(await p.locator('#autoSubmitQuiz').isChecked(),false);
    assert.equal(await p.locator('#autoSubmitQuiz').isDisabled(),false);
    await p.uncheck('#autoPlay');
    assert.equal(await p.evaluate(()=>saved.settings.autoPlay),false);
    assert.equal(await p.isDisabled('#mute'),true);
    assert.equal(await p.isDisabled('#quizMode'),false);
    await p.selectOption('#quizMode','manual');
    assert.equal(await p.locator('#autoSubmitQuiz').isDisabled(),true);
    assert.deepEqual(await p.evaluate(()=>({mode:saved.settings.quizMode,submit:saved.settings.autoSubmitQuiz,showOnly:saved.settings.aiShowOnly})),{mode:'manual',submit:false,showOnly:false});
    assert.deepEqual(errors,[]);
  }finally{await b.close()}
});

test('真实浏览器：任务点 title/图标完成时切下一个视频和章节，不派发 ended',async()=>{
  const b=await browser();try{
    const p=await b.newPage();
    await p.setContent(shell('<nav><span title="任务点已完成">历史任务点</span></nav><div class="ans-attach-ct"><span id="mark1" class="ans-job-icon" style="display:inline-block;width:20px;height:20px" title="任务点未完成"></span><video id="early1"></video></div><div class="ans-attach-ct"><span id="mark2" class="ans-job-icon" style="display:inline-block;width:20px;height:20px"></span><video id="early2"></video></div>'));
    await p.waitForFunction(()=>!document.querySelector('#early1').paused);
    assert.equal(await p.evaluate(()=>navCalls),0);
    const start=Date.now();
    await p.evaluate(()=>{document.querySelector('#early1').currentTime=30;document.querySelector('#mark1').title='任务点已完成'});
    await p.waitForFunction(()=>!document.querySelector('#early2').paused,null,{timeout:3000});
    assert.ok(Date.now()-start<3000);
    assert.deepEqual(await p.evaluate(()=>({paused:document.querySelector('#early1').paused,ended:document.querySelector('#early1').ended,current:document.querySelector('#early1').currentTime,next:navCalls})),{paused:true,ended:false,current:30,next:0});
    await p.evaluate(()=>{document.querySelector('#early2').currentTime=35;document.querySelector('#mark2').classList.add('ans-job-finished')});
    await p.waitForFunction(()=>navCalls===1,null,{timeout:3000});
    assert.equal(await p.evaluate(()=>document.querySelector('#early2').ended),false);
  }finally{await b.close()}
});

test('真实浏览器：外层完成图标沿三层跨域 iframe 找到对应视频，提前换片/换章',async()=>{
  const b=await browser();
  const server=http.createServer((req,res)=>{
    res.setHeader('Content-Type','text/html; charset=utf-8');const port=server.address().port;
    if(req.url==='/')res.end(shell(`<iframe src="http://localhost:${port}/cards"></iframe>`));
    else if(req.url==='/cards')res.end(shell([1,2].map((n)=>`<div class="ans-attach-ct"><span id="done${n}" class="ans-job-icon" style="display:inline-block;width:20px;height:20px" title="任务点未完成"></span><iframe src="http://127.0.0.1:${port}/wrap${n}"></iframe></div>`).join('')));
    else if(/^\/wrap/.test(req.url))res.end(shell(`<iframe src="http://localhost:${port}/player${req.url.slice(-1)}"></iframe>`));
    else res.end(shell(`<video id="player${req.url.slice(-1)}"></video>`));
  });await new Promise((r)=>server.listen(0,r));
  try{
    const p=await b.newPage();await p.goto(`http://127.0.0.1:${server.address().port}/`);
    const card=p.frames().find((f)=>f.url().endsWith('/cards')),one=p.frames().find((f)=>f.url().endsWith('/player1')),two=p.frames().find((f)=>f.url().endsWith('/player2'));
    await one.waitForFunction(()=>!document.querySelector('video').paused);
    await one.evaluate(()=>{document.querySelector('video').currentTime=40});
    await card.evaluate(()=>{document.querySelector('#done1').title='任务点已完成'});
    await two.waitForFunction(()=>!document.querySelector('video').paused,null,{timeout:5000,polling:100});
    assert.equal(await one.evaluate(()=>document.querySelector('video').ended),false);
    assert.equal(await one.evaluate(()=>document.querySelector('video').paused),true);
    assert.equal(await p.evaluate(()=>navCalls),0);
    await two.evaluate(()=>{document.querySelector('video').currentTime=45});
    await card.evaluate(()=>{document.querySelector('#done2').classList.add('ans-job-finished')});
    await p.waitForFunction(()=>navCalls===1,null,{timeout:5000});
    assert.equal(await two.evaluate(()=>document.querySelector('video').ended),false);
  }finally{await b.close();await new Promise((r)=>server.close(r))}
});

test('真实浏览器：完成标记不会跨兄弟视频，也不会重复完成换源后的新视频',async()=>{
  const b=await browser();try{
    const p=await b.newPage();
    await p.setContent(shell('<div class="ans-attach-ct"><span id="status" class="ans-job-icon" style="display:inline-block;width:20px;height:20px" title="任务点未完成"></span><video id="reuse"></video></div><div class="ans-attach-ct"><span class="ans-job-icon ans-job-finished" style="display:inline-block;width:20px;height:20px" title="任务点已完成"></span><iframe style="display:none"></iframe></div>',false));
    await p.evaluate(()=>{CAuto.PlaybackOrder.start();CAuto.VideoWatcher.scan(true)});
    await p.waitForFunction(()=>!document.querySelector('video').paused);
    await p.waitForTimeout(700);
    assert.equal(await p.evaluate(()=>CAuto.VideoWatcher.isCompleted(document.querySelector('video'))),false);
    await p.evaluate(()=>{document.querySelector('#status').title='任务点已完成'});
    await p.waitForFunction(()=>CAuto.VideoWatcher.isCompleted(document.querySelector('video')));
    await p.evaluate(()=>{document.querySelector('video').changeSource('new-source');CAuto.VideoWatcher.scan(true)});
    await p.waitForTimeout(900);
    assert.equal(await p.evaluate(()=>CAuto.VideoWatcher.isCompleted(document.querySelector('video'))),false);
    await p.evaluate(()=>{document.querySelector('#status').title='任务点未完成'});await p.waitForTimeout(600);
    await p.evaluate(()=>{document.querySelector('#status').title='任务点已完成'});
    await p.waitForFunction(()=>CAuto.VideoWatcher.isCompleted(document.querySelector('video')));
  }finally{await b.close()}
});

test('真实浏览器：隐藏标记、完成条件说明和未完成字样不触发提前切换',async()=>{
  const b=await browser();try{
    const p=await b.newPage();await p.setContent(shell('<div class="ans-attach-ct"><span title="任务点完成条件：观看90%">完成条件</span><span style="display:none" title="任务点已完成" class="ans-job-finished">模板</span><video id="pending"></video></div>'));
    await p.waitForFunction(()=>!document.querySelector('video').paused);await p.waitForTimeout(1000);
    assert.equal(await p.evaluate(()=>CAuto.VideoWatcher.isCompleted(document.querySelector('video'))),false);assert.equal(await p.evaluate(()=>navCalls),0);
  }finally{await b.close()}
});

test('真实浏览器：视频任务点完成不会把同页待确认的 iframe 题目翻走',async()=>{
  const b=await browser();const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html;charset=utf-8');const port=server.address().port;if(req.url==='/')res.end(shell('<div class="ans-attach-ct"><span id="done" style="display:inline-block;width:20px;height:20px" title="任务点未完成"></span><video id="v"></video></div><iframe src="http://localhost:'+port+'/quiz"></iframe>'));else res.end(shell('<div class="TiMu"><h3 class="Zy_TItle">1、【单选题】待确认</h3><ul class="answerList"><li>A.甲</li><li>B.乙</li></ul></div>'))});await new Promise(r=>server.listen(0,r));
  try{const p=await b.newPage();await p.goto('http://127.0.0.1:'+server.address().port+'/');await p.waitForFunction(()=>!document.querySelector('video').paused&&CAuto.ui.hasQuestions());await p.evaluate(()=>document.querySelector('#done').title='任务点已完成');await p.waitForFunction(()=>CAuto.VideoWatcher.isCompleted(document.querySelector('video')));await p.waitForTimeout(900);assert.equal(await p.evaluate(()=>navCalls),0);assert.equal(await p.evaluate(()=>document.querySelector('video').ended),false)}finally{await b.close();await new Promise(r=>server.close(r))}
});

const realNavigationShell=(body)=>shell(body).replace('CAuto.Navigator.goNext=async()=>{window.navCalls++;return {ok:true}};','');
async function localCourse(body,run){
  const b=await browser();const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html;charset=utf-8');res.end(typeof body==='function'?body(req,server.address().port):realNavigationShell(body))});
  await new Promise((r)=>server.listen(0,r));
  try{const p=await b.newPage();await p.goto(`http://127.0.0.1:${server.address().port}/mycourse/studentstudy?chapterId=1`);await run(p,server.address().port)}finally{await b.close();await new Promise((r)=>server.close(r))}
}

test('真实浏览器：截图所示暂无内容章节自动跳过，连续空章节逐节前进一次',async()=>{
  await localCourse(`<h1>真空中的稳恒磁场</h1><div class="empty-content"><img width="240" height="160" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='240' height='160'/%3E"><p>暂无内容</p></div><button id="prevNextFocusNext" class="next" onclick="window.clicks=(window.clicks||0)+1;history.replaceState({},'', '?chapterId='+(window.clicks+1));document.querySelector('h1').textContent='第'+(window.clicks+1)+'节';if(window.clicks===2){document.querySelector('.empty-content').remove();document.body.insertAdjacentHTML('afterbegin','<video></video>')}">下一节</button>`,async(p)=>{
    await p.waitForFunction(()=>window.clicks===2,null,{timeout:12000,polling:100});
    await p.waitForTimeout(1000);
    assert.equal(await p.evaluate(()=>clicks),2);
    assert.equal(await p.evaluate(()=>new URL(location.href).searchParams.get('chapterId')),'3');
    assert.equal(await p.locator('#__ca_panel_host__').isVisible(),false);
  });
});

test('真实浏览器：嵌套跨域 iframe 内暂无内容也跳过，识别只有 iframe src 的章节切换',async()=>{
  await localCourse((req,port)=>{
    if(req.url.startsWith('/mycourse/'))return realNavigationShell(`<h1>课程章节</h1><iframe id="iframe" src="http://localhost:${port}/knowledge/cards?knowledgeId=1"></iframe><button id="prevNextFocusNext" onclick="window.clicks=(window.clicks||0)+1;document.getElementById('iframe').src='http://localhost:${port}/knowledge/cards?knowledgeId=2'">下一节</button>`);
    if(req.url.includes('knowledgeId=1'))return realNavigationShell(`<iframe src="http://127.0.0.1:${port}/empty-body"></iframe>`);
    if(req.url==='/empty-body')return realNavigationShell('<div class="empty"><p>暂无内容</p></div>');
    return realNavigationShell('<video id="next-video"></video>');
  },async(p)=>{
    await p.waitForFunction(()=>window.clicks===1,null,{timeout:11000,polling:100});
    await p.waitForTimeout(1200);
    assert.equal(await p.evaluate(()=>clicks),1);
    assert.equal(await p.evaluate(()=>new URL(location.href).searchParams.get('chapterId')),'1');
    assert.equal(await p.evaluate(()=>document.getElementById('iframe').src.includes('knowledgeId=2')),true);
  });
});

test('真实浏览器：加载中的空占位不跳过，延迟出现视频后继续留在本节',async()=>{
  await localCourse('<h1>课程章节</h1><div class="loading">正在加载</div><p>暂无内容</p><button id="prevNextFocusNext" onclick="window.clicks=(window.clicks||0)+1">下一节</button>',async(p)=>{
    await p.waitForTimeout(4300);assert.equal(await p.evaluate(()=>window.clicks||0),0);
    await p.evaluate(()=>{document.querySelector('.loading').remove();document.body.insertAdjacentHTML('afterbegin','<video></video>')});
    await p.waitForTimeout(3300);assert.equal(await p.evaluate(()=>window.clicks||0),0);
  });
});

test('真实浏览器：登录/网络错误及有题目的页面不当空章节跳走',async()=>{
  await localCourse('<h1>章节内容</h1><p>暂无内容</p><div id="error">登录失效，请重新登录</div><button id="prevNextFocusNext" onclick="window.clicks=(window.clicks||0)+1">下一节</button>',async(p)=>{
    await p.waitForTimeout(4000);assert.equal(await p.evaluate(()=>window.clicks||0),0);
    await p.evaluate(()=>{document.getElementById('error').textContent='网络异常，加载失败'});
    await p.waitForTimeout(3000);assert.equal(await p.evaluate(()=>window.clicks||0),0);
    await p.evaluate(()=>{document.getElementById('error').remove();document.body.insertAdjacentHTML('afterbegin','<div class="TiMu"><h3 class="Zy_TItle">1、【单选题】请选择答案</h3><ul class="answerList"><li>A.甲</li><li>B.乙</li></ul></div>');CAuto.QuizSolver.askAI=async()=>[]});
    await p.waitForTimeout(3300);assert.equal(await p.evaluate(()=>window.clicks||0),0);
  });
});

test('真实浏览器：侧栏暂无内容和普通网页不触发课程翻页',async()=>{
  await localCourse('<h1>学习目标</h1><article><p>本节将介绍磁场的基本性质，并通过实例讲解相关物理规律。</p></article><aside><p>暂无内容</p></aside><button id="prevNextFocusNext" onclick="window.clicks=(window.clicks||0)+1">下一节</button>',async(p)=>{
    await p.waitForTimeout(4000);assert.equal(await p.evaluate(()=>window.clicks||0),0);
    await p.goto(p.url().replace('/mycourse/studentstudy','/ordinary-page'));
    await p.evaluate(()=>{document.querySelector('article').remove();document.querySelector('aside').remove();document.body.insertAdjacentHTML('afterbegin','<p>暂无内容</p>')});
    await p.waitForTimeout(4000);assert.equal(await p.evaluate(()=>window.clicks||0),0);
  });
});

test('真实浏览器：空章节按钮无效只点一次，末页禁用下一节不点击',async()=>{
  await localCourse('<h1>空章节</h1><p>暂无内容</p><button id="prevNextFocusNext" onclick="window.clicks=(window.clicks||0)+1">下一节</button>',async(p)=>{
    await p.waitForTimeout(10500);assert.equal(await p.evaluate(()=>window.clicks||0),1);
    await p.goto(p.url()+'&last=1');
    await p.evaluate(()=>{document.getElementById('prevNextFocusNext').disabled=true});
    await p.waitForTimeout(4300);assert.equal(await p.evaluate(()=>window.clicks||0),0);
  });
});

const delayedPauseShell=(body)=>shell(body).replace("v.pause=()=>{if(!paused){paused=true;v.dispatchEvent(new Event('pause'))}};","v.pause=()=>{if(!paused){paused=true;setTimeout(()=>v.dispatchEvent(new Event('pause')),20)}};");
async function playerFrames(run){
  const b=await browser(),server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html;charset=utf-8');res.end(req.url==='/'?delayedPauseShell(`<iframe src="http://localhost:${server.address().port}/player"></iframe>`):delayedPauseShell('<div class="player"><video id="background-video"></video></div>'))});
  await new Promise(r=>server.listen(0,r));
  try{const p=await b.newPage();await p.goto(`http://127.0.0.1:${server.address().port}/`);const f=p.frames().find(f=>f.url().endsWith('/player'));await f.waitForFunction(()=>!document.querySelector('video').paused,null,{polling:100});await run(p,f)}finally{await b.close();await new Promise(r=>server.close(r))}
}

test('真实浏览器：后台消息延迟60秒仍保留播放许可和iframe队列，不自动暂停',async()=>{
  await playerFrames(async(p,f)=>{
    const child=await f.evaluate(()=>{document.querySelector('video').currentTime=30;const now=Date.now;Date.now=()=>now()+60000;CAuto.PlaybackOrder.update();return {paused:document.querySelector('video').paused,allowed:CAuto.PlaybackOrder.canPlay(document.querySelector('video'))}});
    assert.deepEqual(child,{paused:false,allowed:true});
    const parent=await p.evaluate(()=>{const now=Date.now;Date.now=()=>now()+60000;return CAuto.PlaybackOrder.update()});
    assert.equal(parent.count,1);assert.equal(parent.pending,true);
    await f.waitForTimeout(800);
    assert.equal(await f.evaluate(()=>document.querySelector('video').paused),false);
    assert.equal(await p.evaluate(()=>navCalls),0);
  });
});

test('真实浏览器：异步队列暂停不误记为手动，许可恢复后自动继续',async()=>{
  await playerFrames(async(p,f)=>{
    await f.evaluate(()=>{document.querySelector('video').currentTime=30;window.dispatchEvent(new MessageEvent('message',{source:window.parent,data:{__caOrder:1,kind:'grant',allowed:false}}));CAuto.PlaybackOrder.update()});
    await f.waitForTimeout(60);
    assert.equal(await f.evaluate(()=>CAuto.VideoWatcher.userPaused),false);
    await f.waitForFunction(()=>!document.querySelector('video').paused,null,{timeout:3000,polling:100});
    assert.equal(await f.evaluate(()=>CAuto.VideoWatcher.userPaused),false);
  });
});

test('真实浏览器：后台页面触发暂停可续播，不受暂停事件时序影响',async()=>{
  const b=await browser();try{
    const p=await b.newPage();await p.setContent(delayedPauseShell('<div class="player"><video id="v"></video></div>'));
    await p.waitForFunction(()=>!document.querySelector('video').paused);
    await p.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});const v=document.querySelector('video');v.currentTime=30;v.pause()});
    await p.waitForFunction(()=>!document.querySelector('video').paused,null,{timeout:2000,polling:50});
    assert.equal(await p.evaluate(()=>CAuto.VideoWatcher.userPaused),false);
    await p.evaluate(()=>{const v=document.querySelector('video');CAuto.VideoWatcher.pauseForAutomation(v,'queue');v.play()});
    await p.waitForTimeout(60);
    assert.equal(await p.evaluate(()=>CAuto.VideoWatcher.userPaused),false);
  }finally{await b.close()}
});

test('真实浏览器：用户主动暂停后切到后台仍暂停，手动播放可恢复',async()=>{
  const b=await browser();try{
    const p=await b.newPage();await p.setContent(delayedPauseShell('<div class="player"><video id="v"></video><button id="manual-pause" aria-label="暂停" onclick="document.querySelector(\'video\').pause()">暂停</button><button id="manual-play" aria-label="播放" onclick="document.querySelector(\'video\').play()">播放</button></div>'));
    await p.waitForFunction(()=>!document.querySelector('video').paused);
    await p.evaluate(()=>{document.querySelector('video').currentTime=30;document.getElementById('manual-pause').addEventListener('click',()=>CAuto.PlaybackOrder.update())});
    await p.click('#manual-pause');
    await p.waitForFunction(()=>CAuto.VideoWatcher.userPaused&&document.querySelector('video').paused);
    await p.evaluate(()=>Object.defineProperty(document,'hidden',{configurable:true,get:()=>true}));
    await p.waitForTimeout(800);
    assert.equal(await p.evaluate(()=>document.querySelector('video').paused),true);
    await p.click('#manual-play');await p.waitForFunction(()=>!document.querySelector('video').paused);
  }finally{await b.close()}
});

test('真实浏览器：后台题目弹窗造成的暂停不被强行恢复播放',async()=>{
  const b=await browser();try{
    const p=await b.newPage();await p.setContent(delayedPauseShell('<video id="v"></video><button onclick="window.submitted=true">提交</button>'));
    await p.waitForFunction(()=>!document.querySelector('video').paused);
    await p.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});CAuto.QuizSolver.askAI=async()=>[];document.body.insertAdjacentHTML('afterbegin','<div class="TiMu"><h3 class="Zy_TItle">1、【单选题】请选择答案</h3><ul class="answerList"><li>A.甲</li><li>B.乙</li></ul></div>');CAuto.utils.clearQueryCache();const v=document.querySelector('video');v.currentTime=30;v.pause()});
    await p.waitForTimeout(800);
    assert.equal(await p.evaluate(()=>document.querySelector('video').paused),true);
    assert.equal(await p.evaluate(()=>!!window.submitted),false);
    await p.evaluate(()=>{document.querySelector('.TiMu').remove();CAuto.utils.clearQueryCache()});
    await p.waitForFunction(()=>!document.querySelector('video').paused,null,{timeout:3000,polling:100});
  }finally{await b.close()}
});

const submitQuestion='<div class="TiMu"><h3 class="Zy_TItle">1、【单选题】选择答案</h3><ul class="answerList"><li onclick="this.classList.add(\'checked\')">A.甲</li><li onclick="this.classList.add(\'checked\')">B.乙</li></ul></div>';
const submitCatalog=`<aside><div class="posCatalog_select posCatalog_active" id="cur1"><a class="posCatalog_name">当前测验</a></div><div class="posCatalog_select" id="cur2"><i class="icon_Completed"></i><a class="posCatalog_name" onclick="window.completedClicks=(window.completedClicks||0)+1">已完成页</a></div><div class="posCatalog_select" id="cur3"><a class="posCatalog_name" onclick="window.targetClicks=(window.targetClicks||0)+1;history.replaceState({},'','?chapterId=3');document.querySelector('h1').textContent='未完成页'">未完成页</a></div></aside>`;
test('真实浏览器：自动提交仅在开关开启且全部选中核验后执行一次',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(shell(submitQuestion+'<button onclick="window.submitCount=(window.submitCount||0)+1">提交</button>',false));
 const r=await p.evaluate(async()=>{CAuto.config.autoSubmitQuiz=true;CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];const a=await CAuto.QuizSolver.solveAuto();const c=await CAuto.QuizSolver.solveAuto();return {complete:a.complete,submitted:a.submitted,second:c.submitted,count:window.submitCount,selected:document.querySelector('.checked').textContent}});
 assert.deepEqual(r,{complete:true,submitted:true,second:false,count:1,selected:'B.乙'});
 }finally{await b.close()}
});
test('真实浏览器：有不支持的题、答案未选中、通用保存按钮时不自动提交',async()=>{
 const b=await browser();try{const p=await b.newPage();
 for(const extra of ['<div class="TiMu"><h3>2、【连线题】无法识别的额外题目</h3></div>','']){
 await p.goto('about:blank');
 await p.setContent(shell(submitQuestion+extra+'<button onclick="window.submitCount=(window.submitCount||0)+1">保存</button>',false));
 const r=await p.evaluate(async()=>{CAuto.config.autoSubmitQuiz=true;CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];const a=await CAuto.QuizSolver.solveAuto();return {submitted:a.submitted,count:window.submitCount||0}});assert.equal(r.submitted,false);assert.equal(r.count,0);
 }
 await p.goto('about:blank');
 await p.setContent(shell(submitQuestion.replaceAll('this.classList.add(\'checked\')','void 0')+'<button onclick="window.submitCount=1">提交</button>',false));
 assert.equal(await p.evaluate(async()=>{CAuto.config.autoSubmitQuiz=true;CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];return !!(await CAuto.QuizSolver.solveAuto()).submitted}),false);
 }finally{await b.close()}
});
test('真实浏览器：提交后等待成功，再跳过已完成目录页；重复成功只跳一次',async()=>{
 await localCourse('<h1>测验</h1>'+submitCatalog+submitQuestion+'<div id="ack"></div><button id="submit" onclick="window.submitCount=(window.submitCount||0)+1">提交</button>',async p=>{
 await p.evaluate(()=>{CAuto.config.quizMode='manual'});await p.click('#submit');await p.waitForTimeout(650);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 await p.evaluate(()=>document.querySelector('#ack').textContent='提交成功');await p.waitForFunction(()=>window.targetClicks===1);
 assert.equal(await p.evaluate(()=>window.completedClicks||0),0);await p.waitForTimeout(700);assert.equal(await p.evaluate(()=>window.targetClicks),1);
 });
});
test('真实浏览器：提交失败和旧的成功提示不会触发跳转',async()=>{
 await localCourse('<h1>测验</h1>'+submitCatalog+submitQuestion+'<p>提交成功</p><div id="ack"></div><button id="submit">提交</button>',async p=>{
 await p.evaluate(()=>CAuto.config.quizMode='manual');await p.click('#submit');await p.waitForTimeout(650);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 await p.evaluate(()=>document.querySelector('#ack').textContent='提交失败，网络错误');await p.waitForTimeout(800);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 });
});
test('真实浏览器：成功提示与题目同时消失仍跳转，没有未完成页面时停止',async()=>{
 await localCourse('<h1>测验</h1>'+submitCatalog.replace('id="cur3"','id="cur3" data-status="completed"')+submitQuestion+'<button id="submit" onclick="document.querySelector(\'.TiMu\').remove();document.body.insertAdjacentHTML(\'beforeend\',\'<p>提交成功</p>\')">提交</button><button onclick="window.nextClicks=1">下一节</button>',async p=>{
 await p.evaluate(()=>CAuto.config.quizMode='manual');await p.click('#submit');await p.waitForTimeout(1200);
 assert.deepEqual(await p.evaluate(()=>({next:window.nextClicks||0,target:window.targetClicks||0,completed:window.completedClicks||0})),{next:0,target:0,completed:0});
 });
});
test('真实浏览器：自动提交确认只点击当前提交对话框',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(shell(submitQuestion+'<button id="submit" onclick="document.querySelector(\'#confirm\').style.display=\'block\'">提交</button><div role="dialog"><p>删除笔记</p><button onclick="window.wrong=true">确定</button></div><div id="confirm" role="dialog" style="display:none"><p>确定提交答案？</p><button onclick="window.confirmed=true;this.parentElement.style.display=\'none\';document.body.insertAdjacentHTML(\'beforeend\',\'<p>提交成功</p>\')">确定</button></div>',false));
 await p.evaluate(async()=>{CAuto.config.autoSubmitQuiz=true;CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];await CAuto.QuizSolver.solveAuto()});
 await p.waitForFunction(()=>window.confirmed===true);assert.equal(await p.evaluate(()=>!!window.wrong),false);await p.waitForFunction(()=>CAuto.SubmissionTracker.isSubmitted());
 }finally{await b.close()}
});
test('真实浏览器：跨域测验提交成功或对应任务点完成均进入未完成页',async()=>{
 for(const marker of [false,true]){
 await localCourse((req,port)=>req.url.startsWith('/mycourse/')?realNavigationShell('<h1>测验</h1>'+submitCatalog+`<div class="ans-attach-ct"><span id="mark" style="display:inline-block;width:20px;height:20px" title="任务点未完成"></span><iframe src="http://localhost:${port}/quiz"></iframe></div>`):shell(submitQuestion+'<div id="ack"></div><button id="submit">提交</button>'),async p=>{
 const f=p.frames().find(f=>f.url().endsWith('/quiz'));await f.waitForFunction(()=>!!CAuto.controller);await f.evaluate(()=>CAuto.config.quizMode='manual');await f.click('#submit');await p.waitForTimeout(400);
 if(marker)await p.evaluate(()=>document.querySelector('#mark').title='任务点已完成');else await f.evaluate(()=>document.querySelector('#ack').textContent='提交成功');
 await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:6000});assert.equal(await p.evaluate(()=>window.completedClicks||0),0);
 });}
});
test('真实浏览器：开关保存后更改其他设置及重新载入仍保持开启',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(fs.readFileSync(path.join(root,'src/popup/popup.html'),'utf8').replace(/<script[\s\S]*?<\/script>/g,''));
 await p.addScriptTag({content:boot+`window.settings={quizWorkflowVersion:2,quizMode:'ai',autoSubmitPolicyVersion:1,autoSubmitQuiz:false};chrome.storage.local.get=(d,cb)=>cb({settings:window.settings,ai:{}});chrome.storage.local.set=(d,cb)=>{if(d.settings)window.settings=d.settings;if(cb)cb()};chrome.tabs={query:async()=>[]};`});
 await p.addScriptTag({content:source('shared/site-policy.js')+source('popup/popup.js')});await p.evaluate(()=>document.dispatchEvent(new Event('DOMContentLoaded')));await p.check('#autoSubmitQuiz');await p.uncheck('#mute');await p.evaluate(()=>sync());
 assert.equal(await p.locator('#autoSubmitQuiz').isChecked(),true);assert.equal(await p.evaluate(()=>window.settings.autoSubmitQuiz),true);
 }finally{await b.close()}
});

test('真实浏览器：完整自动答题、确认保存、跳未完成页面连贯运行',async()=>{
 await localCourse('<h1>章节测验</h1>'+submitCatalog+submitQuestion+'<button id="submit" onclick="window.submitCount=(window.submitCount||0)+1;setTimeout(()=>document.body.insertAdjacentHTML(\'beforeend\',\'<p>提交成功，请继续学习</p>\'),300)">提交</button>',async p=>{
 await p.evaluate(()=>{document.title='作业';CAuto.config.quizMode='ai';CAuto.config.autoSubmitQuiz=true;CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}]});
 await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:10000});assert.equal(await p.evaluate(()=>window.submitCount),1);assert.equal(await p.evaluate(()=>window.completedClicks||0),0);
 });
});
test('真实浏览器：不能漏掉尚无可填控件的额外题目',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(shell(submitQuestion+'<div class="TiMu"><h3 class="Zy_TItle">2、【连线题】另一题</h3></div><button onclick="window.submitted=true">提交</button>',false));
 const r=await p.evaluate(async()=>{CAuto.config.autoSubmitQuiz=true;CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];const r=await CAuto.QuizSolver.solveAuto();return{complete:r.complete,submitted:!!window.submitted}});assert.deepEqual(r,{complete:false,submitted:false});
 }finally{await b.close()}
});
test('真实浏览器：视频内题目提交成功后续播，保留当前视频',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(shell('<video id="lesson"></video>'+submitQuestion+'<button id="submit" onclick="document.querySelector(\'.TiMu\').remove();document.body.insertAdjacentHTML(\'beforeend\',\'<p>提交成功</p>\')">提交</button>'));
 await p.evaluate(()=>{CAuto.config.quizMode='manual';document.querySelector('video').pause();CAuto.VideoWatcher.userPaused=true});await p.click('#submit');await p.waitForFunction(()=>!document.querySelector('video').paused);assert.equal(await p.evaluate(()=>navCalls),0);
 }finally{await b.close()}
});
test('真实浏览器：提交等待中手动换页，不把旧成功提示当新页面的结果',async()=>{
 await localCourse('<h1>测验</h1>'+submitCatalog+submitQuestion+'<button id="submit">提交</button>',async p=>{
 await p.evaluate(()=>CAuto.config.quizMode='manual');await p.click('#submit');await p.evaluate(()=>{history.replaceState({},'','?chapterId=2');document.body.insertAdjacentHTML('beforeend','<p>提交成功</p>')});await p.waitForTimeout(1200);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 });
});

test('真实浏览器：题目在 form 内，诊断中的 btnSubmit 在 form 外也会自动提交',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(shell('<form id="work">'+submitQuestion+'</form><div class="workBtn"><a class="btnSave workBtnIndex" onclick="window.savedWrong=true">暂时保存</a><a class="btnSubmit workBtnIndex" onclick="window.submitCount=(window.submitCount||0)+1">提交</a></div>',false));
 const r=await p.evaluate(async()=>{CAuto.config.autoSubmitQuiz=true;CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];const r=await CAuto.QuizSolver.solveAuto();return{complete:r.complete,submitted:r.submitted,count:window.submitCount||0,saved:!!window.savedWrong}});assert.deepEqual(r,{complete:true,submitted:true,count:1,saved:false});
 }finally{await b.close()}
});
test('真实浏览器：已经填完后打开自动提交开关，立即提交且不重新调用模型',async()=>{
 const b=await browser();try{const p=await b.newPage();
 const listenBoot=boot.replace('onChanged:{addListener(){}}','onChanged:{addListener(fn){(window.settingListeners ||= []).push(fn)}}');
 await p.setContent(shell(submitQuestion+'<button id="submit" onclick="window.submitCount=(window.submitCount||0)+1">提交</button>').replace(boot,listenBoot));
 await p.evaluate(()=>{document.title='作业';window.aiCalls=0;CAuto.config.autoSubmitQuiz=false;CAuto.QuizSolver.askAI=async()=>{window.aiCalls++;return[{index:1,answer:'B'}]}});
 await p.waitForFunction(()=>document.querySelector('.checked') && window.testPanel?.querySelector('.logs').textContent.includes('已填入'));
 assert.equal(await p.evaluate(()=>window.submitCount||0),0);
 await p.evaluate(()=>{const next={...CAuto.config,autoSubmitQuiz:true,autoSubmitPolicyVersion:1};window.settingListeners.forEach(fn=>fn({settings:{newValue:next}},'local'))});
 await p.waitForFunction(()=>window.submitCount===1,null,{timeout:3500});assert.equal(await p.evaluate(()=>window.aiCalls),1);
 }finally{await b.close()}
});
test('真实浏览器：提交按钮的外层普通容器不能抢走点击',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(shell(submitQuestion+'<div class="actions"><div><a class="btnSubmit workBtnIndex" onclick="window.submitCount=(window.submitCount||0)+1"><i aria-hidden="true"></i><span>提交</span></a></div></div>',false));
 const r=await p.evaluate(async()=>{CAuto.config.autoSubmitQuiz=true;CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];const r=await CAuto.QuizSolver.solveAuto();return{complete:r.complete,submitted:r.submitted,count:window.submitCount||0}});assert.deepEqual(r,{complete:true,submitted:true,count:1});
 }finally{await b.close()}
});

test('真实浏览器：开启自动提交前已换题、改选、换页或增加题目时，旧答案不能提交',async()=>{
 const b=await browser();try{
 for(const mutation of ['selection','stem','option','replacement','route','extra']){
 const p=await b.newPage();await p.setContent(shell(submitQuestion+'<button onclick="window.submitCount=1">提交</button>',false));
 const r=await p.evaluate(async mutation=>{
   window.aiCalls=0;CAuto.config.autoSubmitQuiz=false;CAuto.QuizSolver.askAI=async()=>{window.aiCalls++;return[{index:1,answer:'B'}]};await CAuto.QuizSolver.solveAuto();
   if(mutation==='selection'){document.querySelector('.checked').classList.remove('checked');document.querySelector('li').classList.add('checked')}
   if(mutation==='stem')document.querySelector('.Zy_TItle').textContent='1、【单选题】另一道题';
   if(mutation==='option')document.querySelectorAll('li')[1].textContent='B.新的内容';
   if(mutation==='replacement')document.querySelector('.TiMu').outerHTML=document.querySelector('.TiMu').outerHTML;
   if(mutation==='route')history.replaceState({},'','#different-chapter');
   if(mutation==='extra')document.body.insertAdjacentHTML('afterbegin','<div class="TiMu"><h3 class="Zy_TItle">2、【简答题】新题目</h3><textarea></textarea></div>');
   CAuto.config.autoSubmitQuiz=true;const r=CAuto.QuizSolver.trySubmitReady();return{reason:r.reason,submitted:r.submitted,count:window.submitCount||0,aiCalls:window.aiCalls,chosen:document.querySelector('.checked')?.textContent};
 },mutation);
 assert.equal(r.submitted,false,mutation);assert.equal(r.count,0,mutation);assert.equal(r.aiCalls,1,mutation);if(mutation==='selection')assert.equal(r.chosen,'A.甲');await p.close();
 }
 }finally{await b.close()}
});
test('真实浏览器：按钮延迟可用时自动补交，等待期间不重复请求模型或点击',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(shell('<form>'+submitQuestion+'</form><a class="btnSubmit workBtnIndex disabled" onclick="window.submitCount=(window.submitCount||0)+1">提交</a>',false));
 const r=await p.evaluate(async()=>{window.aiCalls=0;CAuto.config.autoSubmitQuiz=true;CAuto.QuizSolver.askAI=async()=>{window.aiCalls++;return[{index:1,answer:'B'}]};const r=await CAuto.QuizSolver.solveAuto();setTimeout(()=>document.querySelector('.btnSubmit').classList.remove('disabled'),400);return{reason:r.submitReason,submitted:r.submitted,count:window.submitCount||0}});
 assert.deepEqual(r,{reason:'no-button',submitted:false,count:0});await p.waitForFunction(()=>window.submitCount===1,null,{timeout:3500});await p.waitForTimeout(1000);assert.equal(await p.evaluate(()=>window.submitCount),1);assert.equal(await p.evaluate(()=>window.aiCalls),1);
 }finally{await b.close()}
});
test('真实浏览器：等待按钮加载时关闭开关，不再补交',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(shell(submitQuestion,false));
 await p.evaluate(async()=>{CAuto.config.autoSubmitQuiz=true;CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];await CAuto.QuizSolver.solveAuto();CAuto.config.autoSubmitQuiz=false;document.body.insertAdjacentHTML('beforeend','<button onclick="window.submitCount=1">提交</button>')});
 await p.waitForTimeout(1600);assert.equal(await p.evaluate(()=>window.submitCount||0),0);
 }finally{await b.close()}
});
test('真实浏览器：当前问卷的提交不可用时，不误点其他表单的提交',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(shell('<form id="other"><button onclick="window.wrong=true" type="button">提交</button></form><form id="work">'+submitQuestion+'</form><button class="btnSubmit" disabled>提交</button>',false));
 const r=await p.evaluate(async()=>{CAuto.config.autoSubmitQuiz=true;CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];const r=await CAuto.QuizSolver.solveAuto();CAuto.config.autoSubmitQuiz=false;return{submitted:r.submitted,wrong:!!window.wrong}});assert.deepEqual(r,{submitted:false,wrong:false});
 }finally{await b.close()}
});
test('真实浏览器：嵌套测验填完后开启开关，提交确认后跳过已完成页面',async()=>{
 const listenBoot=boot.replace('onChanged:{addListener(){}}','onChanged:{addListener(fn){(window.settingListeners ||= []).push(fn)}}');
 await localCourse((req,port)=>{
 if(req.url.startsWith('/mycourse/'))return realNavigationShell('<h1>测验</h1>'+submitCatalog+`<iframe src="http://localhost:${port}/cards"></iframe>`);
 if(req.url==='/cards')return shell(`<iframe src="http://127.0.0.1:${port}/quiz"></iframe>`);
 return shell('<form>'+submitQuestion+'</form><div><a class="btnSave workBtnIndex" onclick="window.savedWrong=true">暂时保存</a><a class="btnSubmit workBtnIndex" onclick="window.submitCount=(window.submitCount||0)+1;document.body.insertAdjacentHTML(\'beforeend\',\'<p>提交成功</p>\')">提交</a></div>').replace(boot,listenBoot);
 },async p=>{
 const f=p.frames().find(f=>f.url().endsWith('/quiz'));await f.waitForFunction(()=>!!CAuto.controller);await f.evaluate(()=>{document.title='作业';window.aiCalls=0;CAuto.QuizSolver.askAI=async()=>{window.aiCalls++;return[{index:1,answer:'B'}]}});
 await f.waitForFunction(()=>CAuto.QuizSolver.lastSubmissionState.reason==='switch-off');for(const ancestor of p.frames().filter(frame=>frame!==f))await ancestor.evaluate(()=>CAuto.config.autoSubmitQuiz=true);await f.evaluate(()=>{const next={...CAuto.config,autoSubmitQuiz:true};window.settingListeners.forEach(fn=>fn({settings:{newValue:next}},'local'))});
 await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:6000});assert.equal(await p.evaluate(()=>window.completedClicks||0),0);assert.deepEqual(await f.evaluate(()=>({count:window.submitCount,calls:window.aiCalls,saved:!!window.savedWrong})),{count:1,calls:1,saved:false});
 });
});

// A Chaoxing work iframe opens #popok in the outer study page, across three frames.
function portalFixture(req,port,{stale=false,success='leaf'}={}) {
 if(req.url.startsWith('/mycourse/'))return realNavigationShell('<h1>章节测验</h1>'+submitCatalog+
 `<iframe id="cards" src="http://localhost:${port}/cards"></iframe><div class="popDiv" id="portal" style="display:${stale?'block':'none'};position:fixed;left:20px;top:20px;width:450px;height:210px;background:white;z-index:9999"><h3>提示</h3><p id="portalPrompt">确认提交?</p><a id="popcancel">取消</a><a id="popok" class="jb_btn jb_btn_92 fr fs14" onclick="window.confirmClicks=(window.confirmClicks||0)+1;document.querySelector('#portal').style.display='none';${success==='top'?"document.querySelector('#result').textContent='提交成功';":"window.quizSource?.postMessage({fixtureConfirm:1},'*');"}">提交</a></div><p id="result"></p>`+
 scripts(`window.addEventListener('message',e=>{if(e.data?.fixtureOpen){window.quizSource=e.source;window.originalClicks=(window.originalClicks||0)+1;document.querySelector('#portal').style.display='block'}});`));
 if(req.url==='/cards')return shell(`<iframe src="http://127.0.0.1:${port}/work"></iframe>`);
 return shell('<form>'+submitQuestion+'</form><div><a class="btnSubmit workBtnIndex" id="originalSubmit" onclick="window.top.postMessage({fixtureOpen:1},\'*\')">提交</a></div>'+
 scripts(`window.addEventListener('message',e=>{if(e.data?.fixtureConfirm)document.body.insertAdjacentHTML('beforeend','<p>提交成功</p>')});`));
}
async function enablePortal(p){for(const f of p.frames())await f.evaluate(()=>{CAuto.config.autoSubmitQuiz=true;CAuto.config.quizMode='ai'});return p.frames().find(f=>f.url().endsWith('/work'))}
test('真实浏览器：内层测验自动处理外层 popok 确认提交，成功后跳未完成页',async()=>{
 await localCourse((req,port)=>portalFixture(req,port),async p=>{
 const f=await enablePortal(p);await f.evaluate(async()=>{CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];await CAuto.QuizSolver.solveAuto()});
 await p.waitForFunction(()=>window.confirmClicks===1,null,{timeout:3500});await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:5000});
 assert.deepEqual(await p.evaluate(()=>({original:window.originalClicks,confirm:window.confirmClicks,completed:window.completedClicks||0,target:window.targetClicks})),{original:1,confirm:1,completed:0,target:1});
 });
});

test('真实浏览器：外层 popok 确认后的成功提示出现在外层也能跳转',async()=>{
 await localCourse((req,port)=>portalFixture(req,port,{success:'top'}),async p=>{
 const f=await enablePortal(p);await f.evaluate(async()=>{CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];await CAuto.QuizSolver.solveAuto()});
 await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:5000});assert.equal(await p.evaluate(()=>window.confirmClicks),1);assert.equal(await p.evaluate(()=>window.completedClicks||0),0);
 });
});
test('真实浏览器：确认 popok 后保存失败或没有成功回执，都不跳页也不重复点击',async()=>{
 for(const failure of [true,false])await localCourse((req,port)=>portalFixture(req,port,{success:'top'}).replace("document.querySelector('#result').textContent='提交成功';",`document.querySelector('#result').textContent='${failure?'提交失败，网络错误':''}';`),async p=>{
 const f=await enablePortal(p);await f.evaluate(async()=>{CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];await CAuto.QuizSolver.solveAuto()});
 await p.waitForFunction(()=>window.confirmClicks===1,null,{timeout:3500});await p.waitForTimeout(900);
 assert.deepEqual(await p.evaluate(()=>({original:window.originalClicks,confirm:window.confirmClicks,target:window.targetClicks||0})),{original:1,confirm:1,target:0});
 });
});
test('真实浏览器：外层旧确认弹窗不会被本次自动提交误点',async()=>{
 await localCourse((req,port)=>portalFixture(req,port,{stale:true}),async p=>{
 const f=await enablePortal(p);await f.evaluate(async()=>{CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];await CAuto.QuizSolver.solveAuto()});
 await p.waitForTimeout(1000);assert.equal(await p.evaluate(()=>window.originalClicks),1);assert.equal(await p.evaluate(()=>window.confirmClicks||0),0);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 });
});
test('真实浏览器：外层手动提交弹窗不代点，用户确认成功后仍跳未完成页',async()=>{
 await localCourse((req,port)=>portalFixture(req,port),async p=>{
 const f=await enablePortal(p);await f.click('#originalSubmit');await p.waitForTimeout(750);assert.equal(await p.evaluate(()=>window.confirmClicks||0),0);
 await p.click('#popok');await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:5000});assert.equal(await p.evaluate(()=>window.completedClicks||0),0);
 });
});
test('真实浏览器：关闭自动提交后，新出现的外层确认弹窗不代点',async()=>{
 await localCourse((req,port)=>portalFixture(req,port).replace("document.querySelector('#portal').style.display='block'","setTimeout(()=>document.querySelector('#portal').style.display='block',700)"),async p=>{
 const f=await enablePortal(p);await f.evaluate(async()=>{CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];await CAuto.QuizSolver.solveAuto()});
 await p.waitForFunction(()=>window.originalClicks===1);await p.evaluate(()=>CAuto.config.autoSubmitQuiz=false);await p.waitForTimeout(1100);
 assert.equal(await p.evaluate(()=>window.confirmClicks||0),0);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 });
});
test('真实浏览器：等待外层授权期间改选答案，不再点击原提交按钮',async()=>{
 await localCourse((req,port)=>{
 const html=portalFixture(req,port);
 return req.url.startsWith('/mycourse/')?html.replace('<h1>',scripts(`window.delayHandshake=true;window.addEventListener('message',e=>{if(window.delayHandshake&&e.data?.__caSubmit&&e.data.action==='begin')e.stopImmediatePropagation()});`)+'<h1>'):html;
 },async p=>{
 const f=await enablePortal(p);await f.evaluate(async()=>{CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];await CAuto.QuizSolver.solveAuto();document.querySelector('.checked').classList.remove('checked');document.querySelector('li').classList.add('checked')});
 await p.evaluate(()=>window.delayHandshake=false);await p.waitForTimeout(1400);
 assert.equal(await p.evaluate(()=>window.originalClicks||0),0);assert.equal(await p.evaluate(()=>window.confirmClicks||0),0);assert.equal(await f.evaluate(()=>document.querySelector('.checked').textContent),'A.甲');
 });
});

const gradedPath='/mooc-ans/work/selectWorkQuestionYiPiYue?courseId=42&knowledgeid=1&workAnswerId=101&submit=true';
function gradedPage({editable=false,title='查看已批阅作业'}={}){
 return shell('<h1>已完成测验</h1><div class="TiMu newTiMu"><h3 class="Zy_TItle">1、【判断题】已经批阅的题目</h3><form><ul class="Zy_ulTop qtDetail"><li class="clearfix" role="option"><i>A、</i><a>正确</a></li><li class="clearfix" role="option"><i>B、</i><a>错误</a></li></ul>'+(editable?'<textarea></textarea><button>提交</button>':'')+'</form></div>').replace(source('content/main.js'),`document.title=${JSON.stringify(title)};window.aiCalls=0;CAuto.QuizSolver.askAI=async()=>{window.aiCalls++;return[{index:1,answer:'A'}]};`+source('content/main.js'));
}
function gradedFixture(req,port,{afterSubmit=false,editable=false,chapter='1'}={}){
 if(req.url.startsWith('/mycourse/'))return realNavigationShell(scripts("history.replaceState({},'',location.pathname+'?chapterId=1&courseId=42')")+'<h1>章节测验</h1>'+submitCatalog+`<iframe src="http://localhost:${port}/cards"></iframe>`);
 if(req.url==='/cards')return shell(`<iframe src="http://127.0.0.1:${port}/ananas/modules/work/index.html"></iframe>`);
 if(req.url.startsWith('/ananas/'))return shell(`<iframe id="frame_content" src="http://localhost:${port}${afterSubmit?'/work':gradedPath.replace('knowledgeid=1','knowledgeid='+chapter)}"></iframe>`);
 if(req.url.startsWith('/work'))return shell(submitQuestion+'<button id="submit" onclick="location.href=\''+gradedPath+'\'">提交</button>');
 return gradedPage({editable});
}
test('真实浏览器：提交导致内层跳转已批阅页面，仍进入下一个未完成页面',async()=>{
 await localCourse((req,port)=>gradedFixture(req,port,{afterSubmit:true}),async p=>{
 const f=p.frames().find(f=>f.url().endsWith('/work'));await f.waitForFunction(()=>!!CAuto.controller);
 for(const frame of p.frames())await frame.evaluate(()=>{CAuto.config.autoSubmitQuiz=true;CAuto.config.quizMode='ai'});
 await f.evaluate(async()=>{CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];await CAuto.QuizSolver.solveAuto()});
 await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:6000});assert.equal(await p.evaluate(()=>window.completedClicks||0),0);
 const review=p.frames().find(f=>f.url().includes('selectWorkQuestionYiPiYue'));assert.equal(await review.evaluate(()=>window.aiCalls),0);
 });
});
test('真实浏览器：刷新停住的已批阅页面也自动接续，不重新答题',async()=>{
 await localCourse((req,port)=>gradedFixture(req,port),async p=>{
 await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:6000});const f=p.frames().find(f=>f.url().includes('selectWorkQuestionYiPiYue'));assert.equal(await f.evaluate(()=>window.aiCalls),0);assert.equal(await p.evaluate(()=>window.completedClicks||0),0);
 });
});

test('真实浏览器：已批阅页面不再调用模型或填写答案',async()=>{
 await localCourse((req,port)=>gradedFixture(req,port),async p=>{
 const f=p.frames().find(f=>f.url().includes('selectWorkQuestionYiPiYue'));await f.waitForFunction(()=>!!CAuto.controller);
 const r=await f.evaluate(async()=>({reviewed:CAuto.SubmittedReview.isReviewed(),result:await CAuto.QuizSolver.solveAuto(),calls:window.aiCalls,chosen:document.querySelectorAll('.checked').length}));
 assert.deepEqual(r,{reviewed:true,result:{ok:false,reason:'already-submitted'},calls:0,chosen:0});
 });
});
test('真实浏览器：只有 submit=true 或仍有可编辑题目的页面，不当作已批阅完成',async()=>{
 for(const editable of [true,false])await localCourse((req,port)=>{
 let html=gradedFixture(req,port,{editable});
 if(!editable)html=html.replaceAll('/mooc-ans/work/selectWorkQuestionYiPiYue?','/mooc-ans/work/doHomeWorkNew?');
 return html;
 },async p=>{
 const f=p.frames().find(f=>/work\/(selectWorkQuestionYiPiYue|doHomeWorkNew)/.test(f.url()));await f.waitForFunction(()=>!!CAuto.controller);
 assert.equal(await f.evaluate(()=>CAuto.SubmittedReview.isReviewed()),false);await p.waitForTimeout(1100);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 });
});
test('真实浏览器：已批阅结果属于别的章节，不把当前课程页跳走',async()=>{
 await localCourse((req,port)=>gradedFixture(req,port,{chapter:'99'}),async p=>{
 const f=p.frames().find(f=>f.url().includes('selectWorkQuestionYiPiYue'));await f.waitForFunction(()=>CAuto.SubmittedReview.isReviewed());await p.waitForTimeout(1500);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);assert.equal(await f.evaluate(()=>window.aiCalls),0);
 });
});
test('真实浏览器：提交完成后其他题目暂未消失，消失后自动继续，不丢跳转请求',async()=>{
 await localCourse((req,port)=>{
 if(req.url==='/pendingQuiz')return shell(submitQuestion);
 let html=gradedFixture(req,port);
 if(req.url.startsWith('/mycourse/'))html=html.replace(`src="http://localhost:${port}/cards"`,'id="reviewRoot" src="about:blank"').replace('<h1>章节测验</h1>',`<h1>章节测验</h1><iframe id="pending" src="http://localhost:${port}/pendingQuiz"></iframe>`);
 return html;
 },async(p,port)=>{
 await p.waitForFunction(()=>CAuto.ui.hasQuestions());await p.evaluate(port=>document.querySelector('#reviewRoot').src='http://localhost:'+port+'/cards',port);
 await p.waitForFunction(()=>CAuto.controller.state.submissionWaiting==='other-questions',null,{timeout:6000});assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 const f=p.frames().find(f=>f.url().endsWith('/pendingQuiz'));await f.evaluate(()=>document.querySelector('.TiMu').remove());
 await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:5000});assert.equal(await p.evaluate(()=>window.completedClicks||0),0);
 });
});
test('真实浏览器：已批阅完成信号之后用户手动换章，旧跳转请求取消',async()=>{
 await localCourse((req,port)=>gradedFixture(req,port),async p=>{
 await p.waitForFunction(()=>!!CAuto.controller.state.submissionRoute,null,{timeout:3000,polling:20});await p.evaluate(()=>history.replaceState({},'','?chapterId=99&courseId=42'));await p.waitForTimeout(1200);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 });
});

function readingFixture(req,port,{pending=false}={}){
 if(req.url.startsWith('/mycourse/'))return realNavigationShell('<h1>阅读任务</h1>'+submitCatalog+`<iframe src="http://localhost:${port}/cards"></iframe>`);
 if(req.url==='/cards')return shell(`<div class="ans-attach-ct"><span id="readDone" title="任务点${pending?'未':'已'}完成" style="display:inline-block;width:130px;height:22px">任务点${pending?'未':'已'}完成</span><iframe src="http://127.0.0.1:${port}/ananas/modules/pdf/index.html"></iframe></div>`);
 return shell('<canvas width="650" height="400"></canvas>');
}
test('真实浏览器：跨域书籍课件已显示任务点完成时，自动进入未完成页面',async()=>{
 await localCourse((req,port)=>readingFixture(req,port),async p=>{
 await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:7000});assert.equal(await p.evaluate(()=>window.completedClicks||0),0);
 });
});
test('真实浏览器：阅读页等待任务点真正完成，再自动继续',async()=>{
 await localCourse((req,port)=>readingFixture(req,port,{pending:true}),async p=>{
 await p.waitForTimeout(2800);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 const f=p.frames().find(f=>f.url().endsWith('/cards'));await f.evaluate(()=>{const el=document.querySelector('#readDone');el.title='任务点已完成';el.textContent='任务点已完成'});
 await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:6000});
 });
});

test('真实浏览器：同页两份阅读资料，全部任务点完成后才进入下一节',async()=>{
 await localCourse((req,port)=>{
 if(req.url==='/cards')return shell([1,2].map(n=>`<div class="ans-attach-ct"><span id="r${n}" title="任务点${n===1?'已':'未'}完成" style="display:inline-block;width:130px;height:22px">任务点${n===1?'已':'未'}完成</span><iframe src="http://127.0.0.1:${port}/ananas/modules/pdf/index.html?id=${n}"></iframe></div>`).join(''));
 return readingFixture(req,port);
 },async p=>{
 await p.waitForTimeout(3300);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 await p.frames().find(f=>f.url().endsWith('/cards')).evaluate(()=>{const e=document.querySelector('#r2');e.title=e.textContent='任务点已完成'});
 await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:6000});
 });
});
test('真实浏览器：目录里的历史完成字样及隐藏标记不完成阅读任务',async()=>{
 await localCourse((req,port)=>{
 if(req.url==='/cards')return shell(`<nav><span title="任务点已完成">任务点已完成</span></nav><div class="ans-attach-ct"><span title="任务点已完成" style="display:none">任务点已完成</span><iframe src="http://127.0.0.1:${port}/ananas/modules/pdf/index.html"></iframe></div>`);
 return readingFixture(req,port,{pending:true});
 },async p=>{await p.waitForTimeout(3800);assert.equal(await p.evaluate(()=>window.targetClicks||0),0)});
});
test('真实浏览器：资料已完成，但还有 readyState=0 的加载视频时不翻页',async()=>{
 await localCourse((req,port)=>{
 if(req.url==='/cards')return shell(`<div class="ans-attach-ct"><span title="任务点已完成" style="display:inline-block;width:130px;height:22px">任务点已完成</span><iframe src="http://127.0.0.1:${port}/ananas/modules/pdf/index.html"></iframe></div><iframe src="http://127.0.0.1:${port}/ananas/modules/video/index.html"></iframe>`);
 if(req.url.includes('/modules/video/'))return shell('<video id="loading"></video>').replace('readyState:{get:()=>4}','readyState:{get:()=>0}').replace('duration:{get:()=>100}','duration:{get:()=>NaN}').replace('v.play=()=>{paused=false;v.dispatchEvent(new Event(\'play\'));return Promise.resolve()}','v.play=()=>Promise.resolve()');
 return readingFixture(req,port);
 },async p=>{await p.waitForTimeout(4000);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);assert.equal(await p.evaluate(()=>CAuto.PlaybackOrder.hasPending()),true)});
});
test('真实浏览器：阅读已完成但本页仍有待答题时等待，题目消失后继续',async()=>{
 await localCourse((req,port)=>{
 if(req.url==='/cards')return shell(`<div class="ans-attach-ct"><span title="任务点已完成" style="display:inline-block;width:130px;height:22px">任务点已完成</span><iframe src="http://127.0.0.1:${port}/ananas/modules/pdf/index.html"></iframe></div><iframe src="http://127.0.0.1:${port}/quiz"></iframe>`);
 if(req.url==='/quiz')return shell(submitQuestion);
 return readingFixture(req,port);
 },async p=>{
 await p.waitForTimeout(3300);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 await p.frames().find(f=>f.url().endsWith('/quiz')).evaluate(()=>document.querySelector('.TiMu').remove());await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:6000});
 });
});
test('真实浏览器：阅读任务完成但下一节按钮无效时，不重复点击',async()=>{
 await localCourse((req,port)=>readingFixture(req,port).replace("window.targetClicks=(window.targetClicks||0)+1;history.replaceState({},'','?chapterId=3');document.querySelector('h1').textContent='未完成页'","window.targetClicks=(window.targetClicks||0)+1"),async p=>{
 await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:7000});await p.waitForTimeout(7200);assert.equal(await p.evaluate(()=>window.targetClicks),1);
 });
});

test('真实浏览器：已批阅题目中的大图不误当未完成阅读任务',async()=>{
 await localCourse((req,port)=>gradedFixture(req,port).replace('<div class="TiMu newTiMu">','<canvas width="650" height="400"></canvas><div class="TiMu newTiMu">'),async p=>{
 await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:5000});assert.equal(await p.evaluate(()=>window.completedClicks||0),0);
 const f=p.frames().find(f=>f.url().includes('selectWorkQuestionYiPiYue'));assert.equal(await f.evaluate(()=>window.aiCalls),0);
 });
});

function activeReaderFixture(req,port,{launch=false,record=true}={}){
 if(req.url.startsWith('/mycourse/'))return realNavigationShell('<h1>文档阅读</h1>'+submitCatalog+`<iframe src="http://localhost:${port}/cards"></iframe>`);
 if(req.url==='/cards')return shell(`<div class="ans-attach-ct"><span id="readDone" title="任务点未完成" style="display:inline-block;width:130px;height:22px">任务点未完成</span><iframe src="http://127.0.0.1:${port}/ananas/modules/pdf/index.html"></iframe></div>`+scripts(`window.addEventListener('message',e=>{if(e.data?.fixtureReadBottom&&${record}){const el=document.getElementById('readDone');el.title=el.textContent='任务点已完成'}});`));
 if(req.url.startsWith('/ananas/'))return shell(`<iframe id="panView" src="http://127.0.0.1:${port}/mooc-ans/screen/file"></iframe>`+scripts(`window.addEventListener('message',e=>{if(e.data?.fixtureReadBottom)window.parent.postMessage(e.data,'*')});`));
 if(req.url.startsWith('/mooc-ans/screen/'))return null;
 const viewer='<div id="readerContainer" style="height:300px;width:640px;overflow-y:auto"><canvas width="620" height="850"></canvas></div>';
 return shell((launch?'<button id="startRead" onclick="window.launchClicks=(window.launchClicks||0)+1;this.remove();document.body.insertAdjacentHTML(\'beforeend\',window.viewerHtml);window.bindScroll()">开始阅读</button>':viewer)+scripts(`window.viewerHtml=${JSON.stringify(viewer)};window.bindScroll=()=>{const el=document.querySelector('#readerContainer');if(el)el.addEventListener('scroll',()=>{window.scrollEvents=(window.scrollEvents||0)+1;if(el.scrollTop>=el.scrollHeight-el.clientHeight-4){window.bottomSeen=true;window.parent.postMessage({fixtureReadBottom:1},'*')}})};window.bindScroll();`));
}
async function activeReaderCourse(options,run){
 const b=await browser();const server=http.createServer((req,res)=>{
 const port=server.address().port;
 if(req.url.startsWith('/mooc-ans/screen/')){res.writeHead(302,{Location:`http://localhost:${port}/screen/v2/file_fixture`});res.end();return}
 res.setHeader('Content-Type','text/html;charset=utf-8');res.end(activeReaderFixture(req,port,options));
 });await new Promise(r=>server.listen(0,r));
 try{const p=await b.newPage();await p.goto(`http://127.0.0.1:${server.address().port}/mycourse/studentstudy?chapterId=1`);await run(p,server.address().port)}finally{await b.close();await new Promise(r=>server.close(r))}
}
test('真实浏览器：橙色文档任务自动滚动嵌套云盘正文，平台变绿后再进入下一节',async()=>{
 await activeReaderCourse({},async p=>{
 const f=p.frames().find(f=>f.url().includes('/screen/v2/file_'));await f.waitForFunction(()=>!!CAuto.controller);
 try{await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:15000});}catch(error){
 const frames=await Promise.all(p.frames().map(async frame=>({url:frame.url(),state:await frame.evaluate(()=>({reader:CAuto.Reader?.inspect(),material:CAuto.MaterialTasks?.status(),target:CAuto.MaterialTasks?.readTarget()?.local?'local':CAuto.MaterialTasks?.readTarget()?.frame?.id||CAuto.MaterialTasks?.readTarget()?.frame?.src||null,config:{enabled:CAuto.config.enabled,autoRead:CAuto.config.autoReadMaterials},controller:{busy:CAuto.controller.state.busy,phase:CAuto.controller.state.phase},scroll:document.querySelector('#readerContainer')?.scrollTop,bottom:window.bottomSeen,marker:document.querySelector('#readDone')?.title,hidden:document.hidden}))})));
 throw new Error(error.message+'; '+JSON.stringify(frames));}

 assert.equal(await f.evaluate(()=>!!window.bottomSeen),true);assert.ok(await f.evaluate(()=>window.scrollEvents)>=2);assert.equal(await p.evaluate(()=>window.completedClicks||0),0);
 });
});

test('真实浏览器：明确开始阅读入口只点一次，然后滚动正文并等平台完成',async()=>{
 await activeReaderCourse({launch:true},async p=>{
 const f=p.frames().find(f=>f.url().includes('/screen/v2/file_'));
 await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:16000});assert.equal(await f.evaluate(()=>window.launchClicks),1);assert.equal(await f.evaluate(()=>!!window.bottomSeen),true);
 });
});
test('真实浏览器：正文到页尾但平台仍是橙色，不伪造完成也不跳走',async()=>{
 await activeReaderCourse({record:false},async p=>{
 const f=p.frames().find(f=>f.url().includes('/screen/v2/file_'));await f.waitForFunction(()=>window.bottomSeen===true,null,{timeout:13000});
 await f.waitForFunction(()=>CAuto.Reader.inspect().phase==='waiting-platform',null,{timeout:3000});assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 const cards=p.frames().find(f=>f.url().endsWith('/cards'));assert.equal(await cards.evaluate(()=>document.querySelector('#readDone').title),'任务点未完成');
 });
});
test('真实浏览器：关闭自动阅读开关不滚动，开启后当前文档继续',async()=>{
 await activeReaderCourse({},async p=>{
 for(const f of p.frames())await f.evaluate(()=>CAuto.config.autoReadMaterials=false);
 const reader=p.frames().find(f=>f.url().includes('/screen/v2/file_'));await p.waitForTimeout(2600);assert.equal(await reader.evaluate(()=>document.querySelector('#readerContainer').scrollTop),0);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 for(const f of p.frames())await f.evaluate(()=>CAuto.config.autoReadMaterials=true);
 await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:15000});
 });
});
test('真实浏览器：单独打开云盘预览时不自动点击或滚动',async()=>{
 await activeReaderCourse({},async(p,port)=>{
 await p.goto(`http://localhost:${port}/screen/v2/file_fixture`);await p.waitForTimeout(2400);
 assert.equal(await p.evaluate(()=>document.querySelector('#readerContainer').scrollTop),0);assert.equal(await p.evaluate(()=>CAuto.Reader.inspect().active),false);
 });
});
test('真实浏览器：暂停插件后停止文档自动滚动',async()=>{
 await activeReaderCourse({record:false},async p=>{
 const reader=p.frames().find(f=>f.url().includes('/screen/v2/file_'));await reader.waitForFunction(()=>document.querySelector('#readerContainer').scrollTop>0,null,{timeout:8000});
 for(const f of p.frames())await f.evaluate(()=>CAuto.config.enabled=false);
 const before=await reader.evaluate(()=>document.querySelector('#readerContainer').scrollTop);await p.waitForTimeout(2200);assert.equal(await reader.evaluate(()=>document.querySelector('#readerContainer').scrollTop),before);assert.equal(await p.evaluate(()=>window.targetClicks||0),0);
 });
});

test('真实浏览器：课程中无关的大图不当正文点击或滚动',async()=>{
 await localCourse((req,port)=>{
 if(req.url.startsWith('/mycourse/'))return realNavigationShell('<h1>课程内容</h1><iframe src="http://localhost:'+port+'/poster"></iframe>');
 return shell('<div style="height:250px;overflow:auto"><canvas onclick="window.wrongClicks=(window.wrongClicks||0)+1" width="620" height="850"></canvas></div>');
 },async p=>{const f=p.frames().find(f=>f.url().endsWith('/poster'));await p.waitForTimeout(2800);assert.equal(await f.evaluate(()=>window.wrongClicks||0),0);assert.equal(await f.evaluate(()=>document.querySelector('div').scrollTop),0)});
});

test('真实浏览器：总开关关闭再开启，已有远端状态时仍恢复运行',async()=>{
 const b=await browser();try{const p=await b.newPage();const listening=boot.replace('onChanged:{addListener(){}}','onChanged:{addListener(fn){(window.settingListeners ||= []).push(fn)}}');await p.setContent(shell('<h1>课程页面</h1>').replace(boot,listening));
 const r=await p.evaluate(()=>{
 CAuto.controller.state.hasRemote=true;
 const update=enabled=>window.settingListeners.forEach(fn=>fn({settings:{newValue:{...CAuto.config,enabled}}},'local'));
 update(false);const before=CAuto.controller.state.phase;update(true);CAuto.controller.tick();return {before,after:CAuto.controller.state.phase,enabled:CAuto.config.enabled};
 });assert.equal(r.before,'OFF');assert.equal(r.enabled,true);assert.notEqual(r.after,'OFF');
 }finally{await b.close()}
});
test('真实浏览器：真正空白的课程卡片稳定后进入下一节，保留正文说明页',async()=>{
 for(const text of ['', '<p>本节学习目标：了解静电场中的基本概念，学习场强与电势之间的关系。</p>'])await localCourse((req,port)=>req.url.startsWith('/mycourse/')?realNavigationShell(`<h1>章节内容</h1><iframe src="http://localhost:${port}/mooc-ans/knowledge/cards"></iframe><button onclick="window.blankNext=(window.blankNext||0)+1;history.replaceState({},'','?chapterId=2')">下一节</button>`):shell(text),async p=>{
 if(text){await p.waitForTimeout(4300);assert.equal(await p.evaluate(()=>window.blankNext||0),0)}else await p.waitForFunction(()=>window.blankNext===1,null,{timeout:7000});
 });
});
test('真实浏览器：插件弹窗明确提示页面缺失自动阅读模块，不把它当成正常等待',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(fs.readFileSync(path.join(root,'src/popup/popup.html'),'utf8').replace(/<script[\s\S]*?<\/script>/g,''));
 await p.addScriptTag({content:boot+`chrome.runtime.getManifest=()=>({version:'${JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8')).version}'});chrome.tabs={query:async()=>[{id:1,url:'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1'}]};chrome.scripting={executeScript:async()=>[{result:{installed:true,isTop:true,videos:0,playing:0,maxDur:0,maxTime:0,readerLoaded:false,controllerVersion:''}}]};`});
 await p.addScriptTag({content:source('shared/site-policy.js')+source('popup/popup.js')});await p.evaluate(()=>document.dispatchEvent(new Event('DOMContentLoaded')));await p.waitForTimeout(200);
 assert.match(await p.locator('#statusBar').textContent(),/旧脚本|模块未加载|重新加载/);
 }finally{await b.close()}
});

test('真实浏览器：学习目标纯文字说明自动接续，有任务点或操作控件时保留',async()=>{
 for(const extra of ['', '<span class="ans-job-icon" title="任务点未完成" style="display:inline-block;width:100px;height:20px"></span>', '<button>开始学习</button>'])await localCourse((req,port)=>{
 if(req.url.startsWith('/mycourse/'))return realNavigationShell('<h1>学习目标</h1>'+submitCatalog+`<iframe src="http://127.0.0.1:${port}/mooc-ans/knowledge/cards"></iframe>`);
 return shell('<p>本章学习目标：理解电荷之间的相互作用，并掌握电场和电势的基本概念。</p>'+extra);
 },async p=>{
 if(!extra)await p.waitForFunction(()=>window.targetClicks===1,null,{timeout:7000});
 else{await p.waitForTimeout(4300);assert.equal(await p.evaluate(()=>window.targetClicks||0),0)}
 });
});
test('真实浏览器：重新加载按钮只保存当前页请求，不提前刷新其他页面',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(fs.readFileSync(path.join(root,'src/popup/popup.html'),'utf8').replace(/<script[\s\S]*?<\/script>/g,''));
 await p.addScriptTag({content:boot+`window.data={settings:{quizWorkflowVersion:2,aiShowOnly:false,autoSubmitPolicyVersion:1,autoSubmitQuiz:false,quizMode:'ai'},ai:{apiKey:'mock-keep'}};chrome.runtime.getManifest=()=>({version:'${JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8')).version}'});chrome.runtime.reload=()=>{window.reloadCount=(window.reloadCount||0)+1};chrome.storage.local.get=(defaults,cb)=>cb({...defaults,...window.data});chrome.storage.local.set=(patch,cb)=>{Object.assign(window.data,patch);if(cb)cb()};chrome.tabs={query:async()=>[{id:7,url:'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1'}]};chrome.scripting={executeScript:async()=>[]};`});
 await p.addScriptTag({content:source('shared/site-policy.js')+source('popup/popup.js')});await p.evaluate(()=>document.dispatchEvent(new Event('DOMContentLoaded')));await p.click('#reloadCourse');
 const r=await p.evaluate(()=>({reloads:window.reloadCount,id:window.data.caReloadCourse.tabId,url:window.data.caReloadCourse.url,key:window.data.ai.apiKey}));assert.deepEqual(r,{reloads:1,id:7,url:'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1',key:'mock-keep'});
 }finally{await b.close()}
});

test('真实浏览器：空卡片中仍有未完成任务标记时，不按空白页跳走',async()=>{
 await localCourse((req,port)=>req.url.startsWith('/mycourse/')?realNavigationShell(`<h1>章节</h1><iframe src="http://localhost:${port}/mooc-ans/knowledge/cards"></iframe><button onclick="window.wrongNext=1">下一节</button>`):shell('<span class="ans-job-icon" title="任务点未完成" style="display:inline-block;width:100px;height:20px"></span>'),async p=>{await p.waitForTimeout(4200);assert.equal(await p.evaluate(()=>window.wrongNext||0),0)});
});
test('真实浏览器：重新启用后视频恢复正常运行状态，保留用户主动暂停',async()=>{
 const b=await browser();try{const p=await b.newPage();const listening=boot.replace('onChanged:{addListener(){}}','onChanged:{addListener(fn){(window.settingListeners ||= []).push(fn)}}');await p.setContent(shell('<video id="v"></video>').replace(boot,listening));await p.waitForFunction(()=>!document.querySelector('video').paused);
 await p.evaluate(()=>{const update=enabled=>window.settingListeners.forEach(fn=>fn({settings:{newValue:{...CAuto.config,enabled}}},'local'));window.updateRun=update;update(false);update(true)});
 await p.waitForFunction(()=>CAuto.controller.state.phase!=='OFF'&&!document.querySelector('video').paused);
 await p.click('video');await p.evaluate(()=>document.querySelector('video').pause());await p.evaluate(()=>{window.updateRun(false);window.updateRun(true)});await p.waitForTimeout(800);assert.equal(await p.evaluate(()=>document.querySelector('video').paused),true);
 }finally{await b.close()}
});

test('真实浏览器：小窗失焦但页面仍可见时，平台暂停不会被误记成手动暂停',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(delayedPauseShell('<div class="video-js"><video id="v"></video></div>'));
 await p.waitForFunction(()=>!document.querySelector('video').paused);
 await p.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.hasFocus=()=>false;document.querySelector('video').currentTime=12;window.dispatchEvent(new Event('blur'));document.querySelector('video').pause()});
 await p.waitForFunction(()=>!document.querySelector('video').paused,null,{timeout:3000,polling:50});assert.equal(await p.evaluate(()=>CAuto.VideoWatcher.userPaused),false);
 }finally{await b.close()}
});

test('真实浏览器：缩成小窗仍保留当前视频，失焦续播后主动暂停仍有效',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(delayedPauseShell('<div class="player"><video id="v"></video><button id="manual-pause" aria-label="暂停" onclick="document.querySelector(\'video\').pause()">暂停</button></div>'));
 await p.waitForFunction(()=>!document.querySelector('video').paused);
 await p.evaluate(()=>{const v=document.querySelector('video');v.currentTime=12;v.style.width='120px';v.style.height='68px';window.dispatchEvent(new Event('resize'));CAuto.utils.clearQueryCache();CAuto.VideoWatcher.scan(true)});
 assert.equal(await p.evaluate(()=>CAuto.VideoWatcher.video?.id),'v');
 await p.evaluate(()=>document.querySelector('video').pause());await p.waitForFunction(()=>!document.querySelector('video').paused,null,{timeout:3000,polling:50});
 await p.click('#manual-pause');await p.waitForFunction(()=>CAuto.VideoWatcher.userPaused&&document.querySelector('video').paused);await p.waitForTimeout(1000);assert.equal(await p.evaluate(()=>document.querySelector('video').paused),true);
 }finally{await b.close()}
});


test('真实浏览器：正常前台无缩放连续程序暂停可恢复，关闭插件后不抢播',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(delayedPauseShell('<div class="video-js"><video id="v"></video></div>'));await p.waitForFunction(()=>!document.querySelector('video').paused);
 await p.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.hasFocus=()=>true;document.querySelector('video').currentTime=12});
 for(let i=0;i<3;i++){
  await p.evaluate(()=>document.querySelector('video').pause());
  await p.waitForFunction(()=>!document.querySelector('video').paused,null,{timeout:3000,polling:50});
 }
 assert.deepEqual(await p.evaluate(()=>({manual:CAuto.VideoWatcher.userPaused,reason:CAuto.VideoWatcher.lastPause?.reason})),{manual:false,reason:'external'});
 await p.evaluate(()=>{CAuto.config.enabled=false;document.querySelector('video').pause()});await p.waitForTimeout(900);assert.equal(await p.evaluate(()=>document.querySelector('video').paused),true);
 }finally{await b.close()}
});

test('真实浏览器：平台前台观看限制跨框架生效，返回窗口续播且保留主动暂停',async()=>{
 await playerFrames(async(p,f)=>{
  await p.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.hasFocus=()=>false;document.body.insertAdjacentHTML('afterbegin','<span>完成条件：观看时不可离开或将页面最小化</span>');CAuto.PlaybackOrder.update()});
  await f.waitForFunction(()=>CAuto.VideoWatcher.foregroundPolicy.required&&!CAuto.VideoWatcher.foregroundPolicy.active,null,{timeout:3000,polling:50});
  await f.evaluate(()=>{document.querySelector('video').currentTime=12;document.querySelector('video').pause()});await f.waitForTimeout(800);
  assert.deepEqual(await f.evaluate(()=>({paused:document.querySelector('video').paused,manual:CAuto.VideoWatcher.userPaused,reason:CAuto.VideoWatcher.lastPause.reason})),{paused:true,manual:false,reason:'foreground-required'});
  await p.evaluate(()=>{document.hasFocus=()=>true;CAuto.PlaybackOrder.update()});await f.waitForFunction(()=>!document.querySelector('video').paused,null,{timeout:3000,polling:50});
  await f.evaluate(()=>document.querySelector('.player').insertAdjacentHTML('beforeend','<button id="pause" aria-label="暂停" onclick="document.querySelector(\'video\').pause()">暂停</button>'));
  await f.click('#pause');await f.waitForFunction(()=>CAuto.VideoWatcher.userPaused&&document.querySelector('video').paused);
  await p.evaluate(()=>{document.hasFocus=()=>false;CAuto.PlaybackOrder.update()});await p.waitForTimeout(650);await p.evaluate(()=>{document.hasFocus=()=>true;CAuto.PlaybackOrder.update()});await f.waitForTimeout(800);
  assert.equal(await f.evaluate(()=>document.querySelector('video').paused),true);
 });
});

// These pages use intercepted virtual URLs and mock media; no real course account is accessed.
function productionShell(body,foreground=true){
 const list=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8')).content_scripts.flatMap(c=>c.js);
 const config=boot+`chrome.runtime.getManifest=()=>({version:'${JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8')).version}'});window.browserForeground=${foreground};window.settingsReads=0;const savedGet=chrome.storage.local.get;chrome.storage.local.get=(d,cb)=>{window.settingsReads++;savedGet(d,cb)};chrome.runtime.sendMessage=(message,cb)=>{if(message.type==='CA_WINDOW_FOCUS'&&cb)cb({ok:true,data:{foreground:window.browserForeground}})};Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.hasFocus=()=>false;`;
 const mock=mediaMock.replace('readyState:{get:()=>4}','readyState:{get:()=>paused&&v.hasAttribute("data-needs-play")?0:4}').replace('duration:{get:()=>100}','duration:{get:()=>paused&&v.hasAttribute("data-needs-play")?NaN:100}');
 return '<!doctype html><html><head><style>video{width:320px;height:180px}iframe{width:650px;height:380px}</style></head><body>'+body+scripts(config+mock+list.map(f=>fs.readFileSync(path.join(root,f),'utf8')).join('\n'))+'</body></html>';
}
async function virtualCourse(render,run){
 const b=await browser();try{const c=await b.newContext();await c.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:render(new URL(route.request().url()))}));const p=await c.newPage();p.on('pageerror',error=>console.error('Virtual fixture error:',error.message));await run(p,c)}finally{await b.close()}
}
test('真实浏览器：抖音及非课程页面即使强行载入全部脚本也不干扰视频',async()=>{
 await virtualCourse(()=>productionShell('<video id="free" data-playing></video>'),async p=>{
  for(const url of ['https://www.douyin.com/','https://mooc1.chaoxing.com/login','https://mooc1.chaoxing.com/ananas/modules/video/index.html','https://pan-yz.chaoxing.com/screen/v2/file_fixture']){
   await p.goto(url);await p.waitForTimeout(800);
   assert.deepEqual(await p.evaluate(()=>({active:CAuto.SiteScope.active,controller:!!CAuto.controller,playing:!document.querySelector('video').paused,muted:document.querySelector('video').muted,storage:window.settingsReads,panel:!!document.querySelector('#__ca_panel_host__')})),{active:false,controller:false,playing:true,muted:false,storage:0,panel:false},url);
  }
 });
});
test('真实浏览器：第三方页面嵌入超星播放器不启动课程队列',async()=>{
 await virtualCourse(u=>productionShell(u.hostname==='www.douyin.com'?'<iframe src="https://mooc1.chaoxing.com/ananas/modules/video/index.html"></iframe>':'<video id="embedded" data-playing></video>'),async p=>{
  await p.goto('https://www.douyin.com/');const f=p.frames().find(f=>f.url().includes('/ananas/'));await f.waitForTimeout(900);assert.deepEqual(await f.evaluate(()=>({active:CAuto.SiteScope.active,controller:!!CAuto.controller,playing:!document.querySelector('video').paused,muted:document.querySelector('video').muted})),{active:false,controller:false,playing:true,muted:false});
 });
});
test('真实浏览器：跳转后的新视频在窗口仍在前台但DOM无焦点时自动加载起播',async()=>{
 await virtualCourse(u=>productionShell(u.pathname.includes('/studentstudy')?'<iframe id="course" src="https://mooc1.chaoxing.com/mooc-ans/knowledge/cards"></iframe>':u.pathname.includes('/knowledge/cards')?'<span>观看时不可离开或将页面最小化</span><iframe id="player" src="https://mooc1.chaoxing.com/ananas/modules/video/index.html?part=1"></iframe>':'<div class="player"><video id="new" data-needs-play></video><button id="pause" aria-label="暂停" onclick="document.querySelector(\'video\').pause()">暂停</button></div>'),async p=>{
  await p.goto('https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1');let f=p.frames().find(f=>f.url().includes('/ananas/modules/video/'));await f.waitForFunction(()=>!document.querySelector('video').paused,null,{timeout:8000,polling:50});
  assert.equal(await f.evaluate(()=>CAuto.VideoWatcher.hasPlayed),true);
  const cards=p.frames().find(f=>f.url().includes('/knowledge/cards'));await cards.evaluate(()=>document.querySelector('#player').src='https://mooc1.chaoxing.com/ananas/modules/video/index.html?part=2');
  await p.waitForFunction(()=>document.querySelector('iframe').contentWindow.document.querySelector('#player').src.includes('part=2'));
  f=p.frames().find(f=>f.url().includes('part=2'));await f.waitForFunction(()=>!document.querySelector('video').paused,null,{timeout:8000,polling:50});
  await f.click('#pause');await f.waitForFunction(()=>CAuto.VideoWatcher.userPaused);await f.waitForTimeout(800);assert.equal(await f.evaluate(()=>document.querySelector('video').paused),true);
 });
});
test('真实浏览器：实际离开窗口时不强启，返回窗口后新视频自动起播',async()=>{
 await virtualCourse(u=>productionShell(u.pathname.includes('/studentstudy')?'<span>观看时不可离开或将页面最小化</span><iframe src="https://mooc1.chaoxing.com/ananas/modules/video/index.html"></iframe>':'<video id="new" data-needs-play></video>',false),async p=>{
  await p.goto('https://mooc1.chaoxing.com/mycourse/studentstudy');const f=p.frames().find(f=>f.url().includes('/ananas/'));await f.waitForTimeout(2300);assert.equal(await f.evaluate(()=>document.querySelector('video').paused),true);
  await p.evaluate(()=>window.browserForeground=true);await f.waitForFunction(()=>!document.querySelector('video').paused,null,{timeout:4000,polling:50});
 });
});
test('真实浏览器：课程内跨域文档逐层确认归属后仍启动阅读模块',async()=>{
 await virtualCourse(u=>productionShell(u.pathname.includes('/studentstudy')?'<iframe src="https://mooc1.chaoxing.com/mooc-ans/knowledge/cards"></iframe>':u.pathname.includes('/knowledge/cards')?'<iframe src="https://mooc1.chaoxing.com/ananas/modules/pdf/index.html"></iframe>':u.pathname.includes('/modules/pdf/')?'<iframe src="https://pan-yz.chaoxing.com/screen/v2/file_fixture"></iframe>':'<p>文档正文</p>'),async p=>{
  await p.goto('https://mooc1.chaoxing.com/mycourse/studentstudy');const f=p.frames().find(f=>f.url().includes('pan-yz'));await f.waitForFunction(()=>CAuto.SiteScope.active&&!!CAuto.controller&&!!CAuto.Reader,null,{timeout:5000,polling:50});
 });
});

test('真实浏览器：其他网站打开插件弹窗不注入诊断脚本或重载网页',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(fs.readFileSync(path.join(root,'src/popup/popup.html'),'utf8').replace(/<script[\s\S]*?<\/script>/g,''));
 await p.addScriptTag({content:boot+`window.injectCalls=0;window.reloadCalls=0;chrome.runtime.getManifest=()=>({version:'${JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8')).version}'});chrome.runtime.reload=()=>window.reloadCalls++;chrome.tabs={query:async()=>[{id:7,url:'https://www.douyin.com/'}]};chrome.scripting={executeScript:async()=>{window.injectCalls++;return []}};`});
 await p.addScriptTag({content:source('shared/site-policy.js')+source('popup/popup.js')});await p.evaluate(()=>document.dispatchEvent(new Event('DOMContentLoaded')));await p.waitForTimeout(150);
 assert.match(await p.locator('#statusBar').textContent(),/仅在学习通|不运行插件/);await p.evaluate(()=>runDiagnose());assert.match(await p.locator('#diagOut').inputValue(),/不运行插件/);await p.click('#reloadCourse');assert.deepEqual(await p.evaluate(()=>({injected:injectCalls,reloaded:reloadCalls})),{injected:0,reloaded:0});
 }finally{await b.close()}
});

test('真实浏览器：关闭课程静音恢复插件改过的媒体音量，保留原本静音的媒体',async()=>{
 const b=await browser();try{const p=await b.newPage();const listening=boot.replace('onChanged:{addListener(){}}','onChanged:{addListener(fn){(window.settingListeners ||= []).push(fn)}}');
 await p.setContent(shell('<video id="v"></video><audio id="a"></audio><audio id="already" muted></audio>'+scripts(`document.querySelector('#v').volume=.4;document.querySelector('#a').volume=.6;document.querySelector('#already').volume=.2;`)).replace(boot,listening));
 await p.waitForFunction(()=>!document.querySelector('video').paused&&document.querySelector('#a').volume===0);
 await p.evaluate(()=>window.settingListeners.forEach(fn=>fn({settings:{newValue:{...CAuto.config,mute:false}}},'local')));
 assert.deepEqual(await p.evaluate(()=>['v','a','already'].map(id=>({muted:document.getElementById(id).muted,volume:document.getElementById(id).volume}))),[{muted:false,volume:.4},{muted:false,volume:.6},{muted:true,volume:.2}]);
 }finally{await b.close()}
});

const skipModeShell=html=>realNavigationShell(html).replace(boot,boot.replace("quizMode:'manual'","quizMode:'skip',quizWorkflowVersion:2"));
const skipQuestion='<div class="TiMu"><h3 class="Zy_TItle">1、【单选题】跳过时不展开题目</h3><ul class="answerList"><li>A.甲</li><li>B.乙</li></ul></div>';
const watchQuizScroll=scripts(`window.scrollWrites=[];window.autoClicks=[];window.aiCalls=0;
const scrollDescriptor=Object.getOwnPropertyDescriptor(Element.prototype,'scrollTop');
Object.defineProperty(Element.prototype,'scrollTop',{configurable:true,get:scrollDescriptor.get,set(value){if(this===document.scrollingElement||this.id==='innerQuestions')window.scrollWrites.push(value);scrollDescriptor.set.call(this,value)}});
const realScrollIntoView=Element.prototype.scrollIntoView;Element.prototype.scrollIntoView=function(...args){window.autoClicks.push(this.id||this.tagName);return realScrollIntoView.apply(this,args)};`);

test('真实浏览器：跳过整页题目不展开不滚到底，直接点击底部下一节',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(skipModeShell(watchQuizScroll+'<h1>作业</h1>'+skipQuestion+'<div id="innerQuestions" style="height:180px;overflow:auto">'+skipQuestion+'<div style="height:8000px"></div></div><div style="height:26000px"></div><button id="next" onclick="window.nextCalls=(window.nextCalls||0)+1;window.atNext=[scrollY,document.querySelector(\'#innerQuestions\').scrollTop];history.replaceState({},\'\',\'?chapterId=2\')">下一节</button>').replace('history.replaceState({},\'\',\'?chapterId=2\')',"document.querySelector('h1').textContent='已进入下一节'"));
 await p.waitForFunction(()=>!!CAuto.controller);await p.evaluate(()=>{document.title='作业';CAuto.QuizSolver.askAI=async()=>{aiCalls++;return []}});
 await p.waitForFunction(()=>window.nextCalls===1,null,{timeout:3500,polling:50});
 assert.deepEqual(await p.evaluate(()=>({atNext,scrollWrites,autoClicks,ai:aiCalls,expanded:CAuto.controller.state.hwExpanded})),{atNext:[0,0],scrollWrites:[],autoClicks:[],ai:0,expanded:''});
 }finally{await b.close()}
});

test('真实浏览器：跨框架跳过题目不滚动题目或课程页，仍进入下一节',async()=>{
 const b=await browser(),server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(req.url==='/'?skipModeShell(watchQuizScroll+'<h1>课程</h1><iframe src="http://localhost:'+server.address().port+'/work/doHomeWork"></iframe><div style="height:9000px"></div><button id="next" onclick="window.nextCalls=(window.nextCalls||0)+1;window.atNext=scrollY;document.querySelector(\'h1\').textContent=\'已进入下一节\'">下一节</button>'):skipModeShell(watchQuizScroll+'<h1>作业</h1>'+skipQuestion+'<div style="height:26000px"></div>'))});await new Promise(r=>server.listen(0,r));
 try{const p=await b.newPage();await p.goto('http://127.0.0.1:'+server.address().port+'/');const f=p.frames().find(f=>f.url().includes('/work/'));await p.waitForFunction(()=>window.nextCalls===1,null,{timeout:4500,polling:50});
 assert.deepEqual(await p.evaluate(()=>({atNext,scrollWrites,autoClicks})),{atNext:0,scrollWrites:[],autoClicks:[]});assert.deepEqual(await f.evaluate(()=>({scrollWrites,autoClicks})),{scrollWrites:[],autoClicks:[]});
 }finally{await b.close();await new Promise(r=>server.close(r))}
});

test('真实浏览器：AI展开题目期间切到跳过，停止滚动且不请求答案',async()=>{
 const b=await browser();try{const p=await b.newPage();const listening=boot.replace("quizMode:'manual'","quizMode:'ai',quizWorkflowVersion:2").replace('onChanged:{addListener(){}}','onChanged:{addListener(fn){(window.settingListeners ||= []).push(fn)}}');await p.setContent(realNavigationShell(watchQuizScroll+'<h1>作业</h1>'+skipQuestion+'<div style="height:42000px"></div><button id="next" onclick="window.nextCalls=(window.nextCalls||0)+1;window.atNext=scrollY;document.querySelector(\'h1\').textContent=\'已进入下一节\'">下一节</button>').replace(boot,listening));
 await p.waitForFunction(()=>!!CAuto.controller);await p.evaluate(()=>{document.title='作业';CAuto.QuizSolver.askAI=async()=>{aiCalls++;return []}});await p.waitForFunction(()=>scrollWrites.some(y=>y>0),null,{timeout:3500,polling:30});
 await p.evaluate(()=>{window.beforeSkip=scrollWrites.slice();window.settingListeners.forEach(fn=>fn({settings:{newValue:{...CAuto.config,quizMode:'skip'}}},'local'))});await p.waitForFunction(()=>window.nextCalls===1,null,{timeout:4500,polling:50});
 assert.deepEqual(await p.evaluate(()=>({furtherPositive:scrollWrites.slice(beforeSkip.length).some(y=>y>0),atNext,ai:aiCalls,expanded:CAuto.controller.state.hwExpanded})),{furtherPositive:false,atNext:0,ai:0,expanded:''});
 }finally{await b.close()}
});

test('独立答题在两个平台填入答案，保留播放状态，提交成功后不翻章',async()=>{
 const html='<video id="a" data-playing></video><video id="b"></video><div class="m-choiceQuestion TiMu"><div class="j-title">1. 合成测试题</div><label><input type="radio" name="a">A. 甲</label><label><input type="radio" name="a">B. 乙</label></div><button onclick="window.moved=true">下一节</button>';
 await virtualCourse(url=>productionShell(url.hostname.includes('icourse')?html.replace(' TiMu',''):html.replace('m-choiceQuestion ','').replace('j-title','Zy_TItle')).replace("quizMode:'manual'","quizMode:'ai',autoPlay:false,quizWorkflowVersion:2"),async p=>{
  for(const url of ['https://www.icourse163.org/learn/TEST-1#/learn/quiz','https://mooc1.chaoxing.com/mycourse/studentstudy']){
   await p.goto(url);
   await p.evaluate(()=>{CAuto.QuizSolver.askAI=async groups=>{window.stem=groups[0].stem;return [{index:1,answer:'B'}]}});
   await p.waitForFunction(()=>document.querySelectorAll('input')[1].checked,null,{timeout:4500});
   await p.evaluate(()=>window.dispatchEvent(new CustomEvent('ca-quiz-submitted',{detail:{kind:'page'}})));
   await p.waitForTimeout(2000);
   assert.deepEqual(await p.evaluate(()=>[stem, a.paused,b.paused,a.muted,b.muted,!!window.moved,!!CAuto.controller.state.submissionRoute]),['1. 合成测试题',false,true,false,false,false,false]);
  }
 });
});
test('中国大学 MOOC 学习页启用连播可起播并识别下一课时',async()=>{
 await virtualCourse(()=>productionShell('<video id="clip"></video><button class="j-next" onclick="location.hash=2">下一课时</button>'),async p=>{
  await p.goto('https://www.icourse163.org/learn/DEMO-1#/learn/content');
  await p.waitForFunction(()=>!clip.paused,null,{timeout:5500});
  assert.equal(await p.evaluate(async()=> (await CAuto.Navigator.goNext(clip)).ok),true);
 });
});

test('MOOC 连播中关掉连播后不抢播，仍处理动态出现的自定义选项',async()=>{
 await virtualCourse(()=>productionShell('<video id="clip"></video>').replace("quizMode:'manual'","quizMode:'ai',quizWorkflowVersion:2").replace('onChanged:{addListener(){}}','onChanged:{addListener(fn){window.changeSettings=fn}}'),async p=>{
  await p.goto('https://www.icourse163.org/learn/DEMO-1#/learn/content');
  await p.waitForFunction(()=>!clip.paused,null,{timeout:6000});
  await p.evaluate(()=>{
   changeSettings({settings:{newValue:{...CAuto.config,autoPlay:false}}},'local');
   clip.pause();
   CAuto.QuizSolver.askAI=async()=>[{index:1,answer:'B'}];
   document.body.insertAdjacentHTML('beforeend','<div class="m-choiceQuestion"><div class="j-title">合成题目</div><div class="u-option" role="radio">甲</div><div class="u-option" role="radio">乙</div></div>');
   document.querySelectorAll('.u-option').forEach(el=>el.onclick=()=>el.setAttribute('aria-checked','true'));
  });
  await p.waitForFunction(()=>document.querySelectorAll('.u-option')[1].getAttribute('aria-checked')==='true',null,{timeout:5500});
  assert.deepEqual(await p.evaluate(()=>[clip.paused,clip.muted,clip.volume]),[true,false,1]);
 });
});

test('MOOC 前台逐项保存，后台等待，出现并发限制后保留答案且不提交',async()=>{
 const questions=[1,2,3].map(i=>'<div class="m-choiceQuestion"><div class="j-title">'+i+'. 测试题</div><label><input name="q'+i+'" type="radio">甲</label><label><input name="q'+i+'" type="radio">乙</label></div>').join('');
 await virtualCourse(()=>productionShell(questions+'<button onclick="window.sent=true">提交</button>').replace("quizMode:'manual'","quizMode:'ai',quizWorkflowVersion:2,autoPlay:false,autoSubmitQuiz:false,autoSubmitPolicyVersion:1"),async p=>{
  await p.goto('https://www.icourse163.org/learn/TEST-1#/learn/quiz?id=1');
  await p.evaluate(()=>{
   window.times=[];window.away=false;
   Object.defineProperty(document,'hidden',{configurable:true,get:()=>window.away});
   CAuto.QuizSolver.askAI=async()=>[1,2,3].map(index=>({index,answer:'B'}));
   document.addEventListener('change',()=>{
    times.push(Date.now());
    if(times.length===1)window.away=true;
    if(times.length===2)document.body.insertAdjacentHTML('beforeend','<div role="dialog">并发限制，请稍后再试<button onclick="window.closedTip=true">确定</button></div>');
   });
  });
  await p.waitForFunction(()=>times.length===1,null,{timeout:4500});
  await p.waitForTimeout(1500);
  assert.equal(await p.evaluate(()=>times.length),1);
  await p.evaluate(()=>window.away=false);
  await p.waitForFunction(()=>window.testPanel?.querySelector('.logs').textContent.includes('平台提示操作受限'),null,{timeout:3500});
  await p.waitForTimeout(1500);
  assert.deepEqual(await p.evaluate(()=>[times.length,times[1]-times[0]>=1200,!!window.sent,!!window.closedTip,window.testPanel.querySelector('.ans-list').children.length]),[2,true,false,false,3]);
 });
});

test('MOOC 只填不交，晚回滚的空题补一次，始终未选中的题明确标记',async()=>{
 const html=[1,2,3].map(i=>'<div class="m-choiceQuestion"><div class="j-title">'+i+'. 模拟题</div><label><input type="radio" name="q'+i+'">甲</label><label><input type="radio" name="q'+i+'">乙</label></div>').join('');
 await virtualCourse(()=>productionShell(html+'<button onclick="window.sent=true">提交</button>').replace("quizMode:'manual'","quizMode:'ai',quizWorkflowVersion:2,autoPlay:false,autoSubmitQuiz:false"),async p=>{
  await p.goto('https://www.icourse163.org/learn/DEMO-1#/learn/quiz?id=2');
  await p.evaluate(()=>{
   CAuto.QuizSolver.askAI=async()=>[1,2,3].map(index=>({index,answer:'B'}));
   window.events=[];
   document.addEventListener('change',e=>{
    events.push(e.target.name);
    if(e.target.name==='q2')document.querySelectorAll('input')[1].checked=false;
    if(e.target.name==='q3')e.target.checked=false;
   });
  });
  await p.waitForFunction(()=>window.testPanel?.querySelectorAll('.ans-row').length===3,null,{timeout:12000});
  assert.deepEqual(await p.evaluate(()=>[events,!!window.sent,Array.from(document.querySelectorAll('input:checked'),x=>x.name),window.testPanel.querySelector('.ans-row:last-child').textContent]),[['q1','q2','q3','q1','q3'],false,['q1','q2'],'3B · 待核对']);
 });
});

test('MOOC 全屏前后保留同一个浮窗，动态题型识别排除答题卡',async()=>{
 const block=i=>'<section><div>'+i+'. 单选（1分）</div><p>模拟问题'+i+'</p><label><input type="radio" name="same">A. 甲</label><label><input type="radio" name="same">B. 乙</label></section>';
 const html='<button id="enter" onclick="this.nextElementSibling.requestFullscreen()">进入</button><main style="background:white"><h1>本地模拟测验</h1><aside>答题卡'+block(4)+'</aside></main>';
 await virtualCourse(()=>productionShell(html).replace("quizMode:'manual'","quizMode:'manual',quizWorkflowVersion:2,autoPlay:false"),async p=>{
  await p.goto('https://www.icourse163.org/newExam/quiz?id=1');
  await p.click('#enter');
  await p.waitForFunction(()=>!!document.fullscreenElement,null,{timeout:3000});
  await p.evaluate(body=>document.querySelector('main').insertAdjacentHTML('beforeend',body),block(1)+block(2));
  await p.waitForFunction(()=>document.querySelector('main > #__ca_panel_host__')?.hidden===false,null,{timeout:4500});
  assert.deepEqual(await p.evaluate(()=>{
    window.savedPanel=document.querySelector('#__ca_panel_host__');
    CAuto.ui.setQuizValue('保留输入');
    const rect=savedPanel.getBoundingClientRect();
    return [document.elementFromPoint(rect.x+20,rect.y+12)===savedPanel,CAuto.QuizSolver.capture().map(g=>[g.number,g.options.length])];
  }),[true,[[1,2],[2,2]]]);
  await p.evaluate(()=>document.exitFullscreen());
  await p.waitForFunction(()=>savedPanel.parentElement===document.body,null,{timeout:3000});
  await p.click('#enter');
  await p.waitForFunction(()=>savedPanel.parentElement===document.fullscreenElement,null,{timeout:3000});
  assert.deepEqual(await p.evaluate(()=>[CAuto.ui.quizValue(),document.querySelectorAll('#__ca_panel_host__').length]),['保留输入',1]);
 });
});

test('MOOC 独立练习入口在普通窗口识别 60 道多选题，排除答题卡',async()=>{
 const html='<h1>期末多选练习</h1>'+Array.from({length:60},(_,i)=>'<section><header>'+(i+1)+'. 多选（2分）</header><p>模拟题干'+(i+1)+'</p>'+['A','B','C','D'].map(letter=>'<label><input type="checkbox">'+letter+'. 选项'+letter+'</label>').join('')+'</section>').join('')+'<aside>答题卡<button>1</button><button>2</button><button>提交</button></aside>';
 await virtualCourse(()=>productionShell(html).replace("quizMode:'manual'","quizMode:'manual',quizWorkflowVersion:2,autoPlay:false"),async p=>{
  await p.goto('https://www.icourse163.org/mooc/main/newExam?eid=1&sn=DEMO&cid=2&tid=3');
  await p.waitForFunction(()=>document.querySelector('#__ca_panel_host__')?.hidden===false,null,{timeout:4000});
  assert.deepEqual(await p.evaluate(()=>{
   const groups=CAuto.QuizSolver.capture();
   return [groups.length,groups.every((g,i)=>g.number===i+1 && g.type==='multi' && g.options.length===4),CAuto.QuizSolver.fill(groups[59],'A,C'),document.querySelectorAll('input:checked').length];
  }),[60,true,['A','C'],2]);
 });
});

test('MOOC 独立练习 Ant 选项文字在 label 外，400 控件按组读取并只填不交',async()=>{
 const row=letter=>'<div class="index-module__option__abc"><div class="index-module__optionBody__xyz"><label class="ant-checkbox-wrapper"><span class="ant-checkbox"><input style="opacity:0" class="ant-checkbox-input" type="checkbox"><span class="ant-checkbox-inner"></span></span></label><span class="index-module__optionIndex__abc">'+letter+'.</span><span class="index-module__optionContent__xyz">模拟选项'+letter+'</span></div></div>';
 const html=Array.from({length:100},(_,i)=>'<section><header>'+(i+1)+'. 多选（2分）</header><p>模拟题干'+(i+1)+'</p><div><div><div class="ant-checkbox-group">'+Array.from('ABCD',row).join('')+'</div></div></div></section>').join('')+'<aside>答题卡<button onclick="window.sent=true">提交</button></aside>';
 await virtualCourse(()=>productionShell(html).replace("quizMode:'manual'","quizMode:'ai',quizWorkflowVersion:2,autoPlay:false,autoSubmitQuiz:false"),async p=>{
  await p.goto('https://www.icourse163.org/mooc/main/newExam?eid=1&cid=2');
  await p.evaluate(()=>{CAuto.QuizSolver.askAI=async groups=>{
    window.checkGroups=[groups.length,groups.every((g,i)=>g.number===i+1 && g.stem.endsWith('模拟题干'+(i+1)) && g.type==='multi' && g.options.map(o=>o.text).join(',')==='模拟选项A,模拟选项B,模拟选项C,模拟选项D')];
    window.choiceTimes=[];
    document.addEventListener('change',()=>choiceTimes.push(Date.now()));
    return [{index:100,answer:'A,C'}];
  }});
  await p.waitForFunction(()=>window.testPanel?.querySelectorAll('.ans-row').length===100,null,{timeout:10000});
  const gap=await p.evaluate(()=>choiceTimes[1]-choiceTimes[0]);
  assert.ok(gap>=800 && gap<1200,'选择间隔 '+gap+' ms');
  console.log('多选间隔',gap,'ms');
  assert.deepEqual(await p.evaluate(()=>[checkGroups,Array.from(document.querySelectorAll('input')).flatMap((v,i)=>v.checked?[i]:[]),!!window.sent]),[[100,true],[396,398],false]);
 });
});

test('MOOC 论述练习按大题读取，保留小问和草稿，只填不交',async()=>{
 const html=Array.from({length:8},(_,i)=>'<section><header>'+(i+1)+'. 问答（10分）</header><p>导论<br>1.第一问<br>2.第二问</p><div><div role="toolbar">默认字号</div><div contenteditable="true" style="min-height:40px">'+(i===2?'原草稿':'<p><br></p>')+'</div></div>上传附件</section>').join('')+'<aside>答题卡<button onclick="window.sent=true">提交</button></aside>';
 await virtualCourse(()=>productionShell(html).replace("quizMode:'manual'","quizMode:'ai',quizWorkflowVersion:2,autoPlay:false,autoSubmitQuiz:false"),async p=>{
  await p.goto('https://www.icourse163.org/mooc/main/newExam?eid=1&cid=2');
  await p.evaluate(()=>{CAuto.QuizSolver.askAI=async groups=>{
    window.checkGroups=[groups.length,groups.every((g,i)=>g.number===i+1 && g.stem.endsWith('2.第二问') && g.stem.includes('1.第一问') && g.fields.length===1)];
    return [{index:1,answer:'一答'},{index:2,answer:'二答'},{index:3,answer:'三答'}];
  }});
  await p.waitForFunction(()=>window.testPanel?.querySelectorAll('.ans-row').length===8,null,{timeout:10000});
  assert.deepEqual(await p.evaluate(()=>[checkGroups,Array.from(document.querySelectorAll('section [contenteditable]')).slice(0,3).map(e=>e.innerText.trim()),!!window.sent]),[[8,true],['一答','二答','原草稿'],false]);
 });
});

test('MOOC 正常题干含并发限制仍识别，隐藏消息不阻止作答',async()=>{
 await virtualCourse(()=>productionShell('<div role="alert" hidden>操作过于频繁</div><div class="m-choiceQuestion"><div class="j-title">1. 并发限制是什么？</div><label><input name="q" type="radio">甲</label><label><input name="q" type="radio">乙</label></div>'),async p=>{
  await p.goto('https://www.icourse163.org/learn/DEMO#/learn/quiz?id=1');
  assert.equal(await p.evaluate(()=>CAuto.QuizSolver.moocReady()),true);
  assert.equal(await p.evaluate(()=>{document.querySelector('[role=alert]').hidden=false;return CAuto.QuizSolver.moocReady()}),false);
 });
});
test('学习通三层框架传递重新识别，答题期间阻止顶层自动切换',async()=>{
 await virtualCourse(u=>productionShell(u.pathname.includes('studentstudy')?
  '<iframe src="https://mooc1.chaoxing.com/knowledge/cards"></iframe>':u.pathname.includes('cards')?
  '<iframe src="https://mooc2.chaoxing.com/work/quiz"></iframe>':
  '<div class="TiMu"><h3 class="Zy_TItle">1、【单选题】测试</h3><ul class="answerList"><li>A.甲</li><li>B.乙</li></ul></div>'),async p=>{
  await p.goto('https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1');
  const f=p.frames().find(x=>x.url().includes('/work/'));
  await f.waitForFunction(()=>!!window.CAuto?.controller);
  await f.evaluate(()=>{window.retryCount=0;CAuto.config.quizMode='ai';CAuto.QuizSolver.askAI=async()=>{window.retryCount++;return []}});
  await p.evaluate(()=>CAuto.onUserAction('ans-retry'));
  await f.waitForFunction(()=>retryCount>0,null,{timeout:5000});
  await f.evaluate(()=>CASitePolicy.post(top,{__ca:1,kind:'hold'}));
  await p.waitForFunction(()=>CAuto.controller.state.holdUntil>Date.now(),null,{timeout:3000});
  await f.evaluate(()=>CASitePolicy.post(top,{__ca:1,kind:'release-hold'}));
  await p.waitForFunction(()=>!CAuto.controller.state.holdUntil,null,{timeout:3000});
 });
});
test('截图会话超时后恢复面板',async()=>{
 const b=await browser();try{const p=await b.newPage();await p.setContent(shell('<div id="__ca_panel_host__"></div>',false));
 const states=await p.evaluate(async()=>{
  const panel=document.querySelector('#__ca_panel_host__');
  const real=setTimeout;window.setTimeout=(fn,ms,...args)=>real(fn,ms===30000?20:ms,...args);
  await CAuto.QuestionCapture.toTop({action:'begin',session:'test'});
  const before=panel.style.visibility;
  await new Promise(r=>real(r,70));return [before,panel.style.visibility];
 });assert.deepEqual(states,['hidden','']);
 }finally{await b.close()}
});
