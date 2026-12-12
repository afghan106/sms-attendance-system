# 📱 SMS Attendance Management System

A complete attendance system for a school. Teachers mark students
present / absent / late — and the **parents of absent students
automatically receive an SMS** on their phone, sent with **the
school's own SIM card** (your own SMS package, no internet service
needed) — through a USB GSM modem, through an Android phone
running a free gateway app, or through the system's own phone
app (all three ways are described below).

**Built with:** React (frontend) + Node.js / Express (backend) +
SQLite (database) — and it can be packaged as a Windows **.exe**
with Electron.

## What it does

- **Dashboard** — today's present / absent / late counts and %,
  SMS sent today and this month, students & classes totals, and a
  warning list of students below **75% attendance** this month
- **Classes** — add classes (e.g. "Grade 5 - A") with the teacher's name
  and a **monthly fee** per class
- **Students** — name, class, roll number, parent name and **parent
  phone number** (the SMS goes to this number), plus father/guardian
  name, date of birth, gender, home address, admission date, an
  optional second phone, an optional per-student fee, and a **photo**.
  Search and filter by class. Every student has a detail page with
  *everything*: all their info, their ID card, fee summary and
  payments, full attendance history (with entry times) and their
  SMS history
- **Fees** — each class has a monthly fee (a student can have their
  own). The student page shows total expected (admission month →
  this month), total paid and balance due; record payments there
- **Student ID cards** — every student gets a portrait ID card
  (photo, name, class, roll number) with a **QR code and a barcode**
  (code STD-0001, STD-0002, …) on the back. Print one card from the
  student page, or a whole class of cards from the Classes page
- **Scan Attendance (school gate)** — scan a student's card with a
  USB barcode scanner gun (or the camera) and the student is marked
  in **with the entry time**. On time = Present, after the grace
  minutes = Late, and the parent instantly gets an
  *"entered school"* SMS. Scanning the same card twice changes
  nothing. **Friday is a holiday** — scans are refused and Fridays
  never count in attendance percentages
- **Mark Attendance** — pick a class and a date, tap Present /
  Absent / Late for each student (or "Mark all present"), Save.
  For every student marked **Absent** (and **Late**, if enabled in
  Settings) an SMS to the parent is created and sent automatically
- **SMS Log** — every message with date/time, student, parent
  phone, the message text and its status: **sent / queued / failed**.
  If the modem is not connected, messages wait as **queued** and
  you can press **Retry sending** later — nothing is ever lost.
  You can also send a one-off manual SMS (e.g. an announcement)
- **Reports** — per-class attendance % for any month, the
  most-absent students list, and SMS counts
- **Backup** — download the whole database as one file in Settings,
  restore it there too (a safety copy of the current data is made
  first), **plus an automatic backup every day** into
  `data\backups` (the newest 14 are kept)

## Sending real SMS (your own SIM)

The system sends SMS with **your own SIM card and your own SMS
package** — it does not use any online SMS service. There are
three ways; choose one in **Settings → SMS sending**:

- **A. USB GSM modem** — a small USB stick with your SIM inside
  (next section).
- **B. Your Android phone** — the free *SMS Gateway* app on the
  phone; the SIM stays in the phone (section after that).
- **C. The Phone App (APK)** — the system's own *SMS Attendance
  Scanner* app on the school phone. In this mode the computer
  sends nothing itself: every message simply waits in the queue
  ("Waiting for the phone app to send") and the phone app picks
  the messages up and sends them from its own SIM. Choose this
  when the same phone is used at the gate for scanning — and
  keep the phone app open during school hours.

1. Buy any **USB GSM modem / dongle** (for example a Huawei USB
   modem). They are cheap and sold in every computer market.
2. Put **your SIM card** in it — buy an **SMS package/bundle** on
   that SIM so the messages are cheap.
3. Plug the modem into the school PC (USB). Windows installs it
   as a **COM port**.
4. Find the port number: open **Device Manager → Ports (COM & LPT)**
   and look for the modem, e.g. `COM3`.
5. In the app: **Settings → SMS Modem** — tick **"Send SMS through
   the USB modem"**, then either press **🔍 Auto-detect phone /
   modem** (recommended — see below) or type the port yourself
   (e.g. `COM3`), keep baud rate **115200**, and **Save**.
6. Press **🔌 Test modem**. It should say **"Modem found ✔"** and
   show the signal strength. You can also type your own phone
   number there to receive a real test SMS.
