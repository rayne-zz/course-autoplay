'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'..');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
function policy(){return vm.runInNewContext(read('src/shared/site-policy.js')+';CASitePolicy',{URL});}
test('范围白名单只接受学习通课程和课程框架，拒绝其他网站、伪域名及非课程预览',()=>{
 const p=policy();
 for(const url of ['https://www.douyin.com/','https://mooc1.chaoxing.com.evil.test/mycourse/studentstudy','https://chaoxing.com@evil.test/mycourse/studentstudy','file:///mycourse/studentstudy','https://pan-yz.chaoxing.com/screen/v2/file_test','https://mooc1.chaoxing.com/login'])assert.equal(p.isCourseRoot(url),false,url);
 assert.equal(p.isCourseRoot('https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1'),true);
 assert.equal(p.isCourseFrame('https://mooc1.chaoxing.com/ananas/modules/video/index.html'),true);
 assert.equal(p.isCourseFrame('https://pan-yz.chaoxing.com/screen/v2/file_fixture'),true);
 assert.equal(p.isCourseFrame('https://www.douyin.com/ananas/modules/video/index.html'),false);
 assert.equal(p.isCourseRoot('https://www.icourse163.org/learn/TEST-1#/learn/content'),true);
 for (const url of ['https://www.icourse163.org/','https://www.icourse163.org/course/TEST','https://www.icourse163.org.example.org/learn/TEST']) assert.equal(p.isCourseRoot(url),false);
 assert.equal(p.samePlatform('https://www.icourse163.org','https://mooc1.chaoxing.com'),false);
 assert.equal(p.isCourseRoot('https://www.icourse163.org/mooc/main/newExam?eid=1&cid=2'),true);
 assert.equal(p.isCourseRoot('https://www.icourse163.org/mooc/main/newExamOther'),false);
 const m=JSON.parse(read('manifest.json'));
 for(const c of m.content_scripts){assert.deepEqual(c.matches,['*://*.chaoxing.com/*','https://www.icourse163.org/learn/*','https://www.icourse163.org/spoc/learn/*','https://www.icourse163.org/newExam/*','https://www.icourse163.org/mooc/main/newExam*','https://icourse163.org/learn/*']);assert.equal(!!c.match_about_blank,false);assert.ok(c.js.indexOf('src/content/site-scope.js')<c.js.indexOf('src/content/main.js'));}
});
test('窗口前台状态以活动标签页、真实窗口焦点和最小化状态为准',()=>{
 for(const c of [
  {tabActive:true,focused:true,state:'normal',expected:true},
  {tabActive:true,focused:false,state:'normal',expected:false},
  {tabActive:false,focused:true,state:'normal',expected:false},
  {tabActive:true,focused:true,state:'minimized',expected:false},
  {tabActive:true,focused:true,state:'normal',discarded:true,expected:false},
 ]){
  let listener,reply;
  const box={URL,chrome:{runtime:{onMessage:{addListener:f=>listener=f}},tabs:{get:(id,cb)=>cb({id,active:c.tabActive,windowId:9,url:'https://mooc1.chaoxing.com/mycourse/studentstudy',discarded:c.discarded})},windows:{get:(id,cb)=>cb({focused:c.focused,state:c.state})}}};
  vm.runInNewContext(read('src/shared/site-policy.js')+read('src/window-focus.js'),box);
  listener({type:'CA_WINDOW_FOCUS'},{frameId:0,tab:{id:7},url:'https://mooc1.chaoxing.com/mycourse/studentstudy'},r=>reply=r);
  assert.equal(reply.ok,true);assert.equal(reply.data.foreground,c.expected);
  reply=null;listener({type:'CA_WINDOW_FOCUS'},{frameId:0,tab:{id:7},url:'https://www.douyin.com/'},r=>reply=r);assert.equal(reply.ok,false);
 }
});
