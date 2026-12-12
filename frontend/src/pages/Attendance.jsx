import React, { useEffect, useState } from 'react';
import { api, todayISO } from '../http';
import { useSettings } from '../settings';
import { ErrorBox } from '../components';

export default function AttendancePage({ initialClassId }) {
  const { t } = useSettings();
  const [classes, setClasses] = useState([]);
  const [classId, setClassId] = useState(initialClassId || '');
  const [date, setDate] = useState(todayISO());
  const [students, setStudents] = useState([]);
  const [marks, setMarks] = useState({}); // student_id -> status
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get('/api/classes').then((cs) => {
      setClasses(cs);
      if (!initialClassId && cs.length) setClassId(cs[0].id);
    }).catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!classId || !date) return;
    setMsg('');
    api.get(`/api/attendance?class_id=${classId}&date=${date}`)
      .then((r) => {
        setStudents(r.students);
        const m = {};
        for (const s of r.students) m[s.id] = s.status;
        setMarks(m);
      })
      .catch((e) => setError(e.message));
  }, [classId, date]);

  const setAll = (status) => {
    const m = {};
    for (const s of students) m[s.id] = status;
    setMarks(m);
  };

  const counts = { present: 0, absent: 0, late: 0 };
  for (const s of students) counts[marks[s.id] || 'present'] += 1;

  const save = async () => {
    setBusy(true); setError(''); setMsg('');
    try {
      const records = students.map((s) => ({ student_id: s.id, status: marks[s.id] || 'present' }));
      const r = await api.post('/api/attendance', { class_id: Number(classId), date, records });
      const smsNote = r.sms && r.sms.length
        ? ` ${t('smsWillSend')} ${r.sms.map((x) => `${x.kind}→${x.status}`).join(', ')}`
        : '';
      setMsg(t('attendanceSaved') + smsNote);
    } catch (e) { setError(e.message); }
    setBusy(false);
  };

  const btn = (s, status, cls, label) => (
    <button type="button"
      className={`btn btn-sm att-btn ${marks[s.id] === status ? cls : 'btn-outline-secondary'}`}
      onClick={() => setMarks({ ...marks, [s.id]: status })}>
      {label}
    </button>
  );

  return (
    <div>
      <h4 className="mb-3">✅ {t('markTitle')}</h4>
      <div className="row g-2 mb-3">
        <div className="col-md-5">
          <label className="form-label">{t('chooseClass')}</label>
          <select className="form-select" value={classId} onChange={(e) => setClassId(e.target.value)}>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.student_count})</option>)}
          </select>
        </div>
        <div className="col-md-3">
          <label className="form-label">{t('chooseDate')}</label>
          <input type="date" className="form-control" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="col-md-4 d-flex align-items-end gap-2">
          <button className="btn btn-outline-success" onClick={() => setAll('present')}>{t('markAllPresent')}</button>
          <span className="badge bg-success">{counts.present} {t('stPresent')}</span>
          <span className="badge bg-danger">{counts.absent} {t('stAbsent')}</span>
          <span className="badge bg-warning text-dark">{counts.late} {t('stLate')}</span>
        </div>
      </div>
      <ErrorBox error={error} />
      {msg && <div className="alert alert-success py-2">{msg}</div>}
      <div className="card p-0 overflow-hidden mb-3">
        <div className="table-responsive">
          <table className="table table-hover mb-0">
            <thead><tr>
              <th style={{ width: 60 }}>{t('colRoll')}</th><th>{t('colStudent')}</th>
              <th>{t('colPhone')}</th><th style={{ width: 300 }}>{t('colStatus')}</th>
            </tr></thead>
            <tbody>
              {students.map((s) => (
                <tr key={s.id} className="att-row">
                  <td>{s.roll_no || '—'}</td>
                  <td><b>{s.name}</b><div className="text-muted small">{s.parent_name}</div></td>
                  <td dir="ltr">{s.parent_phone}</td>
                  <td>
                    <div className="btn-group">
                      {btn(s, 'present', 'btn-success', `✅ ${t('stPresent')}`)}
                      {btn(s, 'absent', 'btn-danger', `❌ ${t('stAbsent')}`)}
                      {btn(s, 'late', 'btn-warning', `⏰ ${t('stLate')}`)}
                    </div>
                  </td>
                </tr>
              ))}
              {students.length === 0 && <tr><td colSpan="4" className="text-muted text-center py-3">{t('noStudentsInClass')}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <button className="btn btn-app btn-lg" onClick={save} disabled={busy || students.length === 0}>
        {busy ? t('saving') : t('saveAttendance')}
      </button>
    </div>
  );
}
