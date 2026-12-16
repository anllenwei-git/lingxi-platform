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
  const NAV_MENU = '.el-menu-item, .el-sub-menu__title, [role="menuitem"], nav a, .ant-menu-item, .ant-menu-submenu-title';
  const picked = new Set();
  attrs.forEach(a => document.querySelectorAll(`[${a}]`).forEach(el => picked.add(el)));
  document.querySelectorAll('button, a, input, select, textarea, [role="button"]').forEach(el => picked.add(el));
  // 菜单/导航项也要纳入清单，AI 生成的用例才能先点菜单进入深层页面
  document.querySelectorAll(NAV_MENU).forEach(el => picked.add(el));

  return Array.from(picked).map(el => {
    const tag = el.tagName.toLowerCase();
    let isMenu = false, isSubMenu = false;
    try {
      isMenu = !!(el.matches && el.matches(NAV_MENU));
      isSubMenu = isMenu && /(sub-menu__title|submenu-title)/.test(String(el.className || ''));
    } catch (e) {}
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
    if (txt && txt.length <= 40 && (['button', 'a', 'h1', 'h2', 'span'].includes(tag) || isMenu)) {
      locators.push({ type: 'text', value: txt, selector: `text=${JSON.stringify(txt)}`, score: isMenu ? 45 : 35 });
    }
    locators.sort((a, b) => b.score - a.score);

    const options = tag === 'select'
      ? Array.from(el.options).map(o => o.value).filter(Boolean)
      : [];
    const visible = !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    return {
      testid: locators[0] ? locators[0].value : '',
      isMenu: isMenu || undefined,
      isSubMenu: isSubMenu || undefined,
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

// 给 AI 的上下文：按页面分组 + 单独列出菜单导航，让生成的用例能“先点菜单进页面再操作”
function elementsToPrompt(elements) {
  const list = (elements || []).filter(e => e.visible && (e.primaryValue || e.testid || e.text));
  const menus = [];
  const seenMenu = new Set();
  list.forEach(e => {
    if (!e.isMenu) return;
    const t = e.primaryValue || e.testid;
    if (t && t.length <= 16 && !seenMenu.has(t)) { seenMenu.add(t); menus.push({ target: t, sub: !!e.isSubMenu, text: String(e.text || '').replace(/\s+/g, ' ').slice(0, 16) }); }
  });
  const fmt = e => {
    const target = e.primaryValue || e.testid || e.text || '';
    const opt = e.options && e.options.length ? ` 可选项=[${e.options.slice(0, 12).join(', ')}]` : '';
    return `- target="${target}" <${e.tag}${e.role ? ' role=' + e.role : ''}> 文本="${String(e.text || '').replace(/\s+/g, ' ').slice(0, 24)}"${opt}`;
  };
  const pages = new Map();
  list.forEach(e => {
    if (e.isMenu) return;
    const pg = e.page || '落地页';
    if (!pages.has(pg)) pages.set(pg, []);
    pages.get(pg).push(e);
  });
  const out = [];
  if (menus.length) {
    out.push('【菜单导航（点击可进入对应页面）】');
    menus.slice(0, 30).forEach(m => out.push(`- target="${m.target}" （${m.sub ? '展开子菜单（只展开，不进入页面）' : '菜单'}：${m.text}）`));
  }
  const order = Array.from(pages.keys()).sort((a, b) => (a === '落地页' ? -1 : b === '落地页' ? 1 : 0));
  let budget = 280;
  order.forEach(pg => {
    if (budget <= 0) return;
    const arr = pages.get(pg);
    out.push(`【${pg === '落地页' ? '落地页（登录后默认进入，用例从这里开始）' : '页面：' + pg + '（需先点击菜单进入）'}】`);
    arr.slice(0, Math.min(70, budget)).forEach(e => out.push(fmt(e)));
    budget -= Math.min(70, arr.length);
  });
  return out.join('\n');
}

module.exports = {
  ATTR_PRIORITY, ATTR_SCORE,
  makeAttrSelector, scanElements, buildCandidates,
  resolveLocator, elementsToPrompt,
};
