// ============================================================
//  WhatsApp messages - a LICENSE ADD-ON (feature 'whatsapp').
//
//  Uses @whiskeysockets/baileys to link the school's own
//  WhatsApp number as a "linked device" (the same way WhatsApp
//  Web works): the teacher scans ONE pairing QR code with the
//  phone, after that this PC can send WhatsApp messages to
//  parents from the school's number.
//
//  '@whiskeysockets/baileys' is an OPTIONAL dependency. If it
//  is not installed the app runs perfectly - this module just
//  reports installed:false and every send stays "queued" with
//  the reason 'WhatsApp not connected'.
//
//  The session (login) is stored in data/whatsapp-auth/ so the
//  pairing survives restarts. This module NEVER throws: every
//  failure comes back as a status or { ok:false, reason }.
// ============================================================
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.SMS_DATA_DIR || path.join(__dirname, '..', 'data');
const AUTH_DIR = path.join(DATA_DIR, 'whatsapp-auth');

// ---------- Optional dependency (lazy, loaded on first use) ----------
let baileys = null;
let baileysTried = false;
function loadBaileys() {
  if (baileysTried) return baileys;
  baileysTried = true;
  try {
    // eslint-disable-next-line global-require
    baileys = require('@whiskeysockets/baileys');
  } catch (_) {
    baileys = null;
  }
  return baileys;
}
function installed() {
  return !!loadBaileys();
}

// ============================================================
//  Crash-proofing + session self-heal
//
//  Baileys/libsignal do much of their work on internal promise
//  queues that no code of ours awaits (for example processing
//  an incoming message: decrypt -> send a retry receipt). When
//  one of those rejects - the classic case is a Boom
//  "bad-request" thrown inside the receive path - Node's
//  default is to KILL the whole process. The school system must
//  never go down because of this optional add-on, so ONE
//  process-wide unhandledRejection guard (installed once) logs
//  the error and keeps the process alive. Our own routes await
//  everything they start, so a rejection that reaches this
//  handler is background noise by definition.
// ============================================================
const REJECTION_GUARD_KEY = '__smsAttendanceWhatsappRejectionGuard';
if (!globalThis[REJECTION_GUARD_KEY]) {
  globalThis[REJECTION_GUARD_KEY] = true;
  process.on('unhandledRejection', (err) => {
    const msg = (err && err.message) || String(err || 'unknown error');
    console.log(`[whatsapp] background error ignored: ${msg}`);
  });
}

// ---------- Damaged-session detection ----------
// A stored Signal session can go stale/corrupt (the phone
// re-registers, keys rotate, files age). Every send to that
// contact then fails with 400 "bad-request" and every incoming
// message from them fails to decrypt. Those failures surface in
// two places: through the Baileys logger (decode-wa-message logs
// 'failed to decrypt message' with the SessionError attached)
// and through libsignal's OWN console.error prints ("Failed to
// decrypt message with any known session...", "Session
// error:MessageCounterError: Key used already or never
// filled"). We count both channels; at 5 errors on one
// connection the sessions repair themselves (see
// performSessionReset below).
const SESSION_ERROR_PATTERNS = [/failed to decrypt/i, /MessageCounterError/, /Key used already/];
const AUTO_RESET_THRESHOLD = 5;
const AUTO_RESET_COOLDOWN_MS = 10 * 60 * 1000;
let sessionErrorCount = 0; // within the current connection
let autoResetUsedThisConnection = false;
let lastAutoResetAt = 0;

// Flatten log arguments (strings, Errors, pino objects carrying
// an `err`) into one searchable text.
function describeForScan(args) {
  const parts = [];
  for (const a of args || []) {
    if (!a) continue;
    if (typeof a === 'string') parts.push(a);
    else if (a instanceof Error) parts.push(a.name || '', a.message || '', a.stack || '');
    else if (typeof a === 'object') {
      if (a.err) parts.push(describeForScan([a.err]));
      if (a.msg) parts.push(String(a.msg));
      if (a.message) parts.push(String(a.message));
    }
  }
  return parts.join(' ');
}

