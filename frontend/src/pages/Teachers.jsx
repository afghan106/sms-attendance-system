import React, { useEffect, useRef, useState } from 'react';
import { api, photoUrl, thisMonth, fileToDownscaledDataUrl } from '../http';
import { useSettings } from '../settings';
import { ErrorBox, Modal, Field, StatusPill, Avatar, TeacherCard, TeacherPrintArea } from '../components';

// Teachers mirror the student system: list + add/edit, a
// detail page with the ID card, attendance history (entry AND
// exit times), and salary (expected vs paid, like student fees).

const EMPTY = {
  name: '', phone: '', subject: '', address: '', gender: '', dob: '', join_date: '', monthly_salary: '',
};

export function TeacherFormModal({ initial, onClose, onSaved }) {
  const { t } = useSettings();
  const [form, setForm] = useState(() => (initial && initial.id ? {
    name: initial.name, phone: initial.phone || '', subject: initial.subject || '',
    address: initial.address || '', gender: initial.gender || '', dob: initial.dob || '',
    join_date: initial.join_date || '',
    monthly_salary: initial.monthly_salary === null || initial.monthly_salary === undefined ? '' : initial.monthly_salary,
  } : { ...EMPTY }));
  const [photoData, setPhotoData] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef(null);

  const pickPhoto = async (file) => {
    if (!file) return;
    try { setPhotoData(await fileToDownscaledDataUrl(file)); }
    catch (_) { setError(t('photoBad')); }
  };

  const save = async () => {
    setBusy(true); setError('');
    try {
      const body = {
        ...form,
        monthly_salary: form.monthly_salary === '' ? 0 : Number(form.monthly_salary),
      };
      if (photoData !== undefined) body.photo = photoData;
      if (initial && initial.id) await api.put(`/api/teachers/${initial.id}`, body);
      else await api.post('/api/teachers', body);
      onSaved();
    } catch (e) { setError(e.message); }
    setBusy(false);
  };

  const photoPreview = photoData !== undefined
    ? (photoData ? photoData : '')
    : (initial && initial.photo ? photoUrl(initial.photo) : '');

  return (
    <Modal title={initial && initial.id ? t('editTeacher') : t('addTeacher')} onClose={onClose}
      onSubmit={save} busy={busy}>
      <ErrorBox error={error} />
      <Field label={t('teacherPhoto')}>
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
      <Field label={t('colName')}>
        <input className="form-control" value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })} required autoFocus />
      </Field>
      <div className="row">
        <div className="col-6">
          <Field label={`${t('colPhone')} *`}>
            <input className="form-control" value={form.phone} placeholder={t('parentPhonePh')} dir="ltr"
              onChange={(e) => setForm({ ...form, phone: e.target.value })} required />
          </Field>
        </div>
        <div className="col-6">
          <Field label={t('subject')}>
            <input className="form-control" value={form.subject}
              onChange={(e) => setForm({ ...form, subject: e.target.value })} />
          </Field>
        </div>
      </div>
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
          <Field label={t('joinDate')}>
            <input type="date" className="form-control" value={form.join_date}
              onChange={(e) => setForm({ ...form, join_date: e.target.value })} />
          </Field>
        </div>
        <div className="col-6">
          <Field label={t('monthlySalary')}>
            <input type="number" min="0" step="any" className="form-control" value={form.monthly_salary}
              onChange={(e) => setForm({ ...form, monthly_salary: e.target.value })} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}

