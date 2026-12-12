// ============================================================
//  SMS Attendance Management System - backend API
//  Node.js + Express + SQLite (built-in node:sqlite).
//  Runs on the school PC, port 5050, no internet needed.
//  Attendance SMS go out through a USB GSM modem with the
//  school's own SIM card (see sms.js). With no modem, the
//  messages wait safely in the SMS Log as "queued".
// ============================================================
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('./db');
const { verifyPassword, newToken } = require('./auth');
const license = require('./license');
const sms = require('./sms');
const whatsapp = require('./whatsapp');

const app = express();
const PORT = process.env.PORT || 5050;
app.use(cors());
// 12mb so a student photo can travel as base64 in the JSON body.
app.use(express.json({ limit: '12mb' }));

// Student photos live in data/uploads/ and are served read-only.
app.use('/uploads', express.static(path.join(db.DATA_DIR, 'uploads')));

const todayStr = () => new Date().toISOString().slice(0, 10);

// Local date/time (the school PC's own clock) for gate scans.
function localNow() {
  const d = new Date();
  const pad = (x) => String(x).padStart(2, '0');
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
    timeFull: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
  };
}

// ---------- Student photos ----------
// The frontend sends a photo as a base64 data URL. It is saved as
// a file under data/uploads/students/ and only the relative path
// ('students/xxxx.jpg') is stored in the database.
const PHOTO_EXTS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
function savePhoto(dataUrl, subdir) {
  const m = /^data:(image\/[a-z]+);base64,(.+)$/.exec(String(dataUrl || ''));
  if (!m || !PHOTO_EXTS[m[1]]) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > 8 * 1024 * 1024) return null;
  const dir = path.join(db.UPLOADS_DIR, subdir);
  fs.mkdirSync(dir, { recursive: true });
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${PHOTO_EXTS[m[1]]}`;
  fs.writeFileSync(path.join(dir, name), buf);
  return `${subdir}/${name}`;
}
function saveStudentPhoto(dataUrl) {
  return savePhoto(dataUrl, 'students');
}
function saveTeacherPhoto(dataUrl) {
  return savePhoto(dataUrl, 'teachers');
}
function deleteStudentPhoto(relPath) {
  if (!relPath) return;
  try { fs.unlinkSync(path.join(db.UPLOADS_DIR, relPath)); } catch (_) { /* already gone */ }
}
const deleteTeacherPhoto = deleteStudentPhoto;

// A phone number the phone's SmsManager will accept: digits and
// one leading '+' only - spaces/dashes (as schools type them,
// e.g. "0700 123 456") make Android refuse the send.
function sanitizePhone(p) {
  const s = String(p || '').trim();
  const plus = s.startsWith('+') ? '+' : '';
  return plus + s.replace(/\D/g, '');
}

// ---------- Auth ----------
function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Not logged in' });
  const session = db.prepare('SELECT s.*, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?').get(token);
  if (!session) return res.status(401).json({ error: 'Session expired, please log in again' });
  req.user = { id: session.user_id, username: session.username, role: session.role };
  next();
}

app.get('/api/health', (req, res) => res.json({ ok: true }));

// ---------- License (activation) ----------
// These endpoints work WITHOUT a license and without login -
// they are how a fresh copy of the app gets activated.
app.get('/api/license/status', (req, res) => res.json(license.licenseStatus()));

app.post('/api/license/activate', (req, res) => {
  const { code } = req.body || {};
  const result = license.verifyLicenseCode(code || '');
  if (!result.ok) return res.status(400).json({ error: result.error });
  license.storeLicense(String(code).trim());
  res.json({ ok: true, license: result.license });
});

// Everything else under /api needs an active license first.
app.use('/api', (req, res, next) => {
  if (req.path === '/health' || req.path.startsWith('/license/')) return next();
  const st = license.licenseStatus();
  if (!st.licensed) {
    return res.status(403).json({ error: 'This copy is not activated. Please enter a license code.', licenseRequired: true });
  }
  req.license = st.license;
  next();
});

app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || ''));
  if (!user || !verifyPassword(password || '', user.password_hash)) {
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  const token = newToken();
  db.prepare('INSERT INTO sessions (token, user_id) VALUES (?, ?)').run(token, user.id);
  res.json({ token, user: { id: user.id, username: user.username, role: user.role } });
});

app.post('/api/logout', requireAuth, (req, res) => {
  const token = (req.headers.authorization || '').slice(7);
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res) => res.json({ user: req.user }));

// Remove the license from this PC (Settings page). The app locks
// again until a license is activated.
app.post('/api/license/remove', requireAuth, (req, res) => {
  license.removeLicense();
  res.json({ ok: true });
});

// ---------- System ----------
// The addresses where THIS app answers on the school network.
// The Settings page shows them (plus a QR code) so a phone on
// the same Wi-Fi can open the system - e.g. as the gate scanner.
app.get('/api/system/lan-urls', requireAuth, (req, res) => {
  const urls = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const n of list || []) {
      if (n.family === 'IPv4' && !n.internal && n.address) {
        urls.push(`http://${n.address}:${PORT}`);
      }
    }
  }
  res.json({ urls });
});

// ---------- SMS helpers ----------
function fillTemplate(tpl, student, className, date, schoolName, time) {
  return String(tpl || '')
    .replaceAll('{name}', student.name)
    .replaceAll('{class}', className || '')
    .replaceAll('{date}', date)
    .replaceAll('{time}', time || '')
    .replaceAll('{school}', schoolName || '');
}

// Try to send one sms_log row right now and record the outcome.
// Never throws: a modem problem only changes the row's status.
// Every reason written here is stamped reason_origin='backend':
// it was THIS PC that produced it, and the phone app must never
// be shown it as if it were the phone's own result. A successful
// send clears the reason AND its origin (NULL).
async function attemptSend(rowId) {
  const row = db.prepare('SELECT * FROM sms_log WHERE id = ?').get(rowId);
  if (!row) return null;
  const settings = db.getSettings();
  // DEVICE mode ("Phone App"): this PC never sends SMS itself -
  // not through a modem, not through a gateway app. The row just
  // waits in the queue for the school phone's companion app to
  // claim it via /api/device/pending-messages and send it from
  // its own SIM. Retries and manual sends land here too and get
  // exactly the same treatment: re-queue with the waiting reason.
  if (settings.smsMode === 'device') {
    db.prepare('UPDATE sms_log SET status = ?, reason = ?, reason_origin = ? WHERE id = ?')
      .run('queued', sms.DEVICE_WAIT_REASON, 'backend', rowId);
    return db.prepare('SELECT * FROM sms_log WHERE id = ?').get(rowId);
  }
  if (settings.modemEnabled !== '1') {
    const offReason = settings.smsMode === 'gateway'
      ? 'SMS gateway is turned off in Settings'
      : 'SMS modem is turned off in Settings';
    db.prepare('UPDATE sms_log SET status = ?, reason = ?, reason_origin = ? WHERE id = ?')
      .run('queued', offReason, 'backend', rowId);
    return db.prepare('SELECT * FROM sms_log WHERE id = ?').get(rowId);
  }
  const result = await sms.sendSms(settings, row.phone, row.message);
  if (result.ok) {
    db.prepare('UPDATE sms_log SET status = ?, reason = ?, reason_origin = NULL WHERE id = ?').run('sent', '', rowId);
  } else if (result.queued) {
    db.prepare('UPDATE sms_log SET status = ?, reason = ?, reason_origin = ? WHERE id = ?').run('queued', result.reason || 'Modem not available', 'backend', rowId);
  } else {
    db.prepare('UPDATE sms_log SET status = ?, reason = ?, reason_origin = ? WHERE id = ?').run('failed', result.reason || 'Send failed', 'backend', rowId);
  }
  return db.prepare('SELECT * FROM sms_log WHERE id = ?').get(rowId);
}

// Queue (and try to send) the parent messages for one absent/late
// student. Templates are split by channel: the SMS row is filled
// from the single-line tpl*Sms wording, the WhatsApp mirror from
// the two-line tpl* wording - an SMS row never gets the two-line
// text (line breaks made some phones refuse the SMS).
async function queueAttendanceSms(student, className, date, kind) {
  const settings = db.getSettings();
  const smsTpl = kind === 'absent' ? settings.tplAbsentSms : settings.tplLateSms;
  const waTpl = kind === 'absent' ? settings.tplAbsent : settings.tplLate;
  const message = fillTemplate(smsTpl, student, className, date, settings.schoolName);
  const waMessage = fillTemplate(waTpl, student, className, date, settings.schoolName);
  const phone = student.parent_phone || student.parent_phone2 || '';
  const r = db.prepare('INSERT INTO sms_log (student_id, phone, message, kind, status, reason) VALUES (?, ?, ?, ?, ?, ?)')
    .run(student.id, phone, message, kind, 'queued', '');
  const id = Number(r.lastInsertRowid);
  const sent = await attemptSend(id);
  await maybeQueueWhatsApp(student, waMessage, kind);
  return sent;
}

// Queue (and try to send) the "your child entered school" SMS
// after a barcode scan at the gate.
async function queueEntrySms(student, className, date, time) {
  const settings = db.getSettings();
  const message = fillTemplate(settings.tplEntrySms, student, className, date, settings.schoolName, time);
  const waMessage = fillTemplate(settings.tplEntry, student, className, date, settings.schoolName, time);
  const phone = student.parent_phone || student.parent_phone2 || '';
  const r = db.prepare('INSERT INTO sms_log (student_id, phone, message, kind, status, reason) VALUES (?, ?, ?, ?, ?, ?)')
    .run(student.id, phone, message, 'entry', 'queued', '');
  const id = Number(r.lastInsertRowid);
  const sent = await attemptSend(id);
  await maybeQueueWhatsApp(student, waMessage, 'entry');
  return sent;
}

// Queue (and try to send) the "your child left school" SMS after
// an "out" scan at the gate. Mirrors the entry message exactly,
// including the WhatsApp mirror.
async function queueExitSms(student, className, date, time) {
  const settings = db.getSettings();
  const message = fillTemplate(settings.tplExitSms, student, className, date, settings.schoolName, time);
  const waMessage = fillTemplate(settings.tplExit, student, className, date, settings.schoolName, time);
  const phone = student.parent_phone || student.parent_phone2 || '';
  const r = db.prepare('INSERT INTO sms_log (student_id, phone, message, kind, status, reason) VALUES (?, ?, ?, ?, ?, ?)')
    .run(student.id, phone, message, 'exit', 'queued', '');
  const id = Number(r.lastInsertRowid);
  const sent = await attemptSend(id);
  await maybeQueueWhatsApp(student, waMessage, 'exit');
  return sent;
}

