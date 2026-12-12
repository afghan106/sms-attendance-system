import React, { useEffect, useState } from 'react';
import { api, getToken, setToken } from './http';
import { SettingsProvider, useSettings } from './settings';
import { ErrorBox } from './components';
import DashboardPage from './pages/Dashboard';
import ScanPage from './pages/Scan';
import AttendancePage from './pages/Attendance';
import ClassesPage from './pages/Classes';
import StudentsPage, { StudentDetailPage } from './pages/Students';
import TeachersPage, { TeacherDetailPage } from './pages/Teachers';
import SmsLogPage from './pages/SmsLog';
import ReportsPage from './pages/Reports';
import SettingsPage from './pages/Settings';

function CopyButton({ text }) {
  const { t } = useSettings();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch (_) { /* clipboard unavailable */ }
  };
  return <button type="button" className="btn btn-outline-secondary btn-sm" onClick={copy}>{copied ? t('copiedBtn') : t('copyBtn')}</button>;
}

function ActivationPage({ status, onActivated }) {
  const { t } = useSettings();
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const activate = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await api.post('/api/license/activate', { code: code.trim() });
      onActivated();
    } catch (err) {
      setError(err.message === 'Failed to fetch' ? t('serverUnreachable') : err.message);
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <div className="card login-card p-4" style={{ maxWidth: 520 }}>
        <div className="text-center mb-3">
          <div style={{ fontSize: '3rem' }}>📱</div>
          <h4 className="mb-0">{t('appName')}</h4>
          <div className="text-muted small">{t('tagline')}</div>
        </div>
        <h5>🔑 {t('actTitle')}</h5>
        <p className="text-muted small">{t('actText')}</p>
        {status.reason && <div className="alert alert-warning py-2 small">{status.reason}</div>}
        <ErrorBox error={error} />
        <div className="mb-2">
          <label className="form-label small mb-1">{t('actHwid')}</label>
          <div className="d-flex gap-2">
            <input className="form-control font-monospace" value={status.hwid} readOnly />
            <CopyButton text={status.hwid} />
          </div>
        </div>
        <div className="mb-3">
          <label className="form-label small mb-1">{t('actRequest')}</label>
          <div className="d-flex gap-2">
            <textarea className="form-control font-monospace" rows="2" value={status.requestCode} readOnly style={{ fontSize: '0.75rem' }} />
            <CopyButton text={status.requestCode} />
          </div>
        </div>
        <form onSubmit={activate}>
          <div className="mb-3">
            <label className="form-label">{t('actLicenseLabel')}</label>
            <textarea className="form-control font-monospace" rows="3" value={code}
              onChange={(e) => setCode(e.target.value)} required placeholder={t('actLicensePh')} style={{ fontSize: '0.8rem' }} />
          </div>
          <button className="btn btn-app w-100" disabled={busy}>{busy ? t('actActivating') : t('actActivate')}</button>
        </form>
      </div>
    </div>
  );
}

function LoginPage({ onLogin }) {
  const { t } = useSettings();
  const [form, setForm] = useState({ username: 'admin', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const r = await api.post('/api/login', form);
      setToken(r.token);
      onLogin(r.user);
    } catch (err) {
      setError(err.message === 'Failed to fetch' ? t('serverUnreachable') : err.message);
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <div className="login-split">
        <div className="login-side" style={{ backgroundImage: 'url(/images/hero.jpg)' }}></div>
        <div className="card login-card p-4">
          <div className="text-center mb-3">
            <div style={{ fontSize: '3rem' }}>📱</div>
            <h4 className="mb-0">{t('appName')}</h4>
            <div className="text-muted small">{t('tagline')}</div>
          </div>
          <ErrorBox error={error} />
          <form onSubmit={submit}>
            <div className="mb-3">
              <label className="form-label">{t('username')}</label>
              <input className="form-control" value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })} required autoFocus />
            </div>
            <div className="mb-3">
              <label className="form-label">{t('password')}</label>
              <input type="password" className="form-control" value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })} required placeholder={t('password')} />
            </div>
            <button className="btn btn-app w-100" disabled={busy}>{busy ? t('loggingIn') : t('login')}</button>
          </form>
          <div className="text-muted small text-center mt-3">{t('firstLogin')} <b>admin</b> / <b>admin123</b></div>
        </div>
      </div>
    </div>
  );
}

const NAV = [
  { name: 'dashboard', key: 'dashboard', icon: '📊' },
  { name: 'scan', key: 'scan', icon: '📷' },
  { name: 'attendance', key: 'markAttendance', icon: '✅' },
  { name: 'classes', key: 'classes', icon: '🏫' },
  { name: 'students', key: 'students', icon: '🎒' },
  { name: 'teachers', key: 'teachers', icon: '👩‍🏫' },
  { name: 'sms', key: 'smsLog', icon: '✉️' },
  { name: 'reports', key: 'reports', icon: '📈' },
  { name: 'settings', key: 'settings', icon: '⚙️' },
];

