// AI 用例生成：真实 LLM（OpenAI 兼容）+ 演示模式兜底
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '..', 'model_config.json');

function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); }
  catch { return { mode: 'demo', baseUrl: '', apiKey: '', model: '' }; }
}
function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  return cfg;
}
function maskKey(k) { return k ? k.slice(0, 4) + '****' + k.slice(-4) : ''; }

// 从 Demo 站点抽取可用元素，作为 AI 生成的"真实上下文"
const DEMO_ELEMENTS = [
  { testid: 'plan-free',  role: 'button/选项', text: '免费版', desc: '免费套餐选项' },
  { testid: 'plan-pro',   role: 'button/选项', text: 'Pro 版', desc: 'Pro 套餐选项' },
  { testid: 'upgrade-btn',role: 'button',      text: '升级套餐', desc: '进入支付确认页' },
  { testid: 'company-select', role: 'combobox', text: '请选择', desc: '公司下拉（深圳/北京/上海）' },
  { testid: 'region-select',  role: 'combobox', text: '请先选择公司', desc: '地区下拉（级联）' },
  { testid: 'card-input', role: 'textbox', text: '4242...', desc: '银行卡号，填 0000 触发失败' },
  { testid: 'pay-btn', role: 'button', text: '确认支付', desc: '提交支付' },
  { testid: 'member-status', role: 'status', text: '免费用户', desc: '会员状态' },
  { testid: 'invoice-amount', role: 'text', text: '¥15.00', desc: '发票按比例金额' },
  { testid: 'error-msg', role: 'alert', text: '支付失败…', desc: '支付失败提示' },
];

function elementsText() {
  return DEMO_ELEMENTS.map(e => `- ${e.testid} [${e.role}] "${e.text}" — ${e.desc}`).join('\n');
}

function batchSystemPrompt(menuText, elementsText) {
  return `你是资深测试工程师，根据【从真实页面 DOM 扫描到的元素清单】，为被测 Web 应用生成精准、可执行的端到端测试用例。
严格按 JSON 输出，不要 Markdown 代码块，不要解释。
用例结构：
{
  "cases": [
    {
      "name": "用例名称",
      "page": "该用例主要验证的页面名（落地页 或 页面：X 的 X）",
      "priority": "P0|P1|P2",
      "steps": [
        {"action": "click|fill|select|assert", "target": "清单里的 target 值", "value": "可选", "intent": "中文意图描述"}
      ]
    }
  ]
}
action 说明：click=点击按钮/菜单/标签页/链接；fill=在输入框填写 value；select=选择原生下拉，value 用清单里的可选项；assert=断言目标元素文本包含 value。
target 规则（必须严格遵守）：
0. 每条用例必须带 page 字段，取值是本次任务列出的页面名之一（落地页写「落地页」；从落地页出发操作其它页面的写目标页面名）；本次列出的每个页面都必须按“页面：条数”要求产出用例，不得遗漏任何页面；
1. target 必须逐字等于清单中某个 target="..." 引号里面的值，不得杜撰；
2. 不要写选择器，不要带 css=/xpath=/方括号/属性名（如不要写 [aria-label="xxx"]、text="xxx"、aria-label="xxx"）；
3. 只选清单中真实存在、语义明确的元素，优先主操作（新建/新增/搜索/查询/筛选/保存/提交/编辑/切换/分页/菜单入口等）；不要用删除/批量/导入/导出/退出类元素；
4. 用例必须从【落地页】开始：如果要用到某个【页面：X】里的元素，必须先在前面的步骤里 click【菜单导航】中对应的页面菜单项（菜单名与页面名一致的，如 target="X"）进入该页面；不要跳过菜单直接操作其他页面的元素；
5. 【菜单导航】里标注“展开子菜单（只展开，不进入页面）”的项点击后只会展开子菜单，不会进入页面；要进入其下的页面（如 Playwright用例/公共用例/公共参数等），需先 click 父菜单展开，再 click 对应的子菜单项；
6. 标注【弹窗】的元素只存在于弹窗/抽屉里，不能直接操作：必须先在所属页面 click 打开它的按钮（如 新建项目/新建用例/新建参数），再操作弹窗里的字段和按钮；
7. 标注【必填】的输入框是必填项，可据此设计“不填写直接提交”的校验类场景；标注 <select> 且有“可选项”的才用 select；其余输入框（input/textarea，含 role=combobox 的下拉输入框）用 fill，value 填合理的测试值（如 名称/地址/描述/数字）；
8. target 形如 标题:xxx / 表头:xxx / 文本:xxx（页面标题、卡片标题、表格列名、空状态文案）的是稳定文案，适合做 assert 的 target，必须整串照抄（含前缀），value 写冒号后的真实文案或其中短词；标注 标签页:xxx 的既可 click 切换，也可 assert；不要断言统计数字、百分比、时间等会变化的动态值；不要对输入框（input/textarea）做 assert 断言已填值，断言只能针对页面上的文案元素；
9. 每步 3~8 步为宜，intent 用中文写清用户视角意图。

${menuText ? menuText + '\n\n' : ''}【真实扫描元素清单】
${elementsText}`;
}

