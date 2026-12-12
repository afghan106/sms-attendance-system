import React, { useEffect, useRef, useState } from 'react';
import { api, photoUrl, thisMonth, fileToDownscaledDataUrl } from '../http';
import { useSettings } from '../settings';
import { ErrorBox, Modal, Field, StatusPill, SmsBadge, Avatar, StudentCard, PrintArea } from '../components';

const EMPTY = {
  name: '', class_id: '', roll_no: '', parent_name: '', parent_phone: '', parent_phone2: '',
  father_name: '', dob: '', gender: '', address: '', admission_date: '', monthly_fee: '',
};

// The add/edit student form as its own component, so the list
// page AND the student detail page share exactly one form
// (the detail page's Edit button uses it too).
// `initial` is {} for a new student or the student row to edit.
// Photos are DOWNSCALED in the browser before upload - a raw
// phone photo as base64 JSON overflowed the backend body limit
// and made the whole edit fail with "Server error" (point 1).
export function StudentFormModal({ initial, classes, onClose, onSaved }) {
  const { t } = useSettings();
  const [form, setForm] = useState(() => (initial && initial.id ? {
    name: initial.name, class_id: initial.class_id, roll_no: initial.roll_no || '',
    parent_name: initial.parent_name || '', parent_phone: initial.parent_phone || '',
    parent_phone2: initial.parent_phone2 || '',
    father_name: initial.father_name || '', dob: initial.dob || '', gender: initial.gender || '',
    address: initial.address || '', admission_date: initial.admission_date || '',
    monthly_fee: initial.monthly_fee === null || initial.monthly_fee === undefined ? '' : initial.monthly_fee,
  } : { ...EMPTY, class_id: (initial && initial.class_id) || (classes[0] && classes[0].id) || '' }));
  const [photoData, setPhotoData] = useState(undefined); // undefined = untouched
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef(null);

  const pickPhoto = async (file) => {
    if (!file) return;
    try {
      setPhotoData(await fileToDownscaledDataUrl(file));
    } catch (_) {
      setError(t('photoBad'));
    }
  };

  const save = async () => {
    setBusy(true); setError('');
    try {
      const body = {
        ...form,
        class_id: Number(form.class_id),
        monthly_fee: form.monthly_fee === '' ? null : Number(form.monthly_fee),
      };
      if (photoData !== undefined) body.photo = photoData;
      if (initial && initial.id) await api.put(`/api/students/${initial.id}`, body);
      else await api.post('/api/students', body);
      onSaved();
    } catch (e) { setError(e.message); }
    setBusy(false);
  };

  const photoPreview = photoData !== undefined
    ? (photoData ? photoData : '')
    : (initial && initial.photo ? photoUrl(initial.photo) : '');

  return (
    <Modal title={initial && initial.id ? t('editStudent') : t('addStudent')} onClose={onClose}
      onSubmit={save} busy={busy}>
      <ErrorBox error={error} />
      <Field label={t('photo')}>
        <div className="d-flex align-items-center gap-3">
          {photoPreview
            ? <img src={photoPreview} alt="" className="avatar-img" style={{ width: 64, height: 64 }} />
            : <Avatar student={initial && initial.id ? initial : { name: form.name || '?' }} size={64} />}
          <div>
            <button type="button" className="btn btn-outline-primary btn-sm me-2"
              onClick={() => fileRef.current && fileRef.current.click()}>{t('choosePhoto')}</button>
            {(photoPreview || photoData) && (
              <button type="button" className="btn btn-outline-danger btn-sm" onClick={() => setPhotoData('')}>{t('removePhoto')}</button>
            )}
            <input type="file" accept="image/*" ref={fileRef} style={{ display: 'none' }}
              onChange={(e) => { pickPhoto(e.target.files[0]); e.target.value = ''; }} />
          </div>
        </div>
      </Field>
      <Field label={t('studentName')}>
        <input className="form-control" value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })} required autoFocus />
      </Field>
      <div className="row">
        <div className="col-8">
          <Field label={t('colClass')}>
            <select className="form-select" value={form.class_id}
              onChange={(e) => setForm({ ...form, class_id: e.target.value })} required>
              <option value="">—</option>
              {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
        </div>
        <div className="col-4">
          <Field label={t('colRoll')}>
            <input className="form-control" value={form.roll_no}
              onChange={(e) => setForm({ ...form, roll_no: e.target.value })} />
          </Field>
        </div>
      </div>
      <div className="row">
        <div className="col-6">
          <Field label={t('fatherName')}>
            <input className="form-control" value={form.father_name}
              onChange={(e) => setForm({ ...form, father_name: e.target.value })} />
          </Field>
        </div>
        <div className="col-6">
          <Field label={t('parentName')}>
            <input className="form-control" value={form.parent_name}
              onChange={(e) => setForm({ ...form, parent_name: e.target.value })} />
          </Field>
        </div>
      </div>
      <Field label={`${t('parentPhone')} *`}>
        <input className="form-control" value={form.parent_phone} placeholder={t('parentPhonePh')} dir="ltr"
          onChange={(e) => setForm({ ...form, parent_phone: e.target.value })} required />
      </Field>
      <Field label={t('parentPhone2')}>
        <input className="form-control" value={form.parent_phone2} dir="ltr"
          onChange={(e) => setForm({ ...form, parent_phone2: e.target.value })} />
      </Field>
      <div className="row">
        <div className="col-6">
          <Field label={t('dob')}>
            <input type="date" className="form-control" value={form.dob}
              onChange={(e) => setForm({ ...form, dob: e.target.value })} />
          </Field>
        </div>
        <div className="col-6">
          <Field label={t('gender')}>
            <select className="form-select" value={form.gender}
              onChange={(e) => setForm({ ...form, gender: e.target.value })}>
              <option value="">—</option>
              <option value="male">{t('male')}</option>
              <option value="female">{t('female')}</option>
            </select>
          </Field>
        </div>
      </div>
      <Field label={t('address')}>
        <input className="form-control" value={form.address}
          onChange={(e) => setForm({ ...form, address: e.target.value })} />
      </Field>
      <div className="row">
        <div className="col-6">
          <Field label={t('admissionDate')}>
            <input type="date" className="form-control" value={form.admission_date}
              onChange={(e) => setForm({ ...form, admission_date: e.target.value })} />
          </Field>
        </div>
        <div className="col-6">
          <Field label={t('monthlyFeeStudent')}>
            <input type="number" min="0" step="any" className="form-control" value={form.monthly_fee}
              placeholder={t('monthlyFeeClassPh')}
              onChange={(e) => setForm({ ...form, monthly_fee: e.target.value })} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}