7. Done — from now on, saving attendance sends the parent SMS
   automatically. If the modem is unplugged, messages simply wait
   in the **SMS Log** as *queued* until you plug it in and press
   **Retry sending**.

The message texts are yours to edit in **Settings**. They are
split by channel, because the two channels behave differently:

- **📩 SMS messages** — ONE single line each. A line break in the
  text made some phones refuse the SMS entirely, so the SMS
  wording keeps everything on one line with the school name
  inside the sentence. Default absent SMS:

  > Assalamu Alaikum. {name} ({class}) is absent from {school} today, {date}.

- **🟢 WhatsApp messages** — the school name on its own first
  line, which WhatsApp displays nicely. Default absent message:

  > khair al bayan
  > Assalamu Alaikum. {name} ({class}) is absent from school today, {date}.

You can use `{name}` (student), `{class}`, `{date}`, `{time}` and `{school}`.

### Auto-detect: let the app find the modem or phone itself

Instead of hunting for the COM port number, open
**Settings → SMS Modem** and press **🔍 Auto-detect phone / modem**.
The app tries every serial port on the PC and saves the first one
that answers like a GSM modem. You can also tick **"Auto-detect
the modem when the server starts"** so it finds the device by
itself every morning.

> **Honest note about phones:** auto-detect finds USB GSM modems
> and phones that expose a modem COM port over USB. **Many modern
> Android phones do NOT offer AT commands over a plain USB cable**
> — if your phone is one of those, auto-detect will (correctly)
> not find it. In that case a cheap **USB GSM modem with your SIM**
> inside is the reliable path — or use the phone gateway app in
> the next section instead. The app supports both, and any SMS
> that could not be sent waits in the SMS Log as *queued* and goes
> out the moment a device is found.

## Sending SMS with your Android phone (gateway app)

No modem? Your Android phone can send the SMS instead. The **SIM
stays in the phone**, and every message uses **your own SMS
package** — the PC just tells the phone what to send, over your
local Wi-Fi (or the USB cable with tethering on). No internet and
no online service is involved.

1. Install the free **"SMS Gateway"** app on the phone — get it
   from **sms-gate.app** (the app by Capcom).
2. Open the app and turn ON **"Local server"**. Set a **username
   and password** there (you choose them — remember them).
3. Connect the phone and this PC to the **same Wi-Fi** network —
   or plug the phone in with the USB cable and turn on **USB
   tethering** in the phone's settings.
4. The app shows an **address** on its screen, looking like
   `http://192.168.1.50:8080`. In this system open
   **Settings → SMS sending**, turn SMS on, choose
   **📱 Phone Gateway App**, and type that **address**, the same
   **username** and the same **password**. Press **Save**.
5. Press **📶 Test connection**. It should say the gateway is
   reachable. Then type your own number and press
   **✉️ Send test SMS** — the phone sends you a real test message.
6. Done — from now on, saving attendance (and gate scans) sends
   the parent SMS through the phone automatically.

**Important:** the phone must stay **on**, with the **gateway app
running** and the **Local server ON**, during school hours — it
is the phone that actually sends the messages. If the phone is
off or the app is closed, messages wait in the **SMS Log** as
*queued* (nothing is lost) and go out when the phone is back —
just press **Retry sending**.

**If Test connection fails, read its message — it tells you
exactly which part is wrong:** *no answer* = the phone/app/Wi-Fi
side (check the list it shows); *login rejected (401)* = the
username or password here does not match the one in the app's
Local Server section; *not found (404)* = the address is wrong.
Parent numbers can stay in the normal local format
(`0700 123 456`) — for gateway sends the system automatically
converts them to the international format (`+93700123456`) the
app requires.

## WhatsApp messages (license add-on)

Parents can also receive the attendance messages on **WhatsApp**,
next to the SMS. This is a **paid add-on**: it only works when
your license includes the `whatsapp` feature — ask your provider
to add it. Without the feature, Settings shows the WhatsApp card
as locked and no WhatsApp messages are created.

How it works: the system links the **school's own WhatsApp
number** as a *linked device* (the same idea as WhatsApp Web) and
sends from that number. Setup, once:

1. Open **Settings → 🟢 WhatsApp messages** and tick
   **"Also send every parent message on WhatsApp"**, then Save.
2. Press **🔗 Connect WhatsApp**. A QR code appears.
3. On the school phone open **WhatsApp → Settings → Linked
   devices → Link a device** and scan the QR code.
