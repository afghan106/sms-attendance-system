// ============================================================
//  SMS sending, three ways:
//
//  1) MODEM (default): a USB GSM modem with the school's OWN
//  SIM card (the school buys an SMS package on that SIM).
//  The modem is a normal USB GSM modem / dongle (e.g. Huawei)
//  plugged into the school PC. It appears as a COM port and
//  understands AT commands:
//     AT+CMGF=1            -> text mode
//     AT+CMGS="0700..."    -> send a message (Ctrl-Z ends it)
//
//  'serialport' is an OPTIONAL dependency. If it is not
//  installed, or no modem is plugged in, this module reports
//  "not available" and the app keeps working - messages stay
//  in the SMS Log as "queued" until a modem sends them.
//
//  2) GATEWAY: many modern Android phones do NOT offer AT
//  commands over USB. Instead the free "SMS Gateway" app
//  (sms-gate.app, by Capcom) runs a small local HTTP server
//  on the phone, and this backend POSTs the message to it -
//  the phone then sends the SMS with its own SIM. See
//  sendViaGateway() below.
//
//  3) DEVICE ("Phone App"): the school's own Android companion
//  app (SMS Attendance Scanner) does the sending. This backend
//  does NOT try to send anything itself - the message simply
//  stays "queued" with the reason DEVICE_WAIT_REASON, and the
//  phone app claims it through GET /api/device/pending-messages
//  and sends it from its own SIM. See sendViaDevice() below.
//
//  This module NEVER throws: every failure comes back as
//  { ok:false, reason } so the server can never crash on it.
// ============================================================

// The reason stamped on every SMS row while it waits for the
// phone app in DEVICE mode. Plain words on purpose: the phone
// app shows this text on the message card, and the teacher sees
// it in the SMS Log - it must never look like an error.
const DEVICE_WAIT_REASON = 'Waiting for the phone app to send';

let SerialPort = null;
try {
  // eslint-disable-next-line global-require
  SerialPort = require('serialport').SerialPort;
} catch (_) {
  SerialPort = null;
}

function modemDriverAvailable() {
  return !!SerialPort;
}

async function listPorts() {
  if (!SerialPort || !SerialPort.list) return [];
  try {
    const ports = await SerialPort.list();
    return ports.map((p) => ({ path: p.path, manufacturer: p.manufacturer || '' }));
  } catch (_) {
    return [];
  }
}

// Open the port, run a small conversation, always close.
function withPort(settings, work) {
  return new Promise((resolve) => {
    let port;
    try {
      port = new SerialPort({
        path: settings.modemPort,
        baudRate: Number(settings.modemBaud) || 115200,
        autoOpen: false,
      });
    } catch (e) {
      return resolve({ ok: false, unavailable: true, reason: `Could not open ${settings.modemPort}: ${e.message}` });
    }
    let buffer = '';
    port.on('data', (d) => { buffer += d.toString('binary'); });
    const getBuffer = () => buffer;
    const clearBuffer = () => { buffer = ''; };

    const waitFor = (needles, timeoutMs) => new Promise((res) => {
      const started = Date.now();
      const timer = setInterval(() => {
        const b = buffer;
        for (const n of needles) {
          if (b.includes(n)) { clearInterval(timer); return res(n); }
        }
        if (Date.now() - started > timeoutMs) { clearInterval(timer); res(null); }
      }, 60);
    });

    const write = (data) => new Promise((res) => {
      port.write(data, () => port.drain(() => res()));
    });

    port.open(async (err) => {
      if (err) {
        return resolve({ ok: false, unavailable: true, reason: `Modem not found on ${settings.modemPort} (${err.message})` });
      }
      try {
        const result = await work({ write, waitFor, getBuffer, clearBuffer });
        try { port.close(() => resolve(result)); } catch (_) { resolve(result); }
      } catch (e) {
        try { port.close(() => {}); } catch (_) { /* ignore */ }
        resolve({ ok: false, reason: e.message || 'Modem error' });
      }
    });
  });
}

