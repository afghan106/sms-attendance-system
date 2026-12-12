# SMS Attendance Management System

A complete school attendance system: students scan their ID card at the gate, attendance is recorded with entry/exit times, and parents automatically receive an SMS from the school's own SIM card — no paid SMS service needed.

![Student ID card](docs/student-card-preview.png)

## Key Features

- **Students & teachers** — full profiles with photos, classes, fees/salary tracking, balances
- **Printable ID cards** — QR + CODE128 barcode cards (single or whole-class bulk print)
- **Scan attendance** — USB scanner, typed code, web camera, or the companion Android app; Present/Late by school start time + grace period, Fridays excluded
- **Automatic parent SMS** — entry, exit, absent and late messages via USB GSM modem, phone gateway app, or the Android companion app sending from the phone's own SIM; optional WhatsApp channel (license add-on)
- **Android companion app** — Capacitor app in `mobile-app/` for live card scanning and native SMS sending (APK is built separately and not committed)
- **Reports** — date-range attendance, fees, salaries, message logs, styled Excel export
- **Backup & licensing** — one-click database backup/restore, automatic daily backups, Ed25519 hardware-locked licenses with add-on features (WhatsApp, cloud sync)
- **Bilingual UI** — English / Pashto with RTL, light/dark themes
- **Windows desktop app** — Electron packaging

## Tech Stack

React (Vite) · Node.js · Express · SQLite (`node:sqlite`) · Electron · Capacitor (Android)

## Run Locally

```bash
# terminal 1 — backend (http://localhost:5050)
cd backend && npm install && npm start

# terminal 2 — frontend (http://localhost:5173)
cd frontend && npm install && npm run dev
```

Default login (seeded): **admin / admin123**.

---

Developed by **Shakir Afghan** — Full Stack Web Developer
[LinkedIn](https://www.linkedin.com/in/shakir-afghan-91b302310/) · [Fiverr](https://www.fiverr.com/shakir808106)