// 按页面把用例任务分批，避免单次输出过长被截断
function planBatches(pages) {
  const units = (pages || []).filter(p => p.lines && p.lines.length).map(p => ({
    ...p, count: p.want || ((p.inputs > 0 || p.dialogs > 0) ? 2 : 1),
  }));
  const batches = [];
  let cur = [], curCount = 0, curLines = 0;
  units.forEach(u => {
    if (cur.length && (curCount + u.count > 6 || curLines + u.lines.length > 110)) {
      batches.push(cur); cur = []; curCount = 0; curLines = 0;
    }
    cur.push(u); curCount += u.count; curLines += u.lines.length;
  });
  if (cur.length) batches.push(cur);
  return batches;
}

function batchUserPrompt(batch, total, note) {
  const lines = batch.map(b => `- ${b.isLanding ? '落地页' : '页面：' + b.page}：必须产出 ${b.count} 条（page 字段写「${b.isLanding ? '落地页' : b.page}」；${b.count > 1 ? '1 条主流程 + 1 条校验/边界流程' : '1 条覆盖该页主要操作或展示'}）`);
  return `请为以下页面生成用例，共 ${total} 条（每个页面按要求条数逐页产出，一条都不能少）：
${lines.join('\n')}

硬要求：
0. 每条用例都带 page 字段，且每个列出的页面都要有对应条数的用例；cases 总数必须等于 ${total}；
1. 每条用例都必须从落地页（登录后的默认页面）开始；若用到【页面：X】里的元素，必须先 click 菜单导航里进入 X 的菜单项（子菜单先展开父菜单）；
2. 带【弹窗】标记的元素只能在该页面先 click 打开弹窗的按钮（如 新建项目/新建用例/新建参数）后再操作；弹窗内操作完可继续在同页做断言；
3. 有【必填】的输入框可设计“不填写直接提交”的校验场景；标注 <select> 且有“可选项”的才用 select，其余输入框用 fill 填合理测试值；
4. 每条 3~8 步，场景不要重复；assert 的 target 优先用 标题:xxx / 表头:xxx / 标签页:xxx / 文本:xxx（整串照抄含前缀），value 写冒号后的真实文案或短词，不要断言数字/百分比/时间，不要对输入框做 assert；
5. 不要使用清单之外的 target；不要用删除/批量/导入/导出/退出类元素。
${note ? note + '\n' : ''}只输出 JSON：{"cases":[...]}`;
}