function looksLikeSessionError(args) {
  const text = describeForScan(args);
  return SESSION_ERROR_PATTERNS.some((re) => re.test(text));
}

function noteSessionError() {
  sessionErrorCount += 1;
  if (sessionErrorCount < AUTO_RESET_THRESHOLD) return;
  if (autoResetUsedThisConnection) return; // at most once per connection
  if (Date.now() - lastAutoResetAt < AUTO_RESET_COOLDOWN_MS) return; // and at most once per 10 minutes
  autoResetUsedThisConnection = true;
  lastAutoResetAt = Date.now();
  console.log(`[whatsapp] ${sessionErrorCount} session/decrypt errors on this connection - repairing the damaged sessions automatically`);
  // Fire-and-forget, but ALWAYS caught: a failed repair is a log
  // line, never a crash.
  performSessionReset('auto').catch((e) => {
    console.log(`[whatsapp] automatic session reset failed: ${(e && e.message) || e}`);
  });
}

// libsignal bypasses the Baileys logger and prints its decrypt
// failures straight to console.error. Tap console.error (once)
// to count those too. The tap only OBSERVES - every call is
// passed through to the real console.error untouched.
const CONSOLE_TAP_KEY = '__smsAttendanceWhatsappConsoleTap';
if (!globalThis[CONSOLE_TAP_KEY]) {
  globalThis[CONSOLE_TAP_KEY] = true;
  const originalConsoleError = console.error.bind(console);
  console.error = (...args) => {
    try { if (looksLikeSessionError(args)) noteSessionError(); } catch (_) { /* the tap must never break logging */ }
    originalConsoleError(...args);
  };
}

// Baileys wants a pino-style logger. This one stays silent (the
// console and the school's screen stay clean, exactly like the
// old silent stub) but counts session/decrypt errors on the way
// through, for the self-heal above.
function makeCountingLogger() {
  const scan = (args) => {
    try { if (looksLikeSessionError(args)) noteSessionError(); } catch (_) { /* never break Baileys */ }
  };
  const logger = {
    level: 'silent',
    trace(...a) { scan(a); }, debug(...a) { scan(a); }, info(...a) { scan(a); },
    warn(...a) { scan(a); }, error(...a) { scan(a); }, fatal(...a) { scan(a); },
    child() { return logger; },
  };
  return logger;
}
const baileysLogger = makeCountingLogger();

// ---------- State ----------
// state: 'off' | 'qr' | 'connecting' | 'connected'
let state = 'off';
let qrDataUrl = null;
let meJid = null;
let sock = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let manualClose = false; // true after an explicit disconnect()
let connectedAt = 0; // Date.now() of the last 'connection open'
// Sockets retired by a session reset: their late 'close' events
// must not trigger a reconnect or an auth clear - a fresh socket
// has already replaced them.
const retiredSockets = new Set();
let sessionResetInProgress = false;

// Right after a (re)pairing the WhatsApp session needs a few
// seconds to fully settle - a message sent in those first
// moments is commonly refused with a 400 "bad-request". Sends
// wait out this short window instead of failing.
const SETTLE_MS = 3000;

function isReady() {
  return state === 'connected' && !!sock && (Date.now() - connectedAt >= SETTLE_MS);
}

