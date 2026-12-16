// 灵犀测 · 可验证平台后端（Node 内置 http，零 Web 框架依赖）
const http = require('http');
const fs = require('fs');
const path = require('path');
const ai = require('./engine/ai');
const runner = require('./engine/runner');
const scanner = require('./engine/scanner');
const recorder = require('./engine/recorder');
const picker = require('./engine/picker');
const targetCfg = require('./engine/target');

const PORT = process.env.PORT || 3100;
const DEMO_BASE = `http://127.0.0.1:${PORT}/demo`;
let session = { cases: [], compiled: [], source: null, scan: null };

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};
function send(res, code, data, type) {
  res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
  if (Buffer.isBuffer(data)) return res.end(data);
  res.end(typeof data === 'string' ? data : JSON.stringify(data));
}
function jsonBody(req) {
  return new Promise(resolve => {
    let b = '';
    req.on('data', c => b += c);
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}
// 返回给前端的页面摘要（不带上百个 raw 元素，避免响应过大）
function pageSummary(pages) {
  return (pages || []).map(p => ({
    title: p.title, url: p.url || p.path || '', path: p.path || '', isLanding: !!p.isLanding,
    count: p.count || (Array.isArray(p.elements) ? p.elements.length : 0),
    added: p.added || 0, screenshot: p.screenshot || '',
  }));
}
function serveStatic(res, file) {
  if (!fs.existsSync(file)) return send(res, 404, { error: 'not found' });
  send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host}`);
  const p = u.pathname;
  try {
    // ── 静态 ─────────────────────────────────────────────────
    if (p === '/' || p === '/index.html') return serveStatic(res, path.join(__dirname, 'static', 'index.html'));
    if (p.startsWith('/screenshots/')) {
      const name = decodeURIComponent(path.basename(p.slice('/screenshots/'.length)));
      return serveStatic(res, path.join(__dirname, 'screenshots', name));
    }
    if (p.startsWith('/demo')) {
      const rel = p.replace(/^\/demo\/?/, '') || 'index.html';
      return serveStatic(res, path.join(__dirname, 'demo_site', path.basename(rel)));
    }

    // ── 被测目标配置（真实站点 / 内置 Demo）────────────────────
    if (p === '/api/target' && req.method === 'GET') {
      return send(res, 200, { ok: true, config: targetCfg.get(), active: targetCfg.resolve() });
    }
    if (p === '/api/target' && req.method === 'POST') {
      const body = await jsonBody(req);
      const cfg = targetCfg.save(body);
      session = { cases: [], compiled: [], source: null, scan: null };
      return send(res, 200, { ok: true, config: cfg, active: targetCfg.resolve() });
    }

    // ── 模型配置 ─────────────────────────────────────────────
    if (p === '/api/config' && req.method === 'GET') {
      const c = ai.loadConfig();
      return send(res, 200, { ...c, apiKey: ai.maskKey(c.apiKey) });
    }
    if (p === '/api/config' && req.method === 'POST') {
      const body = await jsonBody(req);
      const old = ai.loadConfig();
      const realKey = (body.apiKey && body.apiKey.includes('****')) ? old.apiKey : (body.apiKey || '');
      const cfg = ai.saveConfig({
        mode: body.mode || 'demo', baseUrl: body.baseUrl || '',
        apiKey: realKey, model: body.model || '',
      });
      return send(res, 200, { ok: true, config: { ...cfg, apiKey: ai.maskKey(cfg.apiKey) } });
    }

    // ── 真实页面扫描（含登录 + 探测）───────────────────────────
    if (p === '/api/scan' && req.method === 'POST') {
      const t = targetCfg.resolve();
      const scan = await scanner.scanPage(null, { target: t });
      session.scan = scan;
      return send(res, 200, { ok: true, ...scan, pages: pageSummary(scan.pages) });
    }

    // ── 生成（基于真实扫描元素）───────────────────────────────
    if (p === '/api/generate' && req.method === 'POST') {
      const body = await jsonBody(req);
      const t = targetCfg.resolve();
      const scan = await scanner.scanPage(null, { target: t });
      session.scan = scan;
      const result = await ai.generateCases(!!body.forceDemo, scan);
      session.cases = result.cases;
      session.compiled = runner.compile(result.cases, scan.elements);
      return send(res, 200, {
        ok: true,
        cases: result.cases,
        source: result.source,
        model: result.model,
        fallback: result.fallback,
        droppedTargets: result.droppedTargets || [],
        expected: result.expected || 0,
        batches: result.batches || 0,
        warnings: result.warnings || [],
        coverage: result.coverage || {},
        target: {
          name: t.name, url: t.url, mode: t.mode,
          login: !!(t.login && t.login.enabled),
          probeSteps: (t.probe || []).length,
        },
        scan: {
          url: scan.url,
          elementCount: scan.elements.length,
          screenshot: scan.screenshot,
          elements: scan.elements,
          scannedAt: scan.scannedAt,
          probeLog: scan.probeLog,
          pages: pageSummary(scan.pages),
          login: scan.login,
          targetName: scan.targetName,
          targetMode: scan.targetMode,
        },
      });
    }

    if (p === '/api/compile' && req.method === 'GET') {
      return send(res, 200, { ok: true, compiled: session.compiled });
    }

    // ── 用例编辑 / 新建（保存后自动重编译执行层）────────────────
    if (p === '/api/cases' && req.method === 'GET') {
      return send(res, 200, { ok: true, cases: session.cases, compiled: session.compiled });
    }
    if (p === '/api/cases' && req.method === 'POST') {
      const body = await jsonBody(req);
      const incoming = Array.isArray(body.cases) ? body.cases : [];
      session.cases = incoming
        .filter(c => c && Array.isArray(c.steps))
        .map((c, i) => ({
          name: (c.name || `用例 ${i + 1}`).trim(),
          priority: ['P0', 'P1', 'P2'].includes(c.priority) ? c.priority : 'P1',
          steps: c.steps
            .filter(s => s && (s.target || '').trim())
            .map(s => ({
              action: ['click', 'fill', 'select', 'assert'].includes(s.action) ? s.action : 'click',
              target: String(s.target).trim(),
              value: s.value == null ? '' : String(s.value),
              intent: (s.intent || '').trim() || `${s.action} ${s.target}`,
            })),
        }))
        .filter(c => c.steps.length > 0);
      session.compiled = runner.compile(session.cases, (session.scan && session.scan.elements) || []);
      return send(res, 200, { ok: true, cases: session.cases, compiled: session.compiled });
    }

    // ── 手动录制：在真实页面操作，自动记录步骤 ───────────────────
    if (p === '/api/record/start' && req.method === 'POST') {
      return send(res, 200, await recorder.start());
    }
    if (p === '/api/record/status' && req.method === 'GET') {
      return send(res, 200, recorder.status());
    }
    if (p === '/api/record/stop' && req.method === 'POST') {
      return send(res, 200, await recorder.stop());
    }

    // ── 页面元素拾取：在真实页面点元素返回 target ────────────────
    if (p === '/api/pick/start' && req.method === 'POST') {
      return send(res, 200, await picker.start());
    }
    if (p === '/api/pick/status' && req.method === 'GET') {
      return send(res, 200, picker.status());
    }
    if (p === '/api/pick/stop' && req.method === 'POST') {
      return send(res, 200, await picker.stop());
    }

    // ── 执行 / 回放 ──────────────────────────────────────────
    if (p === '/api/run' && req.method === 'POST') {
      const body = await jsonBody(req);
      if (!session.cases.length) return send(res, 400, { ok: false, error: '请先生成用例' });
      const t = targetCfg.resolve();
      const result = await runner.runSuite(session.cases, t.url, body.mode || 'record', {
        headless: body.headless,
        elements: (session.scan && session.scan.elements) || [],
        login: t.login,
      });
      return send(res, 200, { ok: true, target: { name: t.name, url: t.url }, ...result });
    }

    if (p === '/api/baseline' && req.method === 'GET') {
      const b = runner.loadBaseline();
      return send(res, 200, { ok: true, baseline: b, entries: Object.keys(b).length });
    }
    if (p === '/api/reset' && req.method === 'POST') {
      session = { cases: [], compiled: [], source: null, scan: null };
      const bp = path.join(__dirname, 'baseline.json');
      if (fs.existsSync(bp)) fs.unlinkSync(bp);
      return send(res, 200, { ok: true });
    }

    if (p === '/api/health') {
      const t = targetCfg.resolve();
      return send(res, 200, {
        ok: true, service: 'lingxi-platform', version: 'v4-record-edit',
        target: { name: t.name, url: t.url, mode: t.mode },
      });
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 500, { ok: false, error: e.message });
  }
});

server.listen(PORT, () => console.log(`灵犀测平台已启动: http://127.0.0.1:${PORT}`));