function Shell() {
  const { t, settings, update } = useSettings();
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(true);
  const [licStatus, setLicStatus] = useState(null);
  // Opening the app at /scan (the phone-scanner QR code in
  // Settings points there) lands straight on the Scan page.
  const [page, setPage] = useState(() => (
    typeof window !== 'undefined' && window.location.pathname === '/scan'
      ? { name: 'scan' }
      : { name: 'dashboard' }
  ));
  const [schoolName, setSchoolName] = useState('');

  const checkLicense = async () => {
    try {
      const s = await api.get('/api/license/status');
      setLicStatus(s);
      return s.licensed;
    } catch (_) {
      setLicStatus({ licensed: false, hwid: '', requestCode: '', reason: t('serverUnreachable') });
      return false;
    }
  };

  useEffect(() => {
    (async () => {
      const licensed = await checkLicense();
      if (licensed && getToken()) {
        try {
          const r = await api.get('/api/me');
          setUser(r.user);
        } catch (_) { setToken(''); }
      }
      setChecking(false);
    })();
  }, []);

  useEffect(() => {
    if (!user) return;
    api.get('/api/settings').then((s) => setSchoolName(s.schoolName || '')).catch(() => {});
  }, [user, page.name]);

  const go = (p) => setPage(p);
  const logout = async () => {
    try { await api.post('/api/logout'); } catch (_) { /* ignore */ }
    setToken('');
    setUser(null);
    setPage({ name: 'dashboard' });
  };

  if (checking) return <div className="p-4">{t('loading')}</div>;
  if (licStatus && !licStatus.licensed) {
    return <ActivationPage status={licStatus} onActivated={() => { setChecking(true); checkLicense().finally(() => setChecking(false)); }} />;
  }
  if (!user) return <LoginPage onLogin={setUser} />;

  const activeNav = page.name === 'student' ? 'students' : page.name === 'teacher' ? 'teachers' : page.name;

  return (
    <div className="container-fluid">
      <div className="row">
        <div className="col-md-3 col-lg-2 sidebar p-3">
          <div className="brand mb-1">📱 {schoolName || t('appName')}</div>
          <div className="small mb-4" style={{ color: '#9db4d8' }}>{t('tagline')}</div>
          <nav className="nav flex-column">
            {NAV.map((n) => (
              <a key={n.name} className={`nav-link ${activeNav === n.name ? 'active' : ''}`}
                onClick={() => go({ name: n.name })}>
                {n.icon} {t(n.key)}
              </a>
            ))}
          </nav>
          <div className="d-flex gap-1 mt-4 flex-wrap">
            <button className="btn btn-outline-light btn-sm" title={t('themeLabel')}
              onClick={() => update({ theme: settings.theme === 'dark' ? 'light' : 'dark' })}>
              {settings.theme === 'dark' ? '☀️' : '🌙'}
            </button>
            <button className="btn btn-outline-light btn-sm"
              onClick={() => update({ lang: settings.lang === 'ps' ? 'en' : 'ps' })}>
              {settings.lang === 'ps' ? 'English' : 'پښتو'}
            </button>
          </div>
          <div className="mt-3 small" style={{ color: '#9db4d8' }}>
            {t('loggedInAs')} <b className="text-white">{user.username}</b>
          </div>
          <button className="btn btn-outline-light btn-sm mt-2" onClick={logout}>{t('logout')}</button>
        </div>
        <div className="col-md-9 col-lg-10 p-3 p-md-4">
          {page.name === 'dashboard' && <DashboardPage go={go} />}
          {page.name === 'scan' && <ScanPage go={go} />}
          {page.name === 'attendance' && <AttendancePage key={page.classId || 'all'} initialClassId={page.classId} />}
          {page.name === 'classes' && <ClassesPage go={go} />}
          {page.name === 'students' && <StudentsPage go={go} />}
          {page.name === 'student' && <StudentDetailPage id={page.id} go={go} />}
          {page.name === 'teachers' && <TeachersPage go={go} />}
          {page.name === 'teacher' && <TeacherDetailPage id={page.id} go={go} />}
          {page.name === 'sms' && <SmsLogPage go={go} />}
          {page.name === 'reports' && <ReportsPage go={go} />}
          {page.name === 'settings' && <SettingsPage />}
        </div>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <SettingsProvider>
      <Shell />
    </SettingsProvider>
  );
}