// ---------- WhatsApp mirror (license add-on) ----------
// Try to send one whatsapp-channel row right now. A WhatsApp
// problem only changes the row's status - never the SMS flow.
async function attemptWhatsAppSend(rowId) {
  const row = db.prepare('SELECT * FROM sms_log WHERE id = ?').get(rowId);
  if (!row) return null;
  const result = await whatsapp.sendWhatsApp(row.phone, row.message);
  if (result.ok) {
    db.prepare('UPDATE sms_log SET status = ?, reason = ?, reason_origin = NULL WHERE id = ?').run('sent', '', rowId);
  } else if (result.queued) {
    db.prepare('UPDATE sms_log SET status = ?, reason = ?, reason_origin = ? WHERE id = ?').run('queued', result.reason || 'WhatsApp not connected', 'backend', rowId);
  } else {
    db.prepare('UPDATE sms_log SET status = ?, reason = ?, reason_origin = ? WHERE id = ?').run('failed', result.reason || 'WhatsApp send failed', 'backend', rowId);
  }
  return db.prepare('SELECT * FROM sms_log WHERE id = ?').get(rowId);
}

// When a parent SMS is created, ALSO create the WhatsApp-channel
// version of the same event (callers pass the WhatsApp wording -
// the two-line tpl* template; the SMS row got the single-line
// tpl*Sms wording) - but only when ALL of these are true:
// the school turned WhatsApp on in Settings AND the license
// carries the 'whatsapp' feature. Not licensed = no row at all.
// Licensed but not connected = the row waits as "queued".
async function maybeQueueWhatsApp(student, message, kind) {
  try {
    const settings = db.getSettings();
    if (settings.whatsappEnabled !== '1') return null;
    if (!license.licenseHas('whatsapp')) return null;
    const phone = student.parent_phone || student.parent_phone2 || '';
    const r = db.prepare("INSERT INTO sms_log (student_id, phone, message, kind, status, reason, channel) VALUES (?, ?, ?, ?, 'queued', '', 'whatsapp')")
      .run(student.id, phone, message, kind);
    return attemptWhatsAppSend(Number(r.lastInsertRowid));
  } catch (_) {
    return null; // WhatsApp must never break the SMS flow
  }
}

// ---------- Dashboard ----------
app.get('/api/dashboard', requireAuth, (req, res) => {
  const today = todayStr();
  const month = today.slice(0, 7);
  const counts = { present: 0, absent: 0, late: 0 };
  for (const row of db.prepare('SELECT status, COUNT(*) AS n FROM attendance WHERE att_date = ? GROUP BY status').all(today)) {
    counts[row.status] = row.n;
  }
  const marked = counts.present + counts.absent + counts.late;
  const totalStudents = db.prepare('SELECT COUNT(*) AS n FROM students').get().n;
  const totalClasses = db.prepare('SELECT COUNT(*) AS n FROM classes').get().n;
  const teacherCounts = { present: 0, absent: 0, late: 0 };
  for (const row of db.prepare('SELECT status, COUNT(*) AS n FROM teacher_attendance WHERE att_date = ? GROUP BY status').all(today)) {
    teacherCounts[row.status] = row.n;
  }
  const totalTeachers = db.prepare('SELECT COUNT(*) AS n FROM teachers').get().n;
  const smsToday = db.prepare("SELECT COUNT(*) AS n FROM sms_log WHERE date(created_at) = date('now')").get().n;
  const smsSentToday = db.prepare("SELECT COUNT(*) AS n FROM sms_log WHERE date(created_at) = date('now') AND status = 'sent'").get().n;
  const smsMonth = db.prepare('SELECT COUNT(*) AS n FROM sms_log WHERE substr(created_at, 1, 7) = ?').get(month).n;
  const smsQueued = db.prepare("SELECT COUNT(*) AS n FROM sms_log WHERE status = 'queued'").get().n;

  // Students below 75% attendance this month (only students with
  // at least one marked day are listed). Fridays are holidays, so
  // they never count in the denominator.
  const lowAttendance = db.prepare(`
    SELECT s.id, s.name, c.name AS class_name,
           COUNT(a.id) AS days,
           SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
           SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent,
           SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late
    FROM students s JOIN classes c ON c.id = s.class_id
    JOIN attendance a ON a.student_id = s.id AND substr(a.att_date, 1, 7) = ?
      AND CAST(strftime('%w', a.att_date) AS INTEGER) != 5
    GROUP BY s.id
    HAVING days > 0 AND (present * 100.0 / days) < 75
    ORDER BY (present * 1.0 / days) ASC LIMIT 10`).all(month)
    .map((r) => ({ ...r, percent: Math.round((r.present * 100) / r.days) }));

  const recentSms = db.prepare(`
    SELECT l.*, s.name AS student_name, c.name AS class_name
    FROM sms_log l LEFT JOIN students s ON s.id = l.student_id
    LEFT JOIN classes c ON c.id = s.class_id
    ORDER BY l.id DESC LIMIT 6`).all();

  res.json({
    today,
    stats: {
      present: counts.present,
      absent: counts.absent,
      late: counts.late,
      marked,
      unmarked: Math.max(0, totalStudents - marked),
      percentPresent: marked ? Math.round((counts.present * 100) / marked) : 0,
      totalStudents,
      totalClasses,
      teachersPresent: teacherCounts.present + teacherCounts.late,
      teachersMarked: teacherCounts.present + teacherCounts.absent + teacherCounts.late,
      totalTeachers,
      smsToday,
      smsSentToday,
      smsMonth,
      smsQueued,
    },
    lowAttendance,
    recentSms,
  });
});

// ---------- Classes ----------
app.get('/api/classes', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT c.*, (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id) AS student_count
    FROM classes c ORDER BY c.name`).all();
  res.json(rows);
});

app.post('/api/classes', requireAuth, (req, res) => {
  const { name, teacher = '', monthly_fee = 0 } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Class name is required' });
  const fee = Number(monthly_fee);
  const r = db.prepare('INSERT INTO classes (name, teacher, monthly_fee) VALUES (?, ?, ?)')
    .run(String(name).trim(), String(teacher), Number.isFinite(fee) && fee > 0 ? fee : 0);
  res.status(201).json(db.prepare('SELECT * FROM classes WHERE id = ?').get(Number(r.lastInsertRowid)));
});

app.put('/api/classes/:id', requireAuth, (req, res) => {
  const c = db.prepare('SELECT * FROM classes WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Class not found' });
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim() : c.name;
  if (!name) return res.status(400).json({ error: 'Class name is required' });
  let fee = c.monthly_fee;
  if (b.monthly_fee !== undefined) {
    const f = Number(b.monthly_fee);
    fee = Number.isFinite(f) && f > 0 ? f : 0;
  }
  db.prepare('UPDATE classes SET name = ?, teacher = ?, monthly_fee = ? WHERE id = ?')
    .run(name, b.teacher !== undefined ? String(b.teacher) : c.teacher, fee, c.id);
  res.json(db.prepare('SELECT * FROM classes WHERE id = ?').get(c.id));
});

app.delete('/api/classes/:id', requireAuth, (req, res) => {
  const c = db.prepare('SELECT * FROM classes WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Class not found' });
  const n = db.prepare('SELECT COUNT(*) AS n FROM students WHERE class_id = ?').get(c.id).n;
  if (n > 0) return res.status(400).json({ error: `This class still has ${n} student(s). Move or delete them first.` });
  db.prepare('DELETE FROM classes WHERE id = ?').run(c.id);
  res.json({ ok: true });
});

// ---------- Students ----------
const STUDENT_SELECT = `
  SELECT s.*, c.name AS class_name
  FROM students s JOIN classes c ON c.id = s.class_id`;

app.get('/api/students', requireAuth, (req, res) => {
  const q = String(req.query.q || '').trim();
  const classId = req.query.class_id;
  let sql = STUDENT_SELECT;
  const where = [];
  const args = [];
  if (classId) { where.push('s.class_id = ?'); args.push(classId); }
  if (q) { where.push('(s.name LIKE ? OR s.parent_name LIKE ? OR s.parent_phone LIKE ? OR s.card_code LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
  if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
  sql += ' ORDER BY c.name, s.name';
  res.json(db.prepare(sql).all(...args));
});

// Read the extended student fields out of a request body, falling
// back to the existing row on update. Returns { fields } or { error }.
function studentFields(b, existing) {
  const pick = (key, cur) => (b[key] !== undefined ? b[key] : cur);
  const out = {
    father_name: String(pick('father_name', existing ? existing.father_name : '') || ''),
    dob: String(pick('dob', existing ? existing.dob : '') || ''),
    gender: String(pick('gender', existing ? existing.gender : '') || ''),
    address: String(pick('address', existing ? existing.address : '') || ''),
    admission_date: String(pick('admission_date', existing ? existing.admission_date : '') || ''),
  };
  if (out.dob && !/^\d{4}-\d{2}-\d{2}$/.test(out.dob)) return { error: 'Date of birth must be YYYY-MM-DD' };
  if (out.admission_date && !/^\d{4}-\d{2}-\d{2}$/.test(out.admission_date)) return { error: 'Admission date must be YYYY-MM-DD' };
  if (out.gender && !['male', 'female'].includes(out.gender)) return { error: 'Gender must be male or female' };
  // monthly_fee: null/'' means "use the class fee"; a number overrides.
  if (b.monthly_fee !== undefined) {
    if (b.monthly_fee === null || b.monthly_fee === '') out.monthly_fee = null;
    else {
      const f = Number(b.monthly_fee);
      if (!Number.isFinite(f) || f < 0) return { error: 'Monthly fee must be a number' };
      out.monthly_fee = f;
    }
  } else {
    out.monthly_fee = existing ? existing.monthly_fee : null;
  }
  return { fields: out };
}

app.post('/api/students', requireAuth, (req, res) => {
  const b = req.body || {};
  const { name, class_id, roll_no = '', parent_name = '', parent_phone = '', parent_phone2 = '' } = b;
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Student name is required' });
  if (!class_id) return res.status(400).json({ error: 'Class is required' });
  if (!String(parent_phone || '').trim()) return res.status(400).json({ error: 'Parent phone is required - the SMS goes to this number' });
  const cls = db.prepare('SELECT id FROM classes WHERE id = ?').get(class_id);
  if (!cls) return res.status(400).json({ error: 'Class not found' });
  const parsed = studentFields(b, null);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const f = parsed.fields;
  let photoPath = '';
  if (b.photo) {
    photoPath = saveStudentPhoto(b.photo);
    if (!photoPath) return res.status(400).json({ error: 'That photo could not be read. Use a JPG or PNG image.' });
  }
  const r = db.prepare(`INSERT INTO students
    (name, class_id, roll_no, parent_name, parent_phone, parent_phone2,
     father_name, dob, gender, address, admission_date, photo, monthly_fee)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(String(name).trim(), class_id, String(roll_no), String(parent_name), String(parent_phone).trim(), String(parent_phone2),
      f.father_name, f.dob, f.gender, f.address, f.admission_date, photoPath, f.monthly_fee);
  const id = Number(r.lastInsertRowid);
  db.prepare('UPDATE students SET card_code = ? WHERE id = ?').run(db.cardCodeFor(id), id);
  res.status(201).json(db.prepare(`${STUDENT_SELECT} WHERE s.id = ?`).get(id));
});