function getStatus() {
  return {
    installed: installed(),
    state,
    ready: isReady(),
    qr: state === 'qr' ? qrDataUrl : null,
    me: state === 'connected' ? meJid : null,
  };
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// True when the socket is connected AND the post-pairing settle
// window has passed. When connected but still settling, waits
// out the remainder (a few seconds at most) instead of failing.
async function waitUntilReady() {
  if (state !== 'connected' || !sock) return false;
  const wait = SETTLE_MS - (Date.now() - connectedAt);
  if (wait > 0) await sleep(Math.min(wait, SETTLE_MS + 2000));
  return state === 'connected' && !!sock;
}

// Parent phones are stored the Afghan way (0700 123 456). A
// WhatsApp JID needs the full international number:
//   0700123456  -> 93700123456@s.whatsapp.net
//   700123456   -> 93700123456@s.whatsapp.net
//   93700123456 -> 93700123456@s.whatsapp.net (already complete)
function normalizeJid(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2); // international prefix
  if (d.startsWith('0')) {
    d = `93${d.slice(1)}`; // local Afghan number -> add country code
  } else if (d.length >= 9 && d.length <= 10) {
    d = `93${d}`; // 9-10 digits without a country code -> Afghanistan
  }
  return d ? `${d}@s.whatsapp.net` : '';
}

function clearAuthDir() {
  try { fs.rmSync(AUTH_DIR, { recursive: true, force: true }); } catch (_) { /* ignore */ }
}

function scheduleReconnect() {
  if (manualClose || reconnectTimer) return;
  reconnectAttempts += 1;
  const delay = Math.min(30000, 1000 * (2 ** Math.min(reconnectAttempts, 5)));
  state = 'connecting';
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    // eslint-disable-next-line no-use-before-define
    startSocket().catch((e) => {
      console.log(`[whatsapp] reconnect failed: ${(e && e.message) || e}`);
      scheduleReconnect();
    });
  }, delay);
}

async function startSocket() {
  const lib = loadBaileys();
  if (!lib) { state = 'off'; return getStatus(); }
  manualClose = false;

  const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = lib;
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

  // The version handshake needs internet; when it fails (offline
  // school PC) fall back silently - Baileys uses its built-in one.
  let version;
  try {
    if (typeof lib.fetchLatestBaileysVersion === 'function') {
      const v = await lib.fetchLatestBaileysVersion();
      version = v && v.version;
    }
  } catch (_) { version = undefined; }

  state = 'connecting';
  // A new socket is a new connection: the self-heal counter and
  // its once-per-connection allowance start fresh.
  sessionErrorCount = 0;
  autoResetUsedThisConnection = false;
  const socket = makeWASocket({
    auth: authState,
    version,
    logger: baileysLogger,
    printQRInTerminal: false,
    browser: ['SMS Attendance', 'Chrome', '1.0'],
    syncFullHistory: false,
  });
  sock = socket;

  // saveCreds returns a promise; if the disk write ever failed
  // unhandled it would trip the rejection guard for no benefit -
  // log it here instead.
  socket.ev.on('creds.update', () => {
    try {
      const p = saveCreds();
      if (p && typeof p.catch === 'function') {
        p.catch((e) => console.log(`[whatsapp] could not save the WhatsApp login: ${(e && e.message) || e}`));
      }
    } catch (e) {
      console.log(`[whatsapp] could not save the WhatsApp login: ${(e && e.message) || e}`);
    }
  });
  socket.ev.on('connection.update', async (update) => {
    try {
      await handleConnectionUpdate(socket, DisconnectReason, update);
    } catch (e) {
      console.log(`[whatsapp] connection update error ignored: ${(e && e.message) || e}`);
    }
  });
  return getStatus();
}

