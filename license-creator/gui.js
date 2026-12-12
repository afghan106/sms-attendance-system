// ============================================================
//  SMS Attendance System - License Creator GUI
//  (DEVELOPER ONLY - never give this folder to a customer)
//
//  Run:  node gui.js     (or double-click START-LICENSE-CREATOR.bat)
//  It opens a page in your browser at http://localhost:4785
//  Only THIS computer can use it (localhost only).
// ============================================================
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

const PORT = 4785;
const PRIVATE_KEY = fs.readFileSync(path.join(__dirname, 'keys', 'developer-private-key.pem'), 'utf8');

// ---------- This PC's Hardware ID (same method as the app) ----------
const os = require('os');
const { execSync } = require('child_process');
function machineParts() {
  const parts = [];
  if (process.platform === 'win32') {
    try {
      const out = execSync('reg query "HKLM\\SOFTWARE\\Microsoft\\Cryptography" /v MachineGuid', { encoding: 'utf8', timeout: 5000 });
      const m = out.match(/MachineGuid\s+REG_SZ\s+(\S+)/);
      if (m) parts.push(m[1]);
    } catch (_) { /* ignore */ }
    try {
      const out = execSync('powershell -NoProfile -Command "(Get-CimInstance Win32_ComputerSystemProduct).UUID"', { encoding: 'utf8', timeout: 8000 });
      const uuid = out.trim();
      if (uuid && uuid.length >= 8) parts.push(uuid);
    } catch (_) { /* ignore */ }
  }
  parts.push(os.hostname());
  try {
    const nets = os.networkInterfaces();
    for (const list of Object.values(nets)) {
      for (const n of list || []) {
        if (!n.internal && n.mac && n.mac !== '00:00:00:00:00:00') parts.push(n.mac);
      }
    }
  } catch (_) { /* ignore */ }
  try { parts.push(os.cpus()[0].model); } catch (_) { /* ignore */ }
  return parts.join('|');
}
function getHardwareId() {
  const hash = crypto.createHash('sha256').update(machineParts()).digest('hex').toUpperCase();
  return hash.slice(0, 24).match(/.{4}/g).join('-');
}
function getThisPcRequest() {
  const payload = { app: 'sms-attendance', v: 1, hwid: getHardwareId() };
  return `SA-REQ.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
}

function parseRequest(code) {
  const raw = String(code || '').trim();
  if (!raw.startsWith('SA-REQ.')) throw new Error('The code must start with SA-REQ.');
  const payload = JSON.parse(Buffer.from(raw.slice(7), 'base64url').toString('utf8'));
  if (!payload.hwid) throw new Error('This request code has no hardware ID');
  return payload;
}

function createLicense({ requestCode, name, plan, days, features }) {
  const req = parseRequest(requestCode);
  const planDays = { trial: Number(days) || 30, monthly: 30, yearly: 365, lifetime: 0 }[plan];
  if (planDays === undefined) throw new Error(`Unknown plan: ${plan}`);
  const issued = new Date().toISOString().slice(0, 10);
  let expires = null;
  if (planDays > 0) {
    const d = new Date();
    d.setDate(d.getDate() + planDays);
    expires = d.toISOString().slice(0, 10);
  }
  const featureList = Array.isArray(features)
    ? features.map((f) => String(f).trim()).filter(Boolean)
    : [];
  const payload = {
    app: 'sms-attendance',
    hwid: req.hwid,
    name: String(name || 'School').trim() || 'School',
    plan,
    features: featureList,
    issued,
    expires,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.sign(null, Buffer.from(payloadB64), PRIVATE_KEY).toString('base64url');
  return { code: `SA-LIC.${payloadB64}.${signature}`, payload };
}

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SMS Attendance License Creator</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'Segoe UI', system-ui, sans-serif; background: #eef2f7; color: #123; }
  .top { background: linear-gradient(120deg, #14264c, #2563eb); color: #fff; padding: 26px 16px 20px; text-align: center; }
  .top .logo { font-size: 2.4rem; }
  .top h1 { margin: 4px 0 2px; font-size: 1.5rem; }
  .top p { margin: 0; opacity: .85; font-size: .9rem; }
  .warn { display: inline-block; margin-top: 10px; background: #b3261e; color: #fff; font-weight: 700;
          font-size: .75rem; padding: 4px 12px; border-radius: 20px; letter-spacing: .4px; }
  .wrap { max-width: 760px; margin: -8px auto 40px; padding: 0 14px; }
  .card { background: #fff; border-radius: 14px; box-shadow: 0 4px 18px rgba(20,38,76,.10);
          padding: 20px 22px; margin-top: 16px; }
  .card h2 { margin: 0 0 12px; font-size: 1.05rem; color: #14264c; }
  label { display: block; font-size: .85rem; font-weight: 600; margin: 12px 0 5px; color: #345; }
  textarea, input[type=text], input[type=number], select {
    width: 100%; padding: 10px 12px; border: 1.5px solid #c3d0e4; border-radius: 9px;
    font-size: .95rem; font-family: inherit; background: #fbfcfe; }
  textarea { font-family: Consolas, monospace; font-size: .8rem; resize: vertical; }
  textarea:focus, input:focus, select:focus { outline: none; border-color: #2563eb; background: #fff; }
  .row { display: flex; gap: 14px; } .row > div { flex: 1; }
  .hwid { margin-top: 10px; padding: 10px 12px; border-radius: 9px; font-family: Consolas, monospace;
          font-size: .9rem; display: none; }
  .hwid.ok { display: block; background: #e6f6ec; color: #14632f; border: 1px solid #a9dcbb; }
  .hwid.bad { display: block; background: #fdecea; color: #8f1d15; border: 1px solid #f3b8b1; }
  .create-btn { width: 100%; margin-top: 18px; background: #2563eb; color: #fff; border: none;
    font-size: 1.08rem; font-weight: 700; padding: 14px; border-radius: 11px; cursor: pointer; }
  .create-btn:hover { background: #1d4ed8; }
  .create-btn:disabled { background: #9db8e8; cursor: not-allowed; }
  .result { display: none; }
  .result.show { display: block; }
  .lic-code { background: #14264c; color: #aef3d4; padding: 14px; border-radius: 10px; word-break: break-all;
    font-family: Consolas, monospace; font-size: .82rem; line-height: 1.5; }
  .copy-btn { margin-top: 10px; background: #14632f; color: #fff; border: none; padding: 10px 18px;
    border-radius: 9px; font-weight: 700; cursor: pointer; font-size: .95rem; }
  .summary { margin-top: 12px; font-size: .92rem; color: #345; line-height: 1.7; }
  .summary b { color: #14264c; }
  table { width: 100%; border-collapse: collapse; font-size: .88rem; }
  th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #e2e9f4; }
  th { color: #567; font-size: .78rem; text-transform: uppercase; letter-spacing: .4px; }
  .empty { color: #789; font-size: .9rem; }
  .btn-row { margin-top: 10px; display: flex; gap: 8px; }
  .mini-btn { background: #fff; border: 1.5px solid #2563eb; color: #2563eb; font-weight: 700;
    padding: 8px 14px; border-radius: 9px; cursor: pointer; font-size: .88rem; }
  .mini-btn:hover { background: #e8effc; }
  .mini-btn.primary { background: #2563eb; color: #fff; }
  .mini-btn.primary:hover { background: #1d4ed8; }
  .thispc { margin-top: 14px; padding: 11px 13px; background: #f2f6fd; border: 1.5px dashed #9db8e8;
    border-radius: 10px; display: flex; align-items: center; justify-content: space-between; gap: 10px;
    font-family: Consolas, monospace; font-size: .85rem; color: #14264c; }
  .hint { font-size: .82rem; color: #678; margin: 8px 0 0; }
  .foot { text-align: center; color: #789; font-size: .8rem; margin-top: 18px; }
</style>
</head>
<body>
  <div class="top">
    <div class="logo">📱🔑</div>
    <h1>SMS Attendance License Creator</h1>
    <p>Create license codes for the SMS Attendance Management System</p>
    <div><span class="warn">⚠ DEVELOPER ONLY — NEVER SHARE THIS TOOL</span></div>
  </div>
  <div class="wrap">

    <div class="card">
      <h2>1️⃣ Customer's request code</h2>
      <label>Paste the code from the customer's activation screen</label>
      <textarea id="request" rows="3" placeholder="SA-REQ.…"></textarea>
      <div id="hwidBox" class="hwid"></div>
      <div class="btn-row">
        <button type="button" class="mini-btn" id="pasteBtn">📋 Paste from clipboard</button>
      </div>
      <div class="thispc" id="thisPc">
        <span id="thisPcText">🖥️ Detecting this PC's Hardware ID…</span>
        <button type="button" class="mini-btn primary" id="thisPcBtn" style="display:none">Use this PC</button>
      </div>
      <p class="hint">Making a license for the system on THIS computer? Click “Use this PC” — no request code needed.</p>
    </div>

    <div class="card">
      <h2>2️⃣ License details</h2>
      <label>Customer / school name</label>
      <input type="text" id="custName" placeholder="Demo School">
      <div class="row">
        <div>
          <label>Plan</label>
          <select id="plan">
            <option value="lifetime">Lifetime — never expires</option>
            <option value="yearly">Yearly — 365 days</option>
            <option value="monthly">Monthly — 30 days</option>
            <option value="trial">Trial — choose days</option>
          </select>
        </div>
        <div id="daysWrap" style="display:none">
          <label>Trial days</label>
          <input type="number" id="days" value="30" min="1" max="365">
        </div>
      </div>
      <label>Add-on features</label>
      <label style="display:flex; align-items:center; gap:8px; font-weight:500; margin-top:2px;">
        <input type="checkbox" id="featWhatsapp" style="width:auto;">
        <span>🟢 WhatsApp messages <span style="color:#678;">— parents also get a WhatsApp message for every SMS (add-on)</span></span>
      </label>
      <label style="display:flex; align-items:center; gap:8px; font-weight:500; margin-top:2px;">
        <input type="checkbox" id="featCloudSync" style="width:auto;">
        <span>☁️ Cloud Sync <span style="color:#678;">— the school can back up its database to the provider's cloud server (add-on)</span></span>
      </label>
      <button class="create-btn" id="createBtn">🔑 Create License</button>
    </div>

    <div class="card result" id="resultCard">
      <h2>3️⃣ Give this license code to the customer</h2>
      <div class="lic-code" id="licCode"></div>
      <button class="copy-btn" id="copyBtn">📋 Copy license code</button>
      <div class="summary" id="summary"></div>
    </div>

    <div class="card">
      <h2>📜 Created in this session</h2>
      <div id="history"><span class="empty">Nothing yet.</span></div>
    </div>

    <div class="foot">The license works only on the computer that made the request code.</div>
  </div>

<script>
  const $ = (id) => document.getElementById(id);
  const history = [];

  $('request').addEventListener('input', async () => {
    const code = $('request').value.trim();
    const box = $('hwidBox');
    if (!code) { box.className = 'hwid'; box.textContent = ''; return; }
    try {
      const r = await fetch('/api/decode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request: code }) });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      box.className = 'hwid ok';
      box.textContent = '✔ This license will work only on PC: ' + data.hwid;
    } catch (e) {
      box.className = 'hwid bad';
      box.textContent = '✘ ' + e.message;
    }
  });

  // Auto-detect THIS PC's hardware ID when the page opens
  let thisPcRequest = '';
  (async () => {
    try {
      const r = await fetch('/api/thispc');
      const data = await r.json();
      thisPcRequest = data.request;
      $('thisPcText').textContent = '🖥️ This PC: ' + data.hwid;
      $('thisPcBtn').style.display = 'inline-block';
    } catch (_) {
      $('thisPcText').textContent = '🖥️ Could not detect this PC.';
    }
  })();

  function setRequest(code) {
    $('request').value = code;
    $('request').dispatchEvent(new Event('input', { bubbles: true }));
  }

  $('thisPcBtn').addEventListener('click', () => {
    if (thisPcRequest) setRequest(thisPcRequest);
  });

  $('pasteBtn').addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) { setRequest(text.trim()); return; }
      alert('The clipboard is empty — copy the SA-REQ. code first.');
    } catch (_) {
      alert('The browser would not read the clipboard. Click the box and press Ctrl+V instead.');
    }
  });

  $('plan').addEventListener('change', () => {
    $('daysWrap').style.display = $('plan').value === 'trial' ? 'block' : 'none';
  });

  $('createBtn').addEventListener('click', async () => {
    const btn = $('createBtn');
    btn.disabled = true; btn.textContent = 'Creating…';
    try {
      const body = {
        request: $('request').value.trim(),
        name: $('custName').value.trim(),
        plan: $('plan').value,
        days: Number($('days').value) || 30,
        features: [
          ...($('featWhatsapp').checked ? ['whatsapp'] : []),
          ...($('featCloudSync').checked ? ['cloudSync'] : []),
        ],
      };
      const r = await fetch('/api/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      $('licCode').textContent = data.code;
      const p = data.payload;
      $('summary').innerHTML =
        'Customer: <b>' + p.name + '</b><br>' +
        'Plan: <b>' + p.plan + '</b>' +
        (p.expires ? ' — expires <b>' + p.expires + '</b>' : ' — <b>never expires</b>') + '<br>' +
        'Features: <b>' + ((p.features && p.features.length) ? p.features.join(', ') : '(none)') + '</b><br>' +
        'Computer: <b>' + p.hwid + '</b>';
      $('resultCard').classList.add('show');
      $('resultCard').scrollIntoView({ behavior: 'smooth' });
      history.unshift(p);
      renderHistory();
    } catch (e) {
      alert('Could not create the license: ' + e.message);
    }
    btn.disabled = false; btn.textContent = '🔑 Create License';
  });

  $('copyBtn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('licCode').textContent);
      $('copyBtn').textContent = '✔ Copied!';
      setTimeout(() => { $('copyBtn').textContent = '📋 Copy license code'; }, 2000);
    } catch (_) { alert('Copy failed — select the code and copy it by hand.'); }
  });

  function renderHistory() {
    if (!history.length) return;
    $('history').innerHTML = '<table><tr><th>Customer</th><th>Plan</th><th>Features</th><th>Expires</th><th>Computer</th></tr>' +
      history.map((p) => '<tr><td>' + p.name + '</td><td>' + p.plan + '</td><td>' + ((p.features && p.features.length) ? p.features.join(', ') : '—') + '</td><td>' + (p.expires || 'Never') + '</td><td>' + p.hwid + '</td></tr>').join('') + '</table>';
  }
</script>
</body>
</html>`;

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch (_) { resolve({}); } });
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(PAGE);
  }
  if (req.method === 'GET' && req.url === '/api/thispc') {
    return sendJson(res, 200, { hwid: getHardwareId(), request: getThisPcRequest() });
  }
  if (req.method === 'POST' && req.url === '/api/decode') {
    const body = await readBody(req);
    try {
      const payload = parseRequest(body.request);
      return sendJson(res, 200, { hwid: payload.hwid });
    } catch (e) { return sendJson(res, 400, { error: e.message }); }
  }
  if (req.method === 'POST' && req.url === '/api/create') {
    const body = await readBody(req);
    try {
      const result = createLicense({
        requestCode: body.request,
        name: body.name,
        plan: body.plan || 'lifetime',
        days: body.days,
        features: body.features,
      });
      return sendJson(res, 200, result);
    } catch (e) { return sendJson(res, 400, { error: e.message }); }
  }
  return sendJson(res, 404, { error: 'Not found' });
});

server.listen(PORT, '127.0.0.1', () => {
  const url = `http://localhost:${PORT}`;
  console.log('');
  console.log('  🔑 SMS Attendance License Creator is running');
  console.log(`  Open this page in your browser: ${url}`);
  console.log('  Keep this window open while you use it. Close it to stop.');
  console.log('');
  const opener = process.platform === 'win32' ? `start "" "${url}"`
    : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(opener, () => { /* if the browser does not open, use the link above */ });
});
