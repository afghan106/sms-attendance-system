import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { api, getToken } from '../http';
import { useSettings } from '../settings';
import { ErrorBox, Field } from '../components';

const API = `http://${window.location.hostname}:5050`;

// "Phone scanner" card: the addresses where this app answers on
// the school Wi-Fi, plus a QR code that opens the Scan page on
// the phone directly.
function PhoneScannerCard() {
  const { t } = useSettings();
  const [urls, setUrls] = useState(null);
  const [qr, setQr] = useState('');

  useEffect(() => {
    api.get('/api/system/lan-urls').then((r) => setUrls(r.urls || [])).catch(() => setUrls([]));
  }, []);

  useEffect(() => {
    if (urls && urls.length) {
      QRCode.toDataURL(`${urls[0]}/scan`, { width: 240, margin: 1 })
        .then(setQr).catch(() => setQr(''));
    }
  }, [urls]);

  return (
    <div className="card p-3 mb-3">
      <h6>{t('phoneScannerTitle')}</h6>
      <p className="text-muted small">{t('phoneScannerText')}</p>
      {urls === null && <div className="text-muted small">{t('loading')}</div>}
      {urls && urls.length === 0 && <div className="alert alert-warning py-2 small">{t('phoneScannerNone')}</div>}
      {urls && urls.length > 0 && (
        <>
          {urls.map((u) => (
            <div key={u} className="font-monospace mb-1" dir="ltr">
              <a href={`${u}/scan`} target="_blank" rel="noreferrer">{u}/scan</a>
            </div>
          ))}
          {qr && (
            <div className="text-center mt-2">
              <div className="small text-muted mb-1">{t('phoneScannerScan')}</div>
              <img src={qr} alt="" style={{ width: 180, height: 180 }} />
            </div>
          )}
        </>
      )}
    </div>
  );
}

