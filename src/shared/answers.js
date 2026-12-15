/* Answer validation shared by the background and content scripts. */
(function () {
  'use strict';
  const exact = (text) => String(text == null ? '' : text).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const truth = (text) => /^(对|正确|是|√|✓|true)$/i.test(exact(text)) ? true :
    /^(错|错误|否|×|✗|false)$/i.test(exact(text)) ? false : null;
  function resolve(question, value) {
    if (value == null || ((question.hasImage || question.encrypted) && !question.visualReady)) return '';
    const raw = (Array.isArray(value) ? value.join(',') : String(value)).normalize('NFKC').trim();
    if (!raw || /^(\?|未知|不确定|待核对|无法判断|null)$/i.test(raw)) return '';
    if (question.type === 'text') return raw;
    const options = (question.options || []).map((o, i) => {
      if (typeof o !== 'string') return o;
      const m = o.match(/^\s*([A-H对错])\s*[.、:：]\s*/i);
      return { letter: m ? m[1].toUpperCase() : String.fromCharCode(65 + i), text: m ? o.slice(m[0].length) : o };
    });
    let selected = [];
    if (/^[A-H](?:[\s,，;；、/|]*[A-H])*$/i.test(raw)) {
      const letters = [...new Set(raw.toUpperCase().match(/[A-H]/g))];
      selected = letters.map((letter) => options.find((o) => o.letter === letter));
      if (selected.some((o) => !o)) return '';
    } else {
      const t = truth(raw);
      if (t !== null) selected = options.filter((o) => truth(o.text) === t || truth(o.letter) === t);
      else {
        const full = options.filter((o) => exact(o.text) === exact(raw));
        selected = full.length ? full : raw.split(/[,，;；、|]/).map((part) => options.find((o) => exact(o.text) === exact(part)));
        if (selected.some((o) => !o)) return '';
      }
    }
    selected = [...new Set(selected)];
    if (!selected.length || (question.type !== 'multi' && selected.length !== 1)) return '';
    return selected.map((o) => o.letter).join(',');
  }
  const api = { resolve, truth, exact };
  globalThis.CAnswer = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