export default function TeachersPage({ go }) {
  const { t } = useSettings();
  const [teachers, setTeachers] = useState([]);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);
  const [school, setSchool] = useState({ name: '', phone: '', address: '' });
  const [printingAll, setPrintingAll] = useState(false);

  const load = async () => {
    try {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      setTeachers(await api.get(`/api/teachers?${params}`));
    } catch (e) { setError(e.message); }
  };
  useEffect(() => { load(); }, [q]);
  useEffect(() => {
    api.get('/api/settings').then((s) => setSchool({
      name: s.schoolName || '', phone: s.schoolPhone || '', address: s.schoolAddress || '',
    })).catch(() => {});
  }, []);

  const del = async (x) => {
    if (!window.confirm(t('confirmDelete'))) return;
    try { await api.del(`/api/teachers/${x.id}`); load(); }
    catch (e) { setError(e.message); }
  };

  const printAll = () => {
    setPrintingAll(true);
    setTimeout(() => { window.print(); setPrintingAll(false); }, 80);
  };

  return (
    <div>
      <div className="d-flex align-items-center mb-3 flex-wrap gap-2">
        <h4 className="mb-0 me-auto">👩‍🏫 {t('teachers')}</h4>
        <button className="btn btn-outline-primary" onClick={printAll} disabled={!teachers.length}>🖨 {t('printCards')}</button>
        <button className="btn btn-app" onClick={() => setEditing({})}>➕ {t('addTeacher')}</button>
      </div>
      <div className="row g-2 mb-3">
        <div className="col-md-6">
          <input className="form-control" placeholder={`🔎 ${t('searchPh')}`} value={q}
            onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      <ErrorBox error={error} />
      <div className="card p-0 overflow-hidden">
        <div className="table-responsive">
          <table className="table table-hover mb-0 align-middle">
            <thead><tr>
              <th></th><th>{t('colName')}</th><th>{t('subject')}</th>
              <th>{t('colCard')}</th><th>{t('colPhone')}</th><th>{t('monthlySalary')}</th><th></th>
            </tr></thead>
            <tbody>
              {teachers.map((x) => (
                <tr key={x.id} className="clickable-row" onClick={() => go({ name: 'teacher', id: x.id })}>
                  <td><Avatar student={x} size={36} /></td>
                  <td><b>{x.name}</b></td>
                  <td>{x.subject || '—'}</td>
                  <td className="font-monospace">{x.card_code}</td>
                  <td dir="ltr">{x.phone}</td>
                  <td>{x.monthly_salary || 0}</td>
                  <td className="text-end" onClick={(e) => e.stopPropagation()}>
                    <button className="btn btn-sm btn-outline-secondary me-1" onClick={() => setEditing(x)}>{t('editBtn')}</button>
                    <button className="btn btn-sm btn-outline-danger" onClick={() => del(x)}>{t('deleteBtn')}</button>
                  </td>
                </tr>
              ))}
              {teachers.length === 0 && <tr><td colSpan="7" className="text-muted text-center py-3">{t('noTeachers')}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {editing && (
        <TeacherFormModal initial={editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }} />
      )}
      {printingAll && <TeacherPrintArea teachers={teachers} school={school} />}
    </div>
  );
}

