'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'..');
function harness(){
 const tabs=new Map([
  [1,{id:1,url:'https://mooc1.chaoxing.com/mycourse/studentstudy',mutedInfo:{muted:false}}],
  [2,{id:2,url:'https://www.douyin.com/',mutedInfo:{muted:false}}],
  [3,{id:3,url:'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=2',mutedInfo:{muted:true,reason:'user'}}],
 ]), state={settings:{enabled:true,mute:true},session:{}},updates=[],events={};
 const chrome={runtime:{id:'test-extension',onMessage:{addListener:f=>events.message=f}},storage:{local:{get:(d,cb)=>cb({...d,settings:state.settings})},session:{get:(d,cb)=>cb({...d,...state.session}),set:(v,cb)=>{Object.assign(state.session,v);cb()}},onChanged:{addListener:f=>events.storage=f}},tabs:{
  get:(id,cb)=>cb(tabs.get(id)),query:(q,cb)=>cb([...tabs.values()]),
  update:(id,update,cb)=>{updates.push([id,update.muted]);const t=tabs.get(id);t.mutedInfo={muted:update.muted,reason:'extension',extensionId:'test-extension'};cb(t)},
  onUpdated:{addListener:f=>events.updated=f},onRemoved:{addListener:f=>events.removed=f},
 }};
 function load(){const box={chrome,URL};vm.runInNewContext(fs.readFileSync(path.join(root,'src/shared/site-policy.js'),'utf8')+fs.readFileSync(path.join(root,'src/tab-mute.js'),'utf8'),box);return box.CACourseTabMute;}
 return {tabs,state,updates,events,load};
}
test('标签页静音仅接管学习通，开关关闭后恢复，保留用户原本静音',async()=>{
 const h=harness(),helper=h.load();await helper.idle();assert.deepEqual(h.updates,[[1,true]]);assert.equal(h.tabs.get(2).mutedInfo.muted,false);
 h.state.settings.mute=false;h.events.storage({settings:{}},'local');await helper.idle();assert.deepEqual(h.updates,[[1,true],[1,false]]);assert.equal(h.tabs.get(3).mutedInfo.muted,true);
 h.state.settings.mute=true;await helper.sync();h.state.settings.enabled=false;await helper.sync();assert.equal(h.tabs.get(1).mutedInfo.muted,false);
});
test('课程页切到抖音恢复插件静音，服务工作进程重启仍能恢复接管状态',async()=>{
 const h=harness();let helper=h.load();await helper.idle();h.tabs.get(1).url='https://www.douyin.com/';h.events.updated(1,{url:h.tabs.get(1).url});await helper.idle();assert.equal(h.tabs.get(1).mutedInfo.muted,false);assert.equal(h.tabs.get(2).mutedInfo.muted,false);
 h.tabs.get(1).url='https://mooc1.chaoxing.com/mycourse/studentstudy';await helper.sync();h.state.settings.mute=false;helper=h.load();await helper.idle();assert.equal(h.tabs.get(1).mutedInfo.muted,false);assert.equal(h.tabs.get(3).mutedInfo.muted,true);
});
test('用户随后手动静音或其他扩展接管时，插件不擅自取消',async()=>{
 for(const info of [{muted:true,reason:'user'},{muted:true,reason:'extension',extensionId:'other'}]){
  const h=harness(),helper=h.load();await helper.idle();h.tabs.get(1).mutedInfo=info;h.state.settings.mute=false;await helper.sync();assert.equal(h.tabs.get(1).mutedInfo.muted,true);assert.deepEqual(h.updates,[[1,true]]);
 }
});

test('只答题时两个平台均不接管标签页声音',async()=>{
 const h=harness();h.tabs.get(2).url='https://www.icourse163.org/learn/TEST-1';h.state.settings.autoPlay=false;
 const helper=h.load();await helper.idle();assert.deepEqual(h.updates,[]);
 h.state.settings.autoPlay=true;await helper.sync();h.state.settings.autoPlay=false;await helper.sync();
 assert.deepEqual(h.updates,[[1,true],[2,true],[1,false],[2,false]]);
});
