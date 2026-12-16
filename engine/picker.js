// 元素拾取器：打开真实站点，先正常操作进入深层页面，再点页面顶部「开始拾取」选中目标元素
// 两种模式：浏览导航（默认，点击完全放行）/ 拾取（点击捕获元素，不触发页面动作）
const { chromium } = require('playwright-core');
const locator = require('./locator');
const { ACTIONS } = require('./actions');
const targetCfg = require('./target');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

let session = null; // { browser, page, picked, picking, startedAt }

function injectPicker() {
  if (window.__lxPickInstalled) return;
  window.__lxPickInstalled = true;
  window.__lxPickMode = false;

  const bar = document.createElement('div');
  bar.id = '__lx_pick_bar';
  bar.style.cssText = 'position:fixed;left:50%;top:10px;transform:translateX(-50%);display:flex;align-items:center;gap:10px;background:#1f2d3d;color:#fff;padding:8px 12px 8px 16px;border-radius:10px;font:13px/1.5 "Microsoft YaHei",sans-serif;z-index:2147483647;box-shadow:0 6px 20px rgba(0,0,0,.28);max-width:92vw;';
  const txt = document.createElement('span');
  txt.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:70vw;';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.style.cssText = 'flex:none;cursor:pointer;border:0;border-radius:6px;padding:5px 12px;font:12px "Microsoft YaHei",sans-serif;font-weight:700;color:#fff;background:#2f6bff;';
  const box = document.createElement('div');
  box.id = '__lx_pick_box';
  box.style.cssText = 'position:fixed;display:none;pointer-events:none;z-index:2147483646;border:2px solid #ff8a00;background:rgba(255,138,0,.14);border-radius:4px;box-sizing:border-box;';
  bar.appendChild(txt);
  bar.appendChild(btn);
  document.documentElement.appendChild(bar);
  document.documentElement.appendChild(box);

  const ATTRS = ['data-testid', 'data-test', 'aria-label', 'name', 'placeholder', 'id'];
  const INTERACTIVE = 'button,a,input,select,textarea,[role="button"],[contenteditable="true"]';

  const setMode = on => {
    window.__lxPickMode = !!on;
    if (on) {
      bar.style.background = '#b45309';
      txt.textContent = '拾取模式：点击要拾取的元素（Esc 退出）';
      btn.textContent = '退出拾取';
      btn.style.background = '#fff';
      btn.style.color = '#b45309';
      document.documentElement.style.cursor = 'crosshair';
    } else {
      bar.style.background = '#1f2d3d';
      txt.textContent = '浏览导航中：先操作进入目标页面，再点右侧「开始拾取」';
      btn.textContent = '开始拾取';
      btn.style.background = '#2f6bff';
      btn.style.color = '#fff';
      document.documentElement.style.cursor = '';
      box.style.display = 'none';
    }
    try { window.__lxPickState(window.__lxPickMode); } catch (e) {}
  };

  const cssPath = el => {
    const parts = [];
    let n = el;
    while (n && n.nodeType === 1 && n !== document.documentElement && n !== document.body) {
      let sel = n.tagName.toLowerCase();
      const cls = Array.from(n.classList || []).slice(0, 2);
      if (cls.length) sel += '.' + cls.map(c => (window.CSS && CSS.escape ? CSS.escape(c) : c)).join('.');
      const parent = n.parentElement;
      if (parent) {
        const sibs = Array.from(parent.children).filter(x => x.tagName === n.tagName);
        if (sibs.length > 1) sel += ':nth-of-type(' + (sibs.indexOf(n) + 1) + ')';
      }
      parts.unshift(sel);
      const cand = parts.join(' > ');
      try { if (document.querySelectorAll(cand).length === 1) return cand; } catch (e) {}
      n = parent;
    }
    return parts.join(' > ');
  };

  const describeNode = node => {
    for (const a of ATTRS) {
      const v = node.getAttribute(a);
      if (v && v.trim()) {
        return {
          target: v.trim(), attr: a,
          selector: '[' + a + '="' + v.trim().replace(/"/g, '\\"') + '"]',
          tag: node.tagName.toLowerCase(),
          text: (node.innerText || node.value || node.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40),
        };
      }
    }
    return null;
  };

  // 从点击点向上找：最近的有定位属性的元素；碰到按钮/链接/输入框仍无属性时生成 css= 结构定位器
  const locate = el => {
    let n = el && el.nodeType === 1 ? el : null;
    while (n && n !== document.documentElement && n !== document.body) {
      const d = describeNode(n);
      if (d) return d;
      try { if (n.matches && n.matches(INTERACTIVE)) break; } catch (e) {}
      n = n.parentElement;
    }
    if (n && n.nodeType === 1 && n.matches) {
      const d = describeNode(n);
      if (d) return d;
      const p = cssPath(n);
      if (p) {
        return {
          target: 'css=' + p, attr: 'css', selector: 'css=' + p,
          tag: n.tagName.toLowerCase(),
          text: (n.innerText || n.value || '').trim().replace(/\s+/g, ' ').slice(0, 40),
        };
      }
    }
    return null;
  };

  const hoverPick = target => {
    const d = target && target.nodeType === 1 ? target : null;
    if (!d) { box.style.display = 'none'; return; }
    const r = d.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = r.width + 'px';
    box.style.height = r.height + 'px';
  };

  let pickedOnce = false;
  btn.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    setMode(!window.__lxPickMode);
  }, true);

  const stopPageEvents = e => {
    if (e.target && e.target.closest && e.target.closest('#__lx_pick_bar')) return;
    if (!window.__lxPickMode) return;
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  };
  ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'submit'].forEach(t => {
    document.addEventListener(t, stopPageEvents, true);
  });

  document.addEventListener('click', e => {
    if (e.target && e.target.closest && e.target.closest('#__lx_pick_bar')) return;
    if (!window.__lxPickMode) return; // 浏览导航模式：完全放行，正常操作页面
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    const d = locate(e.target);
    if (!d) {
      txt.textContent = '这个元素没有可用的定位属性，换个更内层的按钮/输入框试试（Esc 退出）';
      return;
    }
    pickedOnce = true;
    try { window.__lxPick(d); } catch (err) {}
    setMode(false);
    txt.textContent = '已拾取 target：' + d.target;
  }, true);

  document.addEventListener('mousemove', e => {
    if (!window.__lxPickMode) return;
    if (e.target && e.target.closest && e.target.closest('#__lx_pick_bar')) { box.style.display = 'none'; return; }
    hoverPick(e.target);
  }, true);

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && window.__lxPickMode) setMode(false);
  }, true);

  setMode(false);
}

