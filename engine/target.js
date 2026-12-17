// 被测目标配置：真实站点 / 内置 Demo 一键切换
// 登录账密不入库：target_config.json 里 username/password 的 value 留空，
// 真实账密放本地 target_config.local.json（已 gitignore）或环境变量 LX_LOGIN_USER / LX_LOGIN_PASS。
const fs = require('fs');
const path = require('path');

const CFG_PATH = path.join(__dirname, '..', 'target_config.json');
const LOCAL_PATH = path.join(__dirname, '..', 'target_config.local.json');
const CRED_TARGETS = ['username', 'password'];
// 登录字段语义识别：不要求 target 必须叫 username/password，兼容 用户名/密码 等本地化元素
const USER_TARGET = /^(username|user|account|email|phone|mobile)$/i;
const PASS_TARGET = /^(password|pass|pwd)$/i;
const isUserTarget = t => USER_TARGET.test(String(t || '')) || /用户名|账号|帐号|邮箱|手机|用户/.test(String(t || ''));
const isPassTarget = t => PASS_TARGET.test(String(t || '')) || /密码|口令/.test(String(t || ''));

function get() {
  try { return JSON.parse(fs.readFileSync(CFG_PATH, 'utf8')); }
  catch { return { mode: 'builtin' }; }
}

function originOf(url) {
  try { return new URL(String(url)).origin; } catch { return String(url || ''); }
}

// 支持按目标站点存账密：byTarget[完整URL 或 origin] 优先于通用 creds；
// 这样在 SauceDemo 与本地平台之间切换时不会互相覆盖账号密码
function readLocalCreds(t) {
  try {
    const local = JSON.parse(fs.readFileSync(LOCAL_PATH, 'utf8'));
    const login = (local && local.login) || {};
    const by = login.byTarget || {};
    const key = t && t.url ? String(t.url) : '';
    const scoped = (key && by[key]) || (key && by[originOf(key)]) || {};
    return { ...(login.creds || {}), ...scoped };
  } catch { return {}; }
}

function save(cfg) {
  const clean = JSON.parse(JSON.stringify(cfg || {}));
  // 抽走登录账密到本地忽略文件，仓库内配置只保留结构
  if (clean.login && Array.isArray(clean.login.steps)) {
    let local = {};
    try { local = JSON.parse(fs.readFileSync(LOCAL_PATH, 'utf8')); } catch {}
    const login = local.login || {};
    const found = {};
    clean.login.steps.forEach(s => {
      if (s.action === 'fill' && s.value && isUserTarget(s.target)) found.username = String(s.value);
      if (s.action === 'fill' && s.value && isPassTarget(s.target)) found.password = String(s.value);
    });
    if (Object.keys(found).length) {
      const key = clean.url ? String(clean.url) : '';
      if (key) {
        login.byTarget = login.byTarget || {};
        login.byTarget[key] = { ...(login.byTarget[key] || {}), ...found };
      } else {
        login.creds = { ...(login.creds || {}), ...found };
      }
      fs.writeFileSync(LOCAL_PATH, JSON.stringify({ login }, null, 2), 'utf8');
    }
    clean.login.steps = clean.login.steps.map(s =>
      (s.action === 'fill' && (isUserTarget(s.target) || isPassTarget(s.target))) ? { ...s, value: '' } : s);
  }
  fs.writeFileSync(CFG_PATH, JSON.stringify(clean, null, 2), 'utf8');
  return clean;
}

function applyCreds(t) {
  if (!t || !t.login || !Array.isArray(t.login.steps)) return t;
  const creds = { ...readLocalCreds(t) };
  if (process.env.LX_LOGIN_USER) creds.username = process.env.LX_LOGIN_USER;
  if (process.env.LX_LOGIN_PASS) creds.password = process.env.LX_LOGIN_PASS;
  if (!Object.keys(creds).length) return t;
  t.login.steps = t.login.steps.map(s => {
    if (s.action !== 'fill') return s;
    if (isUserTarget(s.target) && creds.username != null) return { ...s, value: String(creds.username) };
    if (isPassTarget(s.target) && creds.password != null) return { ...s, value: String(creds.password) };
    return s;
  });
  return t;
}

function resolve() {
  const c = get();
  if (c.mode === 'builtin') return applyCreds({ ...(c.builtin || {}), mode: 'builtin', name: c.builtin?.name || '内置 Demo' });
  return applyCreds({ ...c, mode: 'real' });
}
function activeUrl() {
  const t = resolve();
  return t.url || 'http://127.0.0.1:3100/demo';
}

module.exports = { get, save, resolve, activeUrl, isUserTarget, isPassTarget };
