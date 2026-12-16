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
  const NAV_MENU = '.el-menu-item, .el-sub-menu__title, .ant-menu-item, .ant-menu-submenu-title, nav a, aside a, .sidebar a, [role="menuitem"]:not(.el-sub-menu):not(.ant-menu-submenu)';
  const NOISE_TAG = /^(col|colgroup|source|script|style|meta|link|br|hr|path|svg|g|defs|symbol|lineargradient|radialgradient|rect|circle|ellipse|line|polyline|polygon|stop|clippath|mask|pattern|use|filter|tspan)$/i;
  const AUTO_ID = /^(el-(id|popper|collapse|tooltip|message|select|dropdown|scrollbar|overlay)-.*)$/i;
  const INFO_SEL = 'h1, h2, h3, h4, .page-header h2, .el-card__header, .ant-card-head-title, [role="heading"], .el-tabs__item, [role="tab"], .el-table__header th .cell, .ant-table-thead th .cell, th, .el-statistic__head, .el-statistic__content, .el-progress__text, .stat-title, .stat-value, .el-empty__description, .el-table__empty-text';
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  const picked = new Set();
  attrs.forEach(a => document.querySelectorAll(`[${a}]`).forEach(el => picked.add(el)));
  document.querySelectorAll('button, a, input, select, textarea, [role="button"], [role="textbox"], [role="combobox"]').forEach(el => picked.add(el));
  // 菜单/导航项也要纳入清单，AI 生成的用例才能先点菜单进入深层页面
  document.querySelectorAll(NAV_MENU).forEach(el => picked.add(el));
  // 标题 / 卡片头 / 表头 / 标签页等语义文本：用于断言与页面识别（不是可点击主操作）
  document.querySelectorAll(INFO_SEL).forEach(el => picked.add(el));

  return Array.from(picked).filter(el => {
    const tag = el.tagName.toLowerCase();
    if (NOISE_TAG.test(tag)) return false;
    if (el.closest && el.closest('svg')) return false;
    // 根容器 / 布局壳不是控件
    if (tag === 'div' && /^(app|root)$/i.test(el.id || '')) return false;
    // th 里还有 .cell 时只保留更内层的 .cell，避免重复文本
    if (tag === 'th' && el.querySelector && el.querySelector('.cell')) return false;
    // 顶栏（用户菜单/主题切换等）不是业务元素，仅保留面包屑导航
    try {
      if (el.closest('header, .el-header, .navbar, .topbar, .top-header') && !el.closest('.el-breadcrumb') && el.getAttribute('role') !== 'navigation') return false;
    } catch (e) {}
    // 信息类容器里如果嵌着控件，整段文本会混入按钮文案，跳过
    try {
      if (el.matches && el.matches(INFO_SEL) && el.querySelector && el.querySelector('button,input,select,textarea,a')) {
        if (!el.matches('button,a,.el-tabs__item,[role="tab"]')) return false;
      }
    } catch (e) {}
    return true;
  }).map(el => {
    const tag = el.tagName.toLowerCase();
    let isMenu = false, isSubMenu = false;
    try {
      isMenu = !!(el.matches && el.matches(NAV_MENU));
      isSubMenu = isMenu && /(sub-menu__title|submenu-title)/.test(String(el.className || ''));
    } catch (e) {}
    const locators = [];
    attrs.forEach(a => {
      const v = el.getAttribute(a);
      if (!v || !v.trim()) return;
      const val = v.trim();
      if (a === 'id' && AUTO_ID.test(val)) return; // 自动生成的动态 id 不当主定位器
      locators.push({
        type: 'attr', attr: a, value: val,
        selector: `[${a}=${JSON.stringify(val)}]`,
        score: SCORE[a] || 40,
      });
    });
    const ph = el.getAttribute('placeholder');
    if (ph && /^(input|textarea)$/.test(tag)) {
      locators.push({
        type: 'placeholder', value: ph.trim(),
        selector: `${tag}[placeholder=${JSON.stringify(ph.trim())}]`, score: 62,
      });
    }

    // 表单语义：关联最近的 label 文案（Element Plus / Ant Design / 原生 label[for]）
    let label = '', required = false;
    try {
      const fi = el.closest('.el-form-item, .ant-form-item, .form-item');
      if (fi) {
        const lb = fi.querySelector('.el-form-item__label, .ant-form-item-label label, label');
        label = clean(lb && lb.textContent).replace(/[:：*]\s*$/, '').replace(/\*\s*$/, '').trim().slice(0, 20);
        required = /is-required/.test(String(fi.className || '')) || !!fi.querySelector('.is-required');
      }
      if (!label && el.id) {
        const lb2 = document.querySelector(`label[for="${String(el.id).replace(/"/g, '\\"')}"]`);
        if (lb2) label = clean(lb2.textContent).replace(/[:：*]\s*$/, '').slice(0, 20);
      }
    } catch (e) {}
    if (!required) { try { required = !!el.required; } catch (e) {} }

    if (label && /^(input|textarea|select)$/.test(tag)) {
      const q = label.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      let sel = '';
      if (el.closest('.el-form-item')) sel = `.el-form-item:has(.el-form-item__label:text-is("${q}")) :is(input,textarea,select)`;
      else if (el.closest('.ant-form-item')) sel = `.ant-form-item:has(.ant-form-item-label label:text-is("${q}")) :is(input,textarea,select)`;
      if (sel) locators.push({ type: 'label', attr: 'label', value: label, selector: sel, score: 96 });
    }

    const txt = clean(el.innerText || el.textContent).slice(0, 40);
    // 语义文本角色：标题 / 表头 / 标签页 / 稳定文本；带前缀的 target 避免与同名输入框/按钮冲突（如 表头:项目名称 vs 弹窗输入框 项目名称）
    let infoRole = '';
    try {
      if (el.matches('.stat-value, .el-progress__text, .el-statistic__content')) infoRole = 'dynamic';
      else if (/^h[1-4]$/.test(tag)) infoRole = 'heading';
      else if (el.matches('.el-table__header th .cell, .ant-table-thead th .cell, th')) infoRole = 'columnheader';
      else if (el.matches('.el-tabs__item, [role="tab"]')) infoRole = 'tab';
      else if (el.matches('.page-header h2, .el-card__header, .ant-card-head-title, .stat-title, .el-statistic__head, .el-empty__description, .el-table__empty-text')) infoRole = 'text';
    } catch (e) {}
    if (infoRole === 'dynamic') infoRole = ''; // 统计数字/百分比会随时间变化，不作为断言目标
    else if (infoRole && txt && txt.length <= 30) {
      // 信息文本不用 element id 当定位器（如 tab-target 这类无语义 id）
      for (let i = locators.length - 1; i >= 0; i--) if (locators[i].attr === 'id') locators.splice(i, 1);
      const q = txt.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      let infoVal = '', sel = '';
      if (infoRole === 'columnheader') {
        infoVal = '表头:' + txt;
        sel = `.el-table__header th .cell:text-is("${q}"), .ant-table-thead th .cell:text-is("${q}")`;
      } else if (infoRole === 'heading') {
        infoVal = '标题:' + txt;
        sel = `${tag}:text-is("${q}")`;
      } else if (infoRole === 'tab') {
        infoVal = '标签页:' + txt;
        sel = `.el-tabs__item:text-is("${q}"), [role="tab"]:text-is("${q}")`;
      } else {
        infoVal = '文本:' + txt;
        sel = `${tag}:text-is("${q}")`;
      }
      locators.push({ type: 'text', attr: infoRole, value: infoVal, text: txt, selector: sel, score: 88 });
    }
    if (infoRole === 'dynamic') { /* 动态数字元素直接不保留：没有 locator 时会在末尾被过滤 */ }
    else if (!infoRole && txt && txt.length <= 40 && (['button', 'a', 'h1', 'h2', 'span'].includes(tag) || isMenu)) {
      locators.push({ type: 'text', value: txt, selector: `text=${JSON.stringify(txt)}`, score: isMenu ? 45 : 35 });
    }
    locators.sort((a, b) => b.score - a.score);

    const options = (tag === 'select' && el.options) ? Array.from(el.options).map(o => o.value).filter(Boolean) : [];
    const visible = !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    let dialog = false, transient = false;
    try { dialog = !!(el.closest && el.closest('.el-dialog, .el-drawer, .el-message-box, .ant-modal, [role="dialog"]')); } catch (e) {}
    try { transient = !!(el.closest && el.closest('.el-message, .el-notification, .ant-message, .ant-notification')); } catch (e) {}
    let inputType = '';
    if (tag === 'input') inputType = (el.getAttribute('type') || 'text').toLowerCase();
    return {
      testid: locators[0] ? locators[0].value : '',
      isMenu: isMenu || undefined,
      isSubMenu: isSubMenu || undefined,
      info: infoRole || undefined,
      tag,
      role: el.getAttribute('role') || (infoRole === 'heading' ? 'heading' : infoRole === 'columnheader' ? 'columnheader' : infoRole === 'tab' ? 'tab' : ''),
      text: txt,
      label: label || undefined,
      placeholder: ph || undefined,
      inputType: inputType || undefined,
      required: required || undefined,
      dialog: dialog || undefined,
      transient: transient || undefined,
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
      // 同名 target 可能对应多个元素（隐藏/不同页面），可见元素优先，合并它们的候选定位器
      const hits = elements
        .filter(e => e.primaryValue === step.target || (e.locators || []).some(l => l.value === step.target))
        .sort((a, b) => (b.visible ? 1 : 0) - (a.visible ? 1 : 0));
      hits.forEach(el => {
        el.locators.filter(l => l.value === step.target).forEach(push);
        el.locators.forEach(push);
      });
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

// 依次尝试候选定位器，命中且可见的才用；这就是回放自愈
async function resolveLocator(page, candidates) {
  for (const l of candidates) {
    try {
      const loc = page.locator(l.selector);
      const n = await loc.count();
      if (!n) continue;
      for (let i = 0; i < Math.min(n, 6); i++) {
        const cand = loc.nth(i);
        let vis = true;
        try { vis = await cand.isVisible(); } catch (e) { vis = true; }
        if (vis) return { locator: cand, used: l };
      }
    } catch (e) { /* 候选失效，继续下一个 */ }
  }
  return null;
}

// 单个元素转成 AI 能读懂的一行：target + 控件类型/语义（标签/必填/占位/文本/可选项/是否弹窗内）
function fmtElementForPrompt(e) {
  const target = e.primaryValue || e.testid || '';
  if (!target) return '';
  const bits = [];
  const roleBit = e.info === 'heading' ? ' title' : e.info === 'columnheader' ? ' 表头' : e.info === 'tab' ? ' 标签页' : (e.role ? ' role=' + e.role : '');
  bits.push(`<${e.tag}${e.inputType ? ':' + e.inputType : ''}${roleBit}${e.required ? ' 必填' : ''}${e.dialog ? ' 弹窗' : ''}>`);
  if (e.label && e.label !== target) bits.push(`标签="${e.label}"`);
  if (e.placeholder && e.placeholder !== target && e.placeholder !== e.label) bits.push(`占位="${String(e.placeholder).slice(0, 18)}"`);
  const txt = String(e.text || '').replace(/\s+/g, ' ').slice(0, 24);
  if (txt && txt !== target && txt !== e.label) bits.push(`文本="${txt}"`);
  if (e.options && e.options.length) bits.push(`可选项=[${e.options.slice(0, 10).join(', ')}]`);
  return `- target="${target}" ${bits.join(' ')}`;
}

// 一页里真正值得给 AI 看的元素：去掉菜单、动态 id 输入框、勾选列、删除/导出类破坏性或噪音操作、瞬时提示
const SKIP_BTN_RE = /^(删除|批量删除|清空|退出|注销|登出|重置|全选|导入|导出|批量导出|取消|关闭|关闭此对话框|上一页|下一页)$/;
const SKIP_NOISE_RE = /^(admin|root|减少数值|增加数值|显示密码|隐藏密码)$/i;
function actionableElements(els) {
  const seen = new Set();
  const out = [];
  (els || []).forEach(e => {
    if (!e || !e.visible) return;
    const t = e.primaryValue || e.testid || '';
    if (!t) return;
    if (e.isMenu) return;
    if (e.transient) return;
    if (/^el-id-/i.test(t)) return;
    if (e.tag === 'label') return; // 表格全选/勾选列
    if (e.tag === 'input' && (e.inputType === 'checkbox' || e.inputType === 'radio') && !e.label) return;
    if (e.tag === 'input' && e.inputType === 'number' && !e.label && !e.placeholder) return; // 分页跳页框
    if (e.tag === 'input' && !e.label && !e.placeholder && !/^(button|submit|checkbox|radio|switch|file)$/i.test(e.inputType || '')) return; // 无任何语义的输入框
    if (e.role && /^(tabpanel|radiogroup|group|presentation|none|navigation)$/.test(e.role)) return;
    const compact = String(e.text || '').replace(/\s+/g, '');
    if (SKIP_NOISE_RE.test(t) || SKIP_NOISE_RE.test(compact)) return;
    if (e.tag === 'button' && (SKIP_BTN_RE.test(compact) || SKIP_BTN_RE.test(t))) return;
    if (e.tag === 'li' && !e.info) return;
    const key = e.tag + '|' + (e.dialog ? 'd|' : '') + t;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(e);
  });
  // 信息文本（标题/表头）排前，其次输入框、按钮，最后其它
  const rank = e => (e.info ? 0 : ['input', 'textarea', 'select'].includes(e.tag) ? 1 : e.tag === 'button' || e.info === 'tab' ? 2 : 3);
  return out.sort((a, b) => rank(a) - rank(b));
}

function pageModelOf(els) {
  const kept = actionableElements(els);
  const lines = kept.slice(0, 40).map(fmtElementForPrompt).filter(Boolean);
  return {
    lines,
    inputs: kept.filter(e => ['input', 'textarea', 'select'].includes(e.tag)).length,
    buttons: kept.filter(e => e.tag === 'button' || e.info === 'tab').length,
    dialogs: kept.filter(e => e.dialog).length,
  };
}

// 构建给 AI 的结构化页面模型：
// 1) 菜单导航（先展开父菜单，再点子菜单进入页面）
// 2) 按页面分组的语义元素行：优先使用扫描时保存的每页快照 pages（title/path/elements），避免全局按选择器去重导致后续页面元素丢失
function buildPromptModel(elements, pages) {
  const list = (elements || []).filter(e => e && e.visible && (e.primaryValue || e.testid));
  const menus = [];
  const seenMenu = new Set();
  list.forEach(e => {
    if (!e.isMenu) return;
    const t = e.primaryValue || e.testid;
    if (t && t.length <= 16 && !seenMenu.has(t)) {
      seenMenu.add(t);
      menus.push({ target: t, sub: !!e.isSubMenu, text: String(e.text || '').replace(/\s+/g, ' ').slice(0, 16) });
    }
  });
  const menuText = menus.length
    ? ['【菜单导航（点击可进入对应页面）】', ...menus.slice(0, 30).map(m =>
        `- target="${m.target}" （${m.sub ? '展开子菜单（只展开，不进入页面）' : '菜单'}：${m.text}）`)].join('\n')
    : '';

  let units = [];
  const snapPages = (pages || []).filter(p => p && Array.isArray(p.elements) && p.elements.length);
  if (snapPages.length) {
    units = snapPages.map(p => ({ page: p.title || p.page || '页面', isLanding: !!p.isLanding, route: p.path || p.url || '', els: p.elements }));
  } else {
    const map = new Map();
    list.forEach(e => {
      if (e.isMenu) return;
      const pg = e.page || '落地页';
      if (!map.has(pg)) map.set(pg, []);
      map.get(pg).push(e);
    });
    units = Array.from(map.entries()).map(([pg, els]) => ({ page: pg, isLanding: pg === '落地页', route: '', els }));
  }
  units.sort((a, b) => (b.isLanding ? 1 : 0) - (a.isLanding ? 1 : 0));
  const outPages = units.map(u => ({ page: u.page, isLanding: u.isLanding, route: u.route, ...pageModelOf(u.els) }))
    .filter(p => p.lines.length);
  return { menuText, pages: outPages };
}

// 给 AI 的上下文（整站版）：菜单导航 + 按页面分组的元素
function elementsToPrompt(elements) {
  const { menuText, pages } = buildPromptModel(elements);
  const out = [];
  if (menuText) out.push(menuText);
  let budget = 300;
  pages.forEach(p => {
    if (budget <= 0) return;
    out.push(`【${p.isLanding ? '落地页（登录后默认进入，用例从这里开始）' : '页面：' + p.page + '（需先点击菜单进入）'}】`);
    const take = p.lines.slice(0, Math.min(60, budget));
    out.push(...take);
    budget -= take.length;
  });
  return out.join('\n');
}

module.exports = {
  ATTR_PRIORITY, ATTR_SCORE,
  makeAttrSelector, scanElements, buildCandidates,
  resolveLocator, elementsToPrompt, buildPromptModel, fmtElementForPrompt,
};