app.get('/api/students/:id', requireAuth, (req, res) => {
  const s = db.prepare(`${STUDENT_SELECT} WHERE s.id = ?`).get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Student not found' });
  // Attendance history for one month (default: current month).
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : todayStr().slice(0, 7);
  const history = db.prepare('SELECT * FROM attendance WHERE student_id = ? AND substr(att_date, 1, 7) = ? ORDER BY att_date DESC')
    .all(s.id, month);
  // Overall stats - Fridays (holidays) never count.
  const allRows = db.prepare('SELECT status, att_date FROM attendance WHERE student_id = ?').all(s.id)
    .filter((h) => db.isSchoolDay(h.att_date));
  const totals = { present: 0, absent: 0, late: 0 };
  for (const h of allRows) if (h.status in totals) totals[h.status] += 1;
  const days = totals.present + totals.absent + totals.late;
  const fees = db.getFeeSummary(db.prepare('SELECT * FROM students WHERE id = ?').get(s.id));
  const smsHistory = db.prepare(`
    SELECT * FROM sms_log WHERE student_id = ? ORDER BY id DESC LIMIT 50`).all(s.id);
  res.json({
    student: s,
    history,
    month,
    stats: { ...totals, days, percent: days ? Math.round((totals.present * 100) / days) : 0 },
    fees,
    smsHistory,
  });
});

app.put('/api/students/:id', requireAuth, (req, res) => {
  const s = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Student not found' });
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim() : s.name;
  if (!name) return res.status(400).json({ error: 'Student name is required' });
  const classId = b.class_id !== undefined ? b.class_id : s.class_id;
  const cls = db.prepare('SELECT id FROM classes WHERE id = ?').get(classId);
  if (!cls) return res.status(400).json({ error: 'Class not found' });
  const phone = b.parent_phone !== undefined ? String(b.parent_phone).trim() : s.parent_phone;
  if (!phone) return res.status(400).json({ error: 'Parent phone is required - the SMS goes to this number' });
  const parsed = studentFields(b, s);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const f = parsed.fields;
  // Photo: a data URL replaces it, '' removes it, absent = keep.
  let photoPath = s.photo;
  if (b.photo !== undefined) {
    if (b.photo === '') {
      deleteStudentPhoto(s.photo);
      photoPath = '';
    } else if (typeof b.photo === 'string' && b.photo.startsWith('data:')) {
      const saved = saveStudentPhoto(b.photo);
      if (!saved) return res.status(400).json({ error: 'That photo could not be read. Use a JPG or PNG image.' });
      deleteStudentPhoto(s.photo);
      photoPath = saved;
    }
  }
  db.prepare(`UPDATE students SET name = ?, class_id = ?, roll_no = ?, parent_name = ?, parent_phone = ?, parent_phone2 = ?,
    father_name = ?, dob = ?, gender = ?, address = ?, admission_date = ?, photo = ?, monthly_fee = ? WHERE id = ?`)
    .run(name, classId,
      b.roll_no !== undefined ? String(b.roll_no) : s.roll_no,
      b.parent_name !== undefined ? String(b.parent_name) : s.parent_name,
      phone,
      b.parent_phone2 !== undefined ? String(b.parent_phone2) : s.parent_phone2,
      f.father_name, f.dob, f.gender, f.address, f.admission_date, photoPath, f.monthly_fee,
      s.id);
  res.json(db.prepare(`${STUDENT_SELECT} WHERE s.id = ?`).get(s.id));
});

app.delete('/api/students/:id', requireAuth, (req, res) => {
  const s = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Student not found' });
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM attendance WHERE student_id = ?').run(s.id);
    db.prepare('DELETE FROM fee_payments WHERE student_id = ?').run(s.id);
    db.prepare('UPDATE sms_log SET student_id = NULL WHERE student_id = ?').run(s.id);
    db.prepare('DELETE FROM students WHERE id = ?').run(s.id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  deleteStudentPhoto(s.photo);
  res.json({ ok: true });
});

// ---------- Fees ----------
// Add a fee payment for a student; returns the fresh fee summary
// (same shape as the student detail page uses).
app.post('/api/students/:id/fees', requireAuth, (req, res) => {
  const s = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Student not found' });
  const { amount, date, note = '' } = req.body || {};
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return res.status(400).json({ error: 'Payment amount must be a positive number' });
  const payDate = date && /^\d{4}-\d{2}-\d{2}$/.test(String(date)) ? String(date) : todayStr();
  db.prepare('INSERT INTO fee_payments (student_id, amount, pay_date, note) VALUES (?, ?, ?, ?)')
    .run(s.id, amt, payDate, String(note || ''));
  res.status(201).json(db.getFeeSummary(s));
});

app.delete('/api/fee-payments/:id', requireAuth, (req, res) => {
  const p = db.prepare('SELECT * FROM fee_payments WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Payment not found' });
  db.prepare('DELETE FROM fee_payments WHERE id = ?').run(p.id);
  const s = db.prepare('SELECT * FROM students WHERE id = ?').get(p.student_id);
  res.json({ ok: true, fees: s ? db.getFeeSummary(s) : null });
});

// ---------- Teachers ----------
// Staff mirror the student system: full details, a photo, an ID
// card (TCH-…), gate-scan attendance, and a monthly salary with
// payments - the salary twin of student fees.
function teacherFields(b, existing) {
  const pick = (key, cur) => (b[key] !== undefined ? b[key] : cur);
  const out = {
    phone: String(pick('phone', existing ? existing.phone : '') || ''),
    subject: String(pick('subject', existing ? existing.subject : '') || ''),
    address: String(pick('address', existing ? existing.address : '') || ''),
    gender: String(pick('gender', existing ? existing.gender : '') || ''),
    dob: String(pick('dob', existing ? existing.dob : '') || ''),
    join_date: String(pick('join_date', existing ? existing.join_date : '') || ''),
  };
  if (out.dob && !/^\d{4}-\d{2}-\d{2}$/.test(out.dob)) return { error: 'Date of birth must be YYYY-MM-DD' };
  if (out.join_date && !/^\d{4}-\d{2}-\d{2}$/.test(out.join_date)) return { error: 'Join date must be YYYY-MM-DD' };
  if (out.gender && !['male', 'female'].includes(out.gender)) return { error: 'Gender must be male or female' };
  if (b.monthly_salary !== undefined) {
    const sal = Number(b.monthly_salary);
    if (!Number.isFinite(sal) || sal < 0) return { error: 'Monthly salary must be a number' };
    out.monthly_salary = sal;
  } else {
    out.monthly_salary = existing ? Number(existing.monthly_salary || 0) : 0;
  }
  return { fields: out };
}