// 宽松修复 LLM 常见 JSON 小毛病：字符串内裸换行/制表符、中文引号、尾随逗号
function repairJson(s) {
  let out = '', inStr = false, esc = false;
  for (const ch of String(s || '')) {
    if (inStr) {
      if (esc) { out += ch; esc = false; continue; }
      if (ch === '\\') { out += ch; esc = true; continue; }
      if (ch === '"') { inStr = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') continue;
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch;
    } else {
      if (ch === '"') { inStr = true; out += ch; continue; }
      if (ch === '“' || ch === '”') { inStr = true; out += '"'; continue; }
      out += ch;
    }
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

async function callLLM(cfg, system, user) {
  const url = cfg.baseUrl.replace(/\/$/, '') + '/chat/completions';
  let resp;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.apiKey },
      body: JSON.stringify({
        model: cfg.model,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        temperature: 0.2,
        max_tokens: 4096,
      }),
      signal: AbortSignal.timeout(120000),
    });
  } catch (e) {
    throw new Error('请求失败：' + e.message);
  }
  if (!resp.ok) {
    const t = await resp.text().catch(() => '');
    throw new Error(`LLM ${resp.status}: ${t.slice(0, 160)}`);
  }
  const data = await resp.json();
  let content = String((((data.choices || [])[0] || {}).message || {}).content || '').trim();
  content = content.replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  try { return JSON.parse(content); } catch (e1) {
    try { return JSON.parse(repairJson(content)); } catch (e2) {
      const m = content.match(/\{[\s\S]*\}/);
      if (m) {
        try { return JSON.parse(repairJson(m[0])); } catch (e3) {
          throw new Error('返回不是合法 JSON：' + String(e3.message || e3).slice(0, 60));
        }
      }
      throw new Error('返回不是合法 JSON：' + String(e2.message || e2).slice(0, 60));
    }
  }
}

// 演示模式：内置精准用例（与真实 LLM 输出同结构），保证离线可跑通
function generateDemo() {
  return {
    source: 'demo',
    model: '内置用例引擎（演示模式）',
    cases: [
      {
        name: '免费用户成功升级到 Pro', priority: 'P0',
        steps: [
          { action: 'click',  target: 'plan-pro',       intent: '选择 Pro 套餐' },
          { action: 'click',  target: 'upgrade-btn',    intent: '进入支付确认页' },
          { action: 'select', target: 'company-select', value: '深圳', intent: '选择公司名称：深圳' },
          { action: 'select', target: 'region-select',  value: '南山区', intent: '级联选择地区：南山区' },
          { action: 'fill',   target: 'card-input',     value: '4242424242424242', intent: '填写有效银行卡号' },
          { action: 'click',  target: 'pay-btn',        intent: '确认支付' },
          { action: 'assert', target: 'invoice-amount', value: '¥15.00', intent: '断言发票按比例金额为 ¥15.00' },
          { action: 'assert', target: 'member-status',  value: 'Pro 会员', intent: '断言会员状态为 Pro 会员' },
        ],
      },
      {
        name: '支付失败错误提示', priority: 'P1',
        steps: [
          { action: 'click',  target: 'plan-pro',    intent: '选择 Pro 套餐' },
          { action: 'click',  target: 'upgrade-btn', intent: '进入支付确认页' },
          { action: 'fill',   target: 'card-input',  value: '0000', intent: '填写会触发失败的卡号 0000' },
          { action: 'click',  target: 'pay-btn',     intent: '确认支付' },
          { action: 'assert', target: 'error-msg',   value: '支付失败', intent: '断言出现支付失败提示' },
        ],
      },
    ],
  };
}

