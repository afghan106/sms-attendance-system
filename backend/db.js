// ============================================================
//  Database layer - one local SQLite file (local-first).
//  Uses Node's built-in node:sqlite (Node 22.5+), so the
//  backend needs almost no downloaded packages.
//  The database file lives in ../data/attendance.db - OUTSIDE
//  the backend and frontend folders, so replacing code never
//  touches the school's data.
// ============================================================
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.SMS_DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'attendance.db');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(path.join(UPLOADS_DIR, 'students'), { recursive: true });
fs.mkdirSync(path.join(UPLOADS_DIR, 'teachers'), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  teacher TEXT NOT NULL DEFAULT '',
  monthly_fee REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS students (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  class_id INTEGER NOT NULL REFERENCES classes(id),
  roll_no TEXT NOT NULL DEFAULT '',
  parent_name TEXT NOT NULL DEFAULT '',
  parent_phone TEXT NOT NULL DEFAULT '',
  parent_phone2 TEXT NOT NULL DEFAULT '',
  father_name TEXT NOT NULL DEFAULT '',
  dob TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  admission_date TEXT NOT NULL DEFAULT '',
  photo TEXT NOT NULL DEFAULT '',
  card_code TEXT NOT NULL DEFAULT '',
  monthly_fee REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id),
  att_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'present',
  entry_time TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(student_id, att_date)
);

CREATE TABLE IF NOT EXISTS fee_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id),
  amount REAL NOT NULL DEFAULT 0,
  pay_date TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS teachers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT '',
  dob TEXT NOT NULL DEFAULT '',
  join_date TEXT NOT NULL DEFAULT '',
  monthly_salary REAL NOT NULL DEFAULT 0,
  photo TEXT NOT NULL DEFAULT '',
  card_code TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS teacher_attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  att_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'present',
  entry_time TEXT,
  exit_time TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(teacher_id, att_date)
);

CREATE TABLE IF NOT EXISTS salary_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  amount REAL NOT NULL DEFAULT 0,
  pay_date TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sms_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER REFERENCES students(id),
  phone TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'absent',
  status TEXT NOT NULL DEFAULT 'queued',
  reason TEXT NOT NULL DEFAULT '',
  reason_origin TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);