async function atOk(session, cmd, timeoutMs = 4000) {
  session.clearBuffer();
  await session.write(`${cmd}\r`);
  const got = await session.waitFor(['OK', 'ERROR'], timeoutMs);
  return got === 'OK';
}

// Test the modem: AT (alive?) + AT+CSQ (signal strength).
async function testModem(settings) {
  if (!SerialPort) {
    return { ok: false, found: false, reason: 'The serialport package is not installed on this PC. Run "npm install" in the backend folder, then try again.' };
  }
  if (!settings.modemPort) {
    const ports = await listPorts();
    return { ok: false, found: false, reason: 'No COM port is chosen in Settings yet.', ports };
  }
  const result = await withPort(settings, async (s) => {
    const alive = await atOk(s, 'AT');
    if (!alive) return { ok: false, found: false, reason: `Something answered on ${settings.modemPort} but it did not reply like a GSM modem.` };
    s.clearBuffer();
    await s.write('AT+CSQ\r');
    await s.waitFor(['OK', 'ERROR'], 4000);
    const m = s.getBuffer().match(/\+CSQ:\s*(\d+),/);
    let signal = null;
    if (m) {
      const rssi = Number(m[1]);
      signal = rssi === 99 ? null : Math.round((rssi / 31) * 100);
    }
    return { ok: true, found: true, signal, reason: '' };
  });
  // The port-open error path returns only { ok, reason } - normalize
  // so callers always get the same shape.
  return {
    ok: !!result.ok,
    found: !!result.ok,
    signal: result.signal !== undefined ? result.signal : null,
    reason: result.reason || (result.ok ? '' : 'Modem test failed'),
  };
}

// Send ONE sms through the USB modem. Returns { ok:true } or
// { ok:false, reason } (queued:true when it should stay queued).
async function sendSmsViaModem(settings, phone, message) {
  if (!SerialPort) {
    return { ok: false, queued: true, reason: 'serialport package not installed - message kept in the log' };
  }
  if (!settings.modemPort) {
    return { ok: false, queued: true, reason: 'No modem COM port set in Settings' };
  }
  const number = String(phone || '').replace(/[^+\d]/g, '');
  if (!number) return { ok: false, reason: 'Parent phone number is empty' };
  const text = String(message || '').slice(0, 480);

  const result = await withPort(settings, async (s) => {
    if (!(await atOk(s, 'AT'))) return { ok: false, queued: true, reason: 'Modem did not answer (AT)' };
    if (!(await atOk(s, 'AT+CMGF=1'))) return { ok: false, reason: 'Modem refused text mode (AT+CMGF=1)' };
    s.clearBuffer();
    await s.write(`AT+CMGS="${number}"\r`);
    const prompt = await s.waitFor(['>', 'ERROR'], 6000);
    if (prompt !== '>') return { ok: false, reason: 'Modem did not accept the phone number (AT+CMGS)' };
    s.clearBuffer();
    await s.write(text + '\x1A'); // Ctrl-Z = send
    const done = await s.waitFor(['+CMGS', 'OK', 'ERROR'], 20000);
    if (done === 'ERROR' || done === null) {
      return { ok: false, reason: 'The modem could not send the SMS (no signal or no SMS package balance?)' };
    }
    return { ok: true };
  });
  // Port missing/unplugged = "no modem available": the message must
  // stay queued (it can be sent later), not be marked failed.
  if (!result.ok && result.unavailable) return { ok: false, queued: true, reason: result.reason };
  return result;
}

