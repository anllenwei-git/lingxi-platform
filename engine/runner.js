// 执行引擎：通用定位器（不写死 testid）+ 录制结构化证据 + 回放自愈降级
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const locator = require('./locator');
const targetCfg = require('./target');
const scanner = require('./scanner');
const { ACTIONS } = require('./actions');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ROOT = path.join(__dirname, '..');
const BASELINE_PATH = path.join(ROOT, 'baseline.json');
const SHOT_DIR = path.join(ROOT, 'screenshots');
if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true });
const BASELINE_VERSION = 2;

function loadBaseline() {
  try {
    const b = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
    return b && typeof b === 'object' ? b : {};
  } catch { return {}; }
}
function saveBaseline(b) { fs.writeFileSync(BASELINE_PATH, JSON.stringify(b, null, 2), 'utf8'); }
function validBaseline(entry) {
  return !!(entry && entry.version === BASELINE_VERSION && Array.isArray(entry.steps) && entry.steps.length);
}
// 基线只在“用例没改过”时有效：步骤数、动作、target、value 任一变化 → 旧基线作废，重新录
function stepSig(s) {
  return `${s.action || ''}|${s.target || ''}|${s.value == null ? '' : s.value}`;
}
function baselineMatches(entry, testCase) {
  if (!validBaseline(entry)) return false;
  const steps = (testCase && Array.isArray(testCase.steps)) ? testCase.steps : [];
  if (entry.steps.length !== steps.length) return false;
  return entry.steps.every((cs, i) => stepSig(cs) === stepSig(steps[i]));
}
function shot(page, name) {
  const file = path.join(SHOT_DIR, `${name}.png`);
  return page.screenshot({ path: file, fullPage: false }).then(() => `screenshots/${name}.png`);
}
function slugify(name, seq) {
  return `${String(seq).padStart(2, '0')}-${String(name).replace(/[^\w\u4e00-\u9fa5]/g, '_').slice(0, 20)}`;
}

// 断言专用定位：同名 target（如商品列表多个 inventory-item-name）按期望文案选中正确元素
// 找不到文案匹配时退回默认解析，让断言给出清晰的失败信息
async function resolveAssertLocator(page, candidates, value) {
  for (const l of candidates || []) {
    try {
      const loc = page.locator(l.selector);
      const n = await loc.count();
      for (let i = 0; i < Math.min(n, 12); i++) {
        const cand = loc.nth(i);
        let vis = true;
        try { vis = await cand.isVisible(); } catch (e) { vis = true; }
        if (!vis) continue;
        const text = (await cand.textContent() || '').trim();
        if (!value || text.includes(value)) return { locator: cand, used: l };
      }
    } catch (e) { /* 候选失效，继续下一个 */ }
  }
  return locator.resolveLocator(page, candidates);
}

// 编排展示：code 与实际执行共用 ACTIONS；有扫描元素时展示真实主定位器
function compile(cases, elements = []) {
  return cases.map(c => ({
    name: c.name,
    priority: c.priority,
    steps: c.steps.map((s, i) => {
      const act = ACTIONS[s.action] || ACTIONS.click;
      const el = elements.find(e => (e.testid || e.primaryValue) === s.target);
      const rawLoc = /^(css|xpath)=/.test(s.target) ? { type: 'raw', selector: s.target } : null;
      const withLoc = el && el.locators[0] ? { ...s, locator: el.locators[0] } : (rawLoc ? { ...s, locator: rawLoc } : s);
      return {
        index: i + 1,
        action: s.action,
        actionLabel: act.label,
        target: s.target,
        value: s.value || '',
        intent: s.intent,
        code: act.code(withLoc),
        selector: withLoc.locator ? withLoc.locator.selector : '',
      };
    }),
  })).map(c => ({ ...c, script: c.steps.map(st => `  // ${st.index}. ${st.intent}\n  ${st.code};`).join('\n') }));
}