export function TeacherDetailPage({ id, go }) {
  const { t } = useSettings();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [month, setMonth] = useState(thisMonth());
  const [school, setSchool] = useState({ name: '', phone: '', address: '' });
  const [printing, setPrinting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [payForm, setPayForm] = useState({ amount: '', date: '', note: '' });
  const [payBusy, setPayBusy] = useState(false);
  const [payMsg, setPayMsg] = useState('');

  const load = async () => {
    try { setData(await api.get(`/api/teachers/${id}?month=${month}`)); }
    catch (e) { setError(e.message); }
  };
  useEffect(() => { load(); }, [id, month]);
  useEffect(() => {
    api.get('/api/settings').then((s) => setSchool({
      name: s.schoolName || '', phone: s.schoolPhone || '', address: s.schoolAddress || '',
    })).catch(() => {});
  }, []);

  if (!data) return <div>{error ? <ErrorBox error={error} /> : t('loading')}</div>;
  const x = data.teacher;
  const st = data.stats;
  const salary = data.salary || { monthlySalary: 0, expected: 0, paid: 0, balance: 0, payments: [] };

  const printCard = () => {
    setPrinting(true);
    setTimeout(() => { window.print(); setPrinting(false); }, 80);
  };

  const addPayment = async (e) => {
    e.preventDefault();
    setPayBusy(true); setError(''); setPayMsg('');
    try {
      const updated = await api.post(`/api/teachers/${id}/salary`, {
        amount: Number(payForm.amount), date: payForm.date || undefined, note: payForm.note,
      });
      setData((d) => ({ ...d, salary: updated }));
      setPayForm({ amount: '', date: '', note: '' });
      setPayMsg(t('paymentAdded'));
    } catch (err) { setError(err.message); }
    setPayBusy(false);
  };

  const delPayment = async (p) => {
    if (!window.confirm(t('confirmDelete'))) return;
    try {
      const r = await api.del(`/api/salary-payments/${p.id}`);
      if (r.salary) setData((d) => ({ ...d, salary: r.salary }));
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
      <button className="btn btn-outline-secondary btn-sm mb-3" onClick={() => go({ name: 'teachers' })}>{t('backBtn')}</button>
      <ErrorBox error={error} />

      <div className="card p-3 mb-3">
        <div className="d-flex align-items-center gap-3 flex-wrap mb-3">
          <Avatar student={x} size={76} />
          <div className="me-auto">
            <h4 className="mb-0">👩‍🏫 {x.name}</h4>
            <div className="text-muted">{x.subject || ''} · <span className="font-monospace">{x.card_code}</span></div>
          </div>
          <button className="btn btn-outline-primary" onClick={() => setEditing(true)}>{t('editBtn')}</button>
          <button className="btn btn-app" onClick={printCard}>🖨 {t('printCard')}</button>
        </div>
        <div className="row">
          {detailRow(t('colPhone'), x.phone)}
          {detailRow(t('subject'), x.subject)}
          {detailRow(t('dob'), x.dob)}
          {detailRow(t('gender'), x.gender ? t(x.gender) : '')}
          {detailRow(t('address'), x.address)}
          {detailRow(t('joinDate'), x.join_date)}
          {detailRow(t('monthlySalary'), x.monthly_salary)}
          {detailRow(t('colCard'), x.card_code)}
        </div>
        <div className="mt-2">
          <TeacherCard teacher={x} school={school} />
          <div className="text-muted small text-center mt-2">🖨 {t('printHint')}</div>
        </div>
      </div>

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

      <div className="card p-3 mb-3">
        <h6 className="mb-3">💰 {t('salaryTitle')}</h6>
        <div className="row g-3 mb-3">
          <div className="col-6 col-md-3"><div className="stat-label">{t('monthlySalary')}</div><div className="fs-5 fw-bold">{salary.monthlySalary}</div></div>
          <div className="col-6 col-md-3"><div className="stat-label">{t('feeExpected')} ({salary.months} {t('monthsWord')})</div><div className="fs-5 fw-bold">{salary.expected}</div></div>
          <div className="col-6 col-md-3"><div className="stat-label">{t('feePaid')}</div><div className="fs-5 fw-bold text-success">{salary.paid}</div></div>
          <div className="col-6 col-md-3"><div className="stat-label">{t('feeBalance')}</div><div className={`fs-5 fw-bold ${salary.balance > 0 ? 'text-danger' : 'text-success'}`}>{salary.balance}</div></div>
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
              {(salary.payments || []).map((p) => (
                <tr key={p.id}>
                  <td>{p.pay_date}</td><td><b>{p.amount}</b></td><td>{p.note || '—'}</td>
                  <td className="text-end">
                    <button className="btn btn-sm btn-outline-danger" onClick={() => delPayment(p)}>{t('deleteBtn')}</button>
                  </td>
                </tr>
              ))}
              {(!salary.payments || salary.payments.length === 0) && (
                <tr><td colSpan="4" className="text-muted text-center py-3">{t('noPayments')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {printing && <TeacherPrintArea teachers={[x]} school={school} />}
      {editing && (
        <TeacherFormModal initial={x}
          onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); load(); }} />
      )}
    </div>
  );
}