4. The card shows **Connected**. Send a **test WhatsApp** to your
   own number to check.
5. From now on, every absent / late / entry message is sent by
   SMS **and** by WhatsApp. The **SMS Log** shows both — use the
   **Channel** filter (All / SMS / WhatsApp) to see one kind.
   WhatsApp messages that could not go out (phone offline,
   WhatsApp disconnected) wait as *queued* with the reason, and
   **Retry sending** tries again.

Parent numbers are converted automatically: a local number like
`0700 123 456` is sent to `93700123456` on WhatsApp.

> **Warning (the same text is shown in Settings):** WhatsApp sending uses a linked-device connection (unofficial). Meta may restrict numbers that send many messages — use the school's own number and message only parents who agreed to receive them. The official WhatsApp Business API is the paid alternative.

The WhatsApp package is **optional** — if it is not installed the
app still runs normally and WhatsApp rows simply stay *queued*
with the reason "WhatsApp not connected". The pairing is stored
in `data\whatsapp-auth`, so it survives restarts; use
**Disconnect** in Settings to unlink the number.

**If WhatsApp sends start failing with "bad-request":** a stored
per-contact session has probably gone stale. The system repairs
this by itself after repeated session/decrypt errors, and you
can also press **🔧 Reset WhatsApp sessions** in the Settings
WhatsApp card at any time. A reset deletes only the damaged
`session-*.json` files — the phone **stays linked** (no new QR
scan) and fresh secure sessions are created automatically.
WhatsApp problems can also never stop the school system: errors
inside the WhatsApp library are logged as
`[whatsapp] background error ignored: …` and the app keeps
running.

## Cloud Sync (license add-on)

Cloud Sync keeps a **backup copy of the school's whole database
on a cloud server**, so a broken school PC never means lost
data. This is a **paid add-on**: it only works when your license
includes the `cloudSync` feature — ask your provider to add it.
Without the feature, Settings shows the Cloud Sync card as
locked and every `/api/sync/…` address answers "feature
required".

**For the provider — hosting the cloud server.** The folder
`cloud-server\` next to the app holds one small file,
`cloud-server.js`. It needs only Node.js (no `npm install`):

```
node cloud-server.js
```

It listens on port **6161** (change with the `PORT` environment
variable) and stores one snapshot per school PC in
`cloud-data.json` beside it, keyed by the PC's hardware ID. Only
a hash of each school's sync key is stored, never the key
itself. Check it any time with `GET /health`; the last-sync
time of a school is at `GET /sync/status?hwid=…&syncKey=…`.

**For the school — turning it on:**

1. Open **Settings → ☁️ Cloud Sync**.
2. Type the **cloud server address** your provider gives you,
   e.g. `http://123.45.67.89:6161`.
3. Choose a **sync key** — any secret words. The first sync
   locks this PC to that key on the server; later syncs must use
   the same key. The key is never shown back in Settings after
   saving (only "key saved").
4. Press **Save**, then **☁️ Sync now**. The card shows the
   result and the time of the last sync.
5. Optionally tick **Automatic cloud sync**: while the app is
   running it then syncs by itself **every 6 hours**.

Each sync uploads one snapshot — the complete database file,
the same file as **Settings → Download backup** — and the
server keeps the newest one per school. To recover a school,
the provider takes that snapshot from `cloud-data.json` (or the
school pulls it back with `GET /sync/pull?hwid=…&syncKey=…`) and
restores it with **Settings → Restore backup** on the new PC.

## Student ID cards & printing

Every student automatically owns a card code — `STD-0001`,
`STD-0002`, … — shown on their page and in the students list.

- **One card:** open the student → **🖨 Print card**
- **A whole class:** Classes page → **🖨 Print cards** on the class

The card is real ID-card size (54 × 86 mm, CR80 portrait) with two
sides. The **front** shows the school name, the student's photo (or
their initials when there is no photo), name, class and roll number,
and their ID code. The **back** shows a **QR code** and a **CODE128
barcode** — both carry the same card code, so the gate scanner can
read either — plus the school phone and address so a lost card can
be returned.

- **One card:** open the student → **🖨 Print card** (front prints
  first, then the back)
- **A whole class:** Classes page → **🖨 Print cards** (all fronts
  print first, then all backs)