export default function StudentsPage({ go }) {
  const { t } = useSettings();
  const [students, setStudents] = useState([]);
  const [classes, setClasses] = useState([]);
  const [q, setQ] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);

  const load = async () => {
    try {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (classFilter) params.set('class_id', classFilter);
      setStudents(await api.get(`/api/students?${params}`));
    } catch (e) { setError(e.message); }
  };
  useEffect(() => { load(); }, [q, classFilter]);
  useEffect(() => { api.get('/api/classes').then(setClasses).catch(() => {}); }, []);

  const openNew = () => setEditing({ class_id: classFilter || '' });
  const openEdit = (s) => setEditing(s);

  const del = async (s) => {
    if (!window.confirm(t('confirmDelete'))) return;
    try { await api.del(`/api/students/${s.id}`); load(); }
    catch (e) { setError(e.message); }
  };

  return (
    <div>
      <div className="d-flex align-items-center mb-3 flex-wrap gap-2">
        <h4 className="mb-0 me-auto">🎒 {t('students')}</h4>
        <button className="btn btn-app" onClick={openNew}>➕ {t('addStudent')}</button>
      </div>
      <div className="row g-2 mb-3">
        <div className="col-md-6">
          <input className="form-control" placeholder={`🔎 ${t('searchPh')}`} value={q}
            onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="col-md-4">
          <select className="form-select" value={classFilter} onChange={(e) => setClassFilter(e.target.value)}>
            <option value="">{t('allClasses')}</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
      </div>
      <ErrorBox error={error} />
      <div className="card p-0 overflow-hidden">
        <div className="table-responsive">
          <table className="table table-hover mb-0 align-middle">
            <thead><tr>
              <th></th><th>{t('colName')}</th><th>{t('colClass')}</th><th>{t('colRoll')}</th>
              <th>{t('colCard')}</th><th>{t('colParent')}</th><th>{t('colPhone')}</th><th></th>
            </tr></thead>
            <tbody>
              {students.map((s) => (
                <tr key={s.id} className="clickable-row" onClick={() => go({ name: 'student', id: s.id })}>
                  <td><Avatar student={s} size={36} /></td>
                  <td><b>{s.name}</b></td>
                  <td>{s.class_name}</td>
                  <td>{s.roll_no || '—'}</td>
                  <td className="font-monospace">{s.card_code}</td>
                  <td>{s.parent_name || '—'}</td>
                  <td dir="ltr">{s.parent_phone}</td>
                  <td className="text-end" onClick={(e) => e.stopPropagation()}>
                    <button className="btn btn-sm btn-outline-secondary me-1" onClick={() => openEdit(s)}>{t('editBtn')}</button>
                    <button className="btn btn-sm btn-outline-danger" onClick={() => del(s)}>{t('deleteBtn')}</button>
                  </td>
                </tr>
              ))}
              {students.length === 0 && <tr><td colSpan="8" className="text-muted text-center py-3">{t('noStudents')}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {editing && (
        <StudentFormModal initial={editing} classes={classes}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }} />
      )}
    </div>
  );
}

