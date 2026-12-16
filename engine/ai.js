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
  return `你是资深测试工程师，为被测 Web 应用生成精准、可执行的端到端测试用例。
严格按 JSON 输出，不要 Markdown 代码块，不要解释。
用例结构：
{
  "cases": [
    {
      "name": "用例名称",
      "priority": "P0|P1|P2",
      "steps": [
        {"action": "click|select|fill|assert", "target": "data-testid值", "value": "可选", "intent": "中文意图描述"}
      ]
    }
  ]
}
action 说明：click=点击；select=选下拉；fill=填输入框；assert=断言元素文本。
target 必须来自下面这份【从真实页面 DOM 扫描到的元素清单】，不得杜撰：
${elementsText}
生成要求：覆盖主流程（升级Pro→选公司→级联地区→支付→校验发票金额与会员状态）和异常流程（卡号0000支付失败提示）。
每步 intent 用中文写清楚意图。assert 的 value 写期望文本。`;
}

const USER_PROMPT = `请基于 system 消息里【从真实页面 DOM 扫描到的元素清单】生成 2 条精准、可执行的用例：
1) 一条覆盖核心主流程；
2) 一条覆盖异常或边界流程。
target 必须来自该元素清单，不得杜撰。每步 intent 用中文写清楚，断言的 value 写页面上的真实文本。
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

// 校验并修正 AI 输出：target 必须来自真实扫描到的元素，否则剔除
function sanitize(result, scannedElements) {
  const valid = new Set((scannedElements || DEMO_ELEMENTS).map(e => e.testid || e.primaryValue).filter(Boolean));
  const dropped = [];
  const cases = (result.cases || []).filter(c => c && c.steps).map(c => ({
    name: c.name || '未命名用例',
    priority: c.priority || 'P1',
    steps: c.steps.filter(s => {
      if (s && valid.has(s.target)) return true;
      if (s && /^(css|xpath)=/.test(String(s.target || ''))) return true; // 原始定位器直接放行
      dropped.push(s && s.target);
      return false;
    }).map(s => ({
      action: ['click','select','fill','assert'].includes(s.action) ? s.action : 'click',
      target: s.target,
      value: s.value || '',
      intent: s.intent || s.action + ' ' + s.target,
    })),
  })).filter(c => c.steps.length > 0);
  return { ...result, cases, droppedTargets: dropped };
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

  return { source: 'demo', model: '内置用例引擎（基于实时扫描元素）', cases };
}

async function generateCases(forceDemo = false, scanned) {
  const cfg = loadConfig();
  const scannedElements = (scanned && scanned.elements) || null;
  const promptText = scannedElements ? require('./scanner').elementsToPrompt(scannedElements) : elementsText();

  if (!forceDemo && cfg.mode === 'llm' && cfg.baseUrl && cfg.apiKey && cfg.model) {
    try {
      const r = await generateWithLLM(cfg, promptText);
      return sanitize({ ...r, source: 'llm', model: cfg.model }, scannedElements);
    } catch (e) {
      const d = generateDemoFromScan(scannedElements);
      d.fallback = 'LLM 调用失败：' + e.message;
      return d;
    }
  }
  return generateDemoFromScan(scannedElements);
}

module.exports = { loadConfig, saveConfig, maskKey, generateCases, sanitize, DEMO_ELEMENTS };