async function install(page) {
  try { await page.evaluate(injectPicker); } catch (e) { /* 页面可能正在跳转 */ }
}

async function start() {
  if (session) return { ok: false, error: '已有拾取窗口进行中，请先关闭' };
  const target = targetCfg.resolve();
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: false, args: ['--no-sandbox'] });
  } catch (e) {
    return { ok: false, error: '无法启动有头浏览器：' + e.message };
  }
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const st = { browser, page, picked: null, picking: false, startedAt: Date.now() };
  session = st;
  page.on('close', () => { if (session === st) session = null; });

  await page.exposeFunction('__lxPick', d => {
    if (session !== st) return;
    st.picked = d;
  });
  await page.exposeFunction('__lxPickState', on => {
    if (session !== st) return;
    st.picking = !!on;
  });

  try {
    await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    if (target.login && target.login.enabled) {
      const els = await locator.scanElements(page, target.attrs || locator.ATTR_PRIORITY);
      for (const s of target.login.steps) {
        const hit = await locator.resolveLocator(page, locator.buildCandidates(s, els));
        if (!hit) continue;
        const act = ACTIONS[s.action] || ACTIONS.click;
        await act.run(page, hit.locator, s);
        await page.waitForTimeout(300);
      }
      await page.waitForTimeout(1000);
    }
    await install(page);
    page.on('framenavigated', async frame => {
      if (frame === page.mainFrame() && session === st) {
        await page.waitForTimeout(320).catch(() => {});
        await install(page);
      }
    });
  } catch (e) {
    session = null;
    await browser.close().catch(() => {});
    return { ok: false, error: '拾取准备失败：' + e.message };
  }
  return { ok: true, url: target.url, name: target.name };
}

function status() {
  if (!session) return { ok: true, active: false, picked: null, picking: false };
  return { ok: true, active: true, picked: session.picked, picking: session.picking, elapsed: Date.now() - session.startedAt };
}

async function stop() {
  if (!session) return { ok: true, closed: true };
  const st = session;
  session = null;
  await st.browser.close().catch(() => {});
  return { ok: true, closed: true };
}

function getPage() { return session ? session.page : null; }

module.exports = { start, status, stop, getPage };