// Auto-detect: try every serial port on this PC and return the
// first one that answers AT like a GSM modem / phone modem port.
// Used by the Settings "Auto-detect" button and (optionally) once
// at server start, so the teacher does not need to know COM port
// numbers. Never throws.
async function detectModem(settings) {
  if (!SerialPort) {
    return {
      found: false, driverInstalled: false, port: '', info: '', ports: [],
      reason: 'The serialport package is not installed on this PC. Run "npm install" in the backend folder, then try again.',
    };
  }
  const ports = await listPorts();
  if (!ports.length) {
    return {
      found: false, driverInstalled: true, port: '', info: '', ports,
      reason: 'No serial (COM) ports were found on this PC. Plug in the USB modem or phone first.',
    };
  }
  const baud = (settings && settings.modemBaud) || '115200';
  for (const p of ports) {
    // eslint-disable-next-line no-await-in-loop
    const result = await withPort({ modemPort: p.path, modemBaud: baud }, async (s) => {
      const alive = await atOk(s, 'AT', 2500);
      if (!alive) return { ok: false };
      s.clearBuffer();
      await s.write('ATI\r');
      await s.waitFor(['OK', 'ERROR'], 3000);
      const raw = s.getBuffer()
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && l !== 'ATI' && l !== 'OK' && !l.startsWith('AT'))
        .join(' ')
        .slice(0, 120);
      return { ok: true, info: raw || p.manufacturer || '' };
    });
    if (result && result.ok) {
      return { found: true, driverInstalled: true, port: p.path, info: result.info || '', ports };
    }
  }
  return {
    found: false, driverInstalled: true, port: '', info: '', ports,
    reason: `Checked ${ports.length} port(s) but none answered like a GSM modem. Make sure the modem/phone is plugged in and its drivers are installed.`,
  };
}

// ============================================================
//  PHONE GATEWAY MODE (sms-gate.app "SMS Gateway" app)
//
//  Verified against the official documentation
//  (docs.sms-gate.app/getting-started/local-server and the
//  app's OpenAPI spec / source, Dec 2026):
//
//  The app runs a local HTTP server on the phone (default port
//  8080). Local Server mode supports HTTP Basic Auth ONLY; the
//  username/password are the ones shown/configured in the app
//  under Local Server settings. The send API is:
//     POST {gatewayUrl}/message        (also mounted at /messages)
//     Authorization: Basic <base64(user:pass)>
//     Content-Type: application/json
//     {"textMessage": {"text": "Hello"}, "phoneNumbers": ["+93700123456"]}
//  (The old {"message": "Hello"} field is DEPRECATED - still
//  accepted by the app today, but textMessage is the documented
//  shape, so that is what we send.)
//  Success is HTTP 202 Accepted with a JSON body holding the
//  message state ("id", "state": "Pending", recipients) - the
//  phone has accepted the message and sends it with its own
//  SIM. Errors are JSON {"message": "..."}: 400 for a rejected
//  request (e.g. an invalid phone number - the app validates
//  numbers unless told not to), 401 for a wrong login, 404 for
//  a wrong path. Phone numbers in every official example are
//  in international format WITH the "+" (E.164), so gateway
//  sends normalize Afghan numbers first (see gatewayPhone).
//  Health check: GET {gatewayUrl}/health needs NO login and
//  answers 200 (or 500 when its self-check fails - any HTTP
//  answer at all still proves the phone was reached).
//  GET {gatewayUrl}/ DOES need the login and answers
//  {"status": "ok", ...} - testGateway uses both, in that
//  order, so a failure message can say exactly which step died.
//
//  Every failure keeps the message QUEUED with a plain-language
//  reason the teacher can read out over the phone, exactly like
//  a modem failure: the phone may just be off, out of Wi-Fi
//  range, or the app may be closed.
// ============================================================

const GATEWAY_TIMEOUT_MS = 10000;

