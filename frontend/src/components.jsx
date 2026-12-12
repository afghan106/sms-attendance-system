import React, { useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import QRCode from 'qrcode';
import { useSettings } from './settings';
import { photoUrl } from './http';

export function Modal({ title, onClose, children, onSubmit, submitLabel, busy }) {
  const { t } = useSettings();
  return (
    <>
      <div className="modal-backdrop show modal-backdrop-soft" onClick={onClose}></div>
      <div className="modal show d-block" tabIndex="-1">
        <div className="modal-dialog modal-dialog-centered">
          <div className="modal-content">
            <div className="modal-header">
              <h5 className="modal-title">{title}</h5>
              <button type="button" className="btn-close" onClick={onClose} aria-label="Close"></button>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
              <div className="modal-body">{children}</div>
              <div className="modal-footer">
                <button type="button" className="btn btn-outline-secondary" onClick={onClose}>{t('cancelBtn')}</button>
                <button type="submit" className="btn btn-app" disabled={busy}>{busy ? t('saving') : (submitLabel || t('save'))}</button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </>
  );
}

export function Field({ label, children }) {
  return (
    <div className="mb-3">
      <label className="form-label">{label}</label>
      {children}
    </div>
  );
}

export function ErrorBox({ error }) {
  if (!error) return null;
  return <div className="alert alert-danger py-2">{error}</div>;
}

export function StatusPill({ status }) {
  const { t } = useSettings();
  const map = { present: 'bg-success', absent: 'bg-danger', late: 'bg-warning text-dark' };
  const label = { present: t('stPresent'), absent: t('stAbsent'), late: t('stLate') }[status] || status;
  return <span className={`badge ${map[status] || 'bg-secondary'}`}>{label}</span>;
}

export function SmsBadge({ status }) {
  const { t } = useSettings();
  const map = { sent: 'bg-success', queued: 'bg-warning text-dark', failed: 'bg-danger' };
  const label = { sent: t('smsSent'), queued: t('smsQueued'), failed: t('smsFailed') }[status] || status;
  return <span className={`badge ${map[status] || 'bg-secondary'}`}>{label}</span>;
}

const AVATAR_COLORS = ['#2563eb', '#7c3aed', '#059669', '#d97706', '#dc2626', '#0891b2', '#be185d', '#4d7c0f'];

function initialsOf(name) {
  return (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
}

function avatarColor(student) {
  const seed = (student && student.id) || ((student && student.name) || '').length;
  return AVATAR_COLORS[Math.abs(seed) % AVATAR_COLORS.length];
}

// Round student photo, or a colored circle with initials when
// the student has no photo yet.
export function Avatar({ student, size = 40 }) {
  const url = student && student.photo ? photoUrl(student.photo) : '';
  if (url) {
    return <img src={url} alt="" className="avatar-img" style={{ width: size, height: size }} />;
  }
  return (
    <span className="avatar-initials" style={{ width: size, height: size, background: avatarColor(student), fontSize: Math.round(size * 0.42) }}>
      {initialsOf(student && student.name)}
    </span>
  );
}

// ============================================================
//  Student ID card - PORTRAIT CR80, 54 x 86 mm per side.
//  Design follows a modern corporate badge: white card, thin
//  blue wave lines, a lanyard slot at the top, the photo / QR
//  inside corner-bracket frames, and blue bands.
//  FRONT: school, photo, name, class, "STUDENT" band, ID row.
//  BACK:  "STUDENT INFORMATION", a QR code AND a CODE128
//  barcode - BOTH encode the card code, so the gate scanner
//  can read either. The scan API is unchanged.
// ============================================================

// Simple graduation-cap logo mark, drawn in SVG (no image file).
function SchoolMark({ small }) {
  return (
    <svg className={`id-mark${small ? ' id-mark-sm' : ''}`} viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="21.5" fill="none" stroke="#2563eb" strokeWidth="1.6" opacity="0.45" />
      <path d="M24 30.5 L43 21 L24 11.5 L5 21 Z" fill="#1d4ed8" />
      <path d="M15.5 25.8 V33 c0 4.4 17 4.4 17 0 V25.8 L24 30.5 Z" fill="#14264c" />
      <line x1="43" y1="21" x2="43" y2="31" stroke="#f59e0b" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="43" cy="33" r="2" fill="#f59e0b" />
    </svg>
  );
}

// Subtle thin blue wave lines + small colored dots, like the
// reference badge background.
function CardWaves() {
  return (
    <svg className="id-waves" viewBox="0 0 54 86" preserveAspectRatio="none" aria-hidden="true">
      <path d="M-6 27 C 14 17, 34 35, 60 21" fill="none" stroke="#2563eb" strokeWidth="0.35" opacity="0.20" />
      <path d="M-6 31 C 14 21, 34 39, 60 25" fill="none" stroke="#38bdf8" strokeWidth="0.35" opacity="0.24" />
      <path d="M-6 34 C 14 24, 34 42, 60 28" fill="none" stroke="#2563eb" strokeWidth="0.3" opacity="0.13" />
      <path d="M-6 62 C 16 52, 36 71, 60 57" fill="none" stroke="#2563eb" strokeWidth="0.35" opacity="0.15" />
      <path d="M-6 66 C 16 56, 36 75, 60 61" fill="none" stroke="#38bdf8" strokeWidth="0.35" opacity="0.19" />
      <circle cx="56" cy="4" r="9" fill="none" stroke="#2563eb" strokeWidth="0.3" opacity="0.16" />
      <circle cx="56" cy="4" r="13" fill="none" stroke="#38bdf8" strokeWidth="0.3" opacity="0.13" />
      <circle cx="8.5" cy="41" r="0.95" fill="#f59e0b" opacity="0.85" />
      <circle cx="46.5" cy="47" r="0.95" fill="#06b6d4" opacity="0.8" />
      <circle cx="45" cy="29.5" r="0.7" fill="#f59e0b" opacity="0.7" />
      <circle cx="7" cy="72" r="0.8" fill="#06b6d4" opacity="0.7" />
    </svg>
  );
}

// Four L-shaped corner brackets around a photo or QR code.
function CornerFrame({ className, children }) {
  return (
    <div className={`corner-frame ${className || ''}`}>
      <span className="cf-corner cf-tl"></span>
      <span className="cf-corner cf-tr"></span>
      <span className="cf-corner cf-bl"></span>
      <span className="cf-corner cf-br"></span>
      {children}
    </div>
  );
}

function PersonIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="#2563eb" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="8" r="3.6" />
      <path d="M5 19.5 c1.2-3.4 3.9-5 7-5 s5.8 1.6 7 5" strokeLinecap="round" />
    </svg>
  );
}

function ClassIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="#2563eb" strokeWidth="1.8" aria-hidden="true">
      <path d="M4 20 V9.5 L12 4 l8 5.5 V20" strokeLinejoin="round" />
      <path d="M2.5 20 H21.5" strokeLinecap="round" />
      <path d="M10 20 v-4.5 h4 V20" strokeLinejoin="round" />
    </svg>
  );
}

function PhoneIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="#2563eb" strokeWidth="1.9" aria-hidden="true">
      <path d="M6.6 3.5 L9 3.8 l1.2 3.4 L8.4 9 a12.5 12.5 0 0 0 6.6 6.6 l1.8-1.8 3.4 1.2 0.3 2.4 a2 2 0 0 1-2.1 2.3 C10.5 19 5 13.5 4.3 5.6 a2 2 0 0 1 2.3-2.1 Z" strokeLinejoin="round" />
    </svg>
  );
}

function PinIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="#2563eb" strokeWidth="1.9" aria-hidden="true">
      <path d="M12 21 c-4-4.3-6.5-7.6-6.5-11 A6.5 6.5 0 0 1 12 3.5 6.5 6.5 0 0 1 18.5 10 c0 3.4-2.5 6.7-6.5 11 Z" strokeLinejoin="round" />
      <circle cx="12" cy="10" r="2.4" />
    </svg>
  );
}

