// 真实页面扫描：打开目标站点 → 可选登录 → 抽取真实 DOM 元素和候选定位器
const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const locator = require('./locator');
const { ACTIONS } = require('./actions');
const targetCfg = require('./target');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

async function performLogin(page, login, elements) {
  const evidence = [];
  if (!login || !login.enabled || !login.steps) return evidence;
  for (const st of login.steps) {
    const cands = locator.buildCandidates(st, elements);
    const hit = await locator.resolveLocator(page, cands);
    if (!hit) throw new Error(`登录步骤定位失败：${st.target}`);
    const act = ACTIONS[st.action] || ACTIONS.click;
    const detail = await act.run(page, hit.locator, st);
    evidence.push({
      intent: st.intent || st.action + ' ' + st.target,
      target: st.target,
      selector: hit.used.selector,
      detail,
      screenshot: '',
    });
    await page.waitForTimeout(280);
  }
  await page.waitForTimeout(900);
  return evidence;
}

// 登录页是否还有可见密码框（通用判断，不依赖某个站点的 data-test）
async function passwordInputVisible(page) {
  try {
    return await page.evaluate(() => Array.from(document.querySelectorAll('input[type="password"]'))
      .some(el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)));
  } catch { return false; }
}

// 自动识别登录表单并登录：配置的登录步骤 target 与页面不一致时的兜底
async function autoLogin(page, username, password, attrs) {
  const pick = await page.evaluate(() => {
    const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const meta = el => ['placeholder', 'name', 'id', 'aria-label'].map(a => el.getAttribute(a) || '').join(' ');
    const attrOf = el => {
      for (const a of ['placeholder', 'name', 'aria-label', 'id']) {
        const v = el.getAttribute(a);
        if (v && v.trim()) return v.trim();
      }
      return '';
    };
    const textOf = el => (el.innerText || el.value || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24);
    const inputs = Array.from(document.querySelectorAll('input')).filter(vis);
    const isPwd = i => (i.getAttribute('type') || '').toLowerCase() === 'password';
    const pwd = inputs.find(isPwd) || null;
    const skip = ['hidden', 'checkbox', 'radio', 'submit', 'button', 'file', 'image', 'reset'];
    const texts = inputs.filter(i => !isPwd(i) && !skip.includes((i.getAttribute('type') || 'text').toLowerCase()));
    const uHint = /user|account|email|phone|mobile|login|账号|帐号|用户名|邮箱|手机|用户/i;
    const user = texts.find(i => uHint.test(meta(i))) || texts[0] || null;
    const btns = Array.from(document.querySelectorAll('button, input[type="submit"], input[type="button"], a, [role="button"]')).filter(vis);
    const bHint = /登\s*录|登\s*入|login|sign\s*in/i;
    const btn = btns.find(b => bHint.test(textOf(b) + ' ' + meta(b)));
    return {
      user: user ? { target: attrOf(user) || textOf(user) } : null,
      pwd: pwd ? { target: attrOf(pwd) || textOf(pwd) } : null,
      btn: btn ? { target: attrOf(btn) || textOf(btn) } : null,
    };
  });

  const steps = [];
  if (pick.user && username) steps.push({ action: 'fill', target: pick.user.target, value: username, intent: '自动识别：填写账号' });
  if (pick.pwd && password) steps.push({ action: 'fill', target: pick.pwd.target, value: password, intent: '自动识别：填写密码' });
  if (pick.btn) steps.push({ action: 'click', target: pick.btn.target, intent: '自动识别：点击登录' });
  if (!steps.length) return { ok: false, error: '未识别到登录表单（账号/密码输入框/登录按钮）', evidence: [] };

  const els = await locator.scanElements(page, attrs);
  const evidence = [];
  try {
    for (const st of steps) {
      const hit = await locator.resolveLocator(page, locator.buildCandidates(st, els));
      if (!hit) throw new Error('自动识别登录定位失败：' + st.target);
      const act = ACTIONS[st.action] || ACTIONS.click;
      const detail = await act.run(page, hit.locator, st);
      evidence.push({ intent: st.intent, target: st.target, selector: hit.used.selector, detail, screenshot: '' });
      await page.waitForTimeout(260);
    }
    await page.waitForTimeout(1000);
    return { ok: true, evidence };
  } catch (e) {
    return { ok: false, error: e.message, evidence };
  }
}