// 前置登录：与业务步骤共用定位器和 ACTIONS
async function performLogin(page, login, elements, log, evidence) {
  if (!login || !login.enabled || !login.steps) return;
  const steps = login.steps;
  const userStep = steps.find(s => s.action === 'fill' && targetCfg.isUserTarget(s.target));
  const passStep = steps.find(s => s.action === 'fill' && targetCfg.isPassTarget(s.target));
  let primaryError = null;
  try {
    for (const st of steps) {
      const cands = locator.buildCandidates(st, elements);
      const hit = await locator.resolveLocator(page, cands);
      if (!hit) throw new Error(`前置登录定位失败：${st.target}`);
      const act = ACTIONS[st.action] || ACTIONS.click;
      const detail = await act.run(page, hit.locator, st);
      log.push(`[登录] ${st.intent || st.action + ' ' + st.target} · ${hit.used.selector}`);
      evidence.push({
        phase: 'login', step: 'L', action: st.action, actionLabel: act.label,
        target: st.target, value: st.value || '', intent: st.intent || '前置登录',
        code: act.code({ ...st, locator: hit.used }), detail,
        locator: hit.used, candidates: cands.slice(0, 6), screenshot: '',
      });
      await page.waitForTimeout(240);
    }
  } catch (e) {
    primaryError = e;
  }
  if (!primaryError) {
    await page.waitForTimeout(700);
    log.push('[登录] 前置登录完成');
    return;
  }

  // 切换目标站点后，配置的登录 target 可能已失效：按登录表单语义自动识别并重试
  const username = userStep ? String(userStep.value || '') : '';
  const password = passStep ? String(passStep.value || '') : '';
  log.push(`[登录] 配置步骤失败：${primaryError.message} → 自动识别登录表单兜底`);
  let auto;
  try { auto = await scanner.autoLogin(page, username, password, locator.ATTR_PRIORITY); }
  catch (e) { auto = { ok: false, error: e.message, evidence: [] }; }
  if (!auto.ok || !(auto.evidence || []).length) {
    throw new Error(`${primaryError.message}；自动登录兜底失败：${auto.error || '未识别到登录表单'}`);
  }
  auto.evidence.forEach(ev => {
    const act = ACTIONS[ev.action] || ACTIONS.click;
    const used = { selector: ev.selector, type: 'auto', value: ev.target };
    log.push(`[登录] ${ev.intent || '自动登录'} · ${ev.selector}`);
    evidence.push({
      phase: 'login', step: 'L', action: ev.action || 'click', actionLabel: act.label,
      target: ev.target, value: ev.value || '', intent: ev.intent || '自动识别登录',
      code: act.code({ ...ev, locator: used }), detail: ev.detail,
      locator: used, candidates: [], screenshot: '',
    });
  });
  if (await scanner.passwordInputVisible(page)) throw new Error('自动登录后仍停留在登录页，请核对账号密码');
  await page.waitForTimeout(500);
  log.push('[登录] 自动识别登录完成');
}