app.get('/api/teachers', requireAuth, (req, res) => {
  const q = String(req.query.q || '').trim();
  let sql = 'SELECT * FROM teachers';
  const args = [];
  if (q) { sql += ' WHERE (name LIKE ? OR subject LIKE ? OR phone LIKE ? OR card_code LIKE ?)'; args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
  sql += ' ORDER BY name';
  res.json(db.prepare(sql).all(...args));
});

app.post('/api/teachers', requireAuth, (req, res) => {
  const b = req.body || {};
  if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: 'Teacher name is required' });
  const parsed = teacherFields(b, null);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const f = parsed.fields;
  let photoPath = '';
  if (b.photo) {
    photoPath = saveTeacherPhoto(b.photo);
    if (!photoPath) return res.status(400).json({ error: 'That photo could not be read. Use a JPG or PNG image.' });
  }
  const r = db.prepare(`INSERT INTO teachers
    (name, phone, subject, address, gender, dob, join_date, monthly_salary, photo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(String(b.name).trim(), f.phone, f.subject, f.address, f.gender, f.dob, f.join_date, f.monthly_salary, photoPath);
  const id = Number(r.lastInsertRowid);
  db.prepare('UPDATE teachers SET card_code = ? WHERE id = ?').run(db.teacherCardCodeFor(id), id);
  res.status(201).json(db.prepare('SELECT * FROM teachers WHERE id = ?').get(id));
});

app.get('/api/teachers/:id', requireAuth, (req, res) => {
  const t = db.prepare('SELECT * FROM teachers WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Teacher not found' });
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : todayStr().slice(0, 7);
  const history = db.prepare('SELECT * FROM teacher_attendance WHERE teacher_id = ? AND substr(att_date, 1, 7) = ? ORDER BY att_date DESC')
    .all(t.id, month);
  const allRows = db.prepare('SELECT status, att_date FROM teacher_attendance WHERE teacher_id = ?').all(t.id)
    .filter((h) => db.isSchoolDay(h.att_date));
  const totals = { present: 0, absent: 0, late: 0 };
  for (const h of allRows) if (h.status in totals) totals[h.status] += 1;
  const days = totals.present + totals.absent + totals.late;
  res.json({
    teacher: t,
    history,
    month,
    stats: { ...totals, days, percent: days ? Math.round((totals.present * 100) / days) : 0 },
    salary: db.getSalarySummary(t),
  });
});

app.put('/api/teachers/:id', requireAuth, (req, res) => {
  const t = db.prepare('SELECT * FROM teachers WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Teacher not found' });
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim() : t.name;
  if (!name) return res.status(400).json({ error: 'Teacher name is required' });
  const parsed = teacherFields(b, t);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const f = parsed.fields;
  let photoPath = t.photo;
  if (b.photo !== undefined) {
    if (b.photo === '') {
      deleteTeacherPhoto(t.photo);
      photoPath = '';
    } else if (typeof b.photo === 'string' && b.photo.startsWith('data:')) {
      const saved = saveTeacherPhoto(b.photo);
      if (!saved) return res.status(400).json({ error: 'That photo could not be read. Use a JPG or PNG image.' });
      deleteTeacherPhoto(t.photo);
      photoPath = saved;
    }
  }
  db.prepare(`UPDATE teachers SET name = ?, phone = ?, subject = ?, address = ?, gender = ?, dob = ?,
    join_date = ?, monthly_salary = ?, photo = ? WHERE id = ?`)
    .run(name, f.phone, f.subject, f.address, f.gender, f.dob, f.join_date, f.monthly_salary, photoPath, t.id);
  res.json(db.prepare('SELECT * FROM teachers WHERE id = ?').get(t.id));
});

app.delete('/api/teachers/:id', requireAuth, (req, res) => {
  const t = db.prepare('SELECT * FROM teachers WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Teacher not found' });
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM teacher_attendance WHERE teacher_id = ?').run(t.id);
    db.prepare('DELETE FROM salary_payments WHERE teacher_id = ?').run(t.id);
    db.prepare('DELETE FROM teachers WHERE id = ?').run(t.id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  deleteTeacherPhoto(t.photo);
  res.json({ ok: true });
});

// ---------- Salaries ----------
// Add a salary payment for a teacher; returns the fresh salary
// summary (same shape as the teacher detail page uses).
app.post('/api/teachers/:id/salary', requireAuth, (req, res) => {
  const t = db.prepare('SELECT * FROM teachers WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Teacher not found' });
  const { amount, date, note = '' } = req.body || {};
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return res.status(400).json({ error: 'Payment amount must be a positive number' });
  const payDate = date && /^\d{4}-\d{2}-\d{2}$/.test(String(date)) ? String(date) : todayStr();
  db.prepare('INSERT INTO salary_payments (teacher_id, amount, pay_date, note) VALUES (?, ?, ?, ?)')
    .run(t.id, amt, payDate, String(note || ''));
  res.status(201).json(db.getSalarySummary(t));
});

app.delete('/api/salary-payments/:id', requireAuth, (req, res) => {
  const p = db.prepare('SELECT * FROM salary_payments WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Payment not found' });
  db.prepare('DELETE FROM salary_payments WHERE id = ?').run(p.id);
  const t = db.prepare('SELECT * FROM teachers WHERE id = ?').get(p.teacher_id);
  res.json({ ok: true, salary: t ? db.getSalarySummary(t) : null });
});

// ---------- Attendance ----------
app.get('/api/attendance', requireAuth, (req, res) => {
  const { class_id, date } = req.query;
  if (!class_id || !date) return res.status(400).json({ error: 'class_id and date are required' });
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(class_id);
  if (!cls) return res.status(404).json({ error: 'Class not found' });
  const rows = db.prepare(`
    SELECT s.*, a.status AS status, a.entry_time AS entry_time, a.exit_time AS exit_time
    FROM students s
    LEFT JOIN attendance a ON a.student_id = s.id AND a.att_date = ?
    WHERE s.class_id = ?
    ORDER BY s.roll_no, s.name`).all(date, class_id);
  res.json({
    class: cls,
    date,
    students: rows.map((r) => ({ ...r, status: r.status || 'present' })),
  });
});

// Save one day's attendance for a class. For every student newly
// marked Absent (or Late, when enabled) a parent SMS is queued
// and sent through the modem right away when one is available.
app.post('/api/attendance', requireAuth, async (req, res) => {
  const { class_id, date, records } = req.body || {};
  if (!class_id || !date || !Array.isArray(records)) {
    return res.status(400).json({ error: 'class_id, date and records[] are required' });
  }
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(class_id);
  if (!cls) return res.status(404).json({ error: 'Class not found' });
  const settings = db.getSettings();

  const oldRows = db.prepare(`
    SELECT a.student_id, a.status FROM attendance a
    JOIN students s ON s.id = a.student_id
    WHERE s.class_id = ? AND a.att_date = ?`).all(class_id, date);
  const oldStatus = new Map(oldRows.map((r) => [r.student_id, r.status]));

  const upsert = db.prepare(`
    INSERT INTO attendance (student_id, att_date, status) VALUES (?, ?, ?)
    ON CONFLICT(student_id, att_date) DO UPDATE SET status = excluded.status`);
  const toNotify = [];
  db.exec('BEGIN');
  try {
    for (const rec of records) {
      const student = db.prepare('SELECT * FROM students WHERE id = ? AND class_id = ?').get(rec.student_id, class_id);
      if (!student) continue;
      const status = ['present', 'absent', 'late'].includes(rec.status) ? rec.status : 'present';
      upsert.run(student.id, date, status);
      const was = oldStatus.get(student.id);
      if (status === 'absent' && was !== 'absent') toNotify.push({ student, kind: 'absent' });
      if (status === 'late' && was !== 'late' && settings.smsLateEnabled === '1') toNotify.push({ student, kind: 'late' });
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }

  const smsResults = [];
  for (const n of toNotify) {
    // eslint-disable-next-line no-await-in-loop
    const row = await queueAttendanceSms(n.student, cls.name, date, n.kind);
    if (row) smsResults.push({ id: row.id, student_id: n.student.id, kind: n.kind, status: row.status });
  }
  res.json({ ok: true, saved: records.length, sms: smsResults });
});

// ---------- Barcode scan attendance (school gate) ----------
// A USB barcode scanner gun (or the camera) reads the person's
// ID card code. Cards exist for students (STD-…) and teachers
// (TCH-…). The body carries { code, mode }:
//  - mode 'in' (default): records today's ENTRY time. For
//    students it also sends the parent an "entered school" SMS.
//  - mode 'out': records today's EXIT time and (students only)
//    sends the parent a "left school" SMS. Without an entry
//    record it answers { ok:false, reason:'no-entry' }.
//  - Friday is a holiday: nothing is recorded.
//  - A repeated scan the same day changes nothing (no duplicate,
//    no second message).
// Teachers never trigger parent messages.
// `date` / `time` in the body are honored ONLY when the server
// runs with SMS_TEST_MODE=1 (the automated test suite uses them
// to simulate different days/times; real scans always use now).
app.post('/api/scan', requireAuth, async (req, res) => {
  const b = req.body || {};
  const code = String(b.code || '').trim().toUpperCase();
  if (!code) return res.status(400).json({ error: 'No card code was scanned' });
  const mode = b.mode === 'out' ? 'out' : 'in';
  const student = db.prepare(`${STUDENT_SELECT} WHERE UPPER(s.card_code) = ?`).get(code);
  const teacher = student ? null : db.prepare('SELECT * FROM teachers WHERE UPPER(card_code) = ?').get(code);
  if (!student && !teacher) {
    return res.status(404).json({ error: 'Unknown card code - no student or teacher has this card', unknown: true, code });
  }

  const testMode = process.env.SMS_TEST_MODE === '1';
  const now = localNow();
  const date = testMode && /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || '')) ? String(b.date) : now.date;
  const time = testMode && /^\d{2}:\d{2}$/.test(String(b.time || '')) ? String(b.time) : now.time;
  const settings = db.getSettings();

  const publicStudent = student ? {
    id: student.id, name: student.name, class_name: student.class_name,
    roll_no: student.roll_no, card_code: student.card_code, photo: student.photo,
    parent_name: student.parent_name, parent_phone: student.parent_phone,
  } : null;
  const publicTeacher = teacher ? {
    id: teacher.id, name: teacher.name, subject: teacher.subject,
    card_code: teacher.card_code, photo: teacher.photo, phone: teacher.phone,
  } : null;
  const who = student ? { person_type: 'student', student: publicStudent } : { person_type: 'teacher', teacher: publicTeacher };
  const displayName = student ? student.name : teacher.name;

  if (!db.isSchoolDay(date)) {
    return res.json({
      ok: false, holiday: true, date, mode,
      message: `Today (${date}) is Friday - a school holiday. No attendance was recorded.`,
      ...who,
      messages: [],
    });
  }

  // Present when the entry is at or before start + grace, else Late.
  const entryStatus = (t) => {
    const [sh, sm] = String(settings.schoolStartTime || '07:30').split(':').map(Number);
    const grace = Number(settings.lateGraceMinutes) || 0;
    const limitMinutes = (sh || 0) * 60 + (sm || 0) + grace;
    const [eh, em] = String(t).split(':').map(Number);
    return ((eh || 0) * 60 + (em || 0)) <= limitMinutes ? 'present' : 'late';
  };

  const table = student ? 'attendance' : 'teacher_attendance';
  const idCol = student ? 'student_id' : 'teacher_id';
  const personId = student ? student.id : teacher.id;
  const existing = db.prepare(`SELECT * FROM ${table} WHERE ${idCol} = ? AND att_date = ?`).get(personId, date);

  if (mode === 'out') {
    if (!existing || !existing.entry_time) {
      return res.json({
        ok: false, reason: 'no-entry', date, mode,
        message: `No entry record for today - ${displayName} has not entered yet.`,
        ...who,
        messages: [],
      });
    }
    if (existing.exit_time) {
      return res.json({
        ok: true, duplicate: true, date, mode,
        status: existing.status, entry_time: existing.entry_time, exit_time: existing.exit_time,
        message: `${displayName} already left today at ${existing.exit_time}.`,
        ...who,
        sms: null,
        messages: [],
      });
    }
    db.prepare(`UPDATE ${table} SET exit_time = ? WHERE id = ?`).run(time, existing.id);
    let smsRow = null;
    if (student && settings.exitSmsEnabled === '1') {
      smsRow = await queueExitSms(
        db.prepare('SELECT * FROM students WHERE id = ?').get(student.id),
        student.class_name, date, time,
      );
    }
    const createdMessages = smsRow
      ? [{ id: smsRow.id, channel: smsRow.channel || 'sms', to: smsRow.phone, text: smsRow.message, status: smsRow.status }]
      : [];
    return res.status(201).json({
      ok: true, duplicate: false, holiday: false, date, mode,
      status: existing.status, entry_time: existing.entry_time, exit_time: time,
      message: `${displayName} left school at ${time}.`,
      ...who,
      sms: smsRow ? { id: smsRow.id, status: smsRow.status, phone: smsRow.phone } : null,
      messages: createdMessages,
    });
  }

  // mode 'in'
  if (existing) {
    return res.json({
      ok: true, duplicate: true, date, mode,
      status: existing.status, entry_time: existing.entry_time, exit_time: existing.exit_time || null,
      message: existing.entry_time
        ? `${displayName} already entered today at ${existing.entry_time}.`
        : `${displayName} is already marked ${existing.status} for today.`,
      ...who,
      sms: null,
      messages: [],
    });
  }

  const status = entryStatus(time);
  db.prepare(`INSERT INTO ${table} (${idCol}, att_date, status, entry_time) VALUES (?, ?, ?, ?)`)
    .run(personId, date, status, time);

  let smsRow = null;
  if (student && settings.entrySmsEnabled === '1') {
    smsRow = await queueEntrySms(
      db.prepare('SELECT * FROM students WHERE id = ?').get(student.id),
      student.class_name, date, time,
    );
  }
  // `messages` (additive): the full message rows this scan just
  // created, so the phone app can send them itself right away
  // instead of waiting for its next pending-messages poll.
  const createdMessages = smsRow
    ? [{ id: smsRow.id, channel: smsRow.channel || 'sms', to: smsRow.phone, text: smsRow.message, status: smsRow.status }]
    : [];
  res.status(201).json({
    ok: true, duplicate: false, holiday: false, date, mode,
    status, entry_time: time,
    ...who,
    sms: smsRow ? { id: smsRow.id, status: smsRow.status, phone: smsRow.phone } : null,
    messages: createdMessages,
  });
});

// Everyone who scanned in today (newest first) - the Scan page
// shows this list under the scanner box.
app.get('/api/scan/today', requireAuth, (req, res) => {
  const { date } = localNow();
  const rows = db.prepare(`
    SELECT a.id, a.att_date, a.status, a.entry_time, a.exit_time,
           s.id AS student_id, s.name, s.card_code, s.photo, c.name AS class_name
    FROM attendance a
    JOIN students s ON s.id = a.student_id
    JOIN classes c ON c.id = s.class_id
    WHERE a.att_date = ? AND a.entry_time IS NOT NULL
    ORDER BY a.entry_time DESC, a.id DESC`).all(date);
  const teacherRows = db.prepare(`
    SELECT a.id, a.att_date, a.status, a.entry_time, a.exit_time,
           t.id AS teacher_id, t.name, t.card_code, t.photo, t.subject
    FROM teacher_attendance a
    JOIN teachers t ON t.id = a.teacher_id
    WHERE a.att_date = ? AND a.entry_time IS NOT NULL
    ORDER BY a.entry_time DESC, a.id DESC`).all(date);
  res.json({ date, scans: rows, teacherScans: teacherRows });
});

// ---------- SMS Log ----------
app.get('/api/sms', requireAuth, (req, res) => {
  const { status, date, q, channel } = req.query;
  let sql = `
    SELECT l.*, s.name AS student_name, c.name AS class_name
    FROM sms_log l
    LEFT JOIN students s ON s.id = l.student_id
    LEFT JOIN classes c ON c.id = s.class_id`;
  const where = [];
  const args = [];
  if (status) { where.push('l.status = ?'); args.push(status); }
  if (channel) { where.push('l.channel = ?'); args.push(channel); }
  if (date) { where.push('date(l.created_at) = ?'); args.push(date); }
  if (q) { where.push('(s.name LIKE ? OR l.phone LIKE ? OR l.message LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
  sql += ' ORDER BY l.id DESC LIMIT 300';
  res.json(db.prepare(sql).all(...args));
});

app.post('/api/sms/:id/retry', requireAuth, async (req, res) => {
  const row = db.prepare('SELECT * FROM sms_log WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'SMS not found' });
  // Each row retries on its OWN channel: SMS rows go through the
  // modem/gateway, WhatsApp rows through the WhatsApp engine.
  const updated = row.channel === 'whatsapp' ? await attemptWhatsAppSend(row.id) : await attemptSend(row.id);
  res.json(updated);
});

// Send one manual SMS to any number (e.g. a school announcement).
app.post('/api/sms/send', requireAuth, async (req, res) => {
  const { phone, message } = req.body || {};
  if (!phone || !String(phone).trim()) return res.status(400).json({ error: 'Phone number is required' });
  if (!message || !String(message).trim()) return res.status(400).json({ error: 'Message is required' });
  const r = db.prepare('INSERT INTO sms_log (student_id, phone, message, kind, status, reason) VALUES (NULL, ?, ?, ?, ?, ?)')
    .run(String(phone).trim(), String(message).trim(), 'manual', 'queued', '');
  const updated = await attemptSend(Number(r.lastInsertRowid));
  res.status(201).json(updated);
});

// ---------- Phone app (device) endpoints ----------
// The Android companion app ("SMS Attendance Scanner") is the
// school's other sending path: it polls here for parent SMS that
// are still QUEUED (no modem/gateway on the PC could send them),
// sends them from the phone's own SIM card, and reports each
// result back. Rows keep the same status/reason bookkeeping as
// every other sender: sent clears the reason, a failure stays
// 'queued' with the phone's reason stored on the row.
//
// REASON ORIGIN CONTRACT: sms_log.reason_origin says WHO wrote
// the row's reason. This endpoint returns the reason to the app
// ONLY when origin is 'device' - i.e. the reason is the phone's
// OWN earlier send result. A reason the BACKEND wrote (origin
// 'backend': a modem/gateway complaint such as "Phone gateway
// address is not set in Settings", or the device-mode waiting
// note) is returned as reason=null, so the app shows its neutral
// "waiting to send" label instead of blaming the phone for a
// complaint the phone never made.
app.get('/api/device/pending-messages', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT l.id, l.phone, l.message, l.kind, l.reason, l.reason_origin, l.created_at, s.name AS student_name
    FROM sms_log l
    LEFT JOIN students s ON s.id = l.student_id
    WHERE l.status = 'queued' AND l.channel = 'sms'
    ORDER BY l.id ASC LIMIT 50`).all();
  res.json({
    messages: rows.map((r) => ({
      id: r.id,
      // Sanitized for SmsManager: "0700 123 456" -> "0700123456".
      // Android refuses destination addresses with spaces.
      to: sanitizePhone(r.phone),
      text: r.message,
      studentName: r.student_name || '',
      kind: r.kind,
      // Only the phone's own failure reasons cross this API;
      // anything the backend wrote stays on the PC (see above).
      reason: r.reason_origin === 'device' ? (r.reason || null) : null,
      created_at: r.created_at,
    })),
  });
});