export function StudentDetailPage({ id, go }) {
  const { t } = useSettings();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [month, setMonth] = useState(thisMonth());
  const [school, setSchool] = useState({ name: '', phone: '', address: '' });
  const [printing, setPrinting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [classes, setClasses] = useState([]);
  const [payForm, setPayForm] = useState({ amount: '', date: '', note: '' });
  const [payBusy, setPayBusy] = useState(false);
  const [payMsg, setPayMsg] = useState('');

  const load = async () => {
    try { setData(await api.get(`/api/students/${id}?month=${month}`)); }
    catch (e) { setError(e.message); }
  };
  useEffect(() => { load(); }, [id, month]);
  useEffect(() => { api.get('/api/classes').then(setClasses).catch(() => {}); }, []);
  useEffect(() => {
    api.get('/api/settings').then((s) => setSchool({
      name: s.schoolName || '', phone: s.schoolPhone || '', address: s.schoolAddress || '',
    })).catch(() => {});
  }, []);

  if (!data) return <div>{error ? <ErrorBox error={error} /> : t('loading')}</div>;
  const s = data.student;
  const st = data.stats;
  const fees = data.fees || { monthlyFee: 0, expected: 0, paid: 0, balance: 0, payments: [] };

  const printCard = () => {
    setPrinting(true);
    setTimeout(() => { window.print(); setPrinting(false); }, 80);
  };

  const addPayment = async (e) => {
    e.preventDefault();
    setPayBusy(true); setError(''); setPayMsg('');
    try {
      const updated = await api.post(`/api/students/${id}/fees`, {
        amount: Number(payForm.amount), date: payForm.date || undefined, note: payForm.note,
      });
      setData((d) => ({ ...d, fees: updated }));
      setPayForm({ amount: '', date: '', note: '' });
      setPayMsg(t('paymentAdded'));
    } catch (err) { setError(err.message); }
    setPayBusy(false);
  };

  const delPayment = async (p) => {
    if (!window.confirm(t('confirmDelete'))) return;
    try {
      const r = await api.del(`/api/fee-payments/${p.id}`);
      if (r.fees) setData((d) => ({ ...d, fees: r.fees }));
    } catch (err) { setError(err.message); }
  };

  const detailRow = (label, value) => (
    <div className="col-6 col-md-4 mb-2">
      <div className="stat-label">{label}</div>
      <div><b>{value || '—'}</b></div>
    </div>
  );

  return (
    <div>
      <button className="btn btn-outline-secondary btn-sm mb-3" onClick={() => go({ name: 'students' })}>{t('backBtn')}</button>
      <ErrorBox error={error} />

      {/* ---------- Details + ID card ---------- */}
      <div className="card p-3 mb-3">
        <div className="d-flex align-items-center gap-3 flex-wrap mb-3">
          <Avatar student={s} size={76} />
          <div className="me-auto">
            <h4 className="mb-0">🎒 {s.name}</h4>
            <div className="text-muted">{s.class_name} · {t('colRoll')}: {s.roll_no || '—'} · <span className="font-monospace">{s.card_code}</span></div>
          </div>
          <button className="btn btn-outline-primary" onClick={() => setEditing(true)}>{t('editBtn')}</button>
          <button className="btn btn-app" onClick={printCard}>🖨 {t('printCard')}</button>
        </div>
        <div className="row">
          {detailRow(t('fatherName'), s.father_name)}
          {detailRow(t('colParent'), s.parent_name)}
          {detailRow(t('colPhone'), s.parent_phone)}
          {detailRow(t('colPhone2'), s.parent_phone2)}
          {detailRow(t('dob'), s.dob)}
          {detailRow(t('gender'), s.gender ? t(s.gender) : '')}
          {detailRow(t('address'), s.address)}
          {detailRow(t('admissionDate'), s.admission_date)}
          {detailRow(t('colCard'), s.card_code)}
        </div>
        <div className="mt-2">
          <StudentCard student={s} school={school} />
          <div className="text-muted small text-center mt-2">🖨 {t('printHint')}</div>
        </div>
      </div>

      {/* ---------- Attendance summary + history ---------- */}
      <div className="card p-3 mb-3">
        <div className="row g-3">
          <div className="col-6 col-md-3"><div className="stat-label">{t('colPercent')}</div><div className="fs-4 fw-bold">{st.percent}%</div></div>
          <div className="col-6 col-md-3"><div className="stat-label">{t('colPresent')}</div><div className="fs-4 fw-bold text-success">{st.present}</div></div>
          <div className="col-6 col-md-3"><div className="stat-label">{t('colAbsent')}</div><div className="fs-4 fw-bold text-danger">{st.absent}</div></div>
          <div className="col-6 col-md-3"><div className="stat-label">{t('colLate')}</div><div className="fs-4 fw-bold text-warning">{st.late}</div></div>
        </div>
        <div className="bar-track mt-2"><div className="bar-fill" style={{ width: `${st.percent}%` }}></div></div>
        <div className="d-flex align-items-center gap-2 mt-3 mb-2 flex-wrap">
          <h6 className="mb-0 me-auto">{t('attendanceHistory')}</h6>
          <label className="form-label mb-0">{t('monthLabel')}</label>
          <input type="month" className="form-control" style={{ width: 170 }} value={month}
            onChange={(e) => setMonth(e.target.value)} />
        </div>
        <div className="table-responsive">
          <table className="table table-sm mb-0 align-middle">
            <thead><tr><th>{t('colDate')}</th><th>{t('colStatus')}</th><th>{t('entryTime')}</th><th>{t('exitTime')}</th></tr></thead>
            <tbody>
              {data.history.map((h) => (
                <tr key={h.id}>
                  <td>{h.att_date}</td>
                  <td><StatusPill status={h.status} /></td>
                  <td>{h.entry_time || '—'}</td>
                  <td>{h.exit_time || '—'}</td>
                </tr>
              ))}
              {data.history.length === 0 && <tr><td colSpan="4" className="text-muted text-center py-3">{t('noReportData')}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {/* ---------- Fees ---------- */}
      <div className="card p-3 mb-3">
        <h6 className="mb-3">💰 {t('feesTitle')}</h6>
        <div className="row g-3 mb-3">
          <div className="col-6 col-md-3"><div className="stat-label">{t('monthlyFee')}</div><div className="fs-5 fw-bold">{fees.monthlyFee}{fees.feeOverridden ? '' : ` (${t('classFee')})`}</div></div>
          <div className="col-6 col-md-3"><div className="stat-label">{t('feeExpected')} ({fees.months} {t('monthsWord')})</div><div className="fs-5 fw-bold">{fees.expected}</div></div>
          <div className="col-6 col-md-3"><div className="stat-label">{t('feePaid')}</div><div className="fs-5 fw-bold text-success">{fees.paid}</div></div>
          <div className="col-6 col-md-3"><div className="stat-label">{t('feeBalance')}</div><div className={`fs-5 fw-bold ${fees.balance > 0 ? 'text-danger' : 'text-success'}`}>{fees.balance}</div></div>
        </div>
        <form onSubmit={addPayment} className="row g-2 align-items-end mb-3">
          <div className="col-6 col-md-3">
            <label className="form-label">{t('amount')}</label>
            <input type="number" min="0" step="any" className="form-control" required value={payForm.amount}
              onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} />
          </div>
          <div className="col-6 col-md-3">
            <label className="form-label">{t('colDate')}</label>
            <input type="date" className="form-control" value={payForm.date}
              onChange={(e) => setPayForm({ ...payForm, date: e.target.value })} />
          </div>
          <div className="col-12 col-md-4">
            <label className="form-label">{t('note')}</label>
            <input className="form-control" value={payForm.note}
              onChange={(e) => setPayForm({ ...payForm, note: e.target.value })} />
          </div>
          <div className="col-12 col-md-2">
            <button className="btn btn-app w-100" disabled={payBusy}>{t('addPayment')}</button>
          </div>
        </form>
        {payMsg && <div className="alert alert-success py-2">{payMsg}</div>}
        <div className="table-responsive">
          <table className="table table-sm mb-0 align-middle">
            <thead><tr><th>{t('colDate')}</th><th>{t('amount')}</th><th>{t('note')}</th><th></th></tr></thead>
            <tbody>
              {(fees.payments || []).map((p) => (
                <tr key={p.id}>
                  <td>{p.pay_date}</td><td><b>{p.amount}</b></td><td>{p.note || '—'}</td>
                  <td className="text-end">
                    <button className="btn btn-sm btn-outline-danger" onClick={() => delPayment(p)}>{t('deleteBtn')}</button>
                  </td>
                </tr>
              ))}
              {(!fees.payments || fees.payments.length === 0) && (
                <tr><td colSpan="4" className="text-muted text-center py-3">{t('noPayments')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ---------- SMS history ---------- */}
      <div className="card p-3">
        <h6 className="mb-3">✉️ {t('smsHistory')}</h6>
        {(data.smsHistory || []).map((m) => (
          <div key={m.id} className="border-bottom py-2">
            <div className="d-flex justify-content-between gap-2 flex-wrap">
              <span className="small text-muted">{String(m.created_at).slice(0, 16)} · <span dir="ltr">{m.phone}</span></span>
              <SmsBadge status={m.status} />
            </div>
            <div>{m.message}</div>
            {m.reason && <div className="small text-muted">{m.reason}</div>}
          </div>
        ))}
        {(!data.smsHistory || data.smsHistory.length === 0) && <div className="text-muted">{t('noSmsYet')}</div>}
      </div>

      {printing && <PrintArea students={[s]} school={school} />}
      {editing && (
        <StudentFormModal initial={s} classes={classes}
          onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); load(); }} />
      )}
    </div>
  );
}
