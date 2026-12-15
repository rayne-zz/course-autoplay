'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const A = require('../src/shared/answers.js');
const single = { index: 1, type: 'single', options: ['A. -1', 'B. 1', 'C. 10'] };
test('答案精确匹配，保留数学正负号，不使用子串匹配', () => {
  assert.equal(A.resolve(single, '-1'), 'A');
  assert.equal(A.resolve(single, '1'), 'B');
  assert.equal(A.resolve(single, '0'), '');
  assert.equal(A.resolve(single, 'AB'), '');
  assert.equal(A.resolve(single, 'D'), '');
  assert.equal(A.resolve(single, 'Ｂ'), 'B');
});
test('多选数组、判断题、图片题和简答题', () => {
  assert.equal(A.resolve({ ...single, type: 'multi' }, ['A', 'C']), 'A,C');
  assert.equal(A.resolve({ type: 'judge', options: ['对. 对', '错. 错'] }, '错误'), '错');
  assert.equal(A.resolve({ type: 'judge', options: ['A. 正确', 'B. 错误'] }, false), 'B');
  assert.equal(A.resolve({ ...single, hasImage: true }, 'A'), '');
  assert.equal(A.resolve({ ...single, encrypted: true }, 'A'), '');
  assert.equal(A.resolve({ type: 'text' }, 'x = -2'), 'x = -2');
});
function background(responses) {
  const calls = [];
  const sandbox = { URL, CAnswer: A, console, AbortController, setTimeout, clearTimeout,
    chrome: { runtime: { onMessage: { addListener() {} } }, storage: { local: { get: (d, cb) => cb({ ai: { baseUrl: 'http://localhost:11434/v1', model: 'test' } }) } } },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body); calls.push(body);
      const answer = responses.shift();
      assert.notEqual(answer, undefined, 'Unexpected API request');
      if (answer.error) return { ok: false, status: answer.error, text: async () => 'mock error' };
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ answers: answer.answers || answer }) }, finish_reason: answer.finish || 'stop' }] }) };
    } };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/background.js'), 'utf8'), sandbox);
  return { sandbox, calls };
}
test('所有答案缺失也逐题补问，保留题号，修复空答案和非法选项', async () => {
  const { sandbox: s, calls } = background([[], [{ index: 7, answer: 'A' }], [{ index: 9, answer: 'B' }]]);
  const result = await s.askModel({ questions: [{ ...single, index: 7 }, { ...single, index: 9 }] });
  assert.deepEqual(JSON.parse(JSON.stringify(result.answers)).map((a) => [a.index, a.answer]), [[7, 'A'], [9, 'B']]);
  assert.equal(calls.length, 3);
  assert.match(calls[1].messages[1].content, /第7题/);
});
test('重复且冲突的答案不能悄悄采用第一条；按原题号匹配', async () => {
  const { sandbox: s } = background([[{ index: 1, answer: 'A' }, { index: 1, answer: 'B' }, { index: 99, answer: 'C' }], [{ index: 1, answer: 'C' }], [{ index: 2, answer: 'D' }]]);
  const result = await s.askModel({ questions: [single, { ...single, index: 2 }] });
  assert.equal(result.answers[0].answer, 'C');
  assert.equal(result.answers[1].answer, null);
  assert.equal(result.missed, 1);
});
test('图片和加密题不发给纯文字模型猜测；不确定答案不强行重问', async () => {
  const { sandbox: s, calls } = background([[{ index: 1, answer: null, status: 'uncertain', reason: '缺少条件' }]]);
  const result = await s.askModel({ questions: [single, { ...single, index: 2, hasImage: true }, { ...single, index: 3, encrypted: true }] });
  assert.equal(result.missed, 3);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0].messages[1].content, /第[23]题/);
});
test('长页面分批请求，输出截断后逐题补答', async () => {
  const { sandbox: s, calls } = background([{ answers: [], finish: 'length' }, ...Array.from({ length: 6 }, (_, i) => [{ index: i + 1, answer: 'A' }])]);
  const result = await s.askModel({ questions: Array.from({ length: 6 }, (_, i) => ({ ...single, index: i + 1 })) });
  assert.equal(result.missed, 0);
  assert.equal(calls.length, 7);
  assert.doesNotMatch(calls[0].messages[1].content, /第6题/);
});

