/**
 * 临时验证脚本：用模拟 DOM 检查 captureDom 能否识别「无 input」的题目结构。
 * 覆盖超星学习通作业页的典型形态（div.TiMu > ul > li「A、xxx」）。
 */
'use strict';

globalThis.window = {
  getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  innerWidth: 1200,
  innerHeight: 900,
  top: null,
  self: null,
};
globalThis.document = {
  querySelectorAll: () => [],
  querySelector: () => null,
  styleSheets: [],
};

require('../src/shared/utils.js');
require('../src/shared/config.js');

const U = globalThis.CAuto.utils;

const allNodes = [];

function el(tag, text, cls) {
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    textContent: text || '',
    ownText: text || '',
    className: cls || '',
    attrs: {},
    getAttribute(k) {
      return this.attrs[k] === undefined ? null : this.attrs[k];
    },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel === '[qid]' && cur.attrs && cur.attrs.qid) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    parentElement: null,
    children: [],
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ width: 120, height: 22, left: 0, top: 0, right: 120, bottom: 22 }),
    closest: () => null,
    scrollIntoView() {},
    click() {
      node.className = String(node.className || '') + ' check_answer';
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    isConnected: true,
  };
  allNodes.push(node);
  return node;
}

/** 浏览器里 textContent 会包含子孙文本，mock 必须手动同步，否则题干永远为空 */
function syncText(node) {
  node.textContent = (node.ownText || '') + node.children.map((c) => c.textContent).join('');
  return node.textContent;
}

function append(parent, child) {
  child.parentElement = parent;
  parent.children.push(child);
  let cur = parent;
  while (cur) {
    syncText(cur);
    cur = cur.parentElement;
  }
  return child;
}

// ---- 构造两道超星风格题目：没有 input，选项是 li ----
const quiz = el('div', '', 'TiMu');
append(quiz, el('div', '1、【单选题】以下哪项属于操作系统的功能？', 'Zy_TItle'));

const ul1 = append(quiz, el('ul', '', 'Zy_ulTop'));
['A、进程管理', 'B、编译代码', 'C、绘制图形', 'D、编辑文档'].forEach((t) => append(ul1, el('li', t)));

const quiz2 = el('div', '', 'TiMu');
append(quiz2, el('div', '2、【多选题】下列属于输入设备的有？', 'Zy_TItle'));
const ul2 = append(quiz2, el('ul', '', 'Zy_ulTop'));
['A、键盘', 'B、鼠标', 'C、显示器', 'D、扫描仪'].forEach((t) => append(ul2, el('li', t)));

// 第 3 题：带 qid，验证多了题之后仍然逐题拆分，不会只认出第一道
const quiz3 = el('div', '', 'TiMu');
append(quiz3, el('div', '3、【单选题】计算机的核心部件是？', 'Zy_TItle'));
const ul3 = append(quiz3, el('ul', '', 'Zy_ulTop'));
['A、内存', 'B、CPU', 'C、硬盘', 'D、显示器'].forEach((t) => {
  const li = append(ul3, el('li', t));
  li.setAttribute('qid', '9003');
});

// 第 4 题：新版模板 —— 字母是独立的圆圈子节点，拼出来是「A苹果」，没有分隔符
const quiz4 = el('div', '', 'questionLi');
append(quiz4, el('div', '4、【单选题】测试新模板的识别？', 'Zy_TItle'));
const ul4 = append(quiz4, el('ul', '', 'answerList'));
['A', 'B'].forEach((letter, idx) => {
  const li = el('li', '', 'answerItem');
  append(li, el('span', letter, 'circle'));
  append(li, el('span', ['苹果', '香蕉'][idx], 'content'));
  append(ul4, li);
});

// 第 5 题：判断题 —— 选项就是「对 / 错」，没有 A/B 前缀；题干含「如图」触发图片题标记
const quiz5 = el('div', '', 'TiMu');
append(quiz5, el('div', '5、【判断题】如图所示，地球是圆的。', 'Zy_TItle'));
const ul5 = append(quiz5, el('ul', '', 'Zy_ulTop'));
append(ul5, el('li', '对'));
append(ul5, el('li', '错'));

// 干扰项：导航列表，文本不以 A、开头，不应被识别成题目
const nav = el('ul', '', 'chapterList');
['第一章 绪论', '第二章 概述'].forEach((t) => append(nav, el('li', t)));

