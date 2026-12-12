import React, { useEffect, useState } from 'react';
import { api } from '../http';
import { useSettings } from '../settings';
import { ErrorBox, SmsBadge } from '../components';

export default function DashboardPage({ go }) {
  const { t } = useSettings();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get('/api/dashboard').then(setData).catch((e) => setError(e.message));
  }, []);

  if (!data) return <div>{error ? <ErrorBox error={error} /> : t('loading')}</div>;
  const s = data.stats;

  const stat = (icon, label, value) => (
    <div className="col-6 col-lg-3">
      <div className="card stat-card p-3 h-100">
        <div className="stat-label">{icon} {label}</div>
        <div className="stat-value">{value}</div>
      </div>
    </div>
  );

  return (
    <div>
      <h4 className="mb-3">📊 {t('dashboard')} <span className="text-muted fs-6">— {data.today}</span></h4>
      <ErrorBox error={error} />

      <div className="welcome-banner mb-3" style={{ backgroundImage: 'url(/images/hero.jpg)' }}>
        <div className="shade">
          <h5 className="mb-1">👋 {t('welcomeTitle')}</h5>
          <div style={{ maxWidth: 520 }}>{t('welcomeText')}</div>
          <button className="btn btn-light btn-sm mt-2" onClick={() => go({ name: 'attendance' })}>✅ {t('markAttendance')}</button>
        </div>
      </div>

      <div className="row g-3 mb-3">
        {stat('✅', t('statPresent'), s.present)}
        {stat('❌', t('statAbsent'), s.absent)}
        {stat('⏰', t('statLate'), s.late)}
        {stat('📈', t('statPercent'), `${s.percentPresent}%`)}
        {stat('✉️', t('statSmsToday'), s.smsToday)}
        {stat('🗓️', t('statSmsMonth'), s.smsMonth)}
        {stat('🎒', t('statStudents'), s.totalStudents)}
        {stat('🏫', t('statClasses'), s.totalClasses)}
        {stat('👩‍🏫', t('statTeachersPresent'), `${s.teachersPresent || 0}/${s.totalTeachers || 0}`)}
      </div>
      {s.smsQueued > 0 && (
        <div className="alert alert-warning py-2">
          ⏳ {t('statSmsQueued')}: <b>{s.smsQueued}</b> — <button className="btn btn-link p-0" onClick={() => go({ name: 'sms' })}>{t('smsLog')}</button>
        </div>
      )}

      <div className="row g-3">
        <div className="col-lg-7">
          <div className="card p-3">
            <h6 className="mb-3">{t('lowTitle')}</h6>
            {data.lowAttendance.length === 0 && <div className="text-muted">{t('lowNone')}</div>}
            {data.lowAttendance.map((r) => (
              <div key={r.id} className="d-flex justify-content-between align-items-center border-bottom py-2">
                <button className="btn btn-link p-0 text-decoration-none" onClick={() => go({ name: 'student', id: r.id })}>
                  {r.name} <span className="text-muted">({r.class_name})</span>
                </button>
                <span>
                  <span className="text-danger fw-bold me-2">{r.percent}%</span>
                  <span className="text-muted small">{r.present}/{r.days} {t('colDays').toLowerCase()}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="col-lg-5">
          <div className="card p-3">
            <h6 className="mb-3">{t('recentSms')}</h6>
            {data.recentSms.map((m) => (
              <div key={m.id} className="border-bottom py-2">
                <div className="d-flex justify-content-between">
                  <b>{m.student_name || m.phone}</b>
                  <SmsBadge status={m.status} />
                </div>
                <div className="text-muted small">{m.phone} · {String(m.created_at).slice(0, 16)}</div>
                <div className="small">{m.message}</div>
              </div>
            ))}
            {data.recentSms.length === 0 && <div className="text-muted">{t('smsEmpty')}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
