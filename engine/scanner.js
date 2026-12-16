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

async function scanPage(urlOverride, options = {}) {
  const target = options.target || targetCfg.resolve();
  const url = urlOverride || target.url;
  const attrs = options.attrs || target.attrs || locator.ATTR_PRIORITY;

  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });

  let loginEvidence = [];
  let loginSuccess = true;
  let loginError = '';
  if (target.login && target.login.enabled) {
    const pre = await locator.scanElements(page, attrs);
    try {
      loginEvidence = await performLogin(page, target.login, pre);
      // 登录页常见控件还在 => 大概率没登录成功
      const still = await page.locator('[data-test="username"], [data-test="login-button"], [data-testid="username"]').count();
      if (still > 0) {
        loginSuccess = false;
        loginError = '登录后仍停留在登录页，请核对账号密码';
      }
    } catch (e) {
      loginSuccess = false;
      loginError = e.message;
    }
  }

  let elements = await locator.scanElements(page, attrs);
  const probeLog = loginEvidence.map(e => '登录 · ' + e.intent + ' → ' + e.selector);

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
      error: loginError,
      evidence: loginEvidence,
    },
  };
}

module.exports = { scanPage, elementsToPrompt: locator.elementsToPrompt, performLogin };