async function executeCase(browser, baseUrl, testCase, mode, seq, options = {}) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const log = [];
  const evidence = [];
  const baseline = loadBaseline();
  const key = testCase.name;
  const rawCached = baseline[key];
  const cached = baselineMatches(rawCached, testCase) ? rawCached : null;
  const baselineStale = validBaseline(rawCached) && !cached;
  const elements = options.elements || [];
  const slug = slugify(testCase.name, seq);
  let cacheHits = 0, modelCalls = 0, handoffs = 0, healed = 0;
  const t0 = Date.now();

  try {
    const resp = await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const openShot = await shot(page, `${slug}-00-open`);
    log.push(`[开] 打开 ${baseUrl} (HTTP ${resp ? resp.status() : '-'})`);
    if (baselineStale) log.push('[变] 用例步骤已修改 → 旧基线失效，本次重新录制新基线');
    log.push(`[证] 开局截图 ${openShot}`);

    await performLogin(page, options.login, elements, log, evidence);
    const loginShot = await shot(page, `${slug}-00-login`);
    log.push(`[证] 登录后截图 ${loginShot}`);

    for (let i = 0; i < testCase.steps.length; i++) {
      const s = testCase.steps[i];
      const cachedStep = cached && cached.steps[i];
      const stepNo = i + 1;

      // 多候选定位：主定位失败自动降级；断言按期望文案从同名元素里挑正确的那个
      const cands = locator.buildCandidates(s, elements, cachedStep ? cachedStep.locators : []);
      const hit = s.action === 'assert' && s.value
        ? await resolveAssertLocator(page, cands, s.value)
        : await locator.resolveLocator(page, cands);
      if (!hit) throw new Error(`第${stepNo}步找不到元素：${s.target}（已试 ${cands.length} 个定位器）`);

      let cacheHit = false, anchorReason = '';
      if (mode === 'replay' && cachedStep) {
        const actualText = (await hit.locator.textContent() || '').trim();
        const expected = cachedStep.elementText || '';
        cacheHit = !expected || actualText.includes(expected.slice(0, 24));
        if (cacheHit) {
          cacheHits++;
          log.push(`[命中] 第${stepNo}步锚点命中 · 零模型调用 · ${hit.used.selector}`);
        } else {
          handoffs++; modelCalls++;
          anchorReason = `文本漂移：期望含"${expected.slice(0, 24)}"，实际"${actualText.slice(0, 40)}"`;
          log.push(`[handoff] 第${stepNo}步 ${anchorReason} → 交还 live 决策`);
        }
      } else if (mode === 'record') {
        modelCalls++;
        log.push(`[录制] 第${stepNo}步 ${s.intent} · ${hit.used.selector}`);
      } else {
        handoffs++; modelCalls++;
        log.push(`[handoff] 无基线，第${stepNo}步走 live 决策`);
      }

      // 自愈：实际命中的定位器不是录制时的首选
      const isHealed = !!(mode === 'replay' && cachedStep && cachedStep.primarySelector
        && hit.used.selector !== cachedStep.primarySelector);
      if (isHealed) {
        healed++;
        log.push(`[自愈] 第${stepNo}步 主定位器失效 → 降级命中 ${hit.used.selector}`);
      }

      const beforeText = (await hit.locator.count()) ? (await hit.locator.textContent() || '').trim() : '';
      const act = ACTIONS[s.action] || ACTIONS.click;
      const detail = await act.run(page, hit.locator, s);
      await page.waitForTimeout(160);
      const afterText = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').trim().slice(0, 240));
      const screenshot = await shot(page, `${slug}-step-${String(stepNo).padStart(2, '0')}`);

      evidence.push({
        phase: 'case',
        step: stepNo,
        action: s.action,
        actionLabel: act.label,
        target: s.target,
        value: s.value || '',
        intent: s.intent,
        code: act.code({ ...s, locator: hit.used }),
        detail,
        elementText: beforeText,
        afterText,
        screenshot,
        locator: hit.used,
        candidates: cands.slice(0, 6),
        cacheHit: mode === 'replay' && cacheHit,
        handoff: mode === 'replay' && !cacheHit,
        healed: isHealed,
        anchorReason,
      });
      log.push(`  ↳ ${detail}`);
      log.push(`  ↳ 截图 ${screenshot}`);
    }

    if (mode === 'record' || !cached) {
      const caseEvidence = evidence.filter(e => e.phase === 'case');
      baseline[key] = {
        version: BASELINE_VERSION,
        ts: Date.now(),
        url: baseUrl,
        caseName: testCase.name,
        steps: caseEvidence.map(e => ({
          step: e.step, action: e.action, target: e.target, value: e.value,
          intent: e.intent, elementText: e.elementText, afterText: e.afterText,
          screenshot: e.screenshot,
          primarySelector: e.locator.selector,
          locators: e.candidates,
        })),
      };
      saveBaseline(baseline);
      log.push('[录] 已写入证据基线 → baseline.json（含定位器候选 + 每步截图）');
    }

    const result = {
      name: testCase.name,
      status: 'passed',
      duration: Date.now() - t0,
      cacheHits, modelCalls, handoffs, healed,
      baselineStatus: cached ? 'reused' : 'created',
      evidence,
      screenshots: [openShot, loginShot, ...evidence.filter(e => e.phase === 'case').map(e => e.screenshot)],
      log,
    };
    await page.close();
    return result;
  } catch (e) {
    const result = {
      name: testCase.name,
      status: 'failed',
      error: e.message,
      duration: Date.now() - t0,
      cacheHits, modelCalls, handoffs, healed,
      baselineStatus: cached ? 'reused' : 'created',
      evidence,
      screenshots: evidence.map(e => e.screenshot).filter(Boolean),
      log: [...log, `[错] ${e.message}`],
    };
    await page.close().catch(() => {});
    return result;
  }
}

async function runSuite(cases, baseUrl, mode = 'record', options = {}) {
  const wantHeadless = options.headless !== undefined ? !!options.headless : mode === 'record';
  let browser, visible = !wantHeadless, launchFallback = null;
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: wantHeadless, args: ['--no-sandbox'] });
  } catch (e) {
    if (!wantHeadless) {
      launchFallback = `有头浏览器启动失败，已回退无头：${e.message}`;
      browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
      visible = false;
    } else throw e;
  }

  const results = [];
  for (let i = 0; i < cases.length; i++) {
    results.push(await executeCase(browser, baseUrl, cases[i], mode, i + 1, options));
  }
  await browser.close();

  return {
    mode,
    visible,
    launchFallback,
    targetUrl: baseUrl,
    summary: {
      total: results.length,
      passed: results.filter(r => r.status === 'passed').length,
      failed: results.filter(r => r.status === 'failed').length,
      totalCacheHits: results.reduce((a, r) => a + r.cacheHits, 0),
      totalModelCalls: results.reduce((a, r) => a + r.modelCalls, 0),
      handoffs: results.reduce((a, r) => a + r.handoffs, 0),
      healed: results.reduce((a, r) => a + r.healed, 0),
      totalScreenshots: results.reduce((a, r) => a + r.screenshots.length, 0),
    },
    results,
  };
}

module.exports = { ACTIONS, compile, runSuite, loadBaseline, saveBaseline, validBaseline };