// The phone reports one send result. This handler ONLY records
// what the phone said - it never triggers a backend send attempt
// (no attemptSend, no modem/gateway traffic), so a phone-reported
// failure can never be overwritten or "retried away" by the PC.
// A failure stores the phone's reason VERBATIM with
// reason_origin='device'; a success clears reason and origin.
app.post('/api/device/message-result', requireAuth, (req, res) => {
  const body = req.body || {};
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'A message id is required' });
  const row = db.prepare('SELECT * FROM sms_log WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Message not found' });
  if (body.ok) {
    db.prepare('UPDATE sms_log SET status = ?, reason = ?, reason_origin = NULL WHERE id = ?').run('sent', '', row.id);
  } else {
    const reason = String(body.reason || '').trim() || 'Phone could not send the SMS';
    db.prepare('UPDATE sms_log SET status = ?, reason = ?, reason_origin = ? WHERE id = ?').run('queued', reason, 'device', row.id);
  }
  const updated = db.prepare('SELECT * FROM sms_log WHERE id = ?').get(row.id);
  res.json({ ok: true, message: { id: updated.id, status: updated.status, reason: updated.reason, reason_origin: updated.reason_origin } });
});

// ---------- Reports ----------
// Money expected inside a date range: whole months overlapping
// the range (from the admission/join month onwards), times the
// monthly amount - the range twin of getFeeSummary/getSalarySummary.
function rangeExpected(startDate, monthlyAmount, from, to) {
  const startMonth = String(startDate || '').slice(0, 7);
  const fromMonth = from.slice(0, 7);
  const first = startMonth > fromMonth ? startMonth : fromMonth;
  return Math.round(db.monthsInclusive(first, to.slice(0, 7)) * Number(monthlyAmount || 0) * 100) / 100;
}