// One card FRONT for students and teachers - only the band
// text, the sub-line and the bottom-right cell differ. Long
// names shrink a step (id-name-long / id-name-xlong) and may
// wrap to two lines, so nothing is ever clipped (point 8).
function IdCardFront({ person, school, band, sub, rightLabel, rightValue }) {
  const { t } = useSettings();
  const name = (school && school.name) || t('appName');
  const photo = person.photo ? photoUrl(person.photo) : '';
  const nameLen = (person.name || '').length;
  const nameClass = `id-student-name${nameLen > 34 ? ' id-name-xlong' : nameLen > 22 ? ' id-name-long' : ''}`;
  return (
    <div className="id-card id-card-front">
      <CardWaves />
      <div className="id-slot"></div>
      <div className="id-head">
        <SchoolMark />
        <div className="id-school-name">{name}</div>
        <div className="id-school-tag">{t('tagline')}</div>
      </div>
      <div className="id-photo-wrap">
        <CornerFrame className="id-photo-frame">
          {photo
            ? <img src={photo} alt="" className="id-photo" />
            : <div className="id-photo-initials" style={{ background: avatarColor(person) }}>{initialsOf(person.name)}</div>}
        </CornerFrame>
      </div>
      <div className={nameClass}>{person.name}</div>
      <div className="id-student-sub">{sub}</div>
      <div className="id-band">{band}</div>
      <div className="id-bottom-row">
        <div className="id-bottom-cell">
          <PersonIcon />
          <div>
            <div className="id-bottom-label">ID</div>
            <div className="id-bottom-value">{person.card_code}</div>
          </div>
        </div>
        <div className="id-bottom-div"></div>
        <div className="id-bottom-cell">
          <ClassIcon />
          <div>
            <div className="id-bottom-label">{rightLabel}</div>
            <div className="id-bottom-value id-bottom-class">{rightValue || '—'}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function StudentCardFront({ student, school }) {
  const { t } = useSettings();
  return (
    <IdCardFront
      person={student}
      school={school}
      band="STUDENT"
      sub={`${student.class_name || ''} · ${t('colRoll')} ${student.roll_no || '—'}`}
      rightLabel={t('colClass')}
      rightValue={student.class_name}
    />
  );
}

export function TeacherCardFront({ teacher, school }) {
  const { t } = useSettings();
  return (
    <IdCardFront
      person={teacher}
      school={school}
      band="TEACHER"
      sub={teacher.subject || ''}
      rightLabel={t('subject')}
      rightValue={teacher.subject}
    />
  );
}

// One card BACK for students and teachers: QR + barcode (both
// encode the card code), the person's main contact phone with
// a clear label, the "if found" block, school phone + address,
// and the school-name footer band.
function IdCardBack({ code, heading, mainContact, school }) {
  const { t } = useSettings();
  const name = (school && school.name) || t('appName');
  const [qr, setQr] = useState('');
  const svgRef = useRef(null);

  useEffect(() => {
    let alive = true;
    if (code) {
      QRCode.toDataURL(code, { width: 260, margin: 1 })
        .then((url) => { if (alive) setQr(url); })
        .catch(() => {});
    }
    return () => { alive = false; };
  }, [code]);

  useEffect(() => {
    if (svgRef.current && code) {
      try {
        JsBarcode(svgRef.current, code, {
          format: 'CODE128', height: 26, fontSize: 10, margin: 0, displayValue: false,
        });
      } catch (_) { /* bad code - leave blank */ }
    }
  }, [code]);

  return (
    <div className="id-card id-card-back">
      <CardWaves />
      <div className="id-slot"></div>
      <div className="id-head">
        <SchoolMark small />
        <div className="id-school-name id-school-name-sm">{name}</div>
      </div>
      <div className="id-info-heading">{heading}</div>
      <div className="id-qr-wrap">
        <CornerFrame className="id-qr-frame">
          {qr && <img src={qr} alt="" className="id-qr" />}
        </CornerFrame>
        <div className="id-qr-caption">{t('scanForAttendance')}</div>
      </div>
      <div className="id-barcode">
        <svg ref={svgRef}></svg>
      </div>
      {mainContact && (
        <div className="id-main-contact">
          <PhoneIcon />
          <div>
            <div className="id-main-contact-label">{mainContact.label}</div>
            <div className="id-main-contact-value" dir="ltr">{mainContact.phone || '—'}</div>
          </div>
        </div>
      )}
      <div className="id-found">
        <div className="id-found-title">{t('ifFoundReturn')}</div>
        <div className="id-found-text">{t('returnCardText')}</div>
      </div>
      <div className="id-contacts">
        <div className="id-contact-row">
          <PhoneIcon />
          <span dir="ltr">{(school && school.phone) || '—'}</span>
        </div>
        <div className="id-contact-row">
          <PinIcon />
          <span>{(school && school.address) || '—'}</span>
        </div>
      </div>
      <div className="id-band id-band-footer">{name}</div>
    </div>
  );
}

export function StudentCardBack({ student, school }) {
  const { t } = useSettings();
  return (
    <IdCardBack
      code={student.card_code}
      heading={t('studentInfo')}
      mainContact={{ label: t('guardianPhoneLabel'), phone: student.parent_phone }}
      school={school}
    />
  );
}

export function TeacherCardBack({ teacher, school }) {
  const { t } = useSettings();
  return (
    <IdCardBack
      code={teacher.card_code}
      heading={t('teacherInfo')}
      mainContact={{ label: t('teacherPhoneLabel'), phone: teacher.phone }}
      school={school}
    />
  );
}

// On-screen preview: front and back side by side.
export function StudentCard({ student, school, schoolName }) {
  const sch = school || { name: schoolName || '' };
  return (
    <div className="id-card-pair">
      <StudentCardFront student={student} school={sch} />
      <StudentCardBack student={student} school={sch} />
    </div>
  );
}

export function TeacherCard({ teacher, school, schoolName }) {
  const sch = school || { name: schoolName || '' };
  return (
    <div className="id-card-pair">
      <TeacherCardFront teacher={teacher} school={sch} />
      <TeacherCardBack teacher={teacher} school={sch} />
    </div>
  );
}

// Renders cards into the hidden print area: ALL fronts first,
// then ALL backs (one side per printed page), so the user can
// print the fronts, flip the paper stack, and print the backs
// behind them. Put ONE of these on a page and call window.print()
// - the print CSS shows only this.
export function PrintArea({ students, school, schoolName }) {
  if (!students || !students.length) return null;
  const sch = school || { name: schoolName || '' };
  return (
    <div className="print-area">
      {students.map((s) => <StudentCardFront key={`f-${s.id}`} student={s} school={sch} />)}
      {students.map((s) => <StudentCardBack key={`b-${s.id}`} student={s} school={sch} />)}
    </div>
  );
}

export function TeacherPrintArea({ teachers, school, schoolName }) {
  if (!teachers || !teachers.length) return null;
  const sch = school || { name: schoolName || '' };
  return (
    <div className="print-area">
      {teachers.map((x) => <TeacherCardFront key={`f-${x.id}`} teacher={x} school={sch} />)}
      {teachers.map((x) => <TeacherCardBack key={`b-${x.id}`} teacher={x} school={sch} />)}
    </div>
  );
}