Print the fronts, flip the paper stack over, and print again so
each back lands behind its front. Print on card stock or paper, cut
out, and (best) laminate. In the print dialog choose your printer —
only the card(s) print, nothing else from the screen.

## Scan attendance at the gate

1. Print the students' cards (above) and give one to each student.
2. Plug a **USB barcode scanner gun** into the PC (any cheap one —
   it works like a keyboard, no driver needed). No gun? On a
   phone/tablet browser you can use the **📷 Camera** button
   instead (Chrome/Edge support it).
3. Open the **📷 Scan Cards** page and leave it open. The big box
   keeps the focus by itself — just scan, scan, scan.
4. Each scan records the student for today with the **entry time**:
   - at or before **school start + grace minutes** → **Present**
   - later → **Late**
   - and the parent receives the *entry SMS* (editable in Settings)
5. Scanning the same card again the same day is harmless — the
   first entry time stays, and no second SMS is sent.
6. **Friday is the weekly holiday:** the scan page shows a big
   holiday warning and nothing is recorded.

Under the scanner box you see **today's scans** — tap any row to
open that student's page.

## Scan cards with a phone (same Wi-Fi)

No scanner gun? A phone on the school Wi-Fi can be the gate
scanner:

1. Connect the **phone and the PC to the same Wi-Fi**.
2. On the PC open **Settings** → the **📷 Phone scanner** card
   shows the address (like `http://192.168.1.20:5050/scan`) and a
   **QR code** for it.
3. Scan that QR code with the phone (or type the address into the
   phone's browser).
4. **Log in once** on the phone (admin / your password) — the
   Scan page opens.
5. Keep the page open at the gate. For each student tap the big
   **📸 Take a photo of the card** button, take the photo, done —
   the attendance and the parent messages happen by themselves.

> **Honest note about live video scanning:** phone browsers only
> allow live camera video on secure (HTTPS) pages, so on the
> school's plain LAN address the live-camera button cannot work.
> The **photo button is the way on the LAN**: it opens the camera
> app, you take **one photo per student**, and the app reads the
> QR code or the barcode from the photo. (On the PC itself, at
> `http://localhost:5050`, the live 📷 Camera button does work in
> Chrome/Edge, and a USB scanner gun works everywhere.)

## Phone app (APK) — live scanning + the phone sends the SMS itself

The companion Android app **SMS Attendance Scanner**
(`sms-attendance-scanner.apk`, source in `mobile-app/`) does the
two jobs a browser page cannot:

- **Live camera scanning** at the gate — point the phone at a
  card, it reads the QR code or barcode *live* (no photo button)
  and records the attendance on the PC right away.
- **The phone sends the parent SMS from its own SIM card** —
  no modem on the PC and no third-party gateway app needed.
  Messages that are waiting in the SMS Log as **queued** are
  picked up by the phone and sent by themselves.

### Install and first setup

1. Copy **sms-attendance-scanner.apk** to the phone and open it.
   Android asks to allow installing from your files app/browser
   ("unknown apps") — allow it, then install.
2. Connect the phone to the **same Wi-Fi** as the school PC and
   make sure the system is running on the PC.
3. Open the app → **📷 Scan the Settings QR code** (the QR in
   **Settings → Phone scanner** on the PC), or type the PC
   address yourself, then log in with the system username and
   password (first time: `admin` / `admin123`).
4. The first time you scan a card, allow the **Camera**
   permission. The first time the app sends an SMS, allow the
   **SMS** permission. Without the SMS permission the app can
   scan but cannot send.

### Every school day

- **Scan tab:** tap **📷 Start scanning** and hold each card in
  the frame. You see the student's name with **✔ PRESENT** (or
  **⏰ LATE**) and the entry time, hear a beep, and the next card
  can be scanned right away. A card scanned twice shows
  "Already scanned today"; on Fridays it shows the holiday
  message and nothing is recorded.
- **Messages tab:** the app checks every ~15 seconds for parent
  messages still **queued** on the PC and sends them from the
  phone's SIM (turn **Send automatically** off if you prefer to
  tap **Send SMS** yourself). Sent/failed counts are shown, and
  every result is written back to the PC's SMS Log — a failed
  message stays queued with its reason and is retried.
- If a scan creates a message while you are scanning, the phone
  tries to send it immediately too.

### WhatsApp in the phone app — the honest note