// The body of the 'connection.update' handler, kept separate so
// startSocket can wrap every call in a try/catch: nothing in
// here may ever escape as an unhandled rejection.
async function handleConnectionUpdate(socket, DisconnectReason, update) {
    const { connection, lastDisconnect, qr } = update || {};
    if (qr) {
      try {
        // Render the pairing QR to a data URL for the Settings page.
        // eslint-disable-next-line global-require
        const QRCode = require('qrcode');
        qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 1 });
      } catch (_) { qrDataUrl = null; }
      if (state !== 'connected') state = 'qr';
    }
    if (connection === 'connecting') {
      if (state !== 'connected') state = 'connecting';
    }
    if (connection === 'open') {
      state = 'connected';
      connectedAt = Date.now();
      qrDataUrl = null;
      reconnectAttempts = 0;
      const rawId = (socket.user && socket.user.id) || '';
      // user.id looks like '93700123456:12@s.whatsapp.net' - drop
      // the ':device' part for display.
      meJid = rawId ? rawId.replace(/:\d+@/, '@') : null;
    }
    if (connection === 'close') {
      // A socket retired by a session reset was replaced on
      // purpose: its close is not a failure - no reconnect, no
      // auth clear, no state change.
      if (retiredSockets.has(socket)) {
        retiredSockets.delete(socket);
        if (sock === socket) sock = null;
        return;
      }
      connectedAt = 0;
      const statusCode = lastDisconnect && lastDisconnect.error
        ? (lastDisconnect.error.output && lastDisconnect.error.output.statusCode)
        : undefined;
      const loggedOut = DisconnectReason && statusCode === DisconnectReason.loggedOut;
      if (sock === socket) sock = null;
      if (manualClose) {
        state = 'off';
      } else if (loggedOut) {
        // The phone removed this linked device: the session is
        // dead, clear it so the next Connect shows a fresh QR.
        state = 'off';
        qrDataUrl = null;
        meJid = null;
        clearAuthDir();
      } else {
        scheduleReconnect();
      }
    }
}

// Start the connection (Settings "Connect" button). Safe to call
// when already connecting/connected - returns the live status.
async function connect() {
  if (!installed()) { state = 'off'; return getStatus(); }
  if (sock && (state === 'connected' || state === 'connecting' || state === 'qr')) {
    return getStatus();
  }
  try {
    await startSocket();
  } catch (e) {
    console.log(`[whatsapp] connect failed: ${(e && e.message) || e}`);
    scheduleReconnect();
  }
  return getStatus();
}

// Log out and forget the pairing (Settings "Disconnect").
async function disconnect() {
  manualClose = true;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  const socket = sock;
  sock = null;
  if (socket) {
    try { await socket.logout(); } catch (_) { /* already gone */ }
    try { socket.end(undefined); } catch (_) { /* ignore */ }
  }
  clearAuthDir();
  state = 'off';
  connectedAt = 0;
  qrDataUrl = null;
  meJid = null;
  reconnectAttempts = 0;
  return getStatus();
}

// ---------- Session reset (self-heal + manual repair) ----------
// Baileys' multi-file auth state stores every key as
// '<type>-<id>.json' in the auth dir. The SESSION files are
// exactly the 'session-*.json' ones - one Signal session record
// per contact. creds.json (the pairing itself - the link),
// pre-key-*.json, sender-key-*.json and app-state-sync-*.json
// are NOT session files and always survive a reset: the phone
// stays linked, only the damaged per-contact sessions are
// dropped, and WhatsApp builds fresh ones on the next send.
function listSessionFiles() {
  try {
    return fs.readdirSync(AUTH_DIR)
      .filter((f) => f.startsWith('session-') && f.endsWith('.json'));
  } catch (_) { return []; }
}

function deleteSessionFiles() {
  let removed = 0;
  for (const f of listSessionFiles()) {
    try { fs.unlinkSync(path.join(AUTH_DIR, f)); removed += 1; } catch (_) { /* ignore */ }
  }
  return removed;
}

