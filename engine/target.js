// 被测目标配置：真实站点 / 内置 Demo 一键切换
// 登录账密不入库：target_config.json 里 username/password 的 value 留空，
// 真实账密放本地 target_config.local.json（已 gitignore）或环境变量 LX_LOGIN_USER / LX_LOGIN_PASS。
const fs = require('fs');
const path = require('path');

const CFG_PATH = path.join(__dirname, '..', 'target_config.json');
const LOCAL_PATH = path.join(__dirname, '..', 'target_config.local.json');
const CRED_TARGETS = ['username', 'password'];

function get() {
  try { return JSON.parse(fs.readFileSync(CFG_PATH, 'utf8')); }
  catch { return { mode: 'builtin' }; }
}

function readLocalCreds() {
  try {
    const local = JSON.parse(fs.readFileSync(LOCAL_PATH, 'utf8'));
    return (local && local.login && local.login.creds) || {};
  } catch { return {}; }
}

function save(cfg) {
  const clean = JSON.parse(JSON.stringify(cfg || {}));
  // 抽走登录账密到本地忽略文件，仓库内配置只保留结构
  if (clean.login && Array.isArray(clean.login.steps)) {
    const creds = readLocalCreds();
    clean.login.steps.forEach(s => {
      if (CRED_TARGETS.includes(s.target) && s.value) creds[s.target] = String(s.value);
    });
    if (Object.keys(creds).length) {
      fs.writeFileSync(LOCAL_PATH, JSON.stringify({ login: { creds } }, null, 2), 'utf8');
    }
    clean.login.steps = clean.login.steps.map(s =>
      CRED_TARGETS.includes(s.target) ? { ...s, value: '' } : s);
  }
  fs.writeFileSync(CFG_PATH, JSON.stringify(clean, null, 2), 'utf8');
  return clean;
}

function applyCreds(t) {
  if (!t || !t.login || !Array.isArray(t.login.steps)) return t;
  const creds = { ...readLocalCreds() };
  if (process.env.LX_LOGIN_USER) creds.username = process.env.LX_LOGIN_USER;
  if (process.env.LX_LOGIN_PASS) creds.password = process.env.LX_LOGIN_PASS;
  if (!Object.keys(creds).length) return t;
  t.login.steps = t.login.steps.map(s =>
    (CRED_TARGETS.includes(s.target) && creds[s.target] != null) ? { ...s, value: String(creds[s.target]) } : s);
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

module.exports = { get, save, resolve, activeUrl };