app.get('/api/reports', requireAuth, (req, res) => {
  const today = todayStr();
  let from; let to; let month;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || ''))) {
    from = String(req.query.from); to = String(req.query.to);
    if (to < from) { const tmp = from; from = to; to = tmp; }
    month = from.slice(0, 7);
  } else {
    month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : today.slice(0, 7);
    from = `${month}-01`;
    const [y, m] = month.split('-').map(Number);
    to = `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
  }
  // School days = days with attendance that are NOT Fridays
  // (Friday is the weekly holiday and never counts).
  const NOT_FRIDAY = "CAST(strftime('%w', a.att_date) AS INTEGER) != 5";
  const schoolDays = db.prepare(`SELECT COUNT(DISTINCT a.att_date) AS n FROM attendance a WHERE a.att_date >= ? AND a.att_date <= ? AND ${NOT_FRIDAY}`).get(from, to).n;
  // Expected school days: every non-Friday in the range, up to today.
  let expectedSchoolDays = 0;
  {
    const d = new Date(`${from}T12:00:00`);
    const end = new Date(`${to}T12:00:00`);
    const cap = new Date(`${today}T12:00:00`);
    while (d <= end && d <= cap && expectedSchoolDays < 400) {
      if (d.getDay() !== 5) expectedSchoolDays += 1;
      d.setDate(d.getDate() + 1);
    }
  }
  const perClass = db.prepare(`
    SELECT c.id, c.name, c.teacher,
           (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id) AS students,
           COUNT(a.id) AS marked,
           SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
           SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent,
           SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late
    FROM classes c
    LEFT JOIN students s ON s.class_id = c.id
    LEFT JOIN attendance a ON a.student_id = s.id AND a.att_date >= ? AND a.att_date <= ? AND ${NOT_FRIDAY}
    GROUP BY c.id ORDER BY c.name`).all(from, to)
    .map((r) => ({
      ...r,
      present: r.present || 0, absent: r.absent || 0, late: r.late || 0,
      percent: r.marked ? Math.round(((r.present || 0) * 100) / r.marked) : 0,
    }));
  const mostAbsent = db.prepare(`
    SELECT s.id, s.name, c.name AS class_name,
           COUNT(a.id) AS days,
           SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent,
           SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late
    FROM students s JOIN classes c ON c.id = s.class_id
    JOIN attendance a ON a.student_id = s.id AND a.att_date >= ? AND a.att_date <= ? AND ${NOT_FRIDAY}
    GROUP BY s.id HAVING absent > 0
    ORDER BY absent DESC, late DESC LIMIT 10`).all(from, to);

  // Daily summary: one row per school day in the range.
  const dailyMap = new Map();
  for (const r of db.prepare(`
    SELECT a.att_date AS date,
           SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
           SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent,
           SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late
    FROM attendance a WHERE a.att_date >= ? AND a.att_date <= ? AND ${NOT_FRIDAY}
    GROUP BY a.att_date`).all(from, to)) {
    dailyMap.set(r.date, r);
  }
  const daily = [];
  {
    const d = new Date(`${from}T12:00:00`);
    const end = new Date(`${to}T12:00:00`);
    while (d <= end && daily.length < 400) {
      const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (d.getDay() !== 5) {
        const r = dailyMap.get(ds) || { present: 0, absent: 0, late: 0 };
        const marked = (r.present || 0) + (r.absent || 0) + (r.late || 0);
        daily.push({
          date: ds, present: r.present || 0, absent: r.absent || 0, late: r.late || 0,
          marked, percent: marked ? Math.round(((r.present || 0) * 100) / marked) : 0,
        });
      }
      d.setDate(d.getDate() + 1);
    }
  }

  // Teacher attendance summary for the range.
  const teacherRows = db.prepare(`
    SELECT t.id, t.name, t.subject,
           COUNT(a.id) AS days,
           SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
           SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent,
           SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late
    FROM teachers t
    LEFT JOIN teacher_attendance a ON a.teacher_id = t.id AND a.att_date >= ? AND a.att_date <= ?
      AND CAST(strftime('%w', a.att_date) AS INTEGER) != 5
    GROUP BY t.id ORDER BY t.name`).all(from, to)
    .map((r) => ({
      ...r,
      present: r.present || 0, absent: r.absent || 0, late: r.late || 0, days: r.days || 0,
      percent: r.days ? Math.round(((r.present || 0) * 100) / r.days) : 0,
    }));
  const teacherSummary = {
    rows: teacherRows,
    totals: teacherRows.reduce((acc, r) => ({
      present: acc.present + r.present, absent: acc.absent + r.absent, late: acc.late + r.late, days: acc.days + r.days,
    }), { present: 0, absent: 0, late: 0, days: 0 }),
  };

  const smsStats = db.prepare(`
    SELECT status, COUNT(*) AS n FROM sms_log
    WHERE date(created_at) >= ? AND date(created_at) <= ? GROUP BY status`).all(from, to);
  const smsByChannel = db.prepare(`
    SELECT channel, status, COUNT(*) AS n FROM sms_log
    WHERE date(created_at) >= ? AND date(created_at) <= ? GROUP BY channel, status`).all(from, to);

  // Fees expected vs collected INSIDE the range.
  let feesExpected = 0;
  for (const st of db.prepare('SELECT s.*, c.monthly_fee AS class_fee FROM students s JOIN classes c ON c.id = s.class_id').all()) {
    const monthly = st.monthly_fee !== null && st.monthly_fee !== undefined && st.monthly_fee !== ''
      ? Number(st.monthly_fee) : Number(st.class_fee || 0);
    feesExpected += rangeExpected(st.admission_date || st.created_at, monthly, from, to);
  }
  const feesCollected = db.prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM fee_payments WHERE pay_date >= ? AND pay_date <= ?').get(from, to).total;
  const feesRange = {
    expected: Math.round(feesExpected * 100) / 100,
    collected: Math.round(Number(feesCollected || 0) * 100) / 100,
  };

  // Salaries expected vs paid INSIDE the range.
  let salariesExpected = 0;
  for (const t of db.prepare('SELECT * FROM teachers').all()) {
    salariesExpected += rangeExpected(t.join_date || t.created_at, t.monthly_salary, from, to);
  }
  const salariesPaid = db.prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM salary_payments WHERE pay_date >= ? AND pay_date <= ?').get(from, to).total;
  const salariesRange = {
    expected: Math.round(salariesExpected * 100) / 100,
    paid: Math.round(Number(salariesPaid || 0) * 100) / 100,
  };

  // Fees (all students, expected through the current month) -
  // computed with the same helper the student page uses.
  const feeTotals = { expected: 0, paid: 0, balance: 0 };
  const feesByClass = new Map();
  for (const st of db.prepare('SELECT * FROM students').all()) {
    const f = db.getFeeSummary(st);
    feeTotals.expected += f.expected; feeTotals.paid += f.paid; feeTotals.balance += f.balance;
    const key = st.class_id;
    if (!feesByClass.has(key)) feesByClass.set(key, { class_id: key, class_name: '', expected: 0, paid: 0, balance: 0 });
    const row = feesByClass.get(key);
    row.expected += f.expected; row.paid += f.paid; row.balance += f.balance;
  }
  for (const c of db.prepare('SELECT id, name FROM classes').all()) {
    if (feesByClass.has(c.id)) feesByClass.get(c.id).class_name = c.name;
  }
  const round2 = (n) => Math.round(n * 100) / 100;
  const fees = {
    expected: round2(feeTotals.expected), paid: round2(feeTotals.paid), balance: round2(feeTotals.balance),
    byClass: [...feesByClass.values()].map((r) => ({
      ...r, expected: round2(r.expected), paid: round2(r.paid), balance: round2(r.balance),
    })),
  };

  res.json({
    month, range: { from, to }, schoolDays, expectedSchoolDays,
    perClass, mostAbsent, daily, teacherSummary, smsStats, smsByChannel,
    fees, feesRange, salariesRange,
  });
});

// ---------- Full Excel report ----------
// GET /api/reports/excel?from=YYYY-MM-DD&to=YYYY-MM-DD downloads
// the whole report as one styled workbook (exceljs): Summary,
// Student Attendance, Students, Teachers, Teacher Attendance,
// Fees, Salaries, Messages.
app.get('/api/reports/excel', requireAuth, async (req, res) => {
  let ExcelJS;
  try { ExcelJS = require('exceljs'); } catch (_) {
    return res.status(500).json({ error: 'Excel export is not installed on this PC (run "npm install" in the backend folder).' });
  }
  const today = todayStr();
  let from; let to;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || ''))) {
    from = String(req.query.from); to = String(req.query.to);
    if (to < from) { const tmp = from; from = to; to = tmp; }
  } else if (/^\d{4}-\d{2}$/.test(String(req.query.month || ''))) {
    const month = String(req.query.month);
    from = `${month}-01`;
    const [y, m] = month.split('-').map(Number);
    to = `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
  } else {
    from = `${today.slice(0, 7)}-01`;
    to = today;
  }
  const settings = db.getSettings();
  const wb = new ExcelJS.Workbook();
  wb.creator = settings.schoolName || 'SMS Attendance';
  wb.created = new Date();

  const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } };
  const HEADER_FONT = { bold: true, color: { argb: 'FFFFFFFF' } };
  const TITLE_FONT = { bold: true, size: 14, color: { argb: 'FF14264C' } };
  function sheet(name, title, columns, rows) {
    const ws = wb.addWorksheet(name);
    ws.addRow([title]).font = TITLE_FONT;
    ws.addRow([`From ${from} to ${to}`]).font = { italic: true, color: { argb: 'FF68798F' } };
    ws.addRow([]);
    const header = ws.addRow(columns.map((c) => c.header));
    header.eachCell((cell) => { cell.fill = HEADER_FILL; cell.font = HEADER_FONT; });
    for (const r of rows) ws.addRow(columns.map((c) => (typeof c.value === 'function' ? c.value(r) : r[c.value])));
    columns.forEach((c, i) => { ws.getColumn(i + 1).width = c.width || 16; });
    ws.views = [{ state: 'frozen', ySplit: 4 }];
    return ws;
  }
  const totalsRow = (ws, label, values) => {
    const row = ws.addRow([label, ...values]);
    row.eachCell((cell) => { cell.font = { bold: true }; });
    return row;
  };

  // --- data ---
  const attRows = db.prepare(`
    SELECT a.att_date, s.name AS student, c.name AS class_name, a.status, a.entry_time, a.exit_time
    FROM attendance a JOIN students s ON s.id = a.student_id JOIN classes c ON c.id = s.class_id
    WHERE a.att_date >= ? AND a.att_date <= ? ORDER BY a.att_date, c.name, s.name`).all(from, to);
  const students = db.prepare(`${STUDENT_SELECT} ORDER BY c.name, s.name`).all();
  const teachers = db.prepare('SELECT * FROM teachers ORDER BY name').all();
  const tAttRows = db.prepare(`
    SELECT a.att_date, t.name AS teacher, t.subject, a.status, a.entry_time, a.exit_time
    FROM teacher_attendance a JOIN teachers t ON t.id = a.teacher_id
    WHERE a.att_date >= ? AND a.att_date <= ? ORDER BY a.att_date, t.name`).all(from, to);
  const feeRows = db.prepare(`
    SELECT p.pay_date, s.name AS student, c.name AS class_name, p.amount, p.note
    FROM fee_payments p JOIN students s ON s.id = p.student_id JOIN classes c ON c.id = s.class_id
    WHERE p.pay_date >= ? AND p.pay_date <= ? ORDER BY p.pay_date`).all(from, to);
  const salaryRows = db.prepare(`
    SELECT p.pay_date, t.name AS teacher, p.amount, p.note
    FROM salary_payments p JOIN teachers t ON t.id = p.teacher_id
    WHERE p.pay_date >= ? AND p.pay_date <= ? ORDER BY p.pay_date`).all(from, to);
  const msgRows = db.prepare(`
    SELECT l.created_at, l.channel, l.kind, l.phone, l.message, l.status, l.reason, s.name AS student
    FROM sms_log l LEFT JOIN students s ON s.id = l.student_id
    WHERE date(l.created_at) >= ? AND date(l.created_at) <= ? ORDER BY l.id DESC LIMIT 5000`).all(from, to);

  const cnt = (rows, status) => rows.filter((r) => r.status === status).length;
  let feesExpected = 0;
  const studentFeeRows = students.map((s) => {
    const f = db.getFeeSummary(s);
    feesExpected += rangeExpected(s.admission_date || s.created_at, f.monthlyFee, from, to);
    return { ...s, feeMonthly: f.monthlyFee, feeExpected: f.expected, feePaid: f.paid, feeBalance: f.balance };
  });
  let salariesExpected = 0;
  const teacherSalaryRows = teachers.map((t) => {
    const s = db.getSalarySummary(t);
    salariesExpected += rangeExpected(t.join_date || t.created_at, t.monthly_salary, from, to);
    return { ...t, salExpected: s.expected, salPaid: s.paid, salBalance: s.balance };
  });
  const feesCollected = feeRows.reduce((a, r) => a + Number(r.amount || 0), 0);
  const salariesPaidTotal = salaryRows.reduce((a, r) => a + Number(r.amount || 0), 0);

  // --- sheets ---
  const sumWs = wb.addWorksheet('Summary');
  sumWs.getColumn(1).width = 34; sumWs.getColumn(2).width = 18;
  sumWs.addRow([`${settings.schoolName || 'School'} - Report`]).font = TITLE_FONT;
  sumWs.addRow([`From ${from} to ${to}`]).font = { italic: true, color: { argb: 'FF68798F' } };
  sumWs.addRow([]);
  const sumHeader = sumWs.addRow(['Measure', 'Value']);
  sumHeader.eachCell((cell) => { cell.fill = HEADER_FILL; cell.font = HEADER_FONT; });
  const sumData = [
    ['Students', students.length],
    ['Teachers', teachers.length],
    ['Attendance records', attRows.length],
    ['Present', cnt(attRows, 'present')],
    ['Absent', cnt(attRows, 'absent')],
    ['Late', cnt(attRows, 'late')],
    ['Present %', attRows.length ? Math.round((cnt(attRows, 'present') * 100) / attRows.length) : 0],
    ['Teacher attendance records', tAttRows.length],
    ['Fees expected (range)', Math.round(feesExpected * 100) / 100],
    ['Fees collected (range)', Math.round(feesCollected * 100) / 100],
    ['Salaries expected (range)', Math.round(salariesExpected * 100) / 100],
    ['Salaries paid (range)', Math.round(salariesPaidTotal * 100) / 100],
    ['Messages', msgRows.length],
    ['Messages sent', cnt(msgRows, 'sent')],
    ['Messages queued', cnt(msgRows, 'queued')],
    ['Messages failed', cnt(msgRows, 'failed')],
  ];
  for (const r of sumData) sumWs.addRow(r);
  sumWs.views = [{ state: 'frozen', ySplit: 4 }];

  sheet('Student Attendance', 'Student attendance', [
    { header: 'Date', value: 'att_date', width: 13 },
    { header: 'Student', value: 'student', width: 26 },
    { header: 'Class', value: 'class_name', width: 18 },
    { header: 'Status', value: 'status', width: 11 },
    { header: 'Entry time', value: (r) => r.entry_time || '', width: 12 },
    { header: 'Exit time', value: (r) => r.exit_time || '', width: 12 },
  ], attRows);
  const stWs = sheet('Students', 'Students and fees', [
    { header: 'Name', value: 'name', width: 26 },
    { header: 'Class', value: 'class_name', width: 18 },
    { header: 'Roll', value: (r) => r.roll_no || '', width: 8 },
    { header: 'Card code', value: 'card_code', width: 12 },
    { header: 'Parent', value: (r) => r.parent_name || '', width: 22 },
    { header: 'Parent phone', value: 'parent_phone', width: 16 },
    { header: 'Monthly fee', value: 'feeMonthly', width: 13 },
    { header: 'Expected (total)', value: 'feeExpected', width: 15 },
    { header: 'Paid (total)', value: 'feePaid', width: 13 },
    { header: 'Balance', value: 'feeBalance', width: 12 },
  ], studentFeeRows);
  totalsRow(stWs, 'TOTAL', ['', '', '', '', '', '',
    studentFeeRows.reduce((a, r) => a + r.feeMonthly, 0),
    Math.round(studentFeeRows.reduce((a, r) => a + r.feeExpected, 0) * 100) / 100,
    Math.round(studentFeeRows.reduce((a, r) => a + r.feePaid, 0) * 100) / 100,
    Math.round(studentFeeRows.reduce((a, r) => a + r.feeBalance, 0) * 100) / 100]);
  sheet('Teachers', 'Teachers and salaries', [
    { header: 'Name', value: 'name', width: 26 },
    { header: 'Subject / role', value: (r) => r.subject || '', width: 20 },
    { header: 'Phone', value: 'phone', width: 16 },
    { header: 'Card code', value: 'card_code', width: 12 },
    { header: 'Join date', value: (r) => r.join_date || '', width: 12 },
    { header: 'Monthly salary', value: (r) => Number(r.monthly_salary || 0), width: 15 },
    { header: 'Expected (total)', value: 'salExpected', width: 15 },
    { header: 'Paid (total)', value: 'salPaid', width: 13 },
    { header: 'Balance', value: 'salBalance', width: 12 },
  ], teacherSalaryRows);
  sheet('Teacher Attendance', 'Teacher attendance', [
    { header: 'Date', value: 'att_date', width: 13 },
    { header: 'Teacher', value: 'teacher', width: 26 },
    { header: 'Subject / role', value: (r) => r.subject || '', width: 20 },
    { header: 'Status', value: 'status', width: 11 },
    { header: 'Entry time', value: (r) => r.entry_time || '', width: 12 },
    { header: 'Exit time', value: (r) => r.exit_time || '', width: 12 },
  ], tAttRows);
  const feeWs = sheet('Fees', 'Fee payments in range', [
    { header: 'Date', value: 'pay_date', width: 13 },
    { header: 'Student', value: 'student', width: 26 },
    { header: 'Class', value: 'class_name', width: 18 },
    { header: 'Amount', value: (r) => Number(r.amount || 0), width: 13 },
    { header: 'Note', value: (r) => r.note || '', width: 30 },
  ], feeRows);
  totalsRow(feeWs, 'TOTAL COLLECTED', ['', '', Math.round(feesCollected * 100) / 100, '']);
  const salWs = sheet('Salaries', 'Salary payments in range', [
    { header: 'Date', value: 'pay_date', width: 13 },
    { header: 'Teacher', value: 'teacher', width: 26 },
    { header: 'Amount', value: (r) => Number(r.amount || 0), width: 13 },
    { header: 'Note', value: (r) => r.note || '', width: 30 },
  ], salaryRows);
  totalsRow(salWs, 'TOTAL PAID', ['', Math.round(salariesPaidTotal * 100) / 100, '']);
  sheet('Messages', 'SMS and WhatsApp messages', [
    { header: 'Date/time', value: (r) => String(r.created_at || '').slice(0, 16), width: 17 },
    { header: 'Channel', value: 'channel', width: 11 },
    { header: 'Kind', value: 'kind', width: 10 },
    { header: 'Student', value: (r) => r.student || '', width: 24 },
    { header: 'Phone', value: 'phone', width: 16 },
    { header: 'Message', value: 'message', width: 60 },
    { header: 'Status', value: 'status', width: 10 },
    { header: 'Reason', value: (r) => r.reason || '', width: 30 },
  ], msgRows);

  const buf = await wb.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="school-report-${from}-to-${to}.xlsx"`);
  res.send(Buffer.from(buf));
});

// ---------- Settings ----------
// The gateway password and the cloud sync key are secrets: they
// are NEVER sent back to the browser. GET (and the PUT response)
// return gatewayPass:'' / syncKey:'' plus gatewayPassSet /
// syncKeySet '1'/'0' so the page can show "saved".
function publicSettings(saved) {
  return {
    ...saved,
    gatewayPass: '', gatewayPassSet: saved.gatewayPass ? '1' : '0',
    syncKey: '', syncKeySet: saved.syncKey ? '1' : '0',
  };
}

app.get('/api/settings', requireAuth, (req, res) => {
  res.json(publicSettings(db.getSettings()));
});

app.put('/api/settings', requireAuth, (req, res) => {
  const patch = { ...(req.body || {}) };
  // Secrets are only updated when a NEW non-empty value is
  // sent - the settings page always sends '' for "unchanged",
  // and saving any other setting must not erase them.
  if (!patch.gatewayPass) delete patch.gatewayPass;
  if (!patch.syncKey) delete patch.syncKey;
  const saved = db.saveSettings(patch);
  res.json(publicSettings(saved));
});

// Check the USB GSM modem. Optionally send a real test SMS when a
// phone number is provided in the body.
app.post('/api/settings/test-modem', requireAuth, async (req, res) => {
  const settings = { ...db.getSettings(), ...(req.body || {}) };
  const result = await sms.testModem(settings);
  const ports = await sms.listPorts();
  let testSms = null;
  const phone = String((req.body || {}).testPhone || '').trim();
  if (result.ok && phone) {
    const msg = `Test SMS from ${settings.schoolName || 'your school'} - the attendance SMS modem is working.`;
    const sent = await sms.sendSms(settings, phone, msg);
    testSms = sent.ok ? { ok: true } : { ok: false, reason: sent.reason };
    db.prepare('INSERT INTO sms_log (student_id, phone, message, kind, status, reason, reason_origin) VALUES (NULL, ?, ?, ?, ?, ?, ?)')
      .run(phone, msg, 'test', sent.ok ? 'sent' : 'failed', sent.ok ? '' : (sent.reason || ''), sent.ok ? null : 'backend');
  }
  res.json({ ...result, ports, driverInstalled: sms.modemDriverAvailable(), testSms });
});

// Auto-detect the USB GSM modem / phone modem port: tries every
// serial port on this PC and reports the first that answers AT.
// The Settings page calls this and saves the found port itself.
app.get('/api/sms/detect', requireAuth, async (req, res) => {
  const settings = db.getSettings();
  const result = await sms.detectModem(settings);
  res.json(result);
});

// Test the PHONE GATEWAY mode (the SMS Gateway app on an Android
// phone). The body may carry gatewayUrl / gatewayUser /
// gatewayPass overrides from the Settings form (an empty
// gatewayPass means "use the saved one").
//  - No "to": connection check only -> { ok, message }.
//  - With "to": also send a real test SMS to that number.
app.post('/api/sms/gateway-test', requireAuth, async (req, res) => {
  const body = req.body || {};
  const settings = { ...db.getSettings() };
  if (body.gatewayUrl !== undefined) settings.gatewayUrl = String(body.gatewayUrl);
  if (body.gatewayUser !== undefined) settings.gatewayUser = String(body.gatewayUser);
  if (body.gatewayPass) settings.gatewayPass = String(body.gatewayPass);

  const to = String(body.to || '').trim();
  if (!to) {
    const r = await sms.testGateway(settings);
    return res.json({ ok: r.ok, message: r.message, reachable: r.reachable });
  }
  const msg = `Test message from ${settings.schoolName || 'your school'} attendance system.`;
  const sent = await sms.sendViaGateway(settings, to, msg);
  db.prepare('INSERT INTO sms_log (student_id, phone, message, kind, status, reason, reason_origin) VALUES (NULL, ?, ?, ?, ?, ?, ?)')
    .run(sms.gatewayPhone(to) || to, msg, 'test', sent.ok ? 'sent' : 'queued', sent.ok ? '' : (sent.reason || 'Test SMS failed'), sent.ok ? null : 'backend');
  res.json({
    ok: !!sent.ok,
    message: sent.ok
      ? `Test SMS accepted by the phone gateway ✔ It will arrive on ${to} in a moment.`
      : (sent.reason || 'Test SMS failed'),
  });
});

// ---------- WhatsApp (license add-on, feature 'whatsapp') ----------
// EVERY /api/whatsapp/* endpoint is locked unless the active
// license carries the 'whatsapp' feature.
app.use('/api/whatsapp', requireAuth, (req, res, next) => {
  if (!license.licenseHas('whatsapp')) {
    return res.status(403).json({ error: 'featureRequired', feature: 'whatsapp' });
  }
  next();
});

app.get('/api/whatsapp/status', (req, res) => {
  res.json({ licensed: true, ...whatsapp.getStatus() });
});

// Start linking the school's WhatsApp number. When a pairing QR
// is produced it appears in GET /api/whatsapp/status.
app.post('/api/whatsapp/connect', async (req, res) => {
  const status = await whatsapp.connect();
  res.json({ licensed: true, ...status });
});

app.post('/api/whatsapp/disconnect', async (req, res) => {
  const status = await whatsapp.disconnect();
  res.json({ licensed: true, ...status });
});

// Repair damaged per-contact sessions WITHOUT unlinking the
// phone: deletes only the session-*.json files in the auth dir
// (creds.json - the link itself - stays) and restarts the socket
// once so fresh secure sessions are created. Recommended when
// WhatsApp sends keep failing with "bad-request" (a stale
// session is the usual cause). The module also does this by
// itself after repeated decrypt/session errors.
app.post('/api/whatsapp/reset-sessions', async (req, res) => {
  const r = await whatsapp.resetSessions();
  res.json({
    licensed: true,
    ok: true,
    removed: r.removed,
    restarted: r.restarted,
    message: 'WhatsApp sessions were reset. The phone stays linked — fresh secure sessions will be created automatically.',
    ...whatsapp.getStatus(),
  });
});

// Send one real test WhatsApp message to a number.
app.post('/api/whatsapp/test', async (req, res) => {  const to = String((req.body || {}).to || '').trim();
  if (!to) return res.status(400).json({ error: 'Phone number is required' });
  const status = whatsapp.getStatus();
  if (!status.installed) {
    return res.status(400).json({ error: 'WhatsApp is not installed on this PC (the optional package is missing). Run "npm install" in the backend folder.' });
  }
  if (status.state !== 'connected') {
    return res.status(400).json({ error: 'WhatsApp is not connected yet. Press Connect and scan the QR code with the school phone first.' });
  }
  const settings = db.getSettings();
  const msg = `Test WhatsApp message from ${settings.schoolName || 'your school'} attendance system.`;
  const sent = await whatsapp.sendWhatsApp(to, msg);
  // A failure the sender marks queued:false can never succeed on
  // retry (e.g. the number has no WhatsApp account) - log it as
  // 'failed', not 'queued'.
  const rowStatus = sent.ok ? 'sent' : (sent.queued === false ? 'failed' : 'queued');
  const r = db.prepare("INSERT INTO sms_log (student_id, phone, message, kind, status, reason, reason_origin, channel) VALUES (NULL, ?, ?, 'test', ?, ?, ?, 'whatsapp')")
    .run(to, msg, rowStatus, sent.ok ? '' : (sent.reason || 'WhatsApp send failed'), sent.ok ? null : 'backend');
  const row = db.prepare('SELECT * FROM sms_log WHERE id = ?').get(Number(r.lastInsertRowid));
  if (!sent.ok) return res.status(400).json({ error: sent.reason || 'WhatsApp send failed', details: sent.details || undefined, row });
  res.status(201).json({ ok: true, row });
});

// ---------- Cloud Sync (license add-on, feature 'cloudSync') ----------
// EVERY /api/sync/* endpoint is locked unless the active
// license carries the 'cloudSync' feature.
app.use('/api/sync', requireAuth, (req, res, next) => {
  if (!license.licenseHas('cloudSync')) {
    return res.status(403).json({ error: 'featureRequired', feature: 'cloudSync' });
  }
  next();
});

// Push one snapshot of the whole database to the cloud server.
// The snapshot is the SQLite file itself (after a WAL
// checkpoint, exactly like the Backup download), base64-encoded
// into the {hwid, syncKey, data} shape the cloud server
// accepts. The outcome - success or a plain-words failure
// reason - is stored in settings (lastSyncAt / lastSyncStatus)
// and returned.
async function runCloudSync() {
  const settings = db.getSettings();
  const finish = (ok, status) => {
    const at = new Date().toISOString();
    db.saveSettings({ lastSyncAt: at, lastSyncStatus: status });
    return { ok, status, lastSyncAt: at };
  };
  const base = String(settings.syncUrl || '').trim().replace(/\/+$/, '');
  if (!base) return finish(false, 'No cloud server address is set. Add it in Settings → Cloud Sync.');
  if (!settings.syncKey) return finish(false, 'No sync key is set. Choose a sync key in Settings → Cloud Sync first.');
  let data;
  try {
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (_) { /* ignore */ }
    data = fs.readFileSync(db.DB_PATH).toString('base64');
  } catch (e) {
    return finish(false, `Could not read the database file: ${e.message}`);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const resp = await fetch(`${base}/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hwid: license.getHardwareId(),
        syncKey: settings.syncKey,
        schoolName: settings.schoolName || '',
        data,
      }),
      signal: ctrl.signal,
    });
    const body = await resp.json().catch(() => ({}));
    if (resp.ok && body.ok) return finish(true, `Synced ✔ The cloud server saved the backup${body.savedAt ? ` at ${body.savedAt}` : ''}.`);
    if (resp.status === 403) return finish(false, 'The cloud server refused the sync key. The key in Settings must be the same key this PC used for its first sync.');
    return finish(false, `The cloud server answered with an error (${resp.status})${body.error ? `: ${body.error}` : ''}.`);
  } catch (e) {
    const why = e.name === 'AbortError' ? 'the server took too long to answer' : ((e.cause && e.cause.code) || e.message);
    return finish(false, `Could not reach the cloud server (${why}). Check the address and that the cloud server is running.`);
  } finally {
    clearTimeout(timer);
  }
}

