// ============================================================
//  SMS Attendance - Cloud Sync server.
//  A tiny server (no packages needed, only Node.js) that keeps
//  ONE cloud backup per school PC, protected by a sync key the
//  school chooses. The school app pushes a snapshot of its
//  whole database (base64) after pressing "Sync now" in
//  Settings → Cloud Sync, or automatically every 6 hours when
//  auto-sync is on.
//
//  Run it on any PC/server with internet:
//      node cloud-server.js
//  Port: 6161 (change with the PORT env var).
//  Then in the app: Settings → Cloud Sync → server address =
//  http://<this-server-IP>:6161 and choose a sync key.
//
//  Data lives next to this file in cloud-data.json - one entry
//  per school PC (keyed by the PC's hardware ID). Only the
//  SHA-256 hash of each sync key is stored, never the key.
// ============================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 6161;
const STORE_FILE = path.join(__dirname, 'cloud-data.json');
const MAX_BODY = 64 * 1024 * 1024; // a school database snapshot is far below this

function readStore() {
  try { return JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')); }
  catch (_) { return {}; }
}
function saveStore(store) {
  fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2));
}
const keyHash = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');

function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('SMS Attendance Cloud Sync server is running.');
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    const store = readStore();
    return send(res, 200, {
      ok: true,
      service: 'sms-attendance-cloud',
      schools: Object.keys(store).length,
      time: new Date().toISOString(),
    });
  }

  if (req.method === 'POST' && url.pathname === '/sync/push') {
    let body = '';
    let tooBig = false;
    req.on('data', (c) => {
      body += c;
      if (body.length > MAX_BODY) { tooBig = true; req.destroy(); }
    });
    req.on('end', () => {
      if (tooBig) return send(res, 413, { error: 'Snapshot too large' });
      try {
        const { hwid, syncKey, schoolName, data } = JSON.parse(body || '{}');
        if (!hwid || !syncKey || !data) return send(res, 400, { error: 'hwid, syncKey and data are required' });
        const store = readStore();
        const existing = store[hwid];
        if (existing && existing.keyHash !== keyHash(syncKey)) {
          return send(res, 403, { error: 'Wrong sync key for this PC' });
        }
        store[hwid] = {
          keyHash: keyHash(syncKey),
          schoolName: schoolName || (existing && existing.schoolName) || '',
          data,
          updatedAt: new Date().toISOString(),
        };
        saveStore(store);
        return send(res, 200, { ok: true, savedAt: store[hwid].updatedAt });
      } catch (e) {
        return send(res, 400, { error: 'Bad request' });
      }
    });
    return;
  }

  // Last-sync info for one school PC - WITHOUT the snapshot
  // itself, so it stays small.
  if (req.method === 'GET' && url.pathname === '/sync/status') {
    const hwid = url.searchParams.get('hwid');
    const syncKey = url.searchParams.get('syncKey');
    const store = readStore();
    const entry = hwid ? store[hwid] : null;
    if (!entry) return send(res, 404, { error: 'No backup for this PC yet' });
    if (entry.keyHash !== keyHash(syncKey || '')) return send(res, 403, { error: 'Wrong sync key for this PC' });
    return send(res, 200, {
      ok: true,
      schoolName: entry.schoolName || '',
      updatedAt: entry.updatedAt,
      sizeBytes: Buffer.byteLength(entry.data || '', 'utf8'),
    });
  }

  if (req.method === 'GET' && url.pathname === '/sync/pull') {
    const hwid = url.searchParams.get('hwid');
    const syncKey = url.searchParams.get('syncKey');
    const store = readStore();
    const entry = hwid ? store[hwid] : null;
    if (!entry) return send(res, 404, { error: 'No backup for this PC' });
    if (entry.keyHash !== keyHash(syncKey || '')) return send(res, 403, { error: 'Wrong sync key for this PC' });
    return send(res, 200, { ok: true, data: entry.data, updatedAt: entry.updatedAt });
  }

  return send(res, 404, { error: 'Not found' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`SMS Attendance Cloud Sync server running at http://localhost:${PORT}`);
});