async function scanPage(urlOverride, options = {}) {
  const target = options.target || targetCfg.resolve();
  const url = urlOverride || target.url;
  const attrs = options.attrs || target.attrs || locator.ATTR_PRIORITY;

  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  // 等 SPA 首屏渲染：网络空闲 + 至少出现一个可见可交互元素
  try { await page.waitForLoadState('networkidle', { timeout: 4000 }); } catch {}
  try { await page.waitForSelector('input, button, a, [role="button"]', { state: 'visible', timeout: 5000 }); } catch {}
  await page.waitForTimeout(300);

  let loginEvidence = [];
  let loginSuccess = true;
  let loginError = '';
  let loginAuto = false;
  if (target.login && target.login.enabled) {
    const pre = await locator.scanElements(page, attrs);
    try {
      loginEvidence = await performLogin(page, target.login, pre);
    } catch (e) {
      loginSuccess = false;
      loginError = e.message;
    }
    // 登录页常见控件还在 => 大概率没登录成功
    if (loginSuccess && await passwordInputVisible(page)) {
      loginSuccess = false;
      loginError = '登录后仍停留在登录页，请核对账号密码';
    }
    if (!loginSuccess) {
      // 配置的登录步骤失效时，尝试按登录表单语义自动识别账号/密码/登录按钮
      const cfgSteps = target.login.steps || [];
      const uStep = cfgSteps.find(s => s.action === 'fill' && targetCfg.isUserTarget(s.target));
      const pStep = cfgSteps.find(s => s.action === 'fill' && targetCfg.isPassTarget(s.target));
      const auto = await autoLogin(page, uStep ? uStep.value : '', pStep ? pStep.value : '', attrs);
      if (auto.ok && !(await passwordInputVisible(page))) {
        loginSuccess = true;
        loginAuto = true;
        loginError = '';
        loginEvidence = auto.evidence;
      } else {
        if (auto.ok) {
          loginError = (loginError ? loginError + '；' : '') + '自动识别登录后仍停留在登录页，请核对账号密码';
          loginEvidence = auto.evidence;
        } else {
          loginError = (loginError ? loginError + '；' : '') + auto.error;
        }
      }
    }
  }

  // 登录后等 SPA 路由/接口渲染完成，再抓元素
  if (target.login && target.login.enabled) {
    try { await page.waitForLoadState('networkidle', { timeout: 3500 }); } catch {}
    await page.waitForTimeout(400);
  }
  let elements = await locator.scanElements(page, attrs);
  const probeLog = loginEvidence.map(e => (loginAuto ? '登录(自动识别) · ' : '登录 · ') + e.intent + ' → ' + e.selector);
  if (loginAuto) probeLog.unshift('登录：配置的登录步骤未命中，已按登录表单语义自动识别并登录');

  // 探测式扫描：沿业务路径走一遍，把后续页面才出现的元素也纳入清单
  if (target.probe && target.probe.length) {
    for (const st of target.probe) {
      try {
        const cands = locator.buildCandidates(st, elements);
        const hit = await locator.resolveLocator(page, cands);
        if (!hit) { probeLog.push('探测中断：找不到 ' + st.target); break; }
        const act = ACTIONS[st.action] || ACTIONS.click;
        await act.run(page, hit.locator, st);
        await page.waitForTimeout(320);
        const more = await locator.scanElements(page, attrs);
        const bySel = new Map(elements.map(e => [e.primary, e]));
        more.forEach(e => {
          const prev = bySel.get(e.primary);
          if (!prev || e.locators.length > prev.locators.length) bySel.set(e.primary, e);
        });
        elements = Array.from(bySel.values());
        probeLog.push('探测 · ' + (st.intent || st.action + ' ' + st.target) + ' → ' + hit.used.selector);
      } catch (e) {
        probeLog.push('探测中断：' + e.message);
        break;
      }
    }
  }
  probeLog.push(`扫描到 ${elements.length} 个可定位元素`);

  const shotPath = path.join(__dirname, '..', 'screenshots', 'page-scan.png');
  fs.mkdirSync(path.dirname(shotPath), { recursive: true });
  await page.screenshot({ path: shotPath, fullPage: true });
  await browser.close();
  return {
    url,
    status: resp ? resp.status() : null,
    elements,
    screenshot: 'screenshots/page-scan.png',
    scannedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    probeLog,
    targetName: target.name || '',
    targetMode: target.mode || 'real',
    login: {
      enabled: !!(target.login && target.login.enabled),
      success: loginSuccess,
      auto: loginAuto,
      error: loginError,
      evidence: loginEvidence,
    },
  };
}

module.exports = { scanPage, elementsToPrompt: locator.elementsToPrompt, performLogin };