// Delete ONLY the session files and restart the socket once, so
// the fresh socket re-reads the (now session-free) auth state.
// When nothing is connected there is nothing to restart - the
// next Connect picks up the clean state by itself. NEVER throws
// and NEVER logs out: the pairing survives.
async function performSessionReset(source) {
  if (sessionResetInProgress) {
    return { ok: false, removed: 0, restarted: false, busy: true };
  }
  sessionResetInProgress = true;
  try {
    const removed = deleteSessionFiles();
    console.log('[whatsapp] sessions were damaged and have been reset — fresh secure sessions will be created');
    let restarted = false;
    const socket = sock;
    if (socket || state === 'connecting' || state === 'qr' || state === 'connected') {
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (socket) {
        // Retire the old socket first: its 'close' event (fired
        // by end() below) must not reconnect or clear the auth.
        retiredSockets.add(socket);
        if (sock === socket) sock = null;
        try { socket.end(undefined); } catch (_) { /* ignore */ }
      }
      reconnectAttempts = 0;
      try {
        await startSocket();
        restarted = true;
      } catch (e) {
        console.log(`[whatsapp] session reset: reconnect failed: ${(e && e.message) || e}`);
        scheduleReconnect();
      }
    }
    return { ok: true, removed, restarted, source };
  } catch (e) {
    console.log(`[whatsapp] session reset failed: ${(e && e.message) || e}`);
    return { ok: false, removed: 0, restarted: false, source };
  } finally {
    sessionResetInProgress = false;
  }
}

// Manual repair (Settings "Reset WhatsApp sessions" button, via
// POST /api/whatsapp/reset-sessions). Same session-only reset as
// the automatic self-heal.
async function resetSessions() {
  return performSessionReset('manual');
}

// ---------- Send helpers ----------

// Baileys 6.7 onWhatsApp() answers { jid, exists, lid } per
// number (see lib/Socket/chats.js in the installed package): the
// `lid` is the account's anonymous "linked identity" value from
// the USync LID protocol - the raw `val` attribute of the <lid>
// node. It can arrive as '1234567890@lid', with a device suffix
// ('1234567890:7@lid'), or as bare digits. A sendable LID address
// is exactly '<user>@lid' (jidEncode(user, 'lid') - Baileys'
// isLidUser() simply checks the '@lid' suffix). Normalize every
// form to that; anything unusable becomes null.
function toLidJid(lid) {
  if (lid === undefined || lid === null) return null;
  const s = String(lid).trim();
  if (!s) return null;
  const user = s.split('@')[0].split(':')[0].split('_')[0].replace(/\D/g, '');
  return user ? `${user}@lid` : null;
}

// Ask WhatsApp itself whether this number has an account, BEFORE
// sending. Sending blindly to a raw number JID is the classic
// cause of the server refusing the message with 400
// "bad-request". Baileys 6.7: sock.onWhatsApp(jid) resolves to
// [{ jid, exists, lid }] and numbers that do NOT exist are left
// out of the list entirely, so an empty/no-match result means
// "not on WhatsApp". When the check itself cannot be performed
// (old Baileys without onWhatsApp, network hiccup) the status is
// 'unknown' and the caller falls back to the normalized JID.
// Every outcome is written to the server console so a refused
// send can be diagnosed from the log alone.
// Returns { status:'exists', jid, lid, lidJid } |
//         { status:'missing' } |
//         { status:'unknown', error }.
async function checkOnWhatsApp(jid) {
  const digits = jid.split('@')[0];
  if (!sock || typeof sock.onWhatsApp !== 'function') {
    console.log(`[whatsapp] onWhatsApp check unavailable for ${digits} (socket has no onWhatsApp) - falling back to blind send`);
    return { status: 'unknown', error: 'onWhatsApp is not available on this socket' };
  }
  let results;
  try {
    results = await sock.onWhatsApp(jid);
  } catch (e) {
    const errMsg = (e && e.message) || String(e);
    console.log(`[whatsapp] onWhatsApp check failed for ${digits}: ${errMsg} - falling back to blind send`);
    return { status: 'unknown', error: errMsg };
  }
  if (!Array.isArray(results)) {
    console.log(`[whatsapp] onWhatsApp check for ${digits} returned a non-list result - falling back to blind send`);
    return { status: 'unknown', error: 'onWhatsApp returned an unexpected result' };
  }
  const entry = results.find((r) => r && String(r.jid || '').split('@')[0] === digits) || results[0];
  if (!entry) {
    console.log(`[whatsapp] onWhatsApp raw for ${digits}: [] (number not in the result list)`);
    return { status: 'missing' };
  }
  const ex = entry.exists;
  const exists = ex === true || ex === 1 || ex === 'in'
    || (typeof ex === 'string' && ex !== 'out' && ex !== 'false')
    || (ex && typeof ex === 'object');
  const lidJid = toLidJid(entry.lid);
  console.log(`[whatsapp] onWhatsApp raw for ${digits}: jid=${entry.jid || '(none)'} exists=${JSON.stringify(ex)} lid=${entry.lid || '(none)'}${lidJid ? ` lidJid=${lidJid}` : ''} -> ${exists ? 'exists' : 'missing'}`);
  if (!exists) return { status: 'missing', lid: entry.lid || null, lidJid };
  return {
    status: 'exists',
    jid: typeof entry.jid === 'string' && entry.jid ? entry.jid : jid,
    lid: entry.lid || null,
    lidJid,
  };
}

