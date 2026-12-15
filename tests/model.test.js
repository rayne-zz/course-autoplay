/**
 * 验证模型名纠错：把常见错写收敛到官方可用 ID。
 * 用 vm 在沙箱里执行 background.js，拿到内部函数而不触发扩展 API。
 */
'use strict';

const fs = require('fs');
const vm = require('vm');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'background.js'), 'utf8');

const sandbox = { URL,
  chrome: {
    runtime: { onMessage: { addListener() {} } },
    storage: { local: { get: (d, cb) => cb({}) } },
  },
  console,
  fetch: () => Promise.reject(new Error('not called')),
};
vm.createContext(sandbox);
vm.runInContext(src, sandbox);

const normalizeModel = sandbox.normalizeModel;
if (typeof normalizeModel !== 'function') {
  console.error('FAIL 没有导出 normalizeModel');
  process.exit(1);
}

const DS = 'https://api.deepseek.com';
const cases = [
  ['deepseek-v4.1-flash', DS, 'deepseek-flash', true],
  ['deepseek-v4.1', DS, 'deepseek-flash', true],
  ['deepseek-chat', DS, 'deepseek-flash', true],
  ['deepseek-reasoner', DS, 'deepseek-flash', true],
  ['DeepSeek-V4.1-Flash', DS, 'deepseek-flash', true],
  ['deepseek-flash', DS, 'deepseek-flash', false],
  ['deepseek-v4-pro', DS, 'deepseek-v4-pro', false],
  ['gpt-4o-mini', 'https://api.openai.com/v1', 'gpt-4o-mini', false],
];

let pass = 0;
cases.forEach(([input, base, expect, hasNote]) => {
  const [got, note] = normalizeModel(input, base);
  const ok = got === expect && (hasNote ? note.length > 0 : note === '');
  if (ok) pass += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${input} -> ${got}${note ? '  (' + note + ')' : ''}`);
});

console.log(`\n结果：${pass}/${cases.length} 通过`);
process.exit(pass === cases.length ? 0 : 1);