// WhatsApp card (license add-on). Locked when the license has no
// 'whatsapp' feature; otherwise: enable toggle, connection
// status, pairing QR, test message.
function WhatsAppCard({ srv, set, saveSrv }) {
  const { t } = useSettings();
  const [licensed, setLicensed] = useState(null); // null = still checking
  const [wa, setWa] = useState(null);
  const [waError, setWaError] = useState('');
  const [waMsg, setWaMsg] = useState('');
  const [waBusy, setWaBusy] = useState(false);
  const [waTestPhone, setWaTestPhone] = useState('');
  const [waTesting, setWaTesting] = useState(false);

  useEffect(() => {
    fetch(`${API}/api/license/status`).then((r) => r.json())
      .then((s) => {
        const feats = (s.license && s.license.features) || [];
        setLicensed(feats.includes('whatsapp'));
      })
      .catch(() => setLicensed(false));
  }, []);

  const loadStatus = async () => {
    try { setWa(await api.get('/api/whatsapp/status')); }
    catch (_) { /* gated or down - keep last state */ }
  };

  useEffect(() => { if (licensed) loadStatus(); }, [licensed]);

  // While a pairing QR is on screen (or the socket is joining),
  // poll every 3 seconds so the card flips to "Connected" by
  // itself once the phone scans.
  useEffect(() => {
    if (!wa || (wa.state !== 'qr' && wa.state !== 'connecting')) return undefined;
    const id = setInterval(loadStatus, 3000);
    return () => clearInterval(id);
  }, [wa && wa.state]);

  const connect = async () => {
    setWaBusy(true); setWaError(''); setWaMsg('');
    try { setWa(await api.post('/api/whatsapp/connect')); }
    catch (e) { setWaError(e.message); }
    setWaBusy(false);
  };

  const disconnect = async () => {
    setWaBusy(true); setWaError(''); setWaMsg('');
    try { setWa(await api.post('/api/whatsapp/disconnect')); }
    catch (e) { setWaError(e.message); }
    setWaBusy(false);
  };

  const sendTest = async () => {
    if (!waTestPhone.trim()) { setWaError(t('waTestPhone')); return; }
    setWaTesting(true); setWaError(''); setWaMsg('');
    try {
      await api.post('/api/whatsapp/test', { to: waTestPhone.trim() });
      setWaMsg('✔');
    } catch (e) { setWaError(e.message); }
    setWaTesting(false);
  };

  // Repair damaged per-contact sessions: the phone stays linked,
  // only the session files are deleted and fresh ones are made.
  // An OLDER backend has no such route (404) - say so in plain
  // words instead of showing a raw error (piecemeal updates).
  const [waResetting, setWaResetting] = useState(false);
  const resetSessions = async () => {
    setWaResetting(true); setWaError(''); setWaMsg('');
    try {
      const r = await api.post('/api/whatsapp/reset-sessions');
      setWaMsg((r && r.message) || t('waResetDone'));
      loadStatus();
    } catch (e) {
      if (e && e.status === 404) setWaMsg(t('waResetUnsupported'));
      else setWaError(e.message);
    }
    setWaResetting(false);
  };

  const stateLabel = !wa ? '' : {
    off: t('waOff'), qr: t('waQr'), connecting: t('waConnecting'), connected: t('waConnected'),
  }[wa.state] || wa.state;

  return (
    <div className="card p-3 mb-3">
      <h6>{t('waTitle')}</h6>
      {licensed === null && <div className="text-muted small">{t('loading')}</div>}
      {licensed === false && (
        <div className="alert alert-secondary py-2 mb-0">🔒 {t('waLocked')}</div>
      )}
      {licensed && srv && (
        <>
          <ErrorBox error={waError} />
          {waMsg && <div className="alert alert-success py-2">{waMsg}</div>}
          <div className="form-check form-switch mb-1">
            <input className="form-check-input" type="checkbox" id="waOn"
              checked={srv.whatsappEnabled === '1'}
              onChange={(e) => set({ whatsappEnabled: e.target.checked ? '1' : '0' })} />
            <label className="form-check-label" htmlFor="waOn">{t('waEnable')}</label>
          </div>
          <div className="form-text mb-3">{t('waEnableHint')}</div>
          <button className="btn btn-app mb-3" onClick={saveSrv}>{t('save')}</button>
          <hr className="mt-0" />
          <div className="mb-2">
            {t('waStatus')}: <b>{stateLabel}</b>
            {wa && wa.state === 'connected' && wa.me && <span className="text-muted"> · {t('waAs')} <span dir="ltr">{wa.me}</span></span>}
          </div>
          {wa && !wa.installed && <div className="alert alert-warning py-2 small">{t('waNotInstalled')}</div>}
          {wa && wa.state === 'qr' && wa.qr && (
            <div className="text-center mb-3">
              <div className="small text-muted mb-1">{t('waScanQrText')}</div>
              <img src={wa.qr} alt="" style={{ width: 220, height: 220 }} />
            </div>
          )}
          <div className="d-flex gap-2 flex-wrap mb-3">
            {(!wa || wa.state === 'off') && (
              <button className="btn btn-outline-primary" onClick={connect} disabled={waBusy || (wa && !wa.installed)}>
                {waBusy ? '…' : t('waConnectBtn')}
              </button>
            )}
            {wa && wa.state !== 'off' && (
              <button className="btn btn-outline-danger" onClick={disconnect} disabled={waBusy}>
                {waBusy ? '…' : t('waDisconnectBtn')}
              </button>
            )}
          </div>
          <hr className="mt-0" />
          <Field label={t('waTestPhone')}>
            <input className="form-control" value={waTestPhone} dir="ltr" placeholder="0700 000 000"
              onChange={(e) => setWaTestPhone(e.target.value)} />
          </Field>
          <button className="btn btn-outline-primary" onClick={sendTest} disabled={waTesting || !wa || wa.state !== 'connected'}>
            {waTesting ? '…' : t('waSendTestBtn')}
          </button>
          <hr />
          <div className="form-text mb-2">{t('waResetHint')}</div>
          <button className="btn btn-outline-warning" onClick={resetSessions} disabled={waResetting}>
            {waResetting ? '…' : t('waResetBtn')}
          </button>
          <div className="alert alert-warning py-2 small mt-3 mb-0">⚠️ {t('waWarning')}</div>
        </>
      )}
    </div>
  );
}

