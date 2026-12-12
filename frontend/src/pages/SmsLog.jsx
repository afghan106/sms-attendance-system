import React, { useEffect, useState } from 'react';
import { api } from '../http';
import { useSettings } from '../settings';
import { ErrorBox, SmsBadge } from '../components';

export default function SmsLogPage() {
  const { t } = useSettings();
  const [rows, setRows] = useState([]);
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [date, setDate] = useState('');
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [manual, setManual] = useState({ phone: '', message: '' });
  const [manualMsg, setManualMsg] = useState('');

  const load = async () => {
    try {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (channel) params.set('channel', channel);
      if (date) params.set('date', date);
      if (q) params.set('q', q);
      setRows(await api.get(`/api/sms?${params}`));
    } catch (e) { setError(e.message); }
  };
  useEffect(() => { load(); }, [status, channel, date, q]);

  const retry = async (row) => {
    setBusyId(row.id); setError('');
    try {
      const updated = await api.post(`/api/sms/${row.id}/retry`);
      setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, ...updated } : r)));
    } catch (e) { setError(e.message); }
    setBusyId(null);
  };

  const sendManual = async () => {
    setError(''); setManualMsg('');
    try {
      const r = await api.post('/api/sms/send', manual);
      setManual({ phone: '', message: '' });
      setManualMsg(`✔ ${r.status}${r.reason ? ` — ${r.reason}` : ''}`);
      load();
    } catch (e) { setError(e.message); }
  };

  return (
    <div>
      <h4 className="mb-3">✉️ {t('smsLogTitle')}</h4>
      <img src="/images/parent-sms.jpg" alt="" className="page-illustration mb-3" />
      <ErrorBox error={error} />

      <div className="card p-3 mb-3">
        <h6>{t('sendManual')}</h6>
        <div className="row g-2">
          <div className="col-md-3">
            <input className="form-control" placeholder={t('colPhone')} dir="ltr" value={manual.phone}
              onChange={(e) => setManual({ ...manual, phone: e.target.value })} />
          </div>
          <div className="col-md-7">
            <input className="form-control" placeholder={t('messagePh')} value={manual.message}
              onChange={(e) => setManual({ ...manual, message: e.target.value })} />
          </div>
          <div className="col-md-2">
            <button className="btn btn-app w-100" onClick={sendManual} disabled={!manual.phone || !manual.message}>{t('sendBtn')}</button>
          </div>
        </div>
        {manualMsg && <div className="text-success small mt-2">{manualMsg}</div>}
      </div>

      <div className="row g-2 mb-3">
        <div className="col-md-3">
          <select className="form-select" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{t('smsAll')} — {t('colStatus')}</option>
            <option value="sent">{t('smsSent')}</option>
            <option value="queued">{t('smsQueued')}</option>
            <option value="failed">{t('smsFailed')}</option>
          </select>
        </div>
        <div className="col-md-2">
          <select className="form-select" value={channel} onChange={(e) => setChannel(e.target.value)}>
            <option value="">{t('channelAll')}</option>
            <option value="sms">{t('channelSms')}</option>
            <option value="whatsapp">{t('channelWhatsapp')}</option>
          </select>
        </div>
        <div className="col-md-3">
          <input type="date" className="form-control" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="col-md-4">
          <input className="form-control" placeholder={`🔎 ${t('searchPh')}`} value={q}
            onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>

      <div className="card p-0 overflow-hidden">
        <div className="table-responsive">
          <table className="table table-hover mb-0 align-middle">
            <thead><tr>
              <th>{t('colDate')}</th><th>{t('colStudent')}</th><th>{t('colPhone')}</th>
              <th>{t('colMessage')}</th><th>{t('colStatus')}</th><th></th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="text-nowrap small">{String(r.created_at).slice(0, 16)}</td>
                  <td>{r.student_name || '—'}{r.class_name && <div className="text-muted small">{r.class_name}</div>}</td>
                  <td dir="ltr">{r.phone}</td>
                  <td className="small" style={{ minWidth: 220 }}>{r.message}
                    {r.reason && <div className="text-muted fst-italic">{r.reason}</div>}
                  </td>
                  <td>
                    <SmsBadge status={r.status} />
                    <div className="mt-1">
                      <span className={`badge ${r.channel === 'whatsapp' ? 'bg-success' : 'bg-secondary'}`}>
                        {r.channel === 'whatsapp' ? t('channelWhatsapp') : t('channelSms')}
                      </span>
                    </div>
                  </td>
                  <td className="text-end">
                    {r.status !== 'sent' && (
                      <button className="btn btn-sm btn-outline-primary text-nowrap" disabled={busyId === r.id}
                        onClick={() => retry(r)}>
                        {busyId === r.id ? '…' : t('retryBtn')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr><td colSpan="6" className="text-muted text-center py-4">{t('smsEmpty')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