`);

// ---------- Migrations for databases created by older versions ----------
// CREATE TABLE IF NOT EXISTS does not add new columns to a table
// that already exists, so add them one by one when missing.
function addColumnIfMissing(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}
addColumnIfMissing('classes', 'monthly_fee', 'monthly_fee REAL NOT NULL DEFAULT 0');
addColumnIfMissing('users', 'role', "role TEXT NOT NULL DEFAULT 'admin'");
addColumnIfMissing('students', 'father_name', "father_name TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('students', 'dob', "dob TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('students', 'gender', "gender TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('students', 'address', "address TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('students', 'admission_date', "admission_date TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('students', 'photo', "photo TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('students', 'card_code', "card_code TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('students', 'monthly_fee', 'monthly_fee REAL');
addColumnIfMissing('attendance', 'entry_time', 'entry_time TEXT');
// Exit (departure) time of the student, recorded by an "out" scan.
addColumnIfMissing('attendance', 'exit_time', 'exit_time TEXT');
// Messages live in sms_log; each row is one channel: 'sms'
// (modem / phone gateway) or 'whatsapp' (license add-on).
addColumnIfMissing('sms_log', 'channel', "channel TEXT NOT NULL DEFAULT 'sms'");
// WHO wrote the row's current reason: 'backend' (this PC's own
// modem/gateway attempt, or a creation-time note), 'device' (the
// phone app reported this failure itself), or NULL (no reason /
// reason cleared by a successful send). The phone app only ever
// sees reasons whose origin is 'device' - a backend complaint
// (e.g. "Phone gateway address is not set in Settings") must
// never appear on the phone as if the phone had failed.
addColumnIfMissing('sms_log', 'reason_origin', 'reason_origin TEXT');

// ---------- Student card codes ----------
// Every student owns a stable barcode code: STD-0001, STD-0002, …
// Derived from the student id, so it never changes and never
// collides. Runs on every start to backfill older records.
function cardCodeFor(id) {
  return `STD-${String(id).padStart(4, '0')}`;
}
function backfillCardCodes() {
  const rows = db.prepare("SELECT id FROM students WHERE card_code IS NULL OR card_code = ''").all();
  const upd = db.prepare('UPDATE students SET card_code = ? WHERE id = ?');
  for (const r of rows) upd.run(cardCodeFor(r.id), r.id);
}
backfillCardCodes();

// ---------- Teacher card codes ----------
// Same idea as students: TCH-0001, TCH-0002, … from the id.
function teacherCardCodeFor(id) {
  return `TCH-${String(id).padStart(4, '0')}`;
}
function backfillTeacherCardCodes() {
  const rows = db.prepare("SELECT id FROM teachers WHERE card_code IS NULL OR card_code = ''").all();
  const upd = db.prepare('UPDATE teachers SET card_code = ? WHERE id = ?');
  for (const r of rows) upd.run(teacherCardCodeFor(r.id), r.id);
}
backfillTeacherCardCodes();

// ---------- School-day helpers ----------
// School is open every day EXCEPT Friday.
function isFriday(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return false;
  return new Date(`${dateStr}T12:00:00`).getDay() === 5;
}
function isSchoolDay(dateStr) {
  return !isFriday(dateStr);
}
// All school days (non-Fridays) in a 'YYYY-MM' month, optionally
// only up to (and including) a given date.
function schoolDaysInMonth(month, upToDate) {
  const [y, m] = String(month).split('-').map(Number);
  if (!y || !m) return [];
  const daysInMonth = new Date(y, m, 0).getDate();
  const out = [];
  for (let d = 1; d <= daysInMonth; d += 1) {
    const ds = `${month}-${String(d).padStart(2, '0')}`;
    if (upToDate && ds > upToDate) break;
    if (isSchoolDay(ds)) out.push(ds);
  }
  return out;
}

// ---------- Fee helpers ----------
// ONE place for the fee math, used by the student detail page and
// the reports: a student's monthly fee is their own override when
// set, otherwise their class fee. "Expected" counts every month
// from the admission month through the current month (inclusive).
function monthsInclusive(fromMonth, toMonth) {
  const [y1, m1] = String(fromMonth || '').split('-').map(Number);
  const [y2, m2] = String(toMonth || '').split('-').map(Number);
  if (!y1 || !m1 || !y2 || !m2) return 0;
  const n = (y2 - y1) * 12 + (m2 - m1) + 1;
  return n > 0 ? n : 0;
}

function getFeeSummary(student, today) {
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(student.class_id) || {};
  const monthlyFee = student.monthly_fee !== null && student.monthly_fee !== undefined && student.monthly_fee !== ''
    ? Number(student.monthly_fee)
    : Number(cls.monthly_fee || 0);
  const todayStr = today || new Date().toISOString().slice(0, 10);
  const startRef = student.admission_date || student.created_at || todayStr;
  const months = monthsInclusive(String(startRef).slice(0, 7), todayStr.slice(0, 7));
  const expected = Math.round(months * monthlyFee * 100) / 100;
  const paidRow = db.prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM fee_payments WHERE student_id = ?').get(student.id);
  const paid = Math.round(Number(paidRow.total || 0) * 100) / 100;
  const payments = db.prepare('SELECT * FROM fee_payments WHERE student_id = ? ORDER BY pay_date DESC, id DESC').all(student.id);
  return {
    monthlyFee,
    classFee: Number(cls.monthly_fee || 0),
    feeOverridden: student.monthly_fee !== null && student.monthly_fee !== undefined && student.monthly_fee !== '',
    months,
    expected,
    paid,
    balance: Math.round((expected - paid) * 100) / 100,
    payments,
  };
}

// ---------- Salary helpers ----------
// Mirror of getFeeSummary for teachers: "expected" counts every
// month from the join month through the current month
// (inclusive), times the monthly salary; balance = expected − paid.
function getSalarySummary(teacher, today) {
  const monthlySalary = Number(teacher.monthly_salary || 0);
  const todayStr = today || new Date().toISOString().slice(0, 10);
  const startRef = teacher.join_date || teacher.created_at || todayStr;
  const months = monthsInclusive(String(startRef).slice(0, 7), todayStr.slice(0, 7));
  const expected = Math.round(months * monthlySalary * 100) / 100;
  const paidRow = db.prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM salary_payments WHERE teacher_id = ?').get(teacher.id);
  const paid = Math.round(Number(paidRow.total || 0) * 100) / 100;
  const payments = db.prepare('SELECT * FROM salary_payments WHERE teacher_id = ? ORDER BY pay_date DESC, id DESC').all(teacher.id);
  return {
    monthlySalary,
    months,
    expected,
    paid,
    balance: Math.round((expected - paid) * 100) / 100,
    payments,
  };
}

// ---------- App settings (school info, modem, SMS templates) ----------
const SETTING_DEFAULTS = {
  schoolName: 'Demo School',
  schoolPhone: '',
  schoolAddress: '',
  modemEnabled: '0',
  modemPort: '',
  modemBaud: '115200',
  // SMS sending mode: 'modem' (USB GSM modem, AT commands),
  // 'gateway' (the free SMS Gateway app on an Android phone -
  // the backend POSTs to the phone's local HTTP server and the
  // phone sends with its own SIM), or 'device' (the school's own
  // SMS Attendance Scanner phone app - the backend never sends,
  // rows wait queued for the phone to claim them). gatewayPass
  // is a secret: the settings API masks it and never sends it
  // back to the browser.
  smsMode: 'modem',
  gatewayUrl: '',
  gatewayUser: '',
  gatewayPass: '',
  smsLateEnabled: '1',
  // Parent-message templates are SPLIT BY CHANNEL. The classic
  // tpl* keys are the WHATSAPP wording (school name on its own
  // line - WhatsApp shows it nicely). The tpl*Sms keys further
  // down are the SMS wording: ONE single line, plain GSM-7
  // characters only, because a line break in the text made some
  // phones refuse the SMS entirely. Message creation picks the
  // template that matches the row's channel - an SMS row never
  // receives the two-line text.
  tplAbsent: '{school}\nAssalamu Alaikum. {name} ({class}) is absent from school today, {date}.',
  tplLate: '{school}\nAssalamu Alaikum. {name} ({class}) arrived late at school today, {date}.',
  // School hours + barcode-scan entry
  schoolStartTime: '07:30',
  schoolEndTime: '13:00',
  lateGraceMinutes: '15',
  entrySmsEnabled: '1',
  tplEntry: '{school}\nAssalamu Alaikum. {name} ({class}) has arrived at school today at {time}.',
  // Departure ("out" scan) messages to parents.
  exitSmsEnabled: '1',
  tplExit: '{school}\nAssalamu Alaikum. {name} ({class}) has left school today at {time}.',
  autoDetectOnStart: '1',
  // SMS-channel wording (single line - see the note above
  // smsLateEnabled). Existing installs pick these defaults up
  // automatically: getSettings() merges SETTING_DEFAULTS, and
  // adding new keys never alters any stored value.
  tplEntrySms: 'Assalamu Alaikum. {name} ({class}) has arrived at {school} today at {time}.',
  tplExitSms: 'Assalamu Alaikum. {name} ({class}) has left {school} today at {time}.',
  tplAbsentSms: 'Assalamu Alaikum. {name} ({class}) is absent from {school} today, {date}.',
  tplLateSms: 'Assalamu Alaikum. {name} ({class}) arrived late at {school} today, {date}.',
  // Cloud Sync (license add-on, feature 'cloudSync'). The app
  // pushes a snapshot of the whole database to a small cloud
  // server run by the provider. syncKey is a secret: the
  // settings API masks it and never sends it back to the
  // browser (same rule as gatewayPass). lastSyncAt /
  // lastSyncStatus are written by the sync runner itself.
  syncEnabled: '0',
  syncUrl: '',
  syncKey: '',
  lastSyncAt: '',
  lastSyncStatus: '',
  // WhatsApp messages (license add-on, feature 'whatsapp').
  // When '1', every parent SMS is ALSO sent as a WhatsApp
  // message to the same number - but only when the license
  // carries the feature and WhatsApp is connected.
  whatsappEnabled: '0',
};

function getSettings() {
  const out = { ...SETTING_DEFAULTS };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    if (row.key in out) out[row.key] = row.value;
  }
  return out;
}

function saveSettings(patch) {
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [k, v] of Object.entries(patch || {})) {
    if (k in SETTING_DEFAULTS) stmt.run(k, String(v));
  }
  return getSettings();
}

// ---------- Parent-message wording upgrade ----------
// The default templates were reworded (2026-12-09) to a shorter
// greeting-first format that always fits ONE GSM-7 SMS part.
// A STORED template is upgraded only when it is still exactly a
// previous default - i.e. the school never edited it (schools
// that saved Settings while the old wording was live have the
// old defaults stored verbatim). A customized template is the
// school's own text and is never touched. Runs on every start;
// the WHERE clause makes it an exact-match, idempotent no-op
// once upgraded.
const OLD_TEMPLATE_DEFAULTS = {
  tplAbsent: 'Dear parent, your child {name} ({class}) was ABSENT today {date}. Please contact {school}.',
  tplLate: 'Dear parent, your child {name} ({class}) was LATE today {date}. Please make sure they arrive on time. - {school}',
  tplEntry: 'Dear parent, {name} ({class}) entered school today at {time}. - {school}',
  tplExit: 'Dear parent, {name} ({class}) left school today at {time}. - {school}',
};
function upgradeTemplateDefaults() {
  const upd = db.prepare('UPDATE settings SET value = ? WHERE key = ? AND value = ?');
  for (const [key, oldText] of Object.entries(OLD_TEMPLATE_DEFAULTS)) {
    upd.run(SETTING_DEFAULTS[key], key, oldText);
  }
}
upgradeTemplateDefaults();

// ---------- Seed data (only on a completely fresh database) ----------
const { hashPassword } = require('./auth');

const userCount = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
if (userCount === 0) {
  db.prepare('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)')
    .run('admin', hashPassword('admin123'), 'admin');
}

const classCount = db.prepare('SELECT COUNT(*) AS n FROM classes').get().n;
if (classCount === 0) {
  const today = new Date().toISOString().slice(0, 10);
  // Admitted 3 months ago -> fees are expected for 4 months by now.
  const adm = new Date();
  adm.setDate(1);
  adm.setMonth(adm.getMonth() - 3);
  const admissionDate = adm.toISOString().slice(0, 10);

  const insClass = db.prepare('INSERT INTO classes (name, teacher, monthly_fee) VALUES (?, ?, ?)');
  const c1 = Number(insClass.run('Grade 1 - A', 'Ms. Fatima Rahimi', 500).lastInsertRowid);
  const c2 = Number(insClass.run('Grade 5 - B', 'Mr. Khalid Nazari', 800).lastInsertRowid);
  const c3 = Number(insClass.run('Grade 9 - A', 'Mr. Ahmad Sherzad', 1000).lastInsertRowid);

  const demoStudents = [
    // [name, classId, roll, parentName, parentPhone, gender, dob]
    ['Ahmad Ahmadi', c1, '1', 'Mohammad Ahmadi', '0700000001', 'male', '2017-03-14'],
    ['Fatima Nazari', c1, '2', 'Abdul Nazari', '0700000002', 'female', '2017-06-02'],
    ['Zainab Karimi', c1, '3', 'Hassan Karimi', '0700000003', 'female', '2016-11-25'],
    ['Bilal Osmani', c1, '4', 'Yusuf Osmani', '0700000004', 'male', '2017-01-19'],
    ['Maryam Hakimi', c2, '1', 'Nasir Hakimi', '0700000005', 'female', '2014-05-08'],
    ['Yusuf Rahimi', c2, '2', 'Farid Rahimi', '0700000006', 'male', '2014-09-17'],
    ['Aisha Siddiqi', c2, '3', 'Omar Siddiqi', '0700000007', 'female', '2013-12-30'],
    ['Tariq Azimi', c2, '4', 'Karim Azimi', '0700000008', 'male', '2014-04-11'],
    ['Soraya Popal', c3, '1', 'Jamil Popal', '0700000009', 'female', '2010-08-21'],
    ['Omar Farooq', c3, '2', 'Latif Farooq', '0700000010', 'male', '2010-02-15'],
    ['Nadia Wardak', c3, '3', 'Shir Wardak', '0700000011', 'female', '2011-01-05'],
    ['Hamid Barakzai', c3, '4', 'Gul Barakzai', '0700000012', 'male', '2010-10-09'],
    // A deliberately long name: the ID-card layout must fit it.
    ['Abdul Rahman Mohammad Jan Akhundzada', c3, '5', 'Mohammad Jan Akhundzada', '0700 000 013', 'male', '2010-06-17'],
  ];
  const insStudent = db.prepare(`INSERT INTO students
    (name, class_id, roll_no, parent_name, parent_phone, father_name, dob, gender, address, admission_date, card_code)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const ids = demoStudents.map(([n, c, r, p, ph, g, dob]) => {
    const id = Number(insStudent.run(n, c, r, p, ph, p, dob, g, 'Kabul, Afghanistan', admissionDate, '').lastInsertRowid);
    db.prepare('UPDATE students SET card_code = ? WHERE id = ?').run(cardCodeFor(id), id);
    return id;
  });

  // A couple of fee payments so the fee pages are not empty.
  const insFee = db.prepare('INSERT INTO fee_payments (student_id, amount, pay_date, note) VALUES (?, ?, ?, ?)');
  insFee.run(ids[0], 1000, admissionDate, 'First two months');
  insFee.run(ids[4], 2400, admissionDate, 'Three months paid');
  insFee.run(ids[8], 1000, admissionDate, '');

  // Today's attendance: mostly present (with entry times, as if
  // scanned at the gate), 2 absent, 1 late.
  const statusByIdx = { 1: 'absent', 6: 'absent', 9: 'late' };
  const entryByIdx = { 9: '07:58' };
  const insAtt = db.prepare('INSERT INTO attendance (student_id, att_date, status, entry_time) VALUES (?, ?, ?, ?)');
  ids.forEach((sid, i) => {
    const st = statusByIdx[i] || 'present';
    const entry = st === 'absent' ? null : (entryByIdx[i] || '07:1' + (i % 10));
    insAtt.run(sid, today, st, entry);
  });

  // Matching SMS log rows (queued - no modem is connected yet).
  const className = { [c1]: 'Grade 1 - A', [c2]: 'Grade 5 - B', [c3]: 'Grade 9 - A' };
  const insSms = db.prepare('INSERT INTO sms_log (student_id, phone, message, kind, status, reason, reason_origin) VALUES (?, ?, ?, ?, ?, ?, ?)');
  ids.forEach((sid, i) => {
    const st = statusByIdx[i];
    if (!st) return;
    const [name, classId, , , phone] = demoStudents[i];
    const msg = st === 'absent'
      ? `Assalamu Alaikum. ${name} (${className[classId]}) is absent from Demo School today, ${today}.`
      : `Assalamu Alaikum. ${name} (${className[classId]}) arrived late at Demo School today, ${today}.`;
    insSms.run(sid, phone, msg, st, 'queued', 'No modem connected', 'backend');
  });

  // Demo teachers (staff get cards + salary, like students get fees).
  const insTeacher = db.prepare(`INSERT INTO teachers
    (name, phone, subject, address, gender, dob, join_date, monthly_salary, card_code)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const demoTeachers = [
    // [name, phone, subject, gender, dob, monthly salary]
    ['Fatima Rahimi', '0700 100 001', 'Grade 1 Teacher', 'female', '1992-04-12', 12000],
    ['Khalid Nazari', '0700 100 002', 'Mathematics', 'male', '1988-09-03', 15000],
    ['Ahmad Sherzad', '0700 100 003', 'Science', 'male', '1990-01-27', 15000],
  ];
  const teacherIds = demoTeachers.map(([n, ph, sub, g, dob, sal]) => {
    const id = Number(insTeacher.run(n, ph, sub, 'Kabul, Afghanistan', g, dob, admissionDate, sal, '').lastInsertRowid);
    db.prepare('UPDATE teachers SET card_code = ? WHERE id = ?').run(teacherCardCodeFor(id), id);
    return id;
  });
  const insSal = db.prepare('INSERT INTO salary_payments (teacher_id, amount, pay_date, note) VALUES (?, ?, ?, ?)');
  insSal.run(teacherIds[0], 24000, admissionDate, 'First two months');
  insSal.run(teacherIds[1], 15000, admissionDate, '');
  // One teacher already scanned in today.
  db.prepare('INSERT INTO teacher_attendance (teacher_id, att_date, status, entry_time) VALUES (?, ?, ?, ?)')
    .run(teacherIds[0], today, 'present', '07:12');
}

// ---------- Automatic daily backup ----------
// On server start: if there is no backup for today yet, copy the
// database into data/backups/ and keep only the newest 14 files.
function dailyBackup() {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const dir = path.join(DATA_DIR, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `attendance-${today}.db`);
    if (!fs.existsSync(target)) {
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (_) { /* ignore */ }
      fs.copyFileSync(DB_PATH, target);
    }
    const files = fs.readdirSync(dir)
      .filter((f) => /^attendance-\d{4}-\d{2}-\d{2}\.db$/.test(f))
      .sort();
    while (files.length > 14) {
      const old = files.shift();
      try { fs.unlinkSync(path.join(dir, old)); } catch (_) { /* ignore */ }
    }
  } catch (e) {
    console.error('Daily backup failed:', e.message);
  }
}

module.exports = db;
module.exports.DB_PATH = DB_PATH;
module.exports.DATA_DIR = DATA_DIR;
module.exports.UPLOADS_DIR = UPLOADS_DIR;
module.exports.getSettings = getSettings;
module.exports.saveSettings = saveSettings;
module.exports.dailyBackup = dailyBackup;
module.exports.isFriday = isFriday;
module.exports.isSchoolDay = isSchoolDay;
module.exports.schoolDaysInMonth = schoolDaysInMonth;
module.exports.monthsInclusive = monthsInclusive;
module.exports.getFeeSummary = getFeeSummary;
module.exports.getSalarySummary = getSalarySummary;
module.exports.cardCodeFor = cardCodeFor;
module.exports.teacherCardCodeFor = teacherCardCodeFor;
module.exports.backfillCardCodes = backfillCardCodes;
module.exports.backfillTeacherCardCodes = backfillTeacherCardCodes;