// 校验并修正 AI 输出：target 必须能落到真实扫描到的元素上，否则剔除
// 容错：模型可能输出 属性选择器 / css=xx / text="xx" / aria-label="xx" 等，能反查到真实元素就归一为它的 target 值
function buildTargetIndex(elements) {
  const values = new Set();
  const selToValue = new Map();
  const byAttrVal = new Map();
  (elements || DEMO_ELEMENTS).forEach(e => {
    [e.testid, e.primaryValue].forEach(v => { if (v) values.add(String(v)); });
    (e.locators || []).forEach(l => {
      if (!l.selector || l.value == null) return;
      const v = String(l.value);
      values.add(v);
      selToValue.set(l.selector, v);
      const attr = l.attr || (l.type === 'text' ? 'text' : l.type === 'placeholder' ? 'placeholder' : '');
      if (attr) byAttrVal.set(attr + '|' + v, v);
    });
  });
  return { values, selToValue, byAttrVal };
}
function unquote(s) {
  const m = String(s || '').trim().match(/^(["'])([\s\S]*)\1$/);
  return m ? m[2] : String(s || '').trim();
}
function normalizeTarget(raw, idx) {
  const t = String(raw == null ? '' : raw).trim();
  if (!t) return null;
  if (idx.values.has(t)) return t;
  const u = unquote(t);
  if (idx.values.has(u)) return u;
  // 模型偶尔会省略语义前缀（表头:/标题:/标签页:/文本:），能补回真实 target 就归一
  for (const p of ['表头:', '标题:', '标签页:', '文本:']) if (idx.values.has(p + u)) return p + u;
  if (idx.selToValue.has(t)) return idx.selToValue.get(t);
  if (idx.selToValue.has(u)) return idx.selToValue.get(u);
  const stripped = u.replace(/^(css|xpath)=/, '').trim();
  if (idx.selToValue.has(stripped)) return idx.selToValue.get(stripped);
  // [attr="val"] / attr="val" / attr=val
  const kv = stripped.match(/^\[?([\w-]+)=["']?([^\]"']+)["']?\]?$/);
  if (kv) {
    const val = kv[2].trim();
    if (idx.values.has(val)) return val;
    if (idx.byAttrVal.has(kv[1] + '|' + val)) return idx.byAttrVal.get(kv[1] + '|' + val);
  }
  // 原始定位器兜底放行（执行层支持 css= / xpath=）
  if (/^(css|xpath)=/.test(t)) return t;
  return null;
}
function sanitize(result, scannedElements) {
  const idx = buildTargetIndex(scannedElements);
  const dropped = [];
  const droppedDetail = [];
  const cases = (result.cases || []).filter(c => c && c.steps).map(c => ({
    name: c.name || '未命名用例',
    page: typeof c.page === 'string' ? c.page.trim() : '',
    priority: ['P0', 'P1', 'P2'].includes(c.priority) ? c.priority : 'P1',
    steps: c.steps.map(s => {
      if (!s) return null;
      const target = normalizeTarget(s.target, idx);
      if (!target) {
        dropped.push(s.target);
        droppedDetail.push(s.target);
        return null;
      }
      return {
        action: ['click','select','fill','assert'].includes(s.action) ? s.action : 'click',
        target,
        value: s.value == null ? '' : String(s.value),
        intent: s.intent || s.action + ' ' + target,
      };
    }).filter(Boolean),
  })).filter(c => c.steps.length > 0);
  return { ...result, cases, droppedTargets: dropped, droppedDetail };
}

// 演示模式：完全基于真实扫描到的元素启发式构造用例，不写死站点
function generateDemoFromScan(scannedElements) {
  const els = scannedElements || [];
  const byId = Object.fromEntries(els.map(e => [e.testid || e.primaryValue, e]));
  const has = id => !!byId[id];
  const opt = id => (byId[id] && (byId[id].options || [])[0]) || '';
  const cases = [];

  // 规则 A：电商加购结算流程（SauceDemo 这类站点）
  const addBtn = els.find(e => /^add-to-cart-/.test(e.testid || ''));
  if (addBtn && has('shopping-cart-link') && has('checkout') && has('finish') && has('complete-header')) {
    const steps = [
      { action: 'click', target: addBtn.testid, intent: `加购商品 ${addBtn.testid.replace(/^add-to-cart-/, '')}` },
      { action: 'click', target: 'shopping-cart-link', intent: '进入购物车' },
      { action: 'click', target: 'checkout', intent: '进入结账信息页' },
    ];
    if (has('firstName')) steps.push({ action: 'fill', target: 'firstName', value: 'Zhang', intent: '填写名' });
    if (has('lastName')) steps.push({ action: 'fill', target: 'lastName', value: 'Wei', intent: '填写姓' });
    if (has('postalCode')) steps.push({ action: 'fill', target: 'postalCode', value: '518000', intent: '填写邮编' });
    if (has('continue')) steps.push({ action: 'click', target: 'continue', intent: '继续到订单概览' });
    if (has('total-label')) {
      const m = (byId['total-label'].text || '').match(/\$[\d.]+/);
      if (m) steps.push({ action: 'assert', target: 'total-label', value: m[0], intent: `断言订单总额 ${m[0]}` });
    }
    steps.push({ action: 'click', target: 'finish', intent: '提交订单' });
    steps.push({
      action: 'assert', target: 'complete-header',
      value: (byId['complete-header'].text || '').trim(),
      intent: '断言下单成功',
    });
    cases.push({ name: '加购商品并完成结算', priority: 'P0', steps });
  }
  if (addBtn && has('shopping-cart-badge')) {
    cases.push({ name: '加购后购物车徽标校验', priority: 'P1', steps: [
      { action: 'click', target: addBtn.testid, intent: '加购一件商品' },
      { action: 'assert', target: 'shopping-cart-badge', value: '1', intent: '断言购物车徽标为 1' },
    ] });
  }

  // 规则 B：内置云商城会员升级（兼容原有 Demo）
  if (!cases.length && has('plan-pro') && has('upgrade-btn') && has('member-status')) {
    const steps = [
      { action: 'click', target: 'plan-pro', intent: '选择 Pro 套餐' },
      { action: 'click', target: 'upgrade-btn', intent: '进入支付确认页' },
    ];
    if (has('company-select') && opt('company-select')) steps.push({ action: 'select', target: 'company-select', value: opt('company-select'), intent: `选择公司：${opt('company-select')}` });
    if (has('region-select') && opt('region-select')) steps.push({ action: 'select', target: 'region-select', value: opt('region-select'), intent: `级联选择地区：${opt('region-select')}` });
    if (has('card-input')) steps.push({ action: 'fill', target: 'card-input', value: '4242424242424242', intent: '填写有效银行卡号' });
    if (has('pay-btn')) steps.push({ action: 'click', target: 'pay-btn', intent: '确认支付' });
    if (has('invoice-amount')) steps.push({ action: 'assert', target: 'invoice-amount', value: '¥15.00', intent: '断言发票按比例金额为 ¥15.00' });
    steps.push({ action: 'assert', target: 'member-status', value: 'Pro 会员', intent: '断言会员状态为 Pro 会员' });
    cases.push({ name: '免费用户成功升级到 Pro', priority: 'P0', steps });
    if (has('error-msg')) {
      cases.push({ name: '支付失败错误提示', priority: 'P1', steps: [
        { action: 'click', target: 'plan-pro', intent: '选择 Pro 套餐' },
        { action: 'click', target: 'upgrade-btn', intent: '进入支付确认页' },
        { action: 'fill', target: 'card-input', value: '0000', intent: '填写触发失败的卡号 0000' },
        { action: 'click', target: 'pay-btn', intent: '确认支付' },
        { action: 'assert', target: 'error-msg', value: '支付失败', intent: '断言出现支付失败提示' },
      ] });
    }
  }

  // 规则 C：通用兜底 —— 任意站点至少给出一条基于真实元素的冒烟用例
  if (!cases.length) {
    const vis = els.filter(e => e.visible);
    const targetOf = e => e.primaryValue || (e.locators[0] && e.locators[0].value) || '';
    const actionRe = /新建|新增|创建|添加|查询|搜索|筛选|保存|提交|登录|进入|编辑|导出|导入|刷新|确定|查看/;
    const btn = vis.find(e => actionRe.test(e.text || '') && /button|a/i.test(e.tag || ''))
      || vis.find(e => actionRe.test(e.text || '') && !/input|select|textarea/i.test(e.tag || ''));
    if (btn && targetOf(btn)) {
      const label = (btn.text || targetOf(btn)).trim().replace(/\s+/g, ' ').slice(0, 14);
      const steps = [{ action: 'click', target: targetOf(btn), intent: `点击「${label}」` }];
      const title = vis.find(e => e !== btn && /^h[1-3]$/i.test(e.tag || '') && (e.text || '').trim().length >= 2)
        || vis.find(e => e !== btn && e.role === 'heading' && (e.text || '').trim().length >= 2);
      if (title && targetOf(title) && targetOf(title) !== targetOf(btn)) {
        const txt = (title.text || '').trim().slice(0, 12);
        steps.push({ action: 'assert', target: targetOf(title), value: txt, intent: `断言页面出现「${txt}」` });
      }
      cases.push({ name: `扫描冒烟：点击${label}`, priority: 'P2', steps });
    }
  }

  return { source: 'demo', model: '内置用例引擎（基于实时扫描元素）', cases };
}

async function generateCases(forceDemo = false, scanned) {
  const cfg = loadConfig();
  const scannedElements = (scanned && scanned.elements) || null;

  if (!forceDemo && cfg.mode === 'llm' && cfg.baseUrl && cfg.apiKey && cfg.model) {
    if (!scannedElements) {
      // 无真实扫描上下文的兼容路径
      try {
        const raw = await callLLM(cfg, batchSystemPrompt('', elementsText()), '请生成 2 条用例，只输出 JSON：{"cases":[...]}');
        const safe = sanitize({ cases: (raw && raw.cases) || [] }, null);
        if (safe.cases.length) return { ...safe, source: 'llm', model: cfg.model };
      } catch (e) { /* 走演示兜底 */ }
      return generateDemoFromScan(null);
    }

    const loc = require('./locator');
    const model = loc.buildPromptModel(scannedElements, scanned && scanned.pages);
    const batches = planBatches(model.pages);
    if (batches.length) {
      const all = [], dropped = [], warnings = [];
      const expected = batches.reduce((a, b) => a + b.reduce((x, y) => x + y.count, 0), 0);
      const landing = model.pages.find(p => p.isLanding);
      const blockOf = x => `【${x.isLanding ? '落地页（登录后默认进入，用例从这里开始）' : '页面：' + x.page + '（需先点击菜单进入）'}】\n` + x.lines.join('\n');
      const pageNames = model.pages.map(p => p.page);

      // 统一的单批生成：system=菜单+本批页面元素（附落地页），user=逐页条数要求
      const runUnits = async (units, note) => {
        let batchText = units.map(blockOf).join('\n\n');
        // 每个批次都带上落地页元素，保证用例能从落地页起步/落回断言
        if (landing && !units.some(x => x.isLanding)) batchText = blockOf(landing) + '\n\n' + batchText;
        const system = batchSystemPrompt(model.menuText, batchText);
        const user = batchUserPrompt(units, units.reduce((a, x) => a + x.count, 0), note);
        const raw = await callLLM(cfg, system, user);
        const safe = sanitize({ cases: (raw && raw.cases) || [] }, scannedElements);
        dropped.push(...safe.droppedTargets);
        return safe.cases;
      };

      let cursor = 0;
      const worker = async () => {
        while (cursor < batches.length) {
          const b = batches[cursor++];
          try {
            const got = await runUnits(b, '');
            got.forEach(c => all.push(c));
            if (!got.length) warnings.push(`批次(${b.map(x => x.page).join('/')}) 输出未通过校验`);
          } catch (e) {
            warnings.push(`批次(${b.map(x => x.page).join('/')}) 失败：${String(e.message || e).slice(0, 90)}`);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, batches.length) }, worker));

      if (all.length) {
        // 覆盖率校验：每条用例按 page 字段（缺失时按“该页独有 target”反推）归页，漏页的做定向补生成（最多 2 轮）
        const uniqTargetPage = new Map();
        model.pages.forEach(p => {
          p.lines.forEach(l => {
            const m = l.match(/target="([^"]+)"/);
            if (!m) return;
            const t = m[1];
            if (uniqTargetPage.has(t) && uniqTargetPage.get(t) !== p.page) uniqTargetPage.set(t, null);
            else uniqTargetPage.set(t, p.page);
          });
        });
        const matchPage = raw => {
          const s = String(raw || '').replace(/^页面[:：]/, '').trim();
          if (!s) return '';
          const hit = pageNames.find(n => n === s) || pageNames.find(n => s.includes(n) || n.includes(s));
          return hit || '';
        };
        const inferPage = c => {
          const votes = new Map();
          c.steps.forEach(s => {
            const pg = uniqTargetPage.get(s.target);
            if (pg) votes.set(pg, (votes.get(pg) || 0) + 1);
          });
          let best = '', n = 0;
          votes.forEach((v, k) => { if (v > n) { best = k; n = v; } });
          return best;
        };
        const tagPages = () => {
          const counts = new Map(pageNames.map(n => [n, 0]));
          all.forEach(c => {
            let pg = matchPage(c.page);
            if (!pg) { pg = inferPage(c); c.page = pg; }
            if (pg && counts.has(pg)) counts.set(pg, counts.get(pg) + 1);
          });
          return counts;
        };
        let counts = tagPages();
        for (let round = 0; round < 2; round++) {
          const deficits = model.pages
            .map(p => ({ ...p, have: counts.get(p.page) || 0 }))
            .filter(p => p.have === 0 || (p.have < p.count && round === 0))
            .map(p => ({ ...p, want: Math.max(1, p.count - p.have) }));
          if (!deficits.length) break;
          const missNames = deficits.map(p => p.page).join('、');
          const note = `注意：上一轮遗漏了这些页面/条数不足：${missNames}。本轮必须为每个列出的页面补齐对应条数的用例，page 字段严格写对应的页面名。`;
          const subBatches = planBatches(deficits);
          const results = await Promise.all(subBatches.map(async b => {
            try { return await runUnits(b, note); }
            catch (e) { warnings.push(`补生成(${b.map(x => x.page).join('/')}) 失败：${String(e.message || e).slice(0, 80)}`); return []; }
          }));
          results.forEach(list => list.forEach(c => all.push(c)));
          counts = tagPages();
        }
        const stillMissing = model.pages.filter(p => !(counts.get(p.page) > 0)).map(p => p.page);
        if (stillMissing.length) warnings.push(`仍有页面未生成用例：${stillMissing.join('、')}`);

        const seen = new Set();
        const cases = [];
        all.forEach(c => {
          const k = c.name + '|' + c.steps.map(s => s.action + ':' + s.target + ':' + s.value).join(',');
          if (seen.has(k)) return;
          seen.add(k);
          cases.push(c);
        });
        const coverage = {};
        counts.forEach((v, k) => { coverage[k] = v; });
        if (warnings.length && cases.length) {
          return { source: 'llm', model: cfg.model, cases, droppedTargets: dropped, expected, batches: batches.length, warnings, coverage, fallback: warnings.join('；') };
        }
        return { source: 'llm', model: cfg.model, cases, droppedTargets: dropped, expected, batches: batches.length, warnings, coverage };
      }
      const d = generateDemoFromScan(scannedElements);
      d.fallback = 'LLM 分批次生成均未产出有效用例：' + warnings.slice(0, 2).join('；');
      return d;
    }
  }
  return generateDemoFromScan(scannedElements);
}

module.exports = { loadConfig, saveConfig, maskKey, generateCases, sanitize, planBatches, DEMO_ELEMENTS };
