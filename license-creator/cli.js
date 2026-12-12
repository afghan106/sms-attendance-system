// ============================================================
//  SMS Attendance System - License Creator (DEVELOPER ONLY)
//  Never give this folder to a customer. It holds the private
//  key that creates licenses.
//
//  Usage:
//    node cli.js --request "SA-REQ.…" --name "Demo School"
//                --plan lifetime
//
//  Plans:  trial (needs --days, default 30), monthly (30 days),
//          yearly (365 days), lifetime (never expires)
//
//  Add-on features (comma-separated), e.g. --features whatsapp
//  unlocks the WhatsApp messages add-on in the app.
// ============================================================
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);

// This PC's Hardware ID (same method as the app) - for --thispc
function getHardwareId() {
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
  const hash = crypto.createHash('sha256').update(parts.join('|')).digest('hex').toUpperCase();
  return hash.slice(0, 24).match(/.{4}/g).join('-');
}

let requestCode = arg('request');
if (!requestCode && hasFlag('thispc')) {
  const hwid = getHardwareId();
  console.log(`Detected this PC's Hardware ID: ${hwid}`);
  requestCode = `SA-REQ.${Buffer.from(JSON.stringify({ app: 'sms-attendance', v: 1, hwid })).toString('base64url')}`;
}
const name = arg('name', 'School');
const plan = arg('plan', 'lifetime');
const days = Number(arg('days', 0));
const features = arg('features', '').split(',').map((s) => s.trim()).filter(Boolean);

if (!requestCode) {
  console.error('Missing --request "SA-REQ.…" (the code the app shows on the activation screen)');
  console.error('Or use --thispc to make a license for THIS computer.');
  process.exit(1);
}

let payload;
try {
  if (!requestCode.startsWith('SA-REQ.')) throw new Error('bad prefix');
  payload = JSON.parse(Buffer.from(requestCode.slice(7), 'base64url').toString('utf8'));
  if (!payload.hwid) throw new Error('no hwid');
} catch (_) {
  console.error('That request code is not valid. Copy the full SA-REQ. code from the app.');
  process.exit(1);
}

const planDays = { trial: days || 30, monthly: 30, yearly: 365, lifetime: 0 }[plan];
if (planDays === undefined) {
  console.error(`Unknown plan "${plan}". Use trial, monthly, yearly or lifetime.`);
  process.exit(1);
}

const issued = new Date().toISOString().slice(0, 10);
let expires = null;
if (planDays > 0) {
  const d = new Date();
  d.setDate(d.getDate() + planDays);
  expires = d.toISOString().slice(0, 10);
}

const licensePayload = {
  app: 'sms-attendance',
  hwid: payload.hwid,
  name,
  plan,
  features,
  issued,
  expires,
};

const privateKey = fs.readFileSync(path.join(__dirname, 'keys', 'developer-private-key.pem'), 'utf8');
const payloadB64 = Buffer.from(JSON.stringify(licensePayload)).toString('base64url');
const signature = crypto.sign(null, Buffer.from(payloadB64), privateKey).toString('base64url');
const code = `SA-LIC.${payloadB64}.${signature}`;

console.log('');
console.log('License created ✔');
console.log(`  Customer : ${name}`);
console.log(`  Plan     : ${plan}${expires ? ` (expires ${expires})` : ' (never expires)'}`);
console.log(`  Features : ${features.length ? features.join(', ') : '(none)'}`);
console.log(`  Hardware : ${payload.hwid}`);
console.log('');
console.log('Give this license code to the customer:');
console.log('');
console.log(code);
console.log('');