app.get('/api/sync/status', (req, res) => {
  const s = db.getSettings();
  res.json({
    licensed: true,
    enabled: s.syncEnabled === '1',
    url: s.syncUrl || '',
    keySet: !!s.syncKey,
    lastSyncAt: s.lastSyncAt || '',
    lastSyncStatus: s.lastSyncStatus || '',
  });
});

// Manual "Sync now" from the Settings page.
app.post('/api/sync/run', async (req, res) => {
  const r = await runCloudSync();
  res.json(r);
});

// Auto-sync: while the app runs, sync every 6 hours when the
// school turned it on (and the license carries the feature).
setInterval(() => {
  try {
    const s = db.getSettings();
    if (s.syncEnabled === '1' && license.licenseHas('cloudSync')) {
      runCloudSync().catch(() => { /* reason already stored */ });
    }
  } catch (_) { /* never let the timer crash the server */ }
}, 6 * 60 * 60 * 1000).unref();

// ---------- Backup & Restore ----------
// Download the whole database as one file (after a WAL checkpoint,
// so the file contains everything).
app.get('/api/backup', requireAuth, (req, res) => {
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (_) { /* ignore */ }
  res.download(db.DB_PATH, 'attendance-backup.db');
});

// Restore a backup file. The raw .db file is the request body.
// Safety: the current database is first copied into
// data/backups/before-restore-*.db, the uploaded file must be a
// real SQLite database with our tables, and the copy happens in
// one transaction - a bad file changes nothing.
app.post('/api/restore', requireAuth, express.raw({ type: '*/*', limit: '200mb' }), (req, res) => {
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || buf.length < 100 || buf.slice(0, 15).toString('latin1') !== 'SQLite format 3') {
    return res.status(400).json({ error: 'That file is not a database backup (.db) file' });
  }
  const tmpPath = path.join(db.DATA_DIR, 'restore-upload.tmp.db');
  fs.writeFileSync(tmpPath, buf);
  let src;
  try {
    const { DatabaseSync } = require('node:sqlite');
    src = new DatabaseSync(tmpPath, { readOnly: true });
    const tables = src.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    for (const needed of ['users', 'classes', 'students', 'attendance']) {
      if (!tables.includes(needed)) throw new Error('missing table');
    }
  } catch (_) {
    try { fs.unlinkSync(tmpPath); } catch (_) { /* ignore */ }
    return res.status(400).json({ error: 'That backup file is damaged or is not from this app' });
  }

  // Safety copy of the CURRENT database before anything changes.
  try {
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (_) { /* ignore */ }
    const dir = path.join(db.DATA_DIR, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(db.DB_PATH, path.join(dir, `before-restore-${stamp}.db`));
  } catch (e) {
    try { src.close(); } catch (_) { /* ignore */ }
    try { fs.unlinkSync(tmpPath); } catch (_) { /* ignore */ }
    return res.status(500).json({ error: 'Could not make a safety copy, restore stopped' });
  }

  const TABLES = ['users', 'classes', 'students', 'attendance', 'sms_log', 'settings', 'fee_payments', 'teachers', 'teacher_attendance', 'salary_payments'];
  try {
    db.exec('BEGIN');
    db.prepare('DELETE FROM sessions').run();
    for (const t of ['sms_log', 'fee_payments', 'salary_payments', 'attendance', 'teacher_attendance', 'students', 'teachers', 'classes', 'settings', 'users']) {
      db.prepare(`DELETE FROM ${t}`).run();
    }
    for (const t of TABLES) {
      let rows = [];
      try { rows = src.prepare(`SELECT * FROM ${t}`).all(); } catch (_) { rows = []; }
      if (!rows.length) continue;
      const targetCols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
      const cols = Object.keys(rows[0]).filter((c) => targetCols.includes(c));
      const stmt = db.prepare(`INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
      for (const row of rows) stmt.run(...cols.map((c) => row[c]));
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    try { src.close(); } catch (_) { /* ignore */ }
    try { fs.unlinkSync(tmpPath); } catch (_) { /* ignore */ }
    return res.status(500).json({ error: 'Restore failed, your data was not changed' });
  }
  try { src.close(); } catch (_) { /* ignore */ }
  try { fs.unlinkSync(tmpPath); } catch (_) { /* ignore */ }
  db.backfillCardCodes(); // older backups may not carry card codes
  db.backfillTeacherCardCodes();
  res.json({ ok: true, note: 'Backup restored. Please log in again.' });
});

// ---------- Serve the built frontend (used by the Electron app) ----------
// In development the frontend runs on Vite (port 5173) and this does
// nothing. After `npm run build`, the same server also serves the app
// itself, which is how the desktop (.exe) version works.
const DIST_DIR = path.join(__dirname, '..', 'frontend', 'dist');
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get(/^\/(?!api\/).*/, (req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

// ---------- Start ----------
app.use((err, req, res, next) => {
  // An oversized JSON body (e.g. a huge photo) is a client
  // problem with a clear fix - never a generic 500.
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return res.status(413).json({ error: 'That photo is too large. Please pick a smaller photo.' });
  }
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

function start(port = PORT) {
  db.dailyBackup();
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`SMS Attendance backend running at http://localhost:${port}`);
  });
  // Optional one-time modem auto-detect at start: when SMS is
  // enabled, no port is saved yet, and the setting is on, find
  // the modem/phone by itself and remember the port. Runs in the
  // background and can never stop the server from starting.
  setTimeout(async () => {
    try {
      const settings = db.getSettings();
      if (settings.modemEnabled === '1' && settings.smsMode === 'modem' && settings.autoDetectOnStart === '1' && !settings.modemPort) {
        const found = await sms.detectModem(settings);
        if (found && found.found) {
          db.saveSettings({ modemPort: found.port });
          console.log(`Auto-detected SMS modem on ${found.port}`);
        }
      }
    } catch (_) { /* detection is best-effort only */ }
  }, 1500);
  return server;
}

if (require.main === module) start();

module.exports = { start, app };