// isVisible 要求元素本身可见，父级也要有尺寸；mock 里都返回固定尺寸
U.deepQueryAll = (selector) => (String(selector).indexOf('input') === 0 ? [] : allNodes);

require('../src/shared/answers.js');
require('../src/content/quiz-solver.js');
const S = globalThis.CAuto.QuizSolver;

let pass = 0;
let total = 0;
function check(name, ok, detail) {
  total += 1;
  if (ok) pass += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' → ' + detail : ''}`);
}

const groups = S.capture();
check('识别出 5 道题（含新模板与判断题）', groups.length === 5, `实际 ${groups.length}`);
check(
  '每道题都有题干',
  groups.every((g) => g.stem && g.stem.length >= 6),
  groups.map((g) => g.stem.slice(0, 12)).join(' | ')
);
check(
  '题干之间不串题',
  groups[0].stem.indexOf('输入设备') < 0 && groups[1].stem.indexOf('操作系统') < 0,
  `${groups[0].stem.slice(0, 16)} || ${groups[1].stem.slice(0, 16)}`
);

if (groups.length === 5) {
  const g1 = groups[0];
  check('第 1 题 4 个选项', g1.options.length === 4, `实际 ${g1.options.length}`);
  check(
    '第 1 题选项字母正确',
    g1.options.map((o) => o.letter).join('') === 'ABCD',
    g1.options.map((o) => o.letter).join('')
  );
  check('第 1 题选项文本正确', g1.options[1].text === '编译代码', g1.options[1].text);
  check('第 1 题题干含题目内容', g1.stem.indexOf('操作系统的功能') >= 0, g1.stem);
  check('第 1 题题干不含选项文本', g1.stem.indexOf('进程管理') < 0, g1.stem);
  check('第 1 题识别为单选', g1.type === 'single', g1.type);

  const g2 = groups[1];
  check('第 2 题识别为多选', g2.type === 'multi', g2.type);
  check('第 2 题题干正确', g2.stem.indexOf('输入设备') >= 0, g2.stem);

  const g3 = groups[2];
  check('第 3 题按 qid 独立成组', g3.stem.indexOf('核心部件') >= 0, g3.stem);
  check('第 3 题 4 个选项', g3.options.length === 4, `实际 ${g3.options.length}`);

  const g4 = groups[3];
  check('第 4 题新模板被识别', g4.stem.indexOf('新模板') >= 0, g4.stem);
  check(
    '第 4 题选项字母来自独立子节点',
    g4.options.map((o) => o.letter).join('') === 'AB',
    g4.options.map((o) => o.letter).join('')
  );
  check('第 4 题选项文本正确', g4.options[0].text === '苹果', g4.options[0].text);

  const g5 = groups[4];
  check('第 5 题判断题被识别', g5.stem.indexOf('判断题') >= 0, g5.stem);
  check(
    '第 5 题选项是「对/错」',
    g5.options.map((o) => o.letter).join('') === '对错',
    g5.options.map((o) => o.letter).join('')
  );
  check('第 5 题含「如图」触发图片题标记', g5.hasImage === true, String(g5.hasImage));
  check('第 1 题无图片标记', g1.hasImage === false, String(g1.hasImage));

  const judge = S.fill(g5, '对');
  check('判断题填「对」命中', judge.length === 1 && judge[0] === '对', judge.join(','));

  const picked = S.fill(g1, 'B');
  check('填 B 命中 1 个选项', picked.length === 1 && picked[0] === 'B', picked.join(','));
  check('点击后选项进入选中态', S.verify(g1).indexOf('B') >= 0, S.verify(g1).join(','));

  const multi = S.fill(g2, 'A,D');
  check('多选填 A,D 命中 2 个', multi.length === 2, multi.join(','));
}

// 字体加密检测：必须真有 @font-face 定义，只有 class 引用不算（避免误报）
check('无样式表时判定为未加密', S.fontEncrypted() === false);
globalThis.document.styleSheets = [
  { cssRules: [{ type: 1, style: { fontFamily: 'font-cxsecret' } }] },
];
check('只有普通规则引用 font-cxsecret 不算加密', S.fontEncrypted() === false);
globalThis.document.styleSheets = [
  { cssRules: [{ type: 5, style: { fontFamily: 'font-cxsecret' } }] },
];
check('存在 @font-face 定义才算加密', S.fontEncrypted() === true);
globalThis.document.styleSheets = [];

console.log(`\n结果：${pass}/${total} 通过`);
process.exit(pass === total ? 0 : 1);
