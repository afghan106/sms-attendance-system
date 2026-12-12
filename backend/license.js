// ============================================================
//  License system - hardware-locked, like a product key.
//  - Every PC has a Hardware ID made from the machine itself.
//  - The app shows an activation request code (SA-REQ.…).
//  - The developer's License Creator turns a request code into
//    a license code (SA-LIC.…) signed with a private key that
//    NEVER leaves the developer's PC.
//  - This file only has the PUBLIC key: it can check licenses,
//    but it can never create one.
//  License data: { hwid, name, plan, features[], issued,
//                  expires }  (expires = null means lifetime)
// ============================================================
const crypto = require('crypto');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAw6mIU+T8FS7Rrtg3nxbaNdur4pAD/KnYAwSHLPeEAWM=
-----END PUBLIC KEY-----`;

// The license file lives next to the database (the data folder),
// so replacing code never removes an activation.
const DATA_DIR = process.env.SMS_DATA_DIR || path.join(__dirname, '..', 'data');
const LICENSE_FILE = path.join(DATA_DIR, 'license.json');

// ---------- Hardware ID ----------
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
        if (!n.internal && n.mac && n.mac !== '00:00:00:00:00:00') { parts.push(n.mac); }
      }
    }
  } catch (_) { /* ignore */ }
  try { parts.push(os.cpus()[0].model); } catch (_) { /* ignore */ }
  return parts.join('|');
}

let cachedHwid = null;
function getHardwareId() {
  if (cachedHwid) return cachedHwid;
  const hash = crypto.createHash('sha256').update(machineParts()).digest('hex').toUpperCase();
  cachedHwid = hash.slice(0, 24).match(/.{4}/g).join('-');
  return cachedHwid;
}

// ---------- Request code ----------
const b64url = (buf) => Buffer.from(buf).toString('base64url');

function getRequestCode() {
  const payload = { app: 'sms-attendance', v: 1, hwid: getHardwareId() };
  return `SA-REQ.${b64url(JSON.stringify(payload))}`;
}

function parseRequestCode(code) {
  const raw = String(code || '').trim();
  if (!raw.startsWith('SA-REQ.')) throw new Error('Not a SA-REQ. request code');
  const payload = JSON.parse(Buffer.from(raw.slice(7), 'base64url').toString('utf8'));
  if (!payload.hwid) throw new Error('Request code has no hardware ID');
  return payload;
}

// ---------- License verify / storage ----------
function verifyLicenseCode(code) {
  const raw = String(code || '').trim();
  if (!raw.startsWith('SA-LIC.')) return { ok: false, error: 'This is not a license code (it must start with SA-LIC.)' };
  const parts = raw.slice(7).split('.');
  if (parts.length !== 2) return { ok: false, error: 'License code is incomplete or damaged' };
  const [payloadB64, sigB64] = parts;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch (_) {
    return { ok: false, error: 'License code is damaged' };
  }
  let valid = false;
  try {
    valid = crypto.verify(null, Buffer.from(payloadB64), PUBLIC_KEY, Buffer.from(sigB64, 'base64url'));
  } catch (_) { valid = false; }
  if (!valid) return { ok: false, error: 'License is not genuine (bad signature)' };
  if (payload.hwid !== getHardwareId()) {
    return { ok: false, error: 'This license was made for a different computer' };
  }
  if (payload.expires && new Date(payload.expires) < new Date(new Date().toISOString().slice(0, 10))) {
    return { ok: false, error: 'This license has expired', expired: true, license: payload };
  }
  return { ok: true, license: payload };
}

function readStoredLicense() {
  try {
    const saved = JSON.parse(fs.readFileSync(LICENSE_FILE, 'utf8'));
    if (!saved.code) return { licensed: false };
    const result = verifyLicenseCode(saved.code);
    if (!result.ok) return { licensed: false, reason: result.error, license: result.license || null };
    return { licensed: true, license: result.license, code: saved.code };
  } catch (_) {
    return { licensed: false };
  }
}

function storeLicense(code) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(LICENSE_FILE, JSON.stringify({ code, activatedAt: new Date().toISOString() }, null, 2));
}

function removeLicense() {
  try { fs.unlinkSync(LICENSE_FILE); } catch (_) { /* already gone */ }
}

function licenseStatus() {
  const stored = readStoredLicense();
  return {
    licensed: stored.licensed,
    reason: stored.reason || null,
    hwid: getHardwareId(),
    requestCode: getRequestCode(),
    license: stored.license || null,
  };
}

// True when the ACTIVE license carries the given add-on feature
// (e.g. 'whatsapp'). Optional features are sold per license: the
// License Creator puts them in the license's features[] list and
// the app unlocks them only when present.
function licenseHas(feature) {
  const stored = readStoredLicense();
  if (!stored.licensed || !stored.license) return false;
  const features = Array.isArray(stored.license.features) ? stored.license.features : [];
  return features.includes(feature);
}

module.exports = {
  getHardwareId,
  getRequestCode,
  parseRequestCode,
  verifyLicenseCode,
  readStoredLicense,
  storeLicense,
  removeLicense,
  licenseStatus,
  licenseHas,
  DATA_DIR,
};