// The address the teacher copies from the phone app looks like
// "http://192.168.1.50:8080". People paste all kinds of extras:
// a trailing slash, the /docs page they had open, even the full
// /message URL from a help page. Clean all of that back down to
// the base address, and add http:// when it was left off - a
// missing scheme used to look exactly like "phone unreachable".
function gatewayBase(settings) {
  let raw = String((settings && settings.gatewayUrl) || '').trim();
  if (!raw) return '';
  if (!/^https?:\/\//i.test(raw)) raw = `http://${raw}`;
  let url;
  try {
    url = new URL(raw);
  } catch (_) {
    return '';
  }
  let path = url.pathname.replace(/\/+$/, '');
  // Drop a pasted endpoint/docs suffix - the app serves the API
  // from the root of its address.
  path = path.replace(/\/(message|messages|docs|health)$/i, '').replace(/\/+$/, '');
  return `${url.origin}${path}`;
}

// Normalize a parent phone number for the GATEWAY only, into
// the international format the SMS Gateway app expects
// (Afghanistan = +93). Modem sends keep the number as stored -
// a GSM modem happily dials the local format.
//   "0700 123 456"  -> "+93700123456"
//   "700123456"     -> "+93700123456"   (bare 9-digit)
//   "93700123456"   -> "+93700123456"
//   "+93700123456"  -> "+93700123456"   (already fine)
// Anything that does not look Afghan is returned cleaned but
// otherwise untouched (a leading "+" is kept as-is).
function gatewayPhone(phone) {
  let n = String(phone || '').replace(/[\s()-]+/g, '');
  if (!n) return '';
  if (n.startsWith('+')) return n;
  if (n.startsWith('0093')) return `+${n.slice(2)}`;
  if (n.startsWith('93') && n.length >= 11) return `+${n}`;
  if (n.startsWith('0')) return `+93${n.slice(1)}`;
  if (/^7\d{8}$/.test(n)) return `+93${n}`;
  return n;
}

function gatewayAuthHeader(settings) {
  const user = String((settings && settings.gatewayUser) || '');
  const pass = String((settings && settings.gatewayPass) || '');
  return `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
}

// One HTTP call to the phone with a hard timeout. Resolves to
// { status, body } for ANY HTTP answer (even 401/404/500), or
// { networkError:true } when nothing answered at all.
async function gatewayFetch(settings, method, pathName, jsonBody) {
  const base = gatewayBase(settings);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GATEWAY_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}${pathName}`, {
      method,
      headers: {
        Authorization: gatewayAuthHeader(settings),
        ...(jsonBody !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: jsonBody !== undefined ? JSON.stringify(jsonBody) : undefined,
      signal: controller.signal,
    });
    let body = '';
    try { body = await res.text(); } catch (_) { /* ignore */ }
    return { status: res.status, body };
  } catch (_) {
    return { networkError: true };
  } finally {
    clearTimeout(timer);
  }
}

// Pull the app's own error text out of an error body. The SMS
// Gateway app answers errors as JSON {"message": "..."}; other
// software that might be sitting at the pasted address answers
// who-knows-what, so fall back to a short raw snippet.
function gatewayErrorText(body) {
  const raw = String(body || '').trim();
  if (!raw) return '';
  try {
    const j = JSON.parse(raw);
    if (j && typeof j.message === 'string' && j.message.trim()) return j.message.trim().slice(0, 160);
  } catch (_) { /* not JSON - use the raw snippet below */ }
  return raw.replace(/\s+/g, ' ').slice(0, 120);
}

function gatewayUnreachable(base) {
  return `No answer from the phone gateway at ${base}. Check: (1) the phone is ON, (2) the SMS Gateway app is open with Local Server ON / service started, (3) the phone and this PC are on the SAME Wi-Fi (or USB tethering is on), and (4) the address is exactly the one the app shows.`;
}

// Send ONE sms through the phone gateway app.
// Returns { ok:true } or { ok:false, queued:true, reason } -
// the reason names the exact failure so it can be read aloud.
async function sendViaGateway(settings, phone, message) {
  if (!String((settings && settings.gatewayUrl) || '').trim()) {
    return { ok: false, queued: true, reason: 'Phone gateway address is not set in Settings' };
  }
  const base = gatewayBase(settings);
  if (!base) {
    return { ok: false, queued: true, reason: 'The gateway address in Settings does not look like a web address. It should look like http://192.168.1.50:8080 - copy it exactly from the SMS Gateway app.' };
  }
  // The gateway app validates numbers and expects the
  // international format (+93...) - normalize here, gateway only.
  const number = gatewayPhone(phone);
  if (!number) return { ok: false, reason: 'Parent phone number is empty' };
  const text = String(message || '').slice(0, 480);

  const r = await gatewayFetch(settings, 'POST', '/message', { textMessage: { text }, phoneNumbers: [number] });
  if (r.networkError) {
    return { ok: false, queued: true, reason: gatewayUnreachable(base) };
  }
  if (r.status === 401) {
    return { ok: false, queued: true, reason: 'The phone answered, but it rejected the login (401). The username or password in Settings does not match the SMS Gateway app - open the app, look at the Local Server section, and copy the username and password it shows.' };
  }
  if (r.status === 404) {
    return { ok: false, queued: true, reason: `The phone answered, but the SMS Gateway app was not found at ${base} (404). The address is wrong, or whatever answered is not the SMS Gateway app. Copy the address from the app's Local Server section - it looks like http://192.168.1.50:8080.` };
  }
  if (r.status === 400) {
    const detail = gatewayErrorText(r.body);
    return { ok: false, queued: true, reason: `The SMS Gateway app rejected the message (400)${detail ? `: ${detail}` : ''}. Check the parent's phone number - it must be a full mobile number.` };
  }
  if (r.status >= 200 && r.status < 300) {
    return { ok: true };
  }
  const detail = gatewayErrorText(r.body);
  return { ok: false, queued: true, reason: `Phone gateway answered with an error (HTTP ${r.status})${detail ? `: ${detail}` : ''}` };
}

// Connection check for the Settings page, in two steps so the
// answer can say exactly what is wrong:
//   1) GET /health (no login needed) - did ANYTHING answer?
//      No answer at all = unreachable (phone off, app closed,
//      wrong Wi-Fi, wrong address).
//   2) GET / WITH the login - 200 = login works, 401 = the
//      username/password is wrong, 404 = something answered but
//      it does not look like the SMS Gateway app.
async function testGateway(settings) {
  if (!String((settings && settings.gatewayUrl) || '').trim()) {
    return { ok: false, reachable: false, message: 'No gateway address is set yet. Copy the address the phone app shows into the Address field - it looks like http://192.168.1.50:8080.' };
  }
  const base = gatewayBase(settings);
  if (!base) {
    return { ok: false, reachable: false, message: 'That address does not look like a web address. It should look like http://192.168.1.50:8080 - copy it exactly from the SMS Gateway app.' };
  }
  const health = await gatewayFetch(settings, 'GET', '/health');
  if (health.networkError) {
    return { ok: false, reachable: false, message: gatewayUnreachable(base) };
  }
  const r = await gatewayFetch(settings, 'GET', '/');
  if (r.networkError) {
    return { ok: false, reachable: false, message: gatewayUnreachable(base) };
  }
  if (r.status === 401) {
    return {
      ok: false, reachable: true,
      message: 'The phone gateway answered ✔, but it rejected the login (401). The username or password in Settings does not match the app - open SMS Gateway on the phone, look at the Local Server section, and copy the username and password it shows.',
    };
  }
  if (r.status === 404) {
    return {
      ok: false, reachable: true,
      message: `Something answered at ${base}, but it does not look like the SMS Gateway app (404). Check the address - copy it from the app's Local Server section, e.g. http://192.168.1.50:8080.`,
    };
  }
  if (r.status >= 200 && r.status < 300) {
    return { ok: true, reachable: true, message: 'Phone gateway is reachable and the login works ✔ You can send a test SMS now.' };
  }
  const detail = gatewayErrorText(r.body);
  return {
    ok: false, reachable: true,
    message: `The phone gateway answered with an error (HTTP ${r.status})${detail ? `: ${detail}` : ''}.`,
  };
}

// DEVICE mode never sends from this PC: the message stays
// queued for the phone app to claim and send from its SIM.
async function sendViaDevice() {
  return { ok: false, queued: true, reason: DEVICE_WAIT_REASON };
}

// Send ONE sms through whichever mode Settings has active.
// Returns { ok:true } or { ok:false, reason }.
async function sendSms(settings, phone, message) {
  if (settings && settings.smsMode === 'device') {
    return sendViaDevice();
  }
  if (settings && settings.smsMode === 'gateway') {
    return sendViaGateway(settings, phone, message);
  }
  return sendSmsViaModem(settings, phone, message);
}

module.exports = {
  modemDriverAvailable, listPorts, testModem, sendSms, detectModem,
  sendSmsViaModem, sendViaGateway, sendViaDevice, testGateway, gatewayPhone, gatewayBase,
  DEVICE_WAIT_REASON,
};