Android does **not** let any app send WhatsApp messages silently
in the background. So in the phone app, WhatsApp is
**tap-to-send**: each waiting message has a **💬 WhatsApp**
button that opens WhatsApp with the message already written —
you tap **Send** there yourself, then (if you want the PC log to
agree) tap **Mark sent** in the app. **Automatic** WhatsApp
sending exists only on the PC, as the linked-WhatsApp license
add-on described above.

### Building the app yourself

Open `mobile-app/` in Android Studio (after `npm install` and
`npx cap sync android`), or build from the command line with
`npm run build:apk` — the result is
`android/app/build/outputs/apk/debug/app-debug.apk`
(debug-signed, ready to sideload).

## School hours & the late rule

In **Settings → School hours & gate scan**:

- **School starts / ends** — the official times of your school
- **Late after (minutes)** — the grace: start 07:30 + 15 minutes
  means scans until 07:45 are Present, 07:46 and later are Late
- **Entry message** — the SMS parents get on a scan; you can use
  `{name}`, `{class}`, `{time}` (entry time), `{date}`, `{school}`

## Fees

- Set the **monthly fee** on each class (Classes → Edit).
- A student can have their **own fee** (Students → Edit → Monthly
  fee) — leave it empty to use the class fee.
- The student page does the math: **expected** = months from the
  admission month through this month × monthly fee; then
  **paid** and **balance due**. Record each payment with amount,
  date and a note; wrong payments can be deleted.
- Reports shows the school-wide fee totals per class.

## Languages and theme

Use the small buttons in the left menu, or the **Settings** page:

- 🌙 / ☀️ — **dark and light theme**
- **پښتو / English** — full language switch; Pashto also flips the
  app right-to-left, like a real Pashto app
- **School name, phone and address** — in Settings. The school name
  is shown in the menu and used inside the SMS messages

## First login

- Username: **admin**
- Password: **admin123**

## Activation (license)

A fresh copy of the app opens on an **activation screen** first:

1. The screen shows the PC's **Hardware ID** and a request code
   (`SA-REQ.…`) — send it to the developer.
2. The developer creates a license code (`SA-LIC.…`) with the
   separate **License Creator** tool.
3. Paste the license code → the app unlocks. The license works
   only on that one PC. Plans: trial / monthly / yearly / lifetime.
   A license can also carry **add-on features** (today:
   `whatsapp` — see "WhatsApp messages" above) when the provider
   includes them.

Your current license is shown in **Settings → License** (there is
also a Remove license button there).

The app starts with small demo data (Demo School, 3 classes with
fees, 12 students with card codes, today's attendance with entry
times, a few fee payments and their SMS in the log) so you can see
how everything works. Delete the demo students and classes any
time and add your own.

## Run it for testing (development)

You need Node.js installed. Open **two** terminals:

**Terminal 1 — backend** (port 5050):

```
cd sms-attendance\backend
npm install
npm start
```

**Terminal 2 — frontend** (port 5173):

```
cd sms-attendance\frontend
npm install
npm run dev
```

Then open **http://localhost:5173** in your browser and log in.

Other PCs or phones on the **same Wi-Fi** can also open it:
`http://<the-PC's-IP-address>:5173`

> The modem package (`serialport`) is optional. If it cannot be
> installed on some PC, the app still works fully — the SMS just
> stay *queued* in the SMS Log until the modem works.

## Your data

All data is saved in one file: `sms-attendance\data\attendance.db`
It lives **outside** the code folders, so replacing the backend or
frontend folder never deletes your students. Daily backups are in
`sms-attendance\data\backups`. To back up by hand, just copy the
`attendance.db` file (or use Settings → Download backup).

## Build the Windows .exe (Electron)

Do this once the system is finished and tested, on your Windows PC:

```
cd sms-attendance
npm install
npm run dist
```

The installer is created in the `dist` folder. Install it like any
Windows program — it puts an **SMS Attendance Management System**
shortcut on the desktop. In the .exe version the database is kept
in your Windows app-data folder, so reinstalling or updating the
app never deletes the school's data.

> The first `npm install` needs internet (it downloads Electron, ~a
> few minutes). After that, building again works offline.

## Folder guide

| Folder | What it is |
|---|---|
| `backend` | Node.js + Express server and the API (port 5050) |
| `frontend` | React app (the screens) |
| `electron` | The desktop shell used only for the .exe |
| `data` | Your database file + daily backups (created automatically). The WhatsApp pairing, when used, is kept in `data\whatsapp-auth` |
