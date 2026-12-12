import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader } from '@zxing/browser';
import { api } from '../http';
import { useSettings } from '../settings';
import { Avatar, StatusPill, SmsBadge } from '../components';

// ============================================================
//  Gate scan page. A USB barcode scanner gun types the card
//  code + Enter, so this page is just one big always-focused
//  input. Phones/tablets with a camera can use the Barcode
//  Detector API instead (button only shows when supported).
//  The gate keeper picks ENTRY or EXIT with the big toggle:
//  entry records arrival (Present/Late + parent SMS), exit
//  records leaving (exit_time + "left school" SMS/WhatsApp).
//  Students (STD-…) and teachers (TCH-…) use the same page.
//  Every successful scan shows a big popup - photo, name,
//  status + time - that hides itself after 2 seconds.
// ============================================================
export default function ScanPage({ go }) {
  const { t } = useSettings();
  const [code, setCode] = useState('');
  const [mode, setMode] = useState('in'); // 'in' = entry, 'out' = exit
  const [result, setResult] = useState(null); // holiday / unknown / error / no-entry
  const [popup, setPopup] = useState(null); // successful scan popup (2 seconds)
  const [scans, setScans] = useState([]);
  const [teacherScans, setTeacherScans] = useState([]);
  const [busy, setBusy] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const inputRef = useRef(null);
  const photoRef = useRef(null);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const clearTimer = useRef(null);
  const popupTimer = useRef(null);
  const cameraSupported = typeof window !== 'undefined' && 'BarcodeDetector' in window;

  const focusInput = () => { if (inputRef.current) inputRef.current.focus(); };

  const loadToday = useCallback(async () => {
    try {
      const r = await api.get('/api/scan/today');
      setScans(r.scans || []);
      setTeacherScans(r.teacherScans || []);
    } catch (_) { /* keep old list */ }
  }, []);
  useEffect(() => { loadToday(); focusInput(); }, [loadToday]);

  const showResult = (r) => {
    setResult(r);
    if (clearTimer.current) clearTimeout(clearTimer.current);
    clearTimer.current = setTimeout(() => setResult(null), 6000);
  };

  // The 2-second success popup (point 7).
  const showPopup = (p) => {
    setPopup(p);
    if (popupTimer.current) clearTimeout(popupTimer.current);
    popupTimer.current = setTimeout(() => setPopup(null), 2000);
  };

  const doScan = async (raw) => {
    const value = String(raw || '').trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      const r = await api.post('/api/scan', { code: value, mode });
      if (r.holiday) {
        showResult({ kind: 'holiday', data: r });
      } else if (r.ok === false && r.reason === 'no-entry') {
        showResult({ kind: 'noentry', data: r });
      } else {
        setResult(null);
        showPopup({
          data: r,
          person: r.student || r.teacher,
          isTeacher: r.person_type === 'teacher',
          duplicate: !!r.duplicate,
          out: (r.mode || mode) === 'out',
        });
      }
      loadToday();
    } catch (e) {
      if (e.status === 404) showResult({ kind: 'unknown', data: { code: value, message: e.message } });
      else showResult({ kind: 'error', data: { message: e.message } });
    }
    setCode('');
    setBusy(false);
    setTimeout(focusInput, 30);
  };

  // ---------- Photo scanning (works on plain-HTTP LAN pages) ----------
  const onPhoto = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setPhotoBusy(true);
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = url;
      });
      const reader = new BrowserMultiFormatReader();
      const found = await reader.decodeFromImageElement(img);
      const text = found && found.getText ? String(found.getText()).trim() : '';
      if (text) await doScan(text);
      else showResult({ kind: 'error', data: { message: t('scanPhotoNoCode') } });
    } catch (_) {
      showResult({ kind: 'error', data: { message: t('scanPhotoNoCode') } });
    }
    URL.revokeObjectURL(url);
    setPhotoBusy(false);
  };

  // ---------- Camera scanning (BarcodeDetector) ----------
  const stopCamera = useCallback(() => {
    setCameraOn(false);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
  }, []);

  const startCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      streamRef.current = stream;
      setCameraOn(true);
      setTimeout(async () => {
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
        const detector = new window.BarcodeDetector({ formats: ['code_128', 'code_39', 'ean_13', 'qr_code'] });
        let lastCode = '';
        let lastAt = 0;
        const tick = async () => {
          if (!streamRef.current || !videoRef.current) return;
          try {
            const found = await detector.detect(videoRef.current);
            if (found && found.length) {
              const value = found[0].rawValue;
              const now = Date.now();
              if (value && (value !== lastCode || now - lastAt > 4000)) {
                lastCode = value; lastAt = now;
                doScan(value);
              }
            }
          } catch (_) { /* frame not ready */ }
          if (streamRef.current) setTimeout(tick, 350);
        };
        tick();
      }, 60);
    } catch (_) {
      showResult({ kind: 'error', data: { message: t('cameraDenied') } });
    }
  };

  useEffect(() => () => {
    stopCamera();
    if (clearTimer.current) clearTimeout(clearTimer.current);
    if (popupTimer.current) clearTimeout(popupTimer.current);
  }, [stopCamera]);

  const resultStyle = {
    holiday: 'scan-result-holiday', unknown: 'scan-result-bad',
    error: 'scan-result-bad', noentry: 'scan-result-dup',
  }[result ? result.kind : ''] || '';

  const personSub = (p, isTeacher) => (isTeacher
    ? `${p.subject || ''} · ${p.card_code || ''}`
    : `${p.class_name || ''} · ${p.card_code || ''}`);

  return (
    <div>
      <h4 className="mb-3">📷 {t('scanTitle')}</h4>

      <div className="card p-3 mb-3">
        <div className="scan-mode-toggle mb-3">
          <button type="button" className={`scan-mode-btn ${mode === 'in' ? 'active-in' : ''}`}
            onClick={() => { setMode('in'); focusInput(); }}>{t('modeInLabel')}</button>
          <button type="button" className={`scan-mode-btn ${mode === 'out' ? 'active-out' : ''}`}
            onClick={() => { setMode('out'); focusInput(); }}>{t('modeOutLabel')}</button>
        </div>
        <div className="text-muted small mb-2">{t('scanHint')}</div>
        <form onSubmit={(e) => { e.preventDefault(); doScan(code); }}>
          <div className="d-flex gap-2">
            <input ref={inputRef} className="form-control form-control-lg font-monospace"
              placeholder={t('scanPlaceholder')} value={code} autoFocus
              onChange={(e) => setCode(e.target.value)}
              onBlur={() => setTimeout(focusInput, 120)} />
            <button className="btn btn-app btn-lg" disabled={busy}>{t('scanBtn')}</button>
            {cameraSupported && !cameraOn && (
              <button type="button" className="btn btn-outline-primary btn-lg" onClick={startCamera}>📷 {t('scanCamera')}</button>
            )}
            {cameraOn && (
              <button type="button" className="btn btn-outline-danger btn-lg" onClick={stopCamera}>{t('scanStopCamera')}</button>
            )}
          </div>
        </form>
        {cameraOn && (
          <div className="mt-3 text-center">
            <video ref={videoRef} className="scan-video" muted playsInline />
          </div>
        )}
        <div className="d-grid mt-3">
          <button type="button" className="btn btn-app btn-lg" disabled={photoBusy}
            onClick={() => photoRef.current && photoRef.current.click()}>
            {photoBusy ? t('scanPhotoReading') : t('scanPhotoBtn')}
          </button>
          <input type="file" accept="image/*" capture="environment" ref={photoRef}
            style={{ display: 'none' }} onChange={onPhoto} />
        </div>
      </div>

      {result && (
        <div className={`scan-result ${resultStyle} mb-3`}>
          {result.kind === 'holiday' && (
            <div className="text-center py-2">
              <div className="scan-big-icon">🌙</div>
              <div className="fs-4 fw-bold">{t('scanHoliday')}</div>
              <div>{result.data.message}</div>
            </div>
          )}
          {result.kind === 'noentry' && (
            <div className="text-center py-2">
              <div className="scan-big-icon">⚠️</div>
              <div className="fs-4 fw-bold">{t('scanNoEntry')}</div>
              <div>{result.data.message}</div>
            </div>
          )}
          {(result.kind === 'unknown' || result.kind === 'error') && (
            <div className="text-center py-2">
              <div className="scan-big-icon">✖</div>
              <div className="fs-4 fw-bold">{result.kind === 'unknown' ? t('scanUnknown') : t('scanError')}</div>
              <div>{result.data.message}</div>
            </div>
          )}
        </div>
      )}

      <div className="card p-3 mb-3">
        <h6 className="mb-3">🕐 {t('scanTodayList')} ({scans.length})</h6>
        <div className="table-responsive">
          <table className="table table-sm table-hover mb-0 align-middle">
            <thead><tr>
              <th></th><th>{t('colStudent')}</th><th>{t('colClass')}</th>
              <th>{t('colCard')}</th><th>{t('entryTime')}</th><th>{t('exitTime')}</th><th>{t('colStatus')}</th>
            </tr></thead>
            <tbody>
              {scans.map((s) => (
                <tr key={s.id} className="clickable-row" onClick={() => go({ name: 'student', id: s.student_id })}>
                  <td><Avatar student={s} size={30} /></td>
                  <td><b>{s.name}</b></td>
                  <td>{s.class_name}</td>
                  <td className="font-monospace">{s.card_code}</td>
                  <td>{s.entry_time}</td>
                  <td>{s.exit_time || '—'}</td>
                  <td><StatusPill status={s.status} /></td>
                </tr>
              ))}
              {scans.length === 0 && <tr><td colSpan="7" className="text-muted text-center py-3">{t('scanNoneYet')}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card p-3">
        <h6 className="mb-3">👩‍🏫 {t('teachers')} — {t('today')} ({teacherScans.length})</h6>
        <div className="table-responsive">
          <table className="table table-sm table-hover mb-0 align-middle">
            <thead><tr>
              <th></th><th>{t('colName')}</th><th>{t('subject')}</th>
              <th>{t('colCard')}</th><th>{t('entryTime')}</th><th>{t('exitTime')}</th><th>{t('colStatus')}</th>
            </tr></thead>
            <tbody>
              {teacherScans.map((s) => (
                <tr key={s.id} className="clickable-row" onClick={() => go({ name: 'teacher', id: s.teacher_id })}>
                  <td><Avatar student={s} size={30} /></td>
                  <td><b>{s.name}</b></td>
                  <td>{s.subject || '—'}</td>
                  <td className="font-monospace">{s.card_code}</td>
                  <td>{s.entry_time}</td>
                  <td>{s.exit_time || '—'}</td>
                  <td><StatusPill status={s.status} /></td>
                </tr>
              ))}
              {teacherScans.length === 0 && <tr><td colSpan="7" className="text-muted text-center py-3">{t('scanNoneYet')}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {popup && popup.person && (
        <div className="scan-popup-overlay" onClick={() => setPopup(null)}>
          <div className={`scan-popup ${popup.duplicate ? 'scan-popup-dup' : popup.out ? 'scan-popup-out' : 'scan-popup-in'}`}>
            <div className="d-flex justify-content-center mb-2">
              <Avatar student={popup.person} size={110} />
            </div>
            <div className="scan-popup-name">{popup.person.name}</div>
            <div className="scan-popup-sub">
              {popup.isTeacher && <span className="badge bg-primary me-1">{t('scanTeacherWord')}</span>}
              {personSub(popup.person, popup.isTeacher)}
            </div>
            {popup.duplicate ? (
              <div className="scan-popup-status mt-2">↩ {popup.data.message}</div>
            ) : popup.out ? (
              <div className="scan-popup-status mt-2">🔴 {t('scanLeft')}<br />🕐 {popup.data.exit_time}</div>
            ) : (
              <div className="scan-popup-status mt-2">
                🟢 {t('scanEntered')}<br />
                <StatusPill status={popup.data.status} /> <span className="fs-4">🕐 {popup.data.entry_time}</span>
              </div>
            )}
            {!popup.isTeacher && !popup.duplicate && (
              <div className="mt-2">
                {popup.data.sms
                  ? <span>✉️ <SmsBadge status={popup.data.sms.status} /></span>
                  : <span className="text-muted small">({t('scanNoSms')})</span>}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