// Turn a raw Baileys/Boom error into a plain, read-aloud reason
// for the parent-facing log, keeping the original error text in
// `details` for diagnosis. kind: 'bad-request' | 'session' |
// 'generic'.
function mapSendError(e) {
  const msg = (e && e.message) || String(e || 'unknown error');
  const statusCode = (e && e.output && e.output.statusCode)
    || (e && e.statusCode) || undefined;
  const details = statusCode ? `${msg} (HTTP ${statusCode})` : msg;
  if (statusCode === 400 || /bad[-_ ]?request/i.test(msg)) {
    return {
      kind: 'bad-request',
      reason: 'WhatsApp refused the message (bad-request) — usually the number is not on WhatsApp or the session needs re-linking',
      details,
    };
  }
  if (statusCode === 401 // Baileys DisconnectReason.loggedOut
    || /logged out/i.test(msg)
    || /connection closed/i.test(msg)
    || /connection terminated/i.test(msg)
    || /session (ended|closed|invalid)/i.test(msg)
    || (state !== 'connected' && /socket|stream/i.test(msg))) {
    return {
      kind: 'session',
      reason: 'WhatsApp session ended — open Settings → WhatsApp and Connect again',
      details,
    };
  }
  return { kind: 'generic', reason: `WhatsApp send failed (${msg})`, details };
}

