import React, { useEffect, useState } from 'react';
import { api, apiUrl, getToken, todayISO } from '../http';
import { useSettings } from '../settings';
import { ErrorBox } from '../components';

// Reports for a chosen DATE RANGE (default: this month so
// far): per-class %, a daily summary table, teacher attendance,
// fees expected vs collected and salaries expected vs paid for
// the range, message counts by status and channel - plus the
// one-click full Excel export of the same range.
export default function ReportsPage({ go }) {
  const { t } = useSettings();
  const [from, setFrom] = useState(() => `${todayISO().slice(0, 7)}-01`);
  const [to, setTo] = useState(() => todayISO());
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    setData(null);
    api.get(`/api/reports?from=${from}&to=${to}`).then(setData).catch((e) => setError(e.message));
  }, [from, to]);

  const downloadExcel = async () => {
    setDownloading(true); setError('');
    try {
      const res = await fetch(apiUrl(`/api/reports/excel?from=${from}&to=${to}`), {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `school-report-${from}-to-${to}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (e) { setError(e.message); }
    setDownloading(false);
  };

  return (
    <div>
      <div className="d-flex align-items-center mb-3 flex-wrap gap-2">
        <h4 className="mb-0 me-auto">📈 {t('reportsTitle')}</h4>
        <label className="form-label mb-0">{t('rangeFrom')}</label>
        <input type="date" className="form-control" style={{ width: 170 }} value={from}
          onChange={(e) => setFrom(e.target.value)} />
        <label className="form-label mb-0">{t('rangeTo')}</label>
        <input type="date" className="form-control" style={{ width: 170 }} value={to}
          onChange={(e) => setTo(e.target.value)} />
        <button className="btn btn-app" onClick={downloadExcel} disabled={downloading}>
          {downloading ? t('loading') : t('exportExcel')}
        </button>
      </div>
      <ErrorBox error={error} />
      {!data ? <div>{t('loading')}</div> : (
        <>
          <div className="text-muted mb-3">{data.range.from} → {data.range.to} · {data.schoolDays} {t('schoolDays')}{data.expectedSchoolDays ? ` · ${data.expectedSchoolDays} ${t('expectedSchoolDays')}` : ''}</div>

          <div className="row g-3 mb-3">
            <div className="col-lg-6">
              <div className="card p-3 h-100">
                <h6 className="mb-3">💰 {t('feesRangeTitle')}</h6>
                <div className="row">
                  <div className="col-6"><div className="stat-label">{t('expectedShort')}</div><div className="fs-5 fw-bold">{data.feesRange.expected}</div></div>
                  <div className="col-6"><div className="stat-label">{t('collectedShort')}</div><div className="fs-5 fw-bold text-success">{data.feesRange.collected}</div></div>
                </div>
              </div>
            </div>
            <div className="col-lg-6">
              <div className="card p-3 h-100">
                <h6 className="mb-3">💰 {t('salariesRangeTitle')}</h6>
                <div className="row">
                  <div className="col-6"><div className="stat-label">{t('expectedShort')}</div><div className="fs-5 fw-bold">{data.salariesRange.expected}</div></div>
                  <div className="col-6"><div className="stat-label">{t('paidShort')}</div><div className="fs-5 fw-bold text-success">{data.salariesRange.paid}</div></div>
                </div>
              </div>
            </div>
          </div>

          {data.fees && (
            <div className="card p-3 mb-3">
              <h6 className="mb-3">💰 {t('feesTitle')} ({t('smsAll')})</h6>
              <div className="row g-3 mb-3">
                <div className="col-4"><div className="stat-label">{t('feeExpected')}</div><div className="fs-5 fw-bold">{data.fees.expected}</div></div>
                <div className="col-4"><div className="stat-label">{t('feePaid')}</div><div className="fs-5 fw-bold text-success">{data.fees.paid}</div></div>
                <div className="col-4"><div className="stat-label">{t('feeBalance')}</div><div className={`fs-5 fw-bold ${data.fees.balance > 0 ? 'text-danger' : 'text-success'}`}>{data.fees.balance}</div></div>
              </div>
              <div className="table-responsive">
                <table className="table table-sm mb-0 align-middle">
                  <thead><tr><th>{t('colClass')}</th><th>{t('feeExpected')}</th><th>{t('feePaid')}</th><th>{t('feeBalance')}</th></tr></thead>
                  <tbody>
                    {data.fees.byClass.map((r) => (
                      <tr key={r.class_id}>
                        <td><b>{r.class_name}</b></td><td>{r.expected}</td>
                        <td className="text-success">{r.paid}</td>
                        <td className={r.balance > 0 ? 'text-danger' : ''}>{r.balance}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="card p-3 mb-3">
            <h6 className="mb-3">{t('perClass')}</h6>
            <div className="table-responsive">
              <table className="table table-sm mb-0 align-middle">
                <thead><tr>
                  <th>{t('colClass')}</th><th>{t('colTeacher')}</th><th>{t('colStudent')}</th>
                  <th>{t('colPresent')}</th><th>{t('colAbsent')}</th><th>{t('colLate')}</th><th style={{ width: '28%' }}>{t('colPercent')}</th>
                </tr></thead>
                <tbody>
                  {data.perClass.map((c) => (
                    <tr key={c.id}>
                      <td><b>{c.name}</b></td>
                      <td>{c.teacher || '—'}</td>
                      <td>{c.students}</td>
                      <td className="text-success">{c.present}</td>
                      <td className="text-danger">{c.absent}</td>
                      <td className="text-warning">{c.late}</td>
                      <td>
                        <div className="d-flex align-items-center gap-2">
                          <div className="bar-track flex-grow-1"><div className="bar-fill" style={{ width: `${c.percent}%` }}></div></div>
                          <b>{c.percent}%</b>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {data.schoolDays === 0 && <tr><td colSpan="7" className="text-muted text-center py-3">{t('noReportData')}</td></tr>}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card p-3 mb-3">
            <h6 className="mb-3">🗓️ {t('dailySummary')}</h6>
            <div className="table-responsive">
              <table className="table table-sm mb-0 align-middle">
                <thead><tr>
                  <th>{t('colDate')}</th><th>{t('colPresent')}</th><th>{t('colAbsent')}</th><th>{t('colLate')}</th><th>{t('colPercent')}</th>
                </tr></thead>
                <tbody>
                  {(data.daily || []).map((d) => (
                    <tr key={d.date}>
                      <td>{d.date}</td>
                      <td className="text-success">{d.present}</td>
                      <td className="text-danger">{d.absent}</td>
                      <td className="text-warning">{d.late}</td>
                      <td><b>{d.percent}%</b></td>
                    </tr>
                  ))}
                  {(!data.daily || data.daily.length === 0) && <tr><td colSpan="5" className="text-muted text-center py-3">{t('noReportData')}</td></tr>}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card p-3 mb-3">
            <h6 className="mb-3">👩‍🏫 {t('teacherAttendanceTitle')}</h6>
            <div className="table-responsive">
              <table className="table table-sm mb-0 align-middle">
                <thead><tr>
                  <th>{t('colName')}</th><th>{t('subject')}</th><th>{t('colDays')}</th>
                  <th>{t('colPresent')}</th><th>{t('colAbsent')}</th><th>{t('colLate')}</th><th>{t('colPercent')}</th>
                </tr></thead>
                <tbody>
                  {(data.teacherSummary ? data.teacherSummary.rows : []).map((r) => (
                    <tr key={r.id} className="clickable-row" onClick={() => go({ name: 'teacher', id: r.id })}>
                      <td><b>{r.name}</b></td>
                      <td>{r.subject || '—'}</td>
                      <td>{r.days}</td>
                      <td className="text-success">{r.present}</td>
                      <td className="text-danger">{r.absent}</td>
                      <td className="text-warning">{r.late}</td>
                      <td><b>{r.percent}%</b></td>
                    </tr>
                  ))}
                  {data.teacherSummary && (
                    <tr className="fw-bold">
                      <td colSpan="2">{t('smsAll')}</td>
                      <td>{data.teacherSummary.totals.days}</td>
                      <td className="text-success">{data.teacherSummary.totals.present}</td>
                      <td className="text-danger">{data.teacherSummary.totals.absent}</td>
                      <td className="text-warning">{data.teacherSummary.totals.late}</td>
                      <td></td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="row g-3">
            <div className="col-lg-7">
              <div className="card p-3">
                <h6 className="mb-3">{t('mostAbsent')}</h6>
                {data.mostAbsent.map((r) => (
                  <div key={r.id} className="d-flex justify-content-between border-bottom py-2">
                    <button className="btn btn-link p-0 text-decoration-none" onClick={() => go({ name: 'student', id: r.id })}>
                      {r.name} <span className="text-muted">({r.class_name})</span>
                    </button>
                    <span><span className="badge bg-danger">{r.absent} {t('stAbsent')}</span>{' '}
                      <span className="badge bg-warning text-dark">{r.late} {t('stLate')}</span></span>
                  </div>
                ))}
                {data.mostAbsent.length === 0 && <div className="text-muted">{t('noReportData')}</div>}
              </div>
            </div>
            <div className="col-lg-5">
              <div className="card p-3">
                <h6 className="mb-3">✉️ {t('messagesByChannel')}</h6>
                {(data.smsByChannel || []).map((s) => (
                  <div key={`${s.channel}-${s.status}`} className="d-flex justify-content-between border-bottom py-2">
                    <span>{s.channel === 'whatsapp' ? t('channelWhatsapp') : t('channelSms')} · {s.status}</span><b>{s.n}</b>
                  </div>
                ))}
                {(!data.smsByChannel || data.smsByChannel.length === 0) && <div className="text-muted">{t('noReportData')}</div>}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