test('DeepSeek 请求启用 high 推理，不把推理草稿当作最终答案', async () => {
  const { sandbox: s, calls } = background([[{index:1,answer:'A'}]]);
  await s.askOnce({base:'https://api.deepseek.com',apiKey:'mock',model:'deepseek-flash',questions:[single]});
  assert.deepEqual(calls[0].thinking,{type:'enabled'});
  assert.equal(calls[0].reasoning_effort,'high');
  assert.equal(calls[0].temperature,undefined);
  s.fetch=async()=>({ok:true,json:async()=>({choices:[{message:{content:'',reasoning_content:'{"answers":[{"index":1,"answer":"B"}]}'}}]})});
  assert.equal((await s.askOnce({base:'http://localhost',apiKey:'',model:'test',questions:[single]})).length,0);
});

test('DeepSeek Flash 图片能力及请求格式：加密题发送图片而非乱码；不带图片不采信答案', async () => {
  const { sandbox:s,calls }=background([[{index:1,answer:'B'}]]);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/visual-background.js'),'utf8'),s);
  assert.equal(s.supportsVisual({model:'deepseek-flash'}),true);
  assert.equal(s.supportsVisual({model:'deepseek-v4-pro'}),false);
  assert.equal(s.supportsVisual({model:'deepseek-flash',inputMode:'text'}),false);
  s.chrome.storage.local.get=(d,cb)=>cb({ai:{baseUrl:'http://localhost:11434/v1',model:'deepseek-flash'}});
  const result=await s.askModel({questions:[{...single,stem:'摴摲变',encrypted:true,hasImage:true,visualReady:true,images:['data:image/png;base64,iVBORw0KGgo=']}]});
  assert.equal(result.answers[0].answer,'B');
  assert.equal(calls[0].messages[1].content.filter((p)=>p.type==='image_url').length,1);
  assert.doesNotMatch(JSON.stringify(calls[0].messages[1].content),/摴摲变/);
  assert.equal(A.resolve({...single,hasImage:true,visualReady:true},'B'),'B');
  assert.equal((await s.askModel({questions:[{...single,hasImage:true,visualReady:true,images:[]}]})).answers[0].answer,null);
});

test('取消答题中止接口且不继续处理后续题目',async()=>{
  const {sandbox:s}=background([]);let calls=0;const controller=new AbortController();
  let started;const waiting=new Promise((r)=>{started=r});
  s.fetch=async(url,init)=>{calls++;started();return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>{const err=new Error('aborted');err.name='AbortError';reject(err)}))};
  const task=s.askModel({questions:Array.from({length:6},(_,i)=>({...single,index:i+1}))},()=>{},controller.signal);
  await waiting;controller.abort();await assert.rejects(task,/取消/);assert.equal(calls,1);
});

for (const limited of [false,true]) test('论述题双批并行，按题号复原，限流只重试失败批次 '+limited,async()=>{
  const {sandbox:s}=background([]);
  s.chrome.storage.local.get=(_,cb)=>cb({ai:{baseUrl:'https://example.org',apiKey:'mock',model:'test'}});
  const calls=[];
  let active=0, peak=0;
  s.askOnce=async ({questions})=>{
    calls.push(questions.map(q=>q.index).join(','));
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setTimeout(resolve,questions[0].index===1?80:10));
    active--;
    if(limited && calls.length===2 && questions[0].index===5) throw Object.assign(new Error('limited'),{status:429});
    return questions.map(q=>({index:q.index,answer:'答案'+q.index}));
  };
  const questions=Array.from({length:8},(_,i)=>({type:'text',essay:true,index:i+1}));
  const result=await s.askModel({questions});
  assert.equal(peak,2);
  assert.deepEqual(calls,limited?['1,2,3,4','5,6,7,8','5,6,7,8']:['1,2,3,4','5,6,7,8']);
  assert.deepEqual(Array.from(result.answers,a=>a.answer),questions.map(q=>'答案'+q.index));
});