// Cloud Sync card (license add-on, feature 'cloudSync'). Locked
// when the license lacks the feature; otherwise: server address
// + sync key (secret, masked by the API like the gateway
// password), auto-sync toggle, "Sync now" and the last result.
function CloudSyncCard({ srv, set, saveSrv }) {
  const { t } = useSettings();
  const [licensed, setLicensed] = useState(null);
  const [status, setStatus] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch(`${API}/api/license/status`).then((r) => r.json())
      .then((s) => {
        const feats = (s.license && s.license.features) || [];
        setLicensed(feats.includes('cloudSync'));
      })
      .catch(() => setLicensed(false));
  }, []);

  const loadStatus = async () => {
    try { setStatus(await api.get('/api/sync/status')); }
    catch (_) { /* gated or down - keep last state */ }
  };
  useEffect(() => { if (licensed) loadStatus(); }, [licensed]);

  const syncNow = async () => {
    setSyncing(true); setError('');
    try {
      // Save the form first so the URL/key typed just now are
      // the ones the sync uses.
      await saveSrv();
      const r = await api.post('/api/sync/run');
      setStatus((s) => ({ ...(s || {}), lastSyncAt: r.lastSyncAt, lastSyncStatus: r.status }));
      if (!r.ok) setError(r.status);
    } catch (e) { setError(e.message); }
    setSyncing(false);
  };

  return (
    <div className="card p-3 mb-3">
      <h6>{t('csTitle')}</h6>
      {licensed === null && <div className="text-muted small">{t('loading')}</div>}
      {licensed === false && (
        <div className="alert alert-secondary py-2 mb-0">🔒 {t('csLocked')}</div>
      )}
      {licensed && srv && (
        <>
          <ErrorBox error={error} />
          <Field label={t('csUrl')}>
            <input className="form-control" value={srv.syncUrl || ''} dir="ltr" placeholder={t('csUrlPh')}
              onChange={(e) => set({ syncUrl: e.target.value })} />
          </Field>
          <Field label={t('csKey')}>
            <input className="form-control" value={srv.syncKey || ''} dir="ltr"
              placeholder={srv.syncKeySet === '1' ? t('csKeySaved') : t('csKeyPh')}
              onChange={(e) => set({ syncKey: e.target.value })} />
          </Field>
          <div className="form-check form-switch mb-1">
            <input className="form-check-input" type="checkbox" id="csOn"
              checked={srv.syncEnabled === '1'}
              onChange={(e) => set({ syncEnabled: e.target.checked ? '1' : '0' })} />
            <label className="form-check-label" htmlFor="csOn">{t('csEnable')}</label>
          </div>
          <div className="form-text mb-3">{t('csEnableHint')}</div>
          <div className="d-flex gap-2 flex-wrap align-items-center mb-3">
            <button className="btn btn-app" onClick={saveSrv}>{t('save')}</button>
            <button className="btn btn-outline-primary" onClick={syncNow} disabled={syncing}>
              {syncing ? t('csSyncing') : t('csSyncNow')}
            </button>
          </div>
          <div className="small">
            {t('csLastSync')}: <b>{(status && status.lastSyncAt) || (srv.lastSyncAt) || t('csNever')}</b>
            {((status && status.lastSyncStatus) || srv.lastSyncStatus) && (
              <div className="text-muted">{(status && status.lastSyncStatus) || srv.lastSyncStatus}</div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function LicenseSection() {
  const { t } = useSettings();
  const [status, setStatus] = useState(null);

  useEffect(() => {
    fetch(`${API}/api/license/status`).then((r) => r.json()).then(setStatus).catch(() => {});
  }, []);

  if (!status || !status.license) return null;
  const lic = status.license;
  const planLabel = {
    lifetime: t('planLifetime'), trial: t('planTrial'),
    monthly: t('planMonthly'), yearly: t('planYearly'),
  }[lic.plan] || lic.plan;

  const remove = async () => {
    if (!window.confirm(`${t('licRemove')}?`)) return;
    try { await api.post('/api/license/remove'); window.location.reload(); }
    catch (_) { /* ignore */ }
  };

  return (
    <div className="card p-3 mb-3">
      <h6>🔑 {t('licTitle')}</h6>
      <div>{t('licCustomer')}: <b>{lic.name}</b></div>
      <div>{t('licPlan')}: <b>{planLabel}</b></div>
      <div>{t('licExpires')}: <b>{lic.expires || t('licNever')}</b></div>
      <div className="text-muted small mt-1">{status.hwid}</div>
      <div className="mt-2">
        <button className="btn btn-outline-danger btn-sm" onClick={remove}>{t('licRemove')}</button>
      </div>
    </div>
  );
}

export default function SettingsPage() {
  const { settings, update, t } = useSettings();
  const [srv, setSrv] = useState(null); // backend settings
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [testResult, setTestResult] = useState(null);
  const [testing, setTesting] = useState(false);
  const [testPhone, setTestPhone] = useState('');
  const [detecting, setDetecting] = useState(false);
  const [detectResult, setDetectResult] = useState(null);
  const [gwTesting, setGwTesting] = useState(false);
  const [gwSending, setGwSending] = useState(false);
  const [gwResult, setGwResult] = useState(null);
  const fileRef = useRef(null);

  useEffect(() => {
    api.get('/api/settings').then(setSrv).catch((e) => setError(e.message));
  }, []);

  const set = (patch) => setSrv((s) => ({ ...s, ...patch }));

  const saveSrv = async () => {
    setError(''); setMsg('');
    try {
      const saved = await api.put('/api/settings', srv);
      setSrv(saved);
      setMsg(t('settingsSaved'));
    } catch (e) { setError(e.message); }
  };

  const testModem = async () => {
    setTesting(true); setTestResult(null); setError('');
    try {
      await api.put('/api/settings', srv); // save first so the test uses these values
      const r = await api.post('/api/settings/test-modem', { testPhone });
      setTestResult(r);
    } catch (e) { setError(e.message); }
    setTesting(false);
  };

  const autoDetect = async () => {
    setDetecting(true); setDetectResult(null); setError('');
    try {
      await api.put('/api/settings', srv); // baud rate etc. used by the probe
      const r = await api.get('/api/sms/detect');
      setDetectResult(r);
      if (r.found) {
        // Save the found port (and turn the modem on) right away.
        const saved = await api.put('/api/settings', { ...srv, modemPort: r.port, modemEnabled: '1' });
        setSrv(saved);
      }
    } catch (e) { setError(e.message); }
    setDetecting(false);
  };

  // Gateway tests run against the SAVED settings (the password is
  // never sent back to the browser), so save the form first -
  // exactly like the modem test above.
  const gwSaveFirst = async () => {
    const saved = await api.put('/api/settings', srv);
    setSrv(saved);
  };

  const gwTestConnection = async () => {
    setGwTesting(true); setGwResult(null); setError('');
    try {
      await gwSaveFirst();
      const r = await api.post('/api/sms/gateway-test', {});
      setGwResult(r);
    } catch (e) { setError(e.message); }
    setGwTesting(false);
  };

  const gwSendTest = async () => {
    if (!testPhone.trim()) { setError(t('gwTestPhone')); return; }
    setGwSending(true); setGwResult(null); setError('');
    try {
      await gwSaveFirst();
      const r = await api.post('/api/sms/gateway-test', { to: testPhone.trim() });
      setGwResult(r);
    } catch (e) { setError(e.message); }
    setGwSending(false);
  };

  const downloadBackup = async () => {
    setError('');
    try {
      const res = await fetch(`${API}/api/backup`, { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!res.ok) throw new Error('Backup failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'attendance-backup.db';
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) { setError(e.message); }
  };

  const restore = async (file) => {
    if (!file) return;
    if (!window.confirm(t('restoreWarn'))) return;
    setError(''); setMsg('');
    try {
      const res = await fetch(`${API}/api/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/octet-stream' },
        body: file,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Restore failed');
      setMsg(t('restoredMsg'));
      setTimeout(() => window.location.reload(), 1200);
    } catch (e) { setError(e.message); }
  };

  return (
    <div>
      <h4 className="mb-3">⚙️ {t('settingsTitle')}</h4>
      <ErrorBox error={error} />
      {msg && <div className="alert alert-success py-2">{msg}</div>}
      <div className="row g-3">
        <div className="col-lg-6">
          <div className="card p-3 mb-3">
            <h6>{t('themeLabel')}</h6>
            <div className="btn-group w-100">
              <button className={`btn ${settings.theme === 'light' ? 'btn-app' : 'btn-outline-secondary'}`}
                onClick={() => update({ theme: 'light' })}>{t('lightTheme')}</button>
              <button className={`btn ${settings.theme === 'dark' ? 'btn-app' : 'btn-outline-secondary'}`}
                onClick={() => update({ theme: 'dark' })}>{t('darkTheme')}</button>
            </div>
          </div>
          <div className="card p-3 mb-3">
            <h6>{t('languageLabel')}</h6>
            <div className="btn-group w-100">
              <button className={`btn ${settings.lang === 'en' ? 'btn-app' : 'btn-outline-secondary'}`}
                onClick={() => update({ lang: 'en' })}>English</button>
              <button className={`btn ${settings.lang === 'ps' ? 'btn-app' : 'btn-outline-secondary'}`}
                onClick={() => update({ lang: 'ps' })}>پښتو</button>
            </div>
          </div>

          {srv && (
            <div className="card p-3 mb-3">
              <h6>{t('schoolTitle')}</h6>
              <Field label={t('schoolName')}>
                <input className="form-control" value={srv.schoolName}
                  onChange={(e) => set({ schoolName: e.target.value })} />
              </Field>
              <Field label={t('schoolPhone')}>
                <input className="form-control" value={srv.schoolPhone} dir="ltr"
                  onChange={(e) => set({ schoolPhone: e.target.value })} />
              </Field>
              <Field label={t('schoolAddress')}>
                <input className="form-control" value={srv.schoolAddress}
                  onChange={(e) => set({ schoolAddress: e.target.value })} />
              </Field>
              <button className="btn btn-app" onClick={saveSrv}>{t('save')}</button>
            </div>
          )}

          {srv && (
            <div className="card p-3 mb-3">
              <h6>{t('tplSmsTitle')}</h6>
              <Field label={t('tplAbsentSms')}>
                <textarea className="form-control" rows="2" value={srv.tplAbsentSms || ''}
                  onChange={(e) => set({ tplAbsentSms: e.target.value })} />
              </Field>
              <Field label={t('tplLateSms')}>
                <textarea className="form-control" rows="2" value={srv.tplLateSms || ''}
                  onChange={(e) => set({ tplLateSms: e.target.value })} />
              </Field>
              <div className="form-check mb-3">
                <input className="form-check-input" type="checkbox" id="lateOn"
                  checked={srv.smsLateEnabled === '1'}
                  onChange={(e) => set({ smsLateEnabled: e.target.checked ? '1' : '0' })} />
                <label className="form-check-label" htmlFor="lateOn">{t('tplLateEnable')}</label>
              </div>
              <Field label={t('tplEntrySms')}>
                <textarea className="form-control" rows="2" value={srv.tplEntrySms || ''}
                  onChange={(e) => set({ tplEntrySms: e.target.value })} />
              </Field>
              <div className="form-check mb-3">
                <input className="form-check-input" type="checkbox" id="entryOn"
                  checked={srv.entrySmsEnabled === '1'}
                  onChange={(e) => set({ entrySmsEnabled: e.target.checked ? '1' : '0' })} />
                <label className="form-check-label" htmlFor="entryOn">{t('entrySmsEnable')}</label>
              </div>
              <Field label={t('tplExitSms')}>
                <textarea className="form-control" rows="2" value={srv.tplExitSms || ''}
                  onChange={(e) => set({ tplExitSms: e.target.value })} />
              </Field>
              <div className="form-check mb-3">
                <input className="form-check-input" type="checkbox" id="exitOn"
                  checked={srv.exitSmsEnabled === '1'}
                  onChange={(e) => set({ exitSmsEnabled: e.target.checked ? '1' : '0' })} />
                <label className="form-check-label" htmlFor="exitOn">{t('exitSmsEnable')}</label>
              </div>
              <div className="form-text mb-3">{t('tplSmsHint')}</div>
              <button className="btn btn-app" onClick={saveSrv}>{t('save')}</button>
            </div>
          )}

          {srv && (
            <div className="card p-3 mb-3">
              <h6>{t('tplWaTitle')}</h6>
              <Field label={t('tplAbsent')}>
                <textarea className="form-control" rows="3" value={srv.tplAbsent || ''}
                  onChange={(e) => set({ tplAbsent: e.target.value })} />
              </Field>
              <Field label={t('tplLate')}>
                <textarea className="form-control" rows="3" value={srv.tplLate || ''}
                  onChange={(e) => set({ tplLate: e.target.value })} />
              </Field>
              <Field label={t('tplEntry')}>
                <textarea className="form-control" rows="3" value={srv.tplEntry || ''}
                  onChange={(e) => set({ tplEntry: e.target.value })} />
              </Field>
              <Field label={t('tplExit')}>
                <textarea className="form-control" rows="3" value={srv.tplExit || ''}
                  onChange={(e) => set({ tplExit: e.target.value })} />
              </Field>
              <div className="form-text mb-3">{t('tplHint')} {t('tplEntryHint')}</div>
              <button className="btn btn-app" onClick={saveSrv}>{t('save')}</button>
            </div>
          )}

          {srv && (
            <div className="card p-3 mt-3">
              <h6>{t('hoursTitle')}</h6>
              <div className="row">
                <div className="col-6">
                  <Field label={t('startTime')}>
                    <input type="time" className="form-control" value={srv.schoolStartTime}
                      onChange={(e) => set({ schoolStartTime: e.target.value })} />
                  </Field>
                </div>
                <div className="col-6">
                  <Field label={t('endTime')}>
                    <input type="time" className="form-control" value={srv.schoolEndTime}
                      onChange={(e) => set({ schoolEndTime: e.target.value })} />
                  </Field>
                </div>
              </div>
              <Field label={t('lateGrace')}>
                <input type="number" min="0" max="240" className="form-control" value={srv.lateGraceMinutes}
                  onChange={(e) => set({ lateGraceMinutes: e.target.value })} />
              </Field>
              <div className="form-text mb-3">{t('hoursHint')}</div>
              <button className="btn btn-app" onClick={saveSrv}>{t('save')}</button>
            </div>
          )}
        </div>

        <div className="col-lg-6">
          <LicenseSection />

          {srv && (
            <div className="card p-3 mb-3">
              <h6>{t('smsTitle')}</h6>
              <div className="form-check form-switch mb-3">
                <input className="form-check-input" type="checkbox" id="modemOn"
                  checked={srv.modemEnabled === '1'}
                  onChange={(e) => set({ modemEnabled: e.target.checked ? '1' : '0' })} />
                <label className="form-check-label" htmlFor="modemOn">{t('smsEnable')}</label>
              </div>
              <div className="form-label">{t('smsModeLabel')}</div>
              <div className="btn-group w-100 mb-3">
                <button className={`btn ${srv.smsMode === 'modem' ? 'btn-app' : 'btn-outline-secondary'}`}
                  onClick={() => set({ smsMode: 'modem' })}>{t('modeModem')}</button>
                <button className={`btn ${srv.smsMode === 'gateway' ? 'btn-app' : 'btn-outline-secondary'}`}
                  onClick={() => set({ smsMode: 'gateway' })}>{t('modeGateway')}</button>
                <button className={`btn ${srv.smsMode === 'device' ? 'btn-app' : 'btn-outline-secondary'}`}
                  onClick={() => set({ smsMode: 'device' })}>{t('modeDevice')}</button>
              </div>

              {srv.smsMode === 'modem' && (
                <>
                  <div className="row">
                    <div className="col-7">
                      <Field label={t('modemPort')}>
                        <input className="form-control" value={srv.modemPort} placeholder={t('modemPortPh')}
                          onChange={(e) => set({ modemPort: e.target.value })} />
                      </Field>
                    </div>
                    <div className="col-5">
                      <Field label={t('modemBaud')}>
                        <select className="form-select" value={srv.modemBaud}
                          onChange={(e) => set({ modemBaud: e.target.value })}>
                          <option value="9600">9600</option>
                          <option value="19200">19200</option>
                          <option value="38400">38400</option>
                          <option value="57600">57600</option>
                          <option value="115200">115200</option>
                        </select>
                      </Field>
                    </div>
                  </div>
                  <div className="form-text mb-3">{t('modemHint')}</div>
                  <div className="d-flex gap-2 flex-wrap mb-3">
                    <button className="btn btn-app" onClick={saveSrv}>{t('save')}</button>
                    <button className="btn btn-outline-primary" onClick={autoDetect} disabled={detecting}>
                      {detecting ? t('detecting') : t('autoDetectBtn')}
                    </button>
                  </div>
                  <div className="form-check mb-3">
                    <input className="form-check-input" type="checkbox" id="detectOnStart"
                      checked={srv.autoDetectOnStart === '1'}
                      onChange={(e) => set({ autoDetectOnStart: e.target.checked ? '1' : '0' })} />
                    <label className="form-check-label" htmlFor="detectOnStart">{t('autoDetectOnStart')}</label>
                  </div>
                  {detectResult && (
                    <div className={`alert py-2 ${detectResult.found ? 'alert-success' : 'alert-warning'}`}>
                      {detectResult.found
                        ? <>✔ {t('detectFound')}: <b>{detectResult.port}</b>{detectResult.info ? ` · ${detectResult.info}` : ''}</>
                        : <>✘ {t('detectNotFound')} — {detectResult.reason}</>}
                    </div>
                  )}
                  <hr />
                  <Field label={t('testPhone')}>
                    <input className="form-control" value={testPhone} dir="ltr" placeholder="0700 000 000"
                      onChange={(e) => setTestPhone(e.target.value)} />
                  </Field>
                  <button className="btn btn-outline-primary" onClick={testModem} disabled={testing}>
                    {testing ? '…' : t('testModemBtn')}
                  </button>
                  {testResult && (
                    <div className={`alert mt-3 py-2 ${testResult.found ? 'alert-success' : 'alert-warning'}`}>
                      {testResult.found
                        ? <>✔ {t('modemFound')}{testResult.signal !== null && testResult.signal !== undefined ? ` · ${t('signalLabel')}: ${testResult.signal}%` : ''}</>
                        : <>✘ {t('modemNotFound')} — {testResult.reason}</>}
                      {testResult.ports && testResult.ports.length > 0 && (
                        <div className="small mt-1">COM ports on this PC: {testResult.ports.map((p) => p.path).join(', ')}</div>
                      )}
                      {!testResult.driverInstalled && <div className="small mt-1">⚠ serialport is not installed — run <b>npm install</b> in the backend folder.</div>}
                      {testResult.testSms && (
                        <div className="small mt-1">{testResult.testSms.ok ? '✔ Test SMS sent' : `✘ Test SMS failed: ${testResult.testSms.reason}`}</div>
                      )}
                    </div>
                  )}
                </>
              )}

              {srv.smsMode === 'gateway' && (
                <>
                  <div className="mb-3">
                    <div className="fw-bold mb-1">{t('gwStepsTitle')}</div>
                    <ol className="small mb-0 ps-3">
                      <li>{t('gwStep1')}</li>
                      <li>{t('gwStep2')}</li>
                      <li>{t('gwStep3')}</li>
                      <li>{t('gwStep4')}</li>
                      <li>{t('gwStep5')}</li>
                    </ol>
                  </div>
                  <Field label={t('gwUrl')}>
                    <input className="form-control" value={srv.gatewayUrl} dir="ltr" placeholder={t('gwUrlPh')}
                      onChange={(e) => set({ gatewayUrl: e.target.value })} />
                  </Field>
                  <div className="row">
                    <div className="col-6">
                      <Field label={t('gwUser')}>
                        <input className="form-control" value={srv.gatewayUser} dir="ltr" autoComplete="off"
                          onChange={(e) => set({ gatewayUser: e.target.value })} />
                      </Field>
                    </div>
                    <div className="col-6">
                      <Field label={t('gwPass')}>
                        <input className="form-control" type="password" value={srv.gatewayPass} dir="ltr" autoComplete="new-password"
                          placeholder={srv.gatewayPassSet === '1' ? '••••••••' : ''}
                          onChange={(e) => set({ gatewayPass: e.target.value })} />
                      </Field>
                    </div>
                  </div>
                  {srv.gatewayPassSet === '1' && <div className="form-text mb-2">{t('gwPassSaved')}</div>}
                  <div className="d-flex gap-2 flex-wrap mb-3">
                    <button className="btn btn-app" onClick={saveSrv}>{t('save')}</button>
                    <button className="btn btn-outline-primary" onClick={gwTestConnection} disabled={gwTesting}>
                      {gwTesting ? t('gwTesting') : t('gwTestBtn')}
                    </button>
                  </div>
                  <hr />
                  <Field label={t('gwTestPhone')}>
                    <input className="form-control" value={testPhone} dir="ltr" placeholder="0700 000 000"
                      onChange={(e) => setTestPhone(e.target.value)} />
                  </Field>
                  <button className="btn btn-outline-primary" onClick={gwSendTest} disabled={gwSending}>
                    {gwSending ? '…' : t('gwSendTestBtn')}
                  </button>
                  {gwResult && (
                    <div className={`alert mt-3 py-2 ${gwResult.ok ? 'alert-success' : 'alert-warning'}`}>
                      {gwResult.ok ? '✔ ' : '✘ '}{gwResult.message}
                    </div>
                  )}
                </>
              )}

              {srv.smsMode === 'device' && (
                <>
                  <div className="alert alert-info py-2">{t('deviceModeHint')}</div>
                  <button className="btn btn-app" onClick={saveSrv}>{t('save')}</button>
                </>
              )}
            </div>
          )}

          <PhoneScannerCard />

          {srv && <WhatsAppCard srv={srv} set={set} saveSrv={saveSrv} />}

          {srv && <CloudSyncCard srv={srv} set={set} saveSrv={saveSrv} />}

          <div className="card p-3">
            <h6>{t('backupTitle')}</h6>
            <p className="text-muted small">{t('backupHint')}</p>
            <div className="d-flex gap-2 flex-wrap">
              <button className="btn btn-app" onClick={downloadBackup}>{t('backupBtn')}</button>
              <button className="btn btn-outline-danger" onClick={() => fileRef.current && fileRef.current.click()}>{t('restoreBtn')}</button>
              <input type="file" accept=".db" ref={fileRef} style={{ display: 'none' }}
                onChange={(e) => { restore(e.target.files[0]); e.target.value = ''; }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
