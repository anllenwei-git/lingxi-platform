// 通用定位器：多属性扫描 + 候选生成 + 降级自愈
// 真实站点不一定有 data-testid（SauceDemo 用 data-test），所以不能写死 getByTestId。
const ATTR_PRIORITY = ['data-testid', 'data-test', 'aria-label', 'name', 'placeholder', 'id'];
const ATTR_SCORE = {
  'data-testid': 100,
  'data-test': 95,
  'aria-label': 80,
  'name': 75,
  'placeholder': 60,
  'id': 55,
};

function makeAttrSelector(attr, value) {
  return `[${attr}=${JSON.stringify(value)}]`;
}

// 这个函数会被 page.evaluate 序列化到浏览器里执行，所以常量必须内置在函数内
function collectElementsInPage(attrs) {
  const SCORE = {
    'data-testid': 100, 'data-test': 95, 'aria-label': 80,
    'name': 75, 'placeholder': 60, 'id': 55,
  };
  const picked = new Set();
  attrs.forEach(a => document.querySelectorAll(`[${a}]`).forEach(el => picked.add(el)));
  document.querySelectorAll('button, a, input, select, textarea, [role="button"]').forEach(el => picked.add(el));

  return Array.from(picked).map(el => {
    const tag = el.tagName.toLowerCase();
    const locators = [];
    attrs.forEach(a => {
      const v = el.getAttribute(a);
      if (v && v.trim()) {
        locators.push({
          type: 'attr', attr: a, value: v.trim(),
          selector: `[${a}=${JSON.stringify(v.trim())}]`,
          score: SCORE[a] || 40,
        });
      }
    });
    const ph = el.getAttribute('placeholder');
    if (ph && tag === 'input') {
      locators.push({
        type: 'placeholder', value: ph,
        selector: `input[placeholder=${JSON.stringify(ph)}]`, score: 50,
      });
    }
    const txt = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (txt && txt.length <= 40 && ['button', 'a', 'h1', 'h2', 'span'].includes(tag)) {
      locators.push({ type: 'text', value: txt, selector: `text=${JSON.stringify(txt)}`, score: 35 });
    }
    locators.sort((a, b) => b.score - a.score);

    const options = tag === 'select'
      ? Array.from(el.options).map(o => o.value).filter(Boolean)
      : [];
    const visible = !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    return {
      testid: locators[0] ? locators[0].value : '',
      tag,
      role: el.getAttribute('role') || '',
      text: txt,
      options,
      visible,
      locators,
      primary: locators[0] ? locators[0].selector : '',
      primaryValue: locators[0] ? locators[0].value : '',
      primaryAttr: locators[0] ? locators[0].attr : '',
    };
  }).filter(e => e.locators.length > 0);
}

async function scanElements(page, attrs = ATTR_PRIORITY) {
  return page.evaluate(collectElementsInPage, attrs);
}

// 给步骤挑定位器：优先 step.locator，其次按 target 在所有属性里找，再带上录制时的候选
function buildCandidates(step, elements = [], baselineLocators = []) {
  const out = [];
  const push = l => {
    if (!l || !l.selector) return;
    if (out.some(x => x.selector === l.selector)) return;
    out.push(l);
  };

  if (step.locator) push(step.locator);
  if (step.target) {
    // 兜底：元素没有定位属性时，可直接写 css=... 或 xpath=...
    if (/^(css|xpath)=/.test(step.target)) {
      push({
        type: step.target.startsWith('css=') ? 'css' : 'xpath',
        value: step.target, selector: step.target, score: 80,
      });
    } else {
      const el = elements.find(e =>
        e.primaryValue === step.target || e.locators.some(l => l.value === step.target));
      if (el) {
        el.locators.filter(l => l.value === step.target).forEach(push);
        el.locators.forEach(push);
      }
      ATTR_PRIORITY.forEach(a => push({
        type: 'attr', attr: a, value: step.target,
        selector: makeAttrSelector(a, step.target),
        score: ATTR_SCORE[a] || 40,
      }));
    }
  }
  (baselineLocators || []).forEach(push);
  return out.sort((a, b) => (b.score || 0) - (a.score || 0));
}

// 依次尝试候选定位器，命中第一个就用；这就是回放自愈
async function resolveLocator(page, candidates) {
  for (const l of candidates) {
    try {
      const loc = page.locator(l.selector);
      const n = await loc.count();
      if (n > 0) return { locator: n > 1 ? loc.first() : loc, used: l };
    } catch (e) { /* 候选失效，继续下一个 */ }
  }
  return null;
}

function elementsToPrompt(elements) {
  return (elements || []).filter(e => e.visible).slice(0, 140).map(e => {
    const p = e.locators[0];
    const opt = e.options.length ? ` 可选项=[${e.options.join(', ')}]` : '';
    return `- ${p ? p.value : e.text} <${e.tag}${e.role ? ' role=' + e.role : ''}> "${e.text}" 定位=${p ? p.selector : ''}${opt}`;
  }).join('\n');
}

module.exports = {
  ATTR_PRIORITY, ATTR_SCORE,
  makeAttrSelector, scanElements, buildCandidates,
  resolveLocator, elementsToPrompt,
};
