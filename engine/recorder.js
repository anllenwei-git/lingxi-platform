// 手动录制器：启动有头 Chrome，用户真实操作页面，自动记录成可执行步骤
// 解决"自动探测扫描会漏路径"的问题——用户走到哪，就录到哪
const { chromium } = require('playwright-core');
const locator = require('./locator');
const { ACTIONS } = require('./actions');
const targetCfg = require('./target');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

let rec = null; // { browser, page, steps, startedAt, url, name }

// 注入页面的监听脚本（会被序列化进浏览器执行）
function injectListeners() {
  if (window.__lxInstalled) return;
  window.__lxInstalled = true;
  const pending = {};
  const send = s => { try { window.__lxRecord(s); } catch (e) {} };
  const describe = el => {
    const node = el.closest('[data-testid],[data-test],[aria-label],[name],[placeholder],button,a');
    if (!node) return null;
    for (const a of ['data-testid', 'data-test', 'aria-label', 'name', 'placeholder']) {
      const v = node.getAttribute(a);
      if (v && v.trim()) {
        return {
          target: v.trim(), attr: a, tag: node.tagName.toLowerCase(),
          text: (node.innerText || node.value || '').trim().replace(/\s+/g, ' ').slice(0, 40),
        };
      }
    }
    return null;
  };
  const flushInputs = () => {
    Object.keys(pending).forEach(k => {
      const p = pending[k];
      clearTimeout(p.timer);
      if (p.step && p.step.value) send(p.step);
      delete pending[k];
    });
  };
  document.addEventListener('click', e => {
    flushInputs();
    const d = describe(e.target);
    if (!d) return;
    if (['input', 'select', 'textarea'].includes(d.tag)) return;
    send({ action: 'click', target: d.target, attr: d.attr, value: '', intent: '点击 ' + (d.text || d.target) });
  }, true);
  document.addEventListener('change', e => {
    const el = e.target;
    if (el.tagName !== 'SELECT') return;
    const d = describe(el);
    if (!d) return;
    send({ action: 'select', target: d.target, attr: d.attr, value: el.value, intent: '选择 ' + d.target + ' = ' + el.value });
  }, true);
  document.addEventListener('input', e => {
    const el = e.target;
    if (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') return;
    const d = describe(el);
    if (!d) return;
    if (pending[d.target]) clearTimeout(pending[d.target].timer);
    const step = { action: 'fill', target: d.target, attr: d.attr, value: el.value, intent: '输入 ' + d.target };
    pending[d.target] = {
      step,
      timer: setTimeout(() => {
        if (step.value) send(step);
        delete pending[d.target];
      }, 500),
    };
  }, true);
}

async function install(page) {
  try { await page.evaluate(injectListeners); } catch (e) { /* 页面可能正在跳转 */ }
}

function normalize(steps) {
  const out = [];
  steps.forEach(s => {
    const last = out[out.length - 1];
    // 连续输入同一输入框只保留最后值
    if (last && last.action === 'fill' && s.action === 'fill' && last.target === s.target) {
      out[out.length - 1] = s;
      return;
    }
    // 连续完全相同的动作去重
    if (last && last.action === s.action && last.target === s.target && last.value === s.value) return;
    out.push(s);
  });
  return out
    .filter(s => !(s.action === 'fill' && !s.value))
    .map((s, i) => ({
      action: s.action, target: s.target, value: s.value || '',
      intent: s.intent || (s.action + ' ' + s.target), attr: s.attr || 'data-test',
      _id: i + 1,
    }));
}

async function start() {
  if (rec) return { ok: false, error: '已有录制进行中，请先结束当前录制' };
  const target = targetCfg.resolve();
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: false, args: ['--no-sandbox'] });
  } catch (e) {
    return { ok: false, error: '无法启动有头浏览器：' + e.message };
  }
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const state = { browser, page, steps: [], startedAt: Date.now(), url: target.url, name: target.name };
  rec = state;

  await page.exposeFunction('__lxRecord', step => {
    if (rec !== state) return;
    state.steps.push({ ...step, ts: Date.now() });
  });
  page.on('close', () => { if (rec === state) rec = null; });

  try {
    await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    if (target.login && target.login.enabled) {
      const els = await locator.scanElements(page, target.attrs || locator.ATTR_PRIORITY);
      for (const st of target.login.steps) {
        const hit = await locator.resolveLocator(page, locator.buildCandidates(st, els));
        if (!hit) continue;
        const act = ACTIONS[st.action] || ACTIONS.click;
        await act.run(page, hit.locator, st);
        await page.waitForTimeout(320);
      }
      await page.waitForTimeout(1200);
    }
    await install(page);
    page.on('framenavigated', async frame => {
      if (frame === page.mainFrame() && rec === state) {
        await page.waitForTimeout(350).catch(() => {});
        await install(page);
      }
    });
  } catch (e) {
    rec = null;
    await browser.close().catch(() => {});
    return { ok: false, error: '录制准备失败：' + e.message };
  }
  return { ok: true, url: target.url, name: target.name, startedAt: state.startedAt };
}

function status() {
  if (!rec) return { ok: true, active: false, steps: [], count: 0 };
  return {
    ok: true, active: true, count: rec.steps.length, steps: rec.steps,
    elapsed: Date.now() - rec.startedAt, name: rec.name, url: rec.url,
  };
}

async function stop() {
  if (!rec) return { ok: false, error: '没有进行中的录制' };
  const state = rec;
  rec = null;
  const steps = normalize(state.steps);
  await state.browser.close().catch(() => {});
  return { ok: true, steps, url: state.url, name: state.name };
}

function getPage() { return rec ? rec.page : null; }

module.exports = { start, status, stop, getPage };
