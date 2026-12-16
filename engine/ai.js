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

function systemPrompt(elementsText) {
  return `你是资深测试工程师，根据【从真实页面 DOM 扫描到的元素清单】，为被测 Web 应用生成精准、可执行的端到端测试用例。
严格按 JSON 输出，不要 Markdown 代码块，不要解释。
用例结构：
{
  "cases": [
    {
      "name": "用例名称",
      "priority": "P0|P1|P2",
      "steps": [
        {"action": "click|fill|select|assert", "target": "清单里的 target 值", "value": "可选", "intent": "中文意图描述"}
      ]
    }
  ]
}
action 说明：click=点击按钮/菜单/链接/行操作；fill=在输入框填写 value；select=选择下拉/单选/复选，value 用清单里的可选项；assert=断言目标元素文本包含 value。
target 规则（必须严格遵守）：
1. target 必须逐字等于清单中某个 target="..." 引号里面的值，不得杜撰；
2. 不要写选择器，不要带 css=/xpath=/方括号/属性名（如不要写 [aria-label="xxx"]、text="xxx"、aria-label="xxx"）；
3. 只选清单中真实存在、语义明确的元素，优先主操作（新建/新增/搜索/查询/筛选/保存/提交/编辑/切换/分页/菜单入口等）；
4. 用例必须从【落地页】开始：如果要用到某个【页面：X】里的元素，必须先在前面的步骤里 click【菜单导航】中对应的页面菜单项（菜单名与页面名一致的，如 target="X"）进入该页面；不要跳过菜单直接操作其他页面的元素；
5. 【菜单导航】里标注“展开子菜单（只展开，不进入页面）”的项点击后只会展开子菜单，不会进入页面；要进入其下的页面（如 Playwright用例/公共用例/公共参数等），需先 click 父菜单展开，再 click 对应的子菜单项；
5. 操作后新弹出的弹窗/下拉里的元素如果没有出现在清单里，就不要假设它们存在，改用清单中确定存在的元素做断言。
生成 2 条用例：第 1 条覆盖一个可验证的主流程，第 2 条覆盖一个校验/边界/异常流程（如同一页面内空值提交、筛选无结果、展开/收起、切换标签等）。
每条 3~8 步，每步 intent 用中文写清用户视角的意图；assert 的 value 写期望包含的真实文本。

【真实扫描元素清单】
${elementsText}`;
}

const USER_PROMPT = `请基于 system 消息里的【真实扫描元素清单】生成 2 条精准、可执行的用例：
1) 一条覆盖核心主流程；
2) 一条覆盖校验/边界/异常流程。
target 必须逐字使用清单里的 target 值，不得杜撰，也不要写选择器。每步 intent 用中文写清楚，assert 的 value 写期望包含的真实文本。
只输出 JSON。`;

async function generateWithLLM(cfg, elementsText) {
  const url = cfg.baseUrl.replace(/\/$/, '') + '/chat/completions';
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.apiKey },
    body: JSON.stringify({
      model: cfg.model,
      messages: [
        { role: 'system', content: systemPrompt(elementsText) },
        { role: 'user', content: USER_PROMPT },
      ],
      temperature: 0.2,
    }),
  });
  if (!resp.ok) {
    const t = await resp.text();
    throw new Error(`LLM ${resp.status}: ${t.slice(0, 200)}`);
  }
  const data = await resp.json();
  let content = data.choices[0].message.content.trim();
  content = content.replace(/^```(json)?\n?/i, '').replace(/```$/, '').trim();
  const parsed = JSON.parse(content);
  return { cases: parsed.cases, source: 'llm', model: cfg.model };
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
  const promptText = scannedElements ? require('./scanner').elementsToPrompt(scannedElements) : elementsText();

  if (!forceDemo && cfg.mode === 'llm' && cfg.baseUrl && cfg.apiKey && cfg.model) {
    try {
      const r = await generateWithLLM(cfg, promptText);
      const safe = sanitize({ ...r, source: 'llm', model: cfg.model }, scannedElements);
      if (safe.cases.length) return safe;
      // 模型输出全部未通过真实元素校验：用内置引擎兜底，仍保留剔除记录供查看
      const d = generateDemoFromScan(scannedElements);
      d.fallback = `模型输出均未通过真实元素校验（剔除 ${safe.droppedTargets.length} 个），已用内置引擎兜底`;
      d.droppedTargets = safe.droppedTargets;
      d.droppedDetail = safe.droppedDetail;
      return d;
    } catch (e) {
      const d = generateDemoFromScan(scannedElements);
      d.fallback = 'LLM 调用失败：' + e.message;
      return d;
    }
  }
  return generateDemoFromScan(scannedElements);
}

module.exports = { loadConfig, saveConfig, maskKey, generateCases, sanitize, DEMO_ELEMENTS };