// Send ONE WhatsApp message. Same contract as sms.js:
// { ok:true } or { ok:false, queued, reason, details? }.
// queued:false marks a failure that retrying can never fix
// (the number has no WhatsApp account) so the log row becomes
// 'failed' instead of waiting in the queue forever.
//
// Attempt order on a "bad-request" refusal (at most 3 sends,
// every attempt written to the server console):
//   1. the verified phone JID,
//   2. the account's LID address (<lid>@lid) when onWhatsApp
//      reported one - LID-privacy accounts can refuse the phone
//      JID while the LID address delivers fine,
//   3. the phone JID once more after re-verifying the number.
async function sendWhatsApp(phone, message) {
  if (!installed()) {
    return { ok: false, queued: true, reason: 'WhatsApp is not installed on this PC (optional package missing)' };
  }
  // Normalize FIRST (0700… -> 93700…@s.whatsapp.net), then verify.
  const jid = normalizeJid(phone);
  if (!jid) return { ok: false, reason: 'Parent phone number is empty' };
  if (!(await waitUntilReady())) {
    return { ok: false, queued: true, reason: 'WhatsApp not connected' };
  }
  const text = String(message || '').slice(0, 1000);
  const digits = jid.split('@')[0];
  console.log(`[whatsapp] send: number=${digits} normalizedJid=${jid}`);

  const check = await checkOnWhatsApp(jid);
  if (check.status === 'missing') {
    return {
      ok: false, queued: false,
      reason: 'This number is not on WhatsApp',
      details: `onWhatsApp check found no WhatsApp account for ${jid}`,
    };
  }
  const targetJid = check.status === 'exists' && check.jid ? check.jid : jid;
  const lidJid = check.status === 'exists' ? check.lidJid : null;

  // One logged send attempt: resolves { ok:true } or
  // { ok:false, mapped } - never throws.
  let sends = 0;
  const attempt = async (target, via) => {
    sends += 1;
    const n = sends;
    console.log(`[whatsapp] send attempt ${n} -> ${target} (via ${via})`);
    try {
      await sock.sendMessage(target, { text });
      console.log(`[whatsapp] send attempt ${n} -> ${target} succeeded`);
      return { ok: true };
    } catch (e) {
      const mapped = mapSendError(e);
      console.warn(`[whatsapp] send attempt ${n} -> ${target} failed: ${mapped.details} [${mapped.kind}]`);
      return { ok: false, mapped };
    }
  };

  // Attempt 1: the phone JID (verified, or blind when the
  // onWhatsApp check itself was unavailable).
  let r = await attempt(targetJid, check.status === 'exists' ? 'phone jid, verified' : 'phone jid, fallback (check unavailable)');
  if (r.ok) return { ok: true };
  if (r.mapped.kind !== 'bad-request') {
    return { ok: false, queued: true, reason: r.mapped.reason, details: r.mapped.details };
  }

  // Attempt 2: the LID address, when the account has one. Some
  // privacy accounts refuse messages addressed to their phone
  // number with bad-request but accept the @lid address.
  if (lidJid && lidJid !== targetJid) {
    r = await attempt(lidJid, 'lid');
    if (r.ok) {
      console.log(`[whatsapp] send to ${digits} delivered via the LID address ${lidJid}`);
      return { ok: true };
    }
    if (r.mapped.kind !== 'bad-request') {
      return { ok: false, queued: true, reason: r.mapped.reason, details: r.mapped.details };
    }
  }

  // Final attempt: a bad-request can also mean the session was
  // not fully settled or the JID needs re-verifying - check the
  // number once more and retry the phone JID exactly ONCE.
  const recheck = await checkOnWhatsApp(jid);
  if (recheck.status === 'missing') {
    return {
      ok: false, queued: false,
      reason: 'This number is not on WhatsApp',
      details: r.mapped.details,
    };
  }
  const retryJid = recheck.status === 'exists' && recheck.jid ? recheck.jid : targetJid;
  r = await attempt(retryJid, 'phone jid, re-verified');
  if (r.ok) return { ok: true };
  console.warn(`[whatsapp] send to ${jid} failed after ${sends} attempt(s): ${r.mapped.details}`);
  return { ok: false, queued: true, reason: r.mapped.reason, details: r.mapped.details };
}

// ---------- Test hooks (used by the automated test suite) ----------
// Lets tests plug in a fake Baileys socket without a real phone.
// connectedAt defaults to "long settled" so sends do not wait;
// pass { fresh:true } to simulate a just-paired session.
function _setSocketForTests(fakeSock, fakeState = 'connected', opts = {}) {
  sock = fakeSock;
  state = fakeState;
  connectedAt = opts.fresh ? Date.now() : Date.now() - SETTLE_MS - 1000;
  manualClose = false;
}
function _resetForTests() {
  sock = null;
  state = 'off';
  connectedAt = 0;
  meJid = null;
  qrDataUrl = null;
  sessionErrorCount = 0;
  autoResetUsedThisConnection = false;
  lastAutoResetAt = 0;
  sessionResetInProgress = false;
  retiredSockets.clear();
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
}
// Feed one session/decrypt error into the self-heal counter,
// exactly as the wrapped logger / console tap do at runtime.
function _noteSessionErrorForTests() { noteSessionError(); }
function _getHealStateForTests() {
  return {
    sessionErrorCount, autoResetUsedThisConnection, lastAutoResetAt, sessionResetInProgress,
  };
}

module.exports = {
  installed, getStatus, connect, disconnect, sendWhatsApp, normalizeJid, AUTH_DIR,
  checkOnWhatsApp, mapSendError, toLidJid, resetSessions, listSessionFiles,
  _setSocketForTests, _resetForTests, _noteSessionErrorForTests, _getHealStateForTests,
};
