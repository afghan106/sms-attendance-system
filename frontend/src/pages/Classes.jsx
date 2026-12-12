import React, { useEffect, useState } from 'react';
import { api } from '../http';
import { useSettings } from '../settings';
import { ErrorBox, Modal, Field, PrintArea } from '../components';

export default function ClassesPage({ go }) {
  const { t } = useSettings();
  const [classes, setClasses] = useState([]);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null); // null=closed, {}=new, row=edit
  const [form, setForm] = useState({ name: '', teacher: '', monthly_fee: '' });
  const [busy, setBusy] = useState(false);
  const [school, setSchool] = useState({ name: '', phone: '', address: '' });
  const [printStudents, setPrintStudents] = useState(null);

  const load = async () => {
    try { setClasses(await api.get('/api/classes')); }
    catch (e) { setError(e.message); }
  };
  useEffect(() => { load(); }, []);
  useEffect(() => {
    api.get('/api/settings').then((s) => setSchool({
      name: s.schoolName || '', phone: s.schoolPhone || '', address: s.schoolAddress || '',
    })).catch(() => {});
  }, []);

  const openNew = () => { setForm({ name: '', teacher: '', monthly_fee: '' }); setEditing({}); };
  const openEdit = (c) => { setForm({ name: c.name, teacher: c.teacher, monthly_fee: c.monthly_fee || '' }); setEditing(c); };

  const save = async () => {
    setBusy(true); setError('');
    try {
      const body = { ...form, monthly_fee: form.monthly_fee === '' ? 0 : Number(form.monthly_fee) };
      if (editing.id) await api.put(`/api/classes/${editing.id}`, body);
      else await api.post('/api/classes', body);
      setEditing(null);
      load();
    } catch (e) { setError(e.message); }
    setBusy(false);
  };

  const printCards = async (c) => {
    try {
      const students = await api.get(`/api/students?class_id=${c.id}`);
      if (!students.length) { setError(t('noStudentsInClass')); return; }
      setPrintStudents(students);
      setTimeout(() => { window.print(); setPrintStudents(null); }, 120);
    } catch (e) { setError(e.message); }
  };

  const del = async (c) => {
    if (!window.confirm(t('confirmDelete'))) return;
    try { await api.del(`/api/classes/${c.id}`); load(); }
    catch (e) { setError(e.message); }
  };

  return (
    <div>
      <div className="d-flex align-items-center mb-1">
        <h4 className="mb-0 me-auto">🏫 {t('classes')}</h4>
        <button className="btn btn-app" onClick={openNew}>➕ {t('addClass')}</button>
      </div>
      <div className="text-muted small mb-3">🖨 {t('printHint')}</div>
      <ErrorBox error={error} />
      <div className="row g-3">
        {classes.map((c) => (
          <div key={c.id} className="col-md-6 col-lg-4">
            <div className="card p-3 h-100">
              <h5 className="mb-1">{c.name}</h5>
              <div className="text-muted small mb-2">👩‍🏫 {c.teacher || '—'}</div>
              <div className="mb-3">
                <span className="badge bg-primary">{c.student_count} {t('studentsInClass')}</span>{' '}
                <span className="badge bg-success">{t('monthlyFee')}: {c.monthly_fee || 0}</span>
              </div>
              <div className="d-flex gap-2 mt-auto flex-wrap">
                <button className="btn btn-sm btn-outline-primary" onClick={() => go({ name: 'attendance', classId: c.id })}>✅ {t('markAttendance')}</button>
                <button className="btn btn-sm btn-outline-primary" onClick={() => printCards(c)}>🖨 {t('printCards')}</button>
                <button className="btn btn-sm btn-outline-secondary" onClick={() => openEdit(c)}>{t('editBtn')}</button>
                <button className="btn btn-sm btn-outline-danger" onClick={() => del(c)}>{t('deleteBtn')}</button>
              </div>
            </div>
          </div>
        ))}
        {classes.length === 0 && <div className="text-muted px-3">{t('noClasses')}</div>}
      </div>

      {editing && (
        <Modal title={editing.id ? t('editClass') : t('addClass')} onClose={() => setEditing(null)}
          onSubmit={save} busy={busy}>
          <ErrorBox error={error} />
          <Field label={t('className')}>
            <input className="form-control" value={form.name} placeholder={t('classNamePh')}
              onChange={(e) => setForm({ ...form, name: e.target.value })} required autoFocus />
          </Field>
          <Field label={t('teacherName')}>
            <input className="form-control" value={form.teacher}
              onChange={(e) => setForm({ ...form, teacher: e.target.value })} />
          </Field>
          <Field label={t('monthlyFee')}>
            <input type="number" min="0" step="any" className="form-control" value={form.monthly_fee}
              onChange={(e) => setForm({ ...form, monthly_fee: e.target.value })} />
          </Field>
        </Modal>
      )}

      {printStudents && <PrintArea students={printStudents} school={school} />}
    </div>
  );
}
