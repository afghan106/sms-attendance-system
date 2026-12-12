// ============================================================
//  SMS Attendance Scanner - phone companion app
//  - Scans student ID cards (QR + CODE128) with the live camera
//    (ML Kit) and records attendance on the school PC.
//  - Sends queued parent SMS from THIS phone's own SIM card
//    (local SmsSender plugin -> Android SmsManager).
//  - WhatsApp is tap-to-send only: Android cannot send WhatsApp
//    messages silently, so the button opens WhatsApp with the
//    message ready and a person taps Send. (Automatic WhatsApp
//    exists on the PC as the linked-WhatsApp license add-on.)
// ============================================================
(function () {
  'use strict';

  var Cap = window.Capacitor || {};
  var Plugins = Cap.Plugins || {};
  var BarcodeScanner = Plugins.BarcodeScanner || null;
  var SmsSender = null;
  try { SmsSender = Cap.registerPlugin ? Cap.registerPlugin('SmsSender') : null; } catch (e) { /* fall through */ }
  if (!SmsSender) SmsSender = Plugins.SmsSender || null;

  var $ = function (id) { return document.getElementById(id); };

  // ---------- saved state ----------
  var store = {
    get server() { return localStorage.getItem('sas_server') || ''; },
    set server(v) { v ? localStorage.setItem('sas_server', v) : localStorage.removeItem('sas_server'); },
    get token() { return localStorage.getItem('sas_token') || ''; },
    set token(v) { v ? localStorage.setItem('sas_token', v) : localStorage.removeItem('sas_token'); },
    get autosend() { return localStorage.getItem('sas_autosend') !== '0'; },
    set autosend(v) { localStorage.setItem('sas_autosend', v ? '1' : '0'); },
    get mode() { return localStorage.getItem('sas_mode') === 'out' ? 'out' : 'in'; },
    set mode(v) { localStorage.setItem('sas_mode', v === 'out' ? 'out' : 'in'); },
    // The SIM the user picked for sending (a subscriptionId).
    // null = automatic: the phone's default SMS subscription.
    get sim() {
      var v = localStorage.getItem('sas_sim');
      return (v === null || v === '') ? null : parseInt(v, 10);
    },
    set sim(v) {
      (v === null || v === undefined || v === '') ? localStorage.removeItem('sas_sim')
        : localStorage.setItem('sas_sim', String(v));
    },
    // The SIM the app LEARNED sends successfully: after a send
    // failed with a generic failure on the automatic path, the
    // automatic retry on the other SIM succeeded (see sendOne).
    // Kept apart from the manual pick on purpose: a manual pick
    // always wins and disables auto-learning, while a learned
    // SIM only fills the gap while the picker is on Automatic.
    get learnedSim() {
      var v = localStorage.getItem('sas_sim_learned');
      return (v === null || v === '') ? null : parseInt(v, 10);
    },
    set learnedSim(v) {
      (v === null || v === undefined || v === '') ? localStorage.removeItem('sas_sim_learned')
        : localStorage.setItem('sas_sim_learned', String(v));
    },
    // The sending METHOD adopted by the "SMS sending test"
    // (v1.1.6): 'default' = SmsManager.getDefault() with no
    // subscription involved, 'subscription' = the SIM path
    // (smsManagerFor). null = never tested: sends use the SIM
    // path as before. Once adopted, EVERY send (automatic and
    // manual) routes through the adopted method; the manual
    // SIM picker only applies while the method is the SIM one.
    get sendMethod() {
      var v = localStorage.getItem('sas_send_method');
      return (v === 'default' || v === 'subscription') ? v : null;
    },
    set sendMethod(v) {
      (v === 'default' || v === 'subscription') ? localStorage.setItem('sas_send_method', v)
        : localStorage.removeItem('sas_send_method');
    },
    // The TRACKED flag adopted together with the method
    // (v1.1.7): true = sends carry a sent-result PendingIntent
    // and are confirmed by the phone; false = SIMPLE sends -
    // no intent attached, nothing awaited, "sent" means the
    // phone accepted the message without refusing it (some
    // firmware refuses TRACKED sends from third-party apps).
    // null = never tested: tracked, the historical behavior.
    // The adopted combination is (sendMethod, sendTracked).
    // Since v1.1.9 the STYLE record below (sendStyle) is the
    // source of truth; this boolean survives only as the
    // migration source for pre-style records and as the sync
    // target the style setter maintains.
    get sendTracked() {
      var v = localStorage.getItem('sas_send_tracked');
      return v === null ? null : (v === '1');
    },
    set sendTracked(v) {
      (v === null || v === undefined) ? localStorage.removeItem('sas_send_tracked')
        : localStorage.setItem('sas_send_tracked', v ? '1' : '0');
    },
    // The receipt STYLE adopted together with the method
    // (v1.1.9): WHICH confirmation a send asks the phone for.
    //   'tracked'  - the original: a sent-result PendingIntent
    //                with an implicit, package-scoped action,
    //                caught by a receiver the plugin registers
    //                dynamically at startup;
    //   'tracked2' - the receipt PendingIntent is immutable
    //                and names a manifest-declared receiver
    //                EXPLICITLY, by component;
    //   'delivery' - no sent receipt at all: only a DELIVERY
    //                report receipt, so a message counts as
    //                sent only when the network confirms the
    //                other phone RECEIVED it (carrier support
    //                for delivery reports varies);
    //   'simple'   - no receipt of any kind (v1.1.7): the
    //                phone accepting the send is all we know.
    // Adoption priority is the ladder's order - the FIRST
    // combination the phone accepts wins, whatever its style.
    // (Through v1.1.9 the ladder tried tracked styles first,
    // hoping to restore the phone's real verdict; on the
    // user's Huawei EVERY tracked style is refused and
    // delivery reports never arrive, so since v1.2.1 the
    // ladder tries the proven simple sends FIRST and keeps
    // the tracked/delivery rungs as fallback diagnostics.)
    // The pre-style record (v1.1.7's boolean
    // sas_send_tracked) migrates on read: '1' -> 'tracked',
    // '0' -> 'simple'; the setter keeps that boolean in sync
    // (simple is the only untracked style). null = never
    // tested: sends use 'tracked', the historical behavior.
    // The adopted combination is (sendMethod, sendStyle).
    get sendStyle() {
      var v = localStorage.getItem('sas_send_style');
      if (v === 'simple' || v === 'tracked' || v === 'tracked2' || v === 'delivery') return v;
      var t = localStorage.getItem('sas_send_tracked');
      if (t !== null) return t === '1' ? 'tracked' : 'simple';
      return null;
    },
    set sendStyle(v) {
      if (v === 'simple' || v === 'tracked' || v === 'tracked2' || v === 'delivery') {
        localStorage.setItem('sas_send_style', v);
        localStorage.setItem('sas_send_tracked', v === 'simple' ? '0' : '1');
      } else {
        localStorage.removeItem('sas_send_style');
        localStorage.removeItem('sas_send_tracked');
      }
    },
    // The GSM-STRICT treatment adopted by the sending test
    // (v1.1.8, its Test 6): when true, every non-Arabic text
    // is mapped onto the GSM 03.38 alphabet by the plugin
    // before sending (the 'strict' send flag), so no hidden
    // character can flip a message to UCS-2. Arabic-script
    // (Pashto/Dari) messages are exempt - the plugin sends
    // them as-is and their cards say "Unicode message".
    get sendGsmStrict() { return localStorage.getItem('sas_send_gsmstrict') === '1'; },
    set sendGsmStrict(v) {
      v ? localStorage.setItem('sas_send_gsmstrict', '1')
        : localStorage.removeItem('sas_send_gsmstrict');
    },
  };

  var state = {
    tab: 'scan',
    scanning: false,      // camera live
    handling: false,      // a decoded code is being processed
    qrForSetup: false,    // the current scan is for the setup QR
    sending: false,       // the SMS queue is being worked on
    inFlight: {},         // message ids currently being sent
    lastTry: {},          // message id -> THIS phone's own last failure reason (session only)
    pending: [],          // last pending-messages list
    sims: [],             // active SIM subscriptions (from the plugin)
    simsPermission: true, // READ_PHONE_STATE granted (SIM list readable)
    defSms: null,         // { isDefault, defaultPackage } or null when unknown
    learnedNotice: '',    // "✓ Learned: ..." line for the pinned SIM bar
    testRunning: false,   // the SMS sending test is in progress
    testInfo: null,       // diagnostics of the current real message (v1.1.8): plugin messageInfo result
    testInfoFor: '',      // the message text testInfo belongs to (avoid re-analysing on every poll)
    infoNote: '',         // transient note (e.g. "Sent via other SIM")
    lockNotice: '',       // confirmation line of the proven-method lock (v1.2.0)
    battery: null,        // { supported, ignoring } battery-exemption status, or null (v1.2.0)
    lastCheck: null,      // queue pulse (v1.2.0): { at, ok, reason } of the last pending-messages poll
    sendAllRunning: false, // the "Send all waiting now" walk is in progress (v1.2.0)
    sentLog: [],          // sent history (v1.2.1): this session's sent messages, newest first (UI bookkeeping only)
    sentCount: 0,
    failedCount: 0,
    pollTimer: null,
  };

  // ---------- tiny helpers ----------
  function beep(ok) {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      var ctx = new Ctx();
      var t = ctx.currentTime;
      function tone(freq, at, dur) {
        var o = ctx.createOscillator(); var g = ctx.createGain();
        o.frequency.value = freq; o.type = 'sine';
        g.gain.setValueAtTime(0.15, t + at);
        g.gain.exponentialRampToValueAtTime(0.001, t + at + dur);
        o.connect(g); g.connect(ctx.destination);
        o.start(t + at); o.stop(t + at + dur);
      }
      if (ok) { tone(880, 0, 0.1); tone(1318, 0.1, 0.14); }
      else { tone(180, 0, 0.25); }
    } catch (e) { /* sound is a nicety only */ }
    try { navigator.vibrate && navigator.vibrate(ok ? 70 : [60, 40, 60]); } catch (e) { /* ignore */ }
  }

  function deriveBase(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    try {
      var u = new URL(s);
      return u.protocol + '//' + u.host;
    } catch (e) {
      return s.replace(/\/+$/, '').replace(/\/scan$/, '');
    }
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = { 'Content-Type': 'application/json' };
    if (store.token) headers.Authorization = 'Bearer ' + store.token;
    return fetch(store.server + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (json) {
        return { status: r.status, json: json };
      });
    });
  }

  function show(el) { el.classList.remove('hidden'); }
  function hide(el) { el.classList.add('hidden'); }

  // ---------- screens ----------
  function showSetup(msg) {
    stopPolling();
    stopScanning();
    show($('screen-setup')); hide($('screen-main'));
    if (store.server) $('in-server').value = store.server;
    var err = $('setup-error');
    if (msg) { err.textContent = msg; show(err); } else { hide(err); }
  }

  function showMain() {
    hide($('screen-setup')); show($('screen-main'));
    $('server-line').textContent = 'Connected to ' + store.server;
    switchTab('scan');
    loadSims();
    refreshPending(); // also keeps the badge honest
    startPolling();
  }

  function switchTab(tab) {
    state.tab = tab;
    $('tabbtn-scan').classList.toggle('active', tab === 'scan');
    $('tabbtn-messages').classList.toggle('active', tab === 'messages');
    $('tab-scan').classList.toggle('hidden', tab !== 'scan');
    $('tab-messages').classList.toggle('hidden', tab !== 'messages');
    if (tab === 'messages') { loadSims(); loadDefaultSms(); loadBattery(); refreshPending(); refreshTestDiagnostics(); }
    if (tab !== 'scan') stopScanning();
  }

  // ---------- login ----------
  function doLogin() {
    var base = deriveBase($('in-server').value);
    var user = $('in-user').value.trim();
    var pass = $('in-pass').value;
    var err = $('setup-error');
    hide(err);
    if (!base) { err.textContent = 'Enter the school computer address first (or scan the QR code).'; show(err); return; }
    if (!user || !pass) { err.textContent = 'Enter the username and password.'; show(err); return; }
    store.server = base;
    $('btn-login').textContent = 'Connecting…';
    fetch(base + '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: user, password: pass }),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (json) { return { status: r.status, json: json }; });
    }).then(function (res) {
      $('btn-login').textContent = 'Connect & log in';
      if (res.status === 200 && res.json.token) {
        store.token = res.json.token;
        showMain();
      } else if (res.status === 403 && res.json.licenseRequired) {
        err.textContent = 'The system on the school computer is not activated yet. Activate it on the PC first, then try again.';
        show(err);
      } else if (res.status === 401) {
        err.textContent = 'Wrong username or password.';
        show(err);
      } else {
        err.textContent = (res.json && res.json.error) || ('The server answered with an error (' + res.status + ').');
        show(err);
      }
    }).catch(function () {
      $('btn-login').textContent = 'Connect & log in';
      err.textContent = 'Cannot reach the school computer. Is this phone on the same Wi-Fi, and is the address right?';
      show(err);
    });
  }

  function doLogout() {
    var t = store.token;
    store.token = '';
    if (t) { fetch(store.server + '/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + t } }).catch(function () {}); }
    showSetup();
  }

  // ---------- camera scanning (ML Kit) ----------
  function ensureCameraPermission() {
    if (!BarcodeScanner) return Promise.reject(new Error('Scanner is not available in this app build.'));
    return BarcodeScanner.checkPermissions().then(function (s) {
      if (s.camera === 'granted') return true;
      return BarcodeScanner.requestPermissions().then(function (r) {
        if (r.camera !== 'granted') throw new Error('Camera permission was not granted.');
        return true;
      });
    });
  }

  function startScanning() {
    if (state.scanning || state.handling) return;
    ensureCameraPermission().then(function () {
      state.scanning = true;
      document.body.classList.add('scanning');
      show($('scan-overlay'));
      return BarcodeScanner.startScan({ formats: ['QR_CODE', 'CODE_128'] });
    }).catch(function (e) {
      state.scanning = false;
      document.body.classList.remove('scanning');
      hide($('scan-overlay'));
      if (!state.qrForSetup) showScanResult('bad', 'Camera problem', (e && e.message) || String(e));
      else { var err = $('setup-error'); err.textContent = (e && e.message) || 'Camera problem.'; show(err); }
      state.qrForSetup = false;
    });
  }

  function stopScanning() {
    if (!state.scanning) { document.body.classList.remove('scanning'); hide($('scan-overlay')); return; }
    state.scanning = false;
    document.body.classList.remove('scanning');
    hide($('scan-overlay'));
    if (BarcodeScanner) BarcodeScanner.stopScan().catch(function () {});
  }

  function onBarcode(value) {
    var code = String(value || '').trim();
    if (!code || !state.scanning || state.handling) return;
    if (state.qrForSetup) {
      state.qrForSetup = false;
      stopScanning();
      var base = deriveBase(code);
      if (base) {
        $('in-server').value = base;
        beep(true);
        var err = $('setup-error');
        err.textContent = ' ✔ School computer found: ' + base + ' — now enter the username and password.';
        show(err);
      }
      return;
    }
    state.handling = true;
    stopScanning();
    submitScan(code);
  }

  if (BarcodeScanner && BarcodeScanner.addListener) {
    BarcodeScanner.addListener('barcodeScanned', function (ev) {
      var b = ev && ev.barcode;
      onBarcode(b && (b.rawValue || b.displayValue));
    });
    BarcodeScanner.addListener('scanError', function (ev) {
      if (state.scanning) {
        stopScanning();
        if (!state.qrForSetup) showScanResult('bad', 'Scanner error', (ev && ev.message) || 'The camera scanner stopped.');
        state.qrForSetup = false;
      }
    });
  }

  // ---------- recording a scan ----------
  // The gate keeper picks ENTRY or EXIT with the big toggle;
  // the mode is sent with every scan. Students (STD-…) and
  // teachers (TCH-…) scan the same way - the server answers
  // with person_type so the result can say "Teacher".
  function submitScan(code) {
    var mode = store.mode;
    api('/api/scan', { method: 'POST', body: { code: code, mode: mode } }).then(function (res) {
      var j = res.json || {};
      var person = j.student || j.teacher || null;
      var isTeacher = j.person_type === 'teacher';
      var name = person ? ((isTeacher ? '👩‍🏫 ' : '') + person.name) : code;
      var sub = person ? (isTeacher ? (person.subject || 'Teacher') : (person.class_name || '')) : '';
      if (res.status === 401) { showSetup('The login expired. Please log in again.'); return; }
      if (j.holiday) {
        beep(false);
        showScanResult('info', 'Friday — school holiday', name + ': no attendance recorded today.');
      } else if (j.ok === false && j.reason === 'no-entry') {
        beep(false);
        showScanResult('bad', 'No entry record for today', name + ' has not scanned IN today, so an exit cannot be recorded. Scan the card as ENTRY first.');
      } else if (j.duplicate) {
        beep(true);
        if (mode === 'out' || j.exit_time && j.mode === 'out') {
          showScanResult('info', 'Already scanned out', name + ' left school at ' + (j.exit_time || '') + '.', sub);
        } else {
          showScanResult('info', 'Already scanned today', name + (j.entry_time ? ' entered at ' + j.entry_time + '.' : ' is already marked ' + (j.status || '') + '.'), sub);
        }
      } else if (res.status === 201 && j.ok) {
        beep(true);
        if ((j.mode || mode) === 'out') {
          showScanResult('ok', name, '🔴 LEFT SCHOOL · at ' + (j.exit_time || ''), sub);
        } else {
          var late = j.status === 'late';
          showScanResult(late ? 'late' : 'ok',
            name,
            (late ? '⏰ LATE' : '✔ PRESENT') + ' · entered ' + (j.entry_time || ''),
            sub);
        }
        sendScanMessages(j.messages);
      } else if (res.status === 404) {
        beep(false);
        showScanResult('bad', 'Unknown card', 'No student or teacher has the card code ' + code + '.');
      } else {
        beep(false);
        showScanResult('bad', 'Could not record', j.error || ('Server error (' + res.status + ')'));
      }
    }).catch(function () {
      beep(false);
      showScanResult('bad', 'No connection', 'Cannot reach the school computer. Check the Wi-Fi and try again.');
    }).then(function () {
      setTimeout(function () {
        state.handling = false;
        if (state.tab === 'scan' && $('chk-continuous').checked && store.token) startScanning();
      }, 2000);
    });
  }

  function showScanResult(kind, who, what, detail) {
    var el = $('scan-result');
    el.className = 'scan-result ' + kind;
    el.innerHTML = '';
    var w = document.createElement('div'); w.className = 'who'; w.textContent = who;
    var t = document.createElement('div'); t.className = 'what'; t.textContent = what || '';
    el.appendChild(w); el.appendChild(t);
    if (detail) { var d = document.createElement('div'); d.className = 'detail'; d.textContent = detail; el.appendChild(d); }
    show(el);
  }

  // Messages a scan just created: if they are still queued, this
  // phone sends them itself right away.
  function sendScanMessages(messages) {
    (messages || []).forEach(function (m) {
      if (m.channel === 'sms' && m.status === 'queued') {
        sendOne({ id: m.id, to: m.to, text: m.text }).then(function () { refreshPending(); });
      }
    });
  }

  // ---------- sending SIM (dual-SIM phones) ----------
  // The SMS package / balance often lives on ONE of the two
  // SIMs. Sending from the other one makes Android answer with
  // a plain "generic failure", so the user can pick the sending
  // SIM; the choice is saved on the phone and used for every
  // send (automatic and manual). No pick = Automatic: the
  // phone's default SMS subscription - until a send teaches
  // the app which SIM works (see sendOne's auto-select), after
  // which the LEARNED SIM is used while the picker stays on
  // Automatic.
  function loadSims() {
    if (!SmsSender || !SmsSender.listSims) { state.sims = []; paintSimUI(); return Promise.resolve(); }
    return SmsSender.listSims().then(function (res) {
      state.sims = (res && res.sims) || [];
      state.simsPermission = !(res && res.permissionGranted === false);
      // A learned SIM that was removed from the phone is forgotten.
      if (store.learnedSim !== null
          && !state.sims.some(function (s) { return s.subscriptionId === store.learnedSim; })) {
        store.learnedSim = null;
      }
      paintSimUI();
    }).catch(function () { paintSimUI(); });
  }

  function simOptionLabel(s) {
    var name = s.displayName || s.carrierName || '';
    var label = 'SIM ' + (s.slotIndex + 1);
    if (name) label += ' · ' + name;
    if (s.number) label += ' · ' + s.number;
    if (s.isDefault) label += ' (default)';
    return label;
  }

  // The SIM the next send will actually use, in order: the
  // user's manual pick, then the LEARNED SIM (one that provably
  // sent after an automatic fallback), then the phone's default
  // SMS SIM, then the first active SIM.
  function effectiveSim() {
    var want = [store.sim, store.learnedSim];
    var i, j;
    for (j = 0; j < want.length; j++) {
      if (want[j] === null) continue;
      for (i = 0; i < state.sims.length; i++) {
        if (state.sims[i].subscriptionId === want[j]) return state.sims[i];
      }
    }
    for (i = 0; i < state.sims.length; i++) {
      if (state.sims[i].isDefault) return state.sims[i];
    }
    return state.sims[0] || null;
  }

  // The subscriptionId to pin a send to, or null to let the
  // plugin use the system default SMS subscription (the 1.1.1
  // behavior when there is nothing to express). A manual pick
  // or a learned SIM is worth pinning explicitly.
  function sendSubId() {
    if (store.sim === null && store.learnedSim === null) return null;
    var eff = effectiveSim();
    return eff ? eff.subscriptionId : null;
  }

  function simLineText() {
    if (!state.sims.length) {
      return state.simsPermission
        ? 'Sending SIM: system default'
        : 'Sending SIM: system default (allow the phone permission to list SIMs)';
    }
    var eff = effectiveSim();
    if (!eff) return 'Sending SIM: system default';
    var name = eff.displayName || eff.carrierName || 'Unknown carrier';
    var txt = 'Sending SIM: ' + name + ' (SIM ' + (eff.slotIndex + 1) + ')';
    if (store.sim === null && store.learnedSim !== null
        && store.learnedSim === eff.subscriptionId) {
      txt += ' ✓ learned';
    }
    return txt;
  }

  function paintSimUI() {
    var line = simLineText();
    var lineSetup = $('sim-line-setup'); if (lineSetup) lineSetup.textContent = line;
    var lineMsg = $('sim-line'); if (lineMsg) lineMsg.textContent = line;
    var lineBar = $('sim-bar-line'); if (lineBar) lineBar.textContent = line;
    // The pinned bar's picker is shown even for a SINGLE SIM
    // (Automatic + that SIM), so the user always sees - and can
    // confirm - which SIM will send. The in-card pickers keep
    // the 1.1.2 behavior (dual-SIM only).
    var visibility = {
      'sim-select-setup': state.sims.length >= 2,
      'sim-select': state.sims.length >= 2,
      'sim-select-bar': state.sims.length >= 1,
    };
    Object.keys(visibility).forEach(function (id) {
      var sel = $(id);
      if (!sel) return;
      sel.innerHTML = '';
      var auto = document.createElement('option');
      auto.value = '';
      auto.textContent = 'Automatic (system default SIM)';
      sel.appendChild(auto);
      state.sims.forEach(function (s) {
        var opt = document.createElement('option');
        opt.value = String(s.subscriptionId);
        opt.textContent = simOptionLabel(s);
        sel.appendChild(opt);
      });
      sel.value = store.sim === null ? '' : String(store.sim);
      sel.classList.toggle('hidden', !visibility[id]);
    });
    // The permission button in the pinned bar: without
    // READ_PHONE_STATE the SIM list comes back empty and NO
    // picker can appear - exactly the dead end the user hit.
    // Show the way out right where the picker should be.
    var btn = $('btn-sim-permission');
    if (btn) {
      var needBtn = !state.simsPermission || state.sims.length === 0;
      btn.textContent = !state.simsPermission
        ? '🔐 Allow phone permission to choose SIM'
        : '🔄 Tap to find the SIMs in this phone';
      btn.classList.toggle('hidden', !needBtn);
    }
    var learned = $('sim-learned');
    if (learned) {
      learned.textContent = state.learnedNotice || '';
      learned.classList.toggle('hidden', !state.learnedNotice);
    }
    paintMethod();
    paintLock();
  }

  // The receipt STYLE every send uses (v1.1.9): the one the
  // sending test adopted, or 'tracked' (the historical
  // behavior) when no test has run yet.
  function effectiveStyle() {
    return store.sendStyle === null ? 'tracked' : store.sendStyle;
  }

  // True when sends carry SOME receipt and are confirmed by
  // the phone/network - every style except 'simple'. (Before
  // v1.1.9 this read the adopted boolean directly; the style
  // record replaced it, with 'simple' as the only untracked
  // style.)
  function effectiveTracked() {
    return effectiveStyle() !== 'simple';
  }

  // The "Sending method" line in the pinned SIM bar: the
  // (method, style) combination all sends take - see
  // store.sendMethod / store.sendStyle. The tracked styles
  // say WHICH receipt proved itself, e.g. "Sending method:
  // SIM · tracked (receipt v2, found by test)".
  function paintMethod() {
    var el = $('method-line');
    if (!el) return;
    var style = effectiveStyle();
    var found = !!store.sendMethod;
    var styleTxt;
    if (style === 'tracked2') {
      styleTxt = 'tracked (receipt v2' + (found ? ', found by test' : '') + ')';
    } else if (style === 'delivery') {
      styleTxt = 'tracked (delivery report' + (found ? ', found by test' : '') + ')';
    } else if (style === 'simple') {
      styleTxt = 'simple' + (found ? ' (found by test)' : ' (automatic)');
    } else {
      styleTxt = 'tracked' + (found ? ' (found by test)' : ' (automatic)');
    }
    var txt = 'Sending method: '
      + (store.sendMethod === 'default' ? 'System default' : 'SIM')
      + ' · ' + styleTxt;
    if (store.sendGsmStrict) {
      // The GSM-strict treatment (v1.1.8) rides alongside the
      // adopted combination: non-Arabic texts are cleaned to
      // GSM-safe characters before every send.
      txt += ' · GSM-strict text (found by test)';
    }
    // Proven state (v1.2.1): SIM · simple is the combination
    // confirmed END TO END on the user's phone (the v1.1.8
    // test message arrived, the v1.2.0 queue drained with
    // it). When exactly that combination is adopted, the
    // line says so in green.
    var proven = store.sendMethod === 'subscription' && style === 'simple' && !store.sendGsmStrict;
    if (proven) txt += ' · ✅ Proven method';
    el.classList.toggle('proven', proven);
    el.textContent = txt;
  }

  function onSimPick(value) {
    store.sim = (value === '' || value === null) ? null : parseInt(value, 10);
    // A manual choice speaks for itself; the "learned" notice
    // described the automatic behavior and no longer applies.
    state.learnedNotice = '';
    paintSimUI();
  }

  // ---------- default SMS app (v1.1.4) ----------
  // Huawei EMUI may only let the DEFAULT SMS app send in the
  // background; every other app gets "generic failure". The
  // pinned bar shows the status, and the button asks Android
  // to hand this app the SMS role (the system shows its own
  // confirmation; reversible in phone Settings). It is a LAST
  // resort - only needed if part-by-part sends still fail.
  function loadDefaultSms() {
    if (!SmsSender || !SmsSender.defaultSmsStatus) { state.defSms = null; paintDefaultSms(); return Promise.resolve(); }
    return SmsSender.defaultSmsStatus().then(function (res) {
      state.defSms = res || null;
      paintDefaultSms();
    }).catch(function () { paintDefaultSms(); });
  }

  function paintDefaultSms() {
    var line = $('defsms-line'), btn = $('btn-defsms'), note = $('defsms-note');
    if (!line || !btn || !note) return;
    if (!state.defSms) { hide(line); hide(btn); hide(note); return; }
    show(line);
    if (state.defSms.isDefault) {
      line.textContent = 'Default SMS app: this app ✓';
      hide(btn); hide(note);
    } else {
      line.textContent = 'Default SMS app: another app';
      show(btn); show(note);
    }
  }

  function onRequestDefaultSms() {
    if (!SmsSender || !SmsSender.requestDefaultSms) return;
    SmsSender.requestDefaultSms().then(function () {
      // The system dialog takes the user away; re-check when
      // they are back (and once more a bit later, EMUI can be
      // slow to settle the role).
      setTimeout(loadDefaultSms, 800);
      setTimeout(loadDefaultSms, 3000);
    }).catch(function (e) {
      state.infoNote = '⚠️ ' + String((e && (e.message || e.errorMessage)) || 'Could not open the default-SMS-app dialog.');
      renderMessages();
    });
  }

  // ---------- proven-method lock (v1.2.0) ----------
  function paintLock() {
    var el = $('lock-line');
    if (!el) return;
    el.textContent = state.lockNotice || '';
    el.classList.toggle('hidden', !state.lockNotice);
  }

  // The lock button: force-adopt the proven method NOW - no
  // test needed, no ladder. The ladder in v1.1.9 could
  // re-adopt a tracked/delivery style that passes ONE test
  // send but fails or stalls in the real queue; this button
  // is the user's way back to the one combination confirmed
  // end-to-end on this phone (SIM · simple, test message
  // ARRIVED). Locking also clears what could divert sends
  // away from the proven combination: the LEARNED SIM (a
  // tracked-era diagnostic that would pin sends to another
  // SIM than the default SMS subscription) and its notice.
  // A MANUAL SIM pick is a deliberate choice and stays -
  // it only chooses WHICH SIM the simple send uses.
  function onProvenLock() {
    adoptProvenSimple();
    store.learnedSim = null;
    state.learnedNotice = '';
    state.lockNotice = '✅ Proven method locked in: SIM · simple send — every parent SMS uses it from now on.';
    state.infoNote = state.lockNotice;
    paintSimUI();
    renderMessages();
  }

  // ---------- keep-alive: battery exemption (v1.2.0) ----------
  // EMUI kills background apps hard; when it kills this one,
  // the 15-second poll stops and queued SMS sit unsent until
  // someone opens the app again - looking exactly like
  // "sending is broken". The battery section of the SIM bar
  // shows the exemption status and offers the system's own
  // exemption dialog; the EMUI note under it names the
  // Optimizer switches that Android's exemption alone does
  // not cover.
  function loadBattery() {
    if (!SmsSender || !SmsSender.batteryStatus) { state.battery = null; paintBattery(); return Promise.resolve(); }
    return SmsSender.batteryStatus().then(function (res) {
      state.battery = res || null;
      paintBattery();
    }).catch(function () { paintBattery(); });
  }

  function paintBattery() {
    var line = $('battery-line'), btn = $('btn-battery'), note = $('battery-note');
    if (!line || !btn || !note) return;
    if (!state.battery || !state.battery.supported) {
      // The plugin has no battery method (older build) or
      // the phone runs Android < 6 (API 23), where no
      // battery-optimization list exists to exempt from.
      hide(line); hide(btn); hide(note);
      return;
    }
    // The EMUI steps stay visible even when Android's
    // exemption is already granted: EMUI's own "App launch"
    // switches apply on top of it.
    show(note);
    show(line);
    if (state.battery.ignoring) {
      line.textContent = 'Battery: this app is allowed to keep working in the background ✓';
      hide(btn);
    } else {
      line.textContent = 'Battery: Android may stop this app in the background — waiting SMS then only send while the app is open.';
      show(btn);
    }
  }

  function onRequestBattery() {
    if (!SmsSender || !SmsSender.requestBatteryExemption) return;
    SmsSender.requestBatteryExemption().then(function () {
      // The system dialog takes the user away; re-check when
      // they are back (and once more a bit later, EMUI can be
      // slow to settle the exemption).
      setTimeout(loadBattery, 800);
      setTimeout(loadBattery, 3000);
    }).catch(function (e) {
      state.infoNote = '⚠️ ' + String((e && (e.message || e.errorMessage)) || 'Could not open the battery settings.');
      renderMessages();
    });
  }

  // ---------- sending SMS from this phone ----------
  // True when the text contains Arabic-script characters
  // (Pashto / Dari / Arabic / Urdu). Mirrors the plugin's
  // containsArabicScript ranges exactly: such messages are
  // Unicode (UCS-2) by nature, are never GSM-strict-sanitized,
  // and are always sent exactly as written.
  function isArabicText(s) {
    s = String(s || '');
    for (var i = 0; i < s.length(); i++) {
      var c = s.charCodeAt(i);
      if ((c >= 0x0600 && c <= 0x06FF) || (c >= 0x0750 && c <= 0x077F)
        || (c >= 0x08A0 && c <= 0x08FF) || (c >= 0xFB50 && c <= 0xFDFF)
        || (c >= 0xFE70 && c <= 0xFEFF)) return true;
    }
    return false;
  }

  function isTimeoutReason(reason) {
    // Matches the plugin's timeout text ("did not answer in
    // time (timed out)") and the JS watchdog's ("did not
    // answer the send request") alike: both mean the send's
    // outcome is UNKNOWN, never a definite failure.
    return /timed out|did not answer/i.test(reason || '');
  }

  // One raw send attempt through the plugin; never rejects -
  // the outcome comes back as { ok, reason }. subId null lets
  // the plugin use the system default SMS subscription.
  //
  // WATCHDOG (v1.1.5): the plugin has its own 60-second
  // timeout, but if the Capacitor bridge call itself ever
  // wedges (never settles), the message would sit in
  // state.inFlight FOREVER and every later tap on its Send
  // SMS button would be swallowed by the in-flight guard -
  // the button would literally do nothing, with the reason
  // dying in the console. This 70-second watchdog guarantees
  // the attempt ALWAYS finishes with a visible outcome, and
  // a synchronous throw from the plugin call is converted
  // into a normal failure instead of killing the click
  // handler silently.
  var SEND_WATCHDOG_MS = 70000;
  var WATCHDOG_REASON = 'The phone did not answer the send request — check the app\'s SMS permission, then close and reopen the app.';
  // Builds the plugin arguments for one send of message m.
  // With styleOverride null the ADOPTED combination is used
  // exactly as every send since v1.1.6 has done it:
  //  - the receipt STYLE adopted by the sending test (v1.1.9)
  //    travels with the send ('tracked'/'tracked2' confirmed
  //    by the phone's sent-result broadcast, 'delivery' by the
  //    network's delivery report, 'simple' attaches no intent
  //    at all), with the older 'tracked' boolean alongside
  //    (the plugin prefers 'style'; the two stay in agreement);
  //  - the GSM-strict treatment (v1.1.8) rides along for
  //    non-Arabic texts when adopted;
  //  - routing: an explicit subId pins that SIM (subscription
  //    path); otherwise an adopted 'default' method routes
  //    through SmsManager.getDefault().
  // With a styleOverride (the v1.2.0 simple fallback and the
  // delivery attempt), ONLY the style changes: routing falls
  // back to the subscription path with the given subId (or
  // the phone's default SMS subscription when null) and no
  // GSM-strict rides along - the fallback must be the plain,
  // proven send, nothing added.
  function buildSendArgs(m, subId, styleOverride) {
    var args = { to: m.to, text: m.text };
    var style = styleOverride || effectiveStyle();
    args.style = style;
    args.tracked = style !== 'simple';
    if (!styleOverride && store.sendGsmStrict && !isArabicText(m.text)) args.strict = true;
    if (subId !== null && subId !== undefined) {
      // An explicit SIM always means the subscription path
      // (manual pick, learned SIM, or a "Try other SIM" retry).
      args.subscriptionId = subId;
    } else if (!styleOverride && store.sendMethod === 'default') {
      // The sending test adopted the system-default method:
      // route through SmsManager.getDefault(), no subscription.
      args.method = 'default';
    }
    return args;
  }

  // One raw plugin send; never rejects. The outcome is
  // { ok, reason, timedOut }: timedOut=true means the
  // watchdog fired - the plugin call never settled, so the
  // send's fate is UNKNOWN (distinct from a rejection, which
  // is a definite outcome the phone reported). Callers that
  // must not double-send (the delivery attempt) key off it.
  function pluginSendRaw(args, watchdogMs) {
    return new Promise(function (resolve) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        resolve({ ok: false, reason: WATCHDOG_REASON, timedOut: true });
      }, watchdogMs);
      function finish(outcome) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(outcome);
      }
      var p;
      try {
        p = SmsSender.send(args);
      } catch (e) {
        finish({ ok: false, reason: 'SMS send failed: ' + String((e && (e.message || e.errorMessage)) || e), timedOut: false });
        return;
      }
      Promise.resolve(p).then(function () {
        finish({ ok: true, reason: '', timedOut: false });
      }, function (e) {
        finish({ ok: false, reason: String((e && (e.message || e.errorMessage)) || 'Phone could not send the SMS'), timedOut: false });
      });
    });
  }

  // One send attempt with the adopted combination, as every
  // caller before v1.2.0 knew it: { ok, reason }.
  function attemptSend(m, subId) {
    return pluginSendRaw(buildSendArgs(m, subId, null), SEND_WATCHDOG_MS).then(function (r) {
      return { ok: r.ok, reason: r.reason };
    });
  }

  // One send attempt with an EXPLICIT receipt style (the
  // v1.2.0 proven-method fallback sends 'simple' this way):
  // the subscription path with the given subId, no method
  // routing, no GSM-strict - the plain send, nothing added.
  function attemptSendStyle(m, subId, style) {
    return pluginSendRaw(buildSendArgs(m, subId, style), SEND_WATCHDOG_MS).then(function (r) {
      return { ok: r.ok, reason: r.reason };
    });
  }

  // THE PROVEN METHOD (v1.2.0): SIM · simple - the combination
  // the v1.1.8 ladder proved on the user's phone END TO END
  // (the test message was confirmed ARRIVED on the other
  // phone). Adopting it means exactly what was proven: the
  // subscription (SIM) method, the 'simple' receipt style,
  // and no GSM-strict cleaning. Used by the Messages tab's
  // lock button and by sendOne's rule-1 fallback.
  function adoptProvenSimple() {
    store.sendMethod = 'subscription';
    store.sendStyle = 'simple';
    store.sendGsmStrict = false;
    paintMethod();
  }

  // The first sentence of a (possibly long) failure reason,
  // for one-line notices.
  function shortReason(reason) {
    var s = String(reason || 'the send failed');
    var cut = s.split('.')[0];
    return cut.length > 90 ? cut.substring(0, 90) + '…' : cut;
  }

  // Delivery-style patience (v1.2.0): a 'delivery' send
  // settles only when the network reports the message
  // DELIVERED - and carriers may take long or never report
  // at all. The real queue cannot wait the plugin's full
  // 60 s per message, so a delivery attempt gets 25 s.
  var DELIVERY_PATIENCE_MS = 25000;

  // A delivery-style attempt for the REAL queue. Three
  // outcomes, and the difference between the last two is the
  // NO-DOUBLE-SEND rule:
  //  - { ok:true, via:'delivered' }: the network confirmed
  //    delivery within the patience.
  //  - { ok:false, errored:true, reason }: the plugin call
  //    SETTLED as a failure - sendTextMessage threw (the SMS
  //    never left the phone) or a failure verdict arrived.
  //    The message did not get through, so sendOne may
  //    safely resend it ONCE with the proven simple method.
  //  - { ok:false, unproven:true }: the patience ran out
  //    with the call still unsettled. sendTextMessage did
  //    NOT throw (a throw rejects the plugin call within
  //    milliseconds, long before 25 s) - the SMS was accepted
  //    by the phone and may already be on its way; only the
  //    delivery REPORT is missing, and some carriers never
  //    send one. Resending could deliver the message TWICE,
  //    so sendOne must NOT resend: it counts the message as
  //    sent (accepted) and switches the adoption to the
  //    proven simple method for FUTURE messages instead.
  // (The abandoned plugin call settles on its own later -
  // a late verdict is ignored by pluginSendRaw's settle-once
  // wrapper, and the plugin cleans up its own pending send.)
  function deliveryAttempt(m, subId) {
    var args = buildSendArgs(m, subId, null); // adopted routing; style is 'delivery' here
    return pluginSendRaw(args, DELIVERY_PATIENCE_MS).then(function (r) {
      if (r.ok) return { ok: true, via: 'delivered' };
      if (r.timedOut) return { ok: false, unproven: true, reason: '' };
      return { ok: false, errored: true, reason: r.reason };
    });
  }

  // The primary attempt of a real (non-test) send, with the
  // adopted combination. Never rejects. Outcomes:
  // { ok:true, via } with via 'verdict' (a tracked style's
  // phone confirmation), 'delivered' (the network's delivery
  // report) or 'accepted' (a simple send the phone took);
  // { ok:false, reason } for a definite failure; and the
  // delivery-only { ok:false, unproven:true } above.
  function primaryAttempt(m, subId) {
    if (effectiveStyle() === 'delivery') return deliveryAttempt(m, subId);
    return attemptSend(m, subId).then(function (r) {
      return {
        ok: r.ok, reason: r.reason || '',
        via: r.ok ? (effectiveTracked() ? 'verdict' : 'accepted') : '',
      };
    });
  }

  function noteSentViaOther(m, subId) {
    var s = null;
    state.sims.forEach(function (x) { if (x.subscriptionId === subId) s = x; });
    var label = s
      ? ((s.displayName || s.carrierName || 'the other SIM') + ' (SIM ' + (s.slotIndex + 1) + ')')
      : 'the other SIM';
    state.infoNote = '✓ Sent via other SIM — ' + label + ' — for ' + (m.studentName || 'the parent') + '.';
  }

  // Sends ONE queued message and reports the FINAL outcome to
  // the server exactly once.
  //
  // subIdOverride (the "Try other SIM" button) sends this one
  // message from a specific SIM and nothing more.
  //
  // AUTO-SELECT (no override): when the send fails with a
  // definite RESULT_ERROR_GENERIC_FAILURE, the app retries the
  // same message ONCE via the other active SIM - on a dual-SIM
  // phone "generic failure" usually just means the SMS package
  // lives on the other SIM. The retry is bounded:
  //  - ONLY on generic failure. A TIMEOUT never auto-retries:
  //    the sent-result may simply be late, the message may
  //    already be on its way, and a retry could send it twice.
  //    Other errors (no service, radio off, permission) are
  //    not SIM problems and do not retry either.
  //  - ONLY while the picker is on Automatic. A manual SIM
  //    pick is respected strictly: no auto-switch, and a
  //    successful fallback never overwrites it.
  //  - ONLY when another active SIM exists and differs from
  //    the one just tried.
  // If the retry succeeds, that SIM is LEARNED (saved in
  // sas_sim_learned) and used from now on; the failed first
  // attempt is NOT reported, so the server sees one result.
  //
  // RULE-1 FALLBACK (v1.2.0) sits between the primary attempt
  // and the auto-select: when a style the test ADOPTED
  // (tracked/tracked2/delivery) fails a real send with a
  // definite outcome, the message is retried ONCE with the
  // proven SIM · simple, and a success adopts the proven
  // method (see adoptProvenSimple and the bounds listed at
  // the fallback itself). A delivery attempt that merely
  // never produced a verdict is handled separately (the
  // unproven branch): counted sent, never resent.
  function sendOne(m, subIdOverride) {
    if (state.inFlight[m.id]) return Promise.resolve(false);
    state.inFlight[m.id] = true;
    // Paint the in-flight state at once: the Send SMS button
    // turns into a disabled "Sending…" so a tap NEVER looks
    // like it did nothing (v1.1.4 gave no feedback at all,
    // and this guard silently swallowed taps while the
    // automatic queue was working on the same message).
    renderMessages();
    if (!SmsSender) {
      delete state.inFlight[m.id];
      state.lastTry[m.id] = 'SMS sending is not available in this app build';
      return reportResult(m.id, false, state.lastTry[m.id]).then(function () { renderMessages(); return false; });
    }
    var hasOverride = subIdOverride !== undefined && subIdOverride !== null;
    var primarySub = null;
    if (hasOverride) {
      primarySub = subIdOverride;
    } else if (store.sendMethod === 'default') {
      // The sending test adopted the system-default method:
      // no subscription pinning at all - attemptSend routes
      // the send through SmsManager.getDefault(). (The manual
      // SIM picker only applies to the SIM method.)
      primarySub = null;
    } else {
      // sendSubId reads localStorage + the SIM list; if it
      // ever threw, the send would die before it started -
      // fall back to the system default SIM instead.
      try { primarySub = sendSubId(); } catch (e) { primarySub = null; }
    }
    return primaryAttempt(m, primarySub).then(function (r1) {
      if (r1.ok) {
        state.sentCount++;
        delete state.inFlight[m.id];
        delete state.lastTry[m.id];
        if (hasOverride) noteSentViaOther(m, subIdOverride);
        else if (r1.via === 'accepted') {
          // An untracked success is reported to the server as
          // sent like any other - but say plainly on the card
          // area what "sent" means for a simple send: the
          // phone accepted the message; no delivery report
          // exists for it.
          state.infoNote = '✓ Sent (untracked — the phone accepted it, no delivery report) — '
            + (m.studentName || 'parent') + '.';
        }
        else if (r1.via === 'delivered') {
          // A delivery-style success is the strongest verdict
          // the phone can give: the network confirmed the
          // message REACHED the parent's handset. Say so -
          // the card itself only ever shows real verdicts
          // for tracked styles, never an assumed success.
          state.infoNote = '✓ Delivered (the network confirmed the parent\'s phone received it) — '
            + (m.studentName || 'parent') + '.';
        }
        return reportResult(m.id, true, '').then(function () { renderMessages(); return true; });
      }
      if (r1.unproven) {
        // DELIVERY, NO VERDICT (v1.2.0): the send did not
        // throw - only the network's delivery report never
        // arrived within the patience. The SMS may already be
        // on its way to the parent, so it is NEVER resent
        // (the no-double-send rule, see deliveryAttempt).
        // Count it sent (accepted), and switch the adoption
        // to the proven simple method for FUTURE messages: a
        // style that cannot prove itself in the real queue
        // should not stay in charge of it.
        state.sentCount++;
        delete state.inFlight[m.id];
        delete state.lastTry[m.id];
        adoptProvenSimple();
        state.infoNote = '✓ Sent (accepted — no delivery report arrived, so this message was NOT sent twice) — '
          + (m.studentName || 'parent')
          + '. Future messages now use the proven simple method (SIM · simple).';
        return reportResult(m.id, true, '').then(function () { renderMessages(); return true; });
      }
      // RULE-1 FALLBACK (v1.2.0): a tracked/delivery style
      // the test ADOPTED (a style/method record exists) that
      // fails a REAL send with a definite outcome gets ONE
      // retry with the proven SIM · simple - the combination
      // confirmed end-to-end on this phone. On success the
      // proven method is adopted for every later message.
      // Bounds:
      //  - never for a manual "Try other SIM" override (the
      //    user asked for that one specific send);
      //  - never when 'simple' is already the adopted style
      //    (nothing better exists to fall back TO);
      //  - never when nothing was ever adopted (no test ran:
      //    the legacy SIM auto-select below is the diagnostic
      //    for a fresh install, and it stays in charge);
      //  - never on a TIMEOUT: the outcome is unknown, the
      //    SMS may already be on its way, and a resend could
      //    deliver it twice (the same rule that has bounded
      //    the SIM auto-select since v1.1.3).
      var adoptedExplicit = store.sendStyle !== null || store.sendMethod !== null;
      if (!hasOverride && adoptedExplicit && effectiveStyle() !== 'simple'
          && !isTimeoutReason(r1.reason)) {
        var fbSub = primarySub;
        if (fbSub === null || fbSub === undefined) {
          try { fbSub = sendSubId(); } catch (e) { fbSub = null; }
        }
        var failedStyle = effectiveStyle();
        return attemptSendStyle(m, fbSub, 'simple').then(function (r2) {
          delete state.inFlight[m.id];
          if (r2.ok) {
            state.sentCount++;
            delete state.lastTry[m.id];
            adoptProvenSimple();
            state.infoNote = '✓ Switched to the proven simple method — SIM · simple send. '
              + 'The adopted ' + failedStyle + ' send failed this message (' + shortReason(r1.reason) + '), '
              + 'so it was resent the proven way, and every later message uses it too.';
            return reportResult(m.id, true, '').then(function () { renderMessages(); return true; });
          }
          state.failedCount++;
          state.lastTry[m.id] = r2.reason;
          return reportResult(m.id, false, r2.reason).then(function () { renderMessages(); return false; });
        });
      }
      var other = null;
      if (!hasOverride && store.sim === null && effectiveTracked()
          && isGenericFailure(r1.reason) && !isTimeoutReason(r1.reason)
          && state.sims.length >= 2) {
        var eff = effectiveSim();
        var triedId = (primarySub !== null && primarySub !== undefined)
          ? primarySub
          : (eff ? eff.subscriptionId : null);
        for (var i = 0; i < state.sims.length; i++) {
          if (state.sims[i].subscriptionId !== triedId) { other = state.sims[i]; break; }
        }
      }
      if (!other) {
        state.failedCount++;
        delete state.inFlight[m.id];
        state.lastTry[m.id] = r1.reason;
        return reportResult(m.id, false, r1.reason).then(function () { renderMessages(); return false; });
      }
      return attemptSend(m, other.subscriptionId).then(function (r2) {
        delete state.inFlight[m.id];
        if (r2.ok) {
          state.sentCount++;
          delete state.lastTry[m.id];
          store.learnedSim = other.subscriptionId;
          var nm = other.displayName || other.carrierName || 'Unknown carrier';
          state.learnedNotice = '✓ Learned: ' + nm + ' (SIM ' + (other.slotIndex + 1)
            + ') sends successfully — using it from now on.';
          paintSimUI();
          return reportResult(m.id, true, '').then(function () { renderMessages(); return true; });
        }
        state.failedCount++;
        state.lastTry[m.id] = r2.reason;
        return reportResult(m.id, false, r2.reason).then(function () { renderMessages(); return false; });
      });
    });
  }

  function reportResult(id, ok, reason) {
    if (ok) {
      // Sent history (v1.2.1): remember what this phone sent
      // this session so the Messages screen can list it under
      // the waiting messages. Pure UI bookkeeping - the
      // message is looked up NOW, while it is still in
      // state.pending (the next refresh replaces the list),
      // and each id is logged once. The send itself and the
      // report below are exactly as before.
      var sentMsg = null;
      state.pending.forEach(function (x) { if (x.id === id) sentMsg = x; });
      if (sentMsg && !state.sentLog.some(function (s) { return s.id === id; })) {
        state.sentLog.unshift({
          id: sentMsg.id, studentName: sentMsg.studentName || '',
          to: sentMsg.to || '', kind: sentMsg.kind || '',
          text: sentMsg.text || '', at: new Date(),
        });
        if (state.sentLog.length > 30) state.sentLog.length = 30;
      }
    }
    return api('/api/device/message-result', { method: 'POST', body: { id: id, ok: ok, reason: reason || '' } })
      .catch(function () { /* the row stays queued; a later poll retries */ });
  }

  function processQueue() {
    if (state.sending || !state.pending.length) return;
    state.sending = true;
    var chain = Promise.resolve();
    state.pending.slice().forEach(function (m) {
      chain = chain.then(function () { return sendOne(m); });
    });
    // Run the wrap-up on BOTH outcomes: a rejected link must
    // never leave state.sending stuck at true (that would
    // freeze the whole queue for the rest of the session).
    var wrapUp = function () {
      state.sending = false;
      refreshPending();
    };
    chain.then(wrapUp, wrapUp);
  }

  // ---------- send all waiting now (v1.2.0) ----------
  function paintSendAll(text) {
    var el = $('sendall-progress');
    if (el) el.textContent = text || '';
  }

  // Walks the CURRENT queue one message at a time - each
  // sendOne applies the adopted style plus the rule-1
  // fallback - showing live progress ("Sending 3 of 7…")
  // and a summary line at the end. state.sending is held
  // for the whole walk so the automatic queue (the 15 s
  // poll) cannot work the same messages at the same time.
  function sendAllNow() {
    if (state.sendAllRunning || state.sending) return;
    var queue = state.pending.slice();
    if (!queue.length) {
      paintSendAll('No messages are waiting right now.');
      return;
    }
    state.sendAllRunning = true;
    state.sending = true;
    var btn = $('btn-send-all');
    if (btn) btn.disabled = true;
    var total = queue.length, done = 0, sent = 0, failed = 0;
    function finish() {
      state.sendAllRunning = false;
      state.sending = false;
      if (btn) btn.disabled = false;
      paintSendAll('✔ Send-all finished: ' + sent + ' sent · ' + failed + ' failed · of ' + total + ' waiting.');
      refreshPending();
    }
    function next() {
      if (done >= total) { finish(); return; }
      var m = queue[done];
      done++;
      paintSendAll('⏳ Sending ' + done + ' of ' + total + '… (' + (m.studentName || m.to || 'parent') + ')');
      sendOne(m).then(function (ok) {
        if (ok) sent++; else failed++;
        next();
      }, function () { failed++; next(); });
    }
    next();
  }

  // ---------- queue pulse (v1.2.0) ----------
  // The Messages tab always shows WHEN the app last managed
  // to check the computer and how many messages are waiting.
  // A failed check (backend stopped, phone off the school
  // Wi-Fi, EMUI killed the app and this is the first poll
  // after reopening) shows RED with the plain reason - so a
  // dead queue is visible at a glance instead of looking
  // like "sending is broken" when sending was never tried.
  function fmtClock(d) {
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function noteCheckOk() {
    state.lastCheck = { at: new Date(), ok: true, reason: '' };
    paintPulse();
  }
  function noteCheckFail(reason) {
    state.lastCheck = { at: new Date(), ok: false, reason: reason };
    paintPulse();
  }
  function paintPulse() {
    var el = $('queue-pulse');
    if (!el) return;
    var lc = state.lastCheck;
    if (!lc) {
      el.className = 'pulse';
      el.textContent = 'Last checked the computer: not yet this session';
      return;
    }
    if (lc.ok) {
      el.className = 'pulse ok';
      el.textContent = 'Last checked the computer: ' + fmtClock(lc.at) + ' · ' + state.pending.length + ' waiting';
    } else {
      el.className = 'pulse bad';
      el.textContent = '⚠️ Could not check the computer at ' + fmtClock(lc.at) + ' — ' + lc.reason;
    }
  }

  // ---------- SMS sending test (v1.1.6, ladder v1.1.7, diagnostics v1.1.8, receipt styles v1.1.9, simple-first v1.2.1) ----------
  // Stop guessing WHY sends fail on a given phone: "Run test"
  // climbs a METHOD LADDER - ONE real attendance message is
  // sent to the test number through the combinations of
  // (method × receipt STYLE), IN ORDER, a few seconds apart:
  //   1) SIM (simple)                2) System default (simple)
  //   3) SIM (tracked, receipt v2)   4) System default (tracked, receipt v2)
  //   5) SIM (delivery report)       6) System default (delivery report)
  //   7) SIM (tracked)               8) System default (tracked)
  // ('default' = SmsManager.getDefault(), no subscription;
  // 'subscription' = the SIM path; simple = no intent
  // attached, nothing awaited; tracked = the send carries
  // a sent-result PendingIntent and is confirmed by the
  // phone; tracked2 = the receipt is immutable and names a
  // manifest receiver explicitly; delivery = only a delivery
  // -report receipt, confirmed by the network.)
  // The ladder STOPS at the first combination the phone
  // accepts, and that combination is ADOPTED (store.sendMethod
  // + store.sendStyle) for every later send. The order IS the
  // adoption priority. Through v1.1.9 the tracked styles went
  // first (they restore a real verdict when a phone honours
  // them); the user's Huawei refused EVERY tracked style with
  // generic failure and never answered a delivery report,
  // while SIM · simple delivered end to end - so since
  // v1.2.1 the SIMPLE sends go first and the tracked/delivery
  // rungs remain only as fallback diagnostics. If none works,
  // nothing is adopted. Re-running the test re-evaluates and
  // can change the adopted combination.
  //
  // v1.1.8 adds the pinpoint phase. The ladder is preceded by
  // the message DIAGNOSTICS (text, length, encoding, parts,
  // offending characters - see refreshTestDiagnostics), and
  // when the ladder finds NO winner, two more steps separate
  // length from content and try the likely cure: Test 5, a
  // same-length filler of plain "Test " words (length
  // control), and Test 6, the real message after the plugin's
  // GSM-strict sanitizer - whose pass adopts the strict
  // treatment (store.sendGsmStrict) for all non-Arabic sends.
  var TEST_GAP_MS = 3000;

  function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function sampleRealText() {
    if (state.pending.length && state.pending[0].text) return state.pending[0].text;
    // The fallback sample matches the backend's single-line
    // SMS template (tplEntrySms) since v1.2.1 - the format
    // that is actually queued for parents now.
    return 'Assalamu Alaikum. Test Student (Grade 1 - A) has arrived at khair al bayan today at 07:32.';
  }

  // One sendTest call; never rejects - the outcome comes back
  // as { ok, reason }. The plugin resolves with the structured
  // result; the same 70-second watchdog as attemptSend covers
  // a wedged bridge call.
  function testSendOnce(args) {
    return new Promise(function (resolve) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        resolve({ ok: false, reason: WATCHDOG_REASON });
      }, SEND_WATCHDOG_MS);
      function finish(outcome) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(outcome);
      }
      var p;
      try {
        p = SmsSender.sendTest(args);
      } catch (e) {
        finish({ ok: false, reason: 'SMS send failed: ' + String((e && (e.message || e.errorMessage)) || e) });
        return;
      }
      Promise.resolve(p).then(function (res) {
        finish({ ok: !!(res && res.ok), reason: (res && res.reason) || '' });
      }, function (e) {
        finish({ ok: false, reason: String((e && (e.message || e.errorMessage)) || 'Phone could not send the SMS') });
      });
    });
  }

  // ---------- test diagnostics (v1.1.8) ----------
  // BEFORE any test send, the card shows what the phone is
  // being asked to transmit: the exact real message, its
  // length, the encoding the phone will use (GSM-7 vs UCS-2,
  // computed natively against the GSM 03.38 alphabet), how
  // many parts divideMessage cuts it into, and - when the
  // encoding is UCS-2 - the offending characters with their
  // code points. One hidden character (a Latin-1 letter like
  // á that GSM never included, a stray symbol) flips a whole
  // message to UCS-2; this block makes it visible.
  function paintTestDiagnostics(info, rawText) {
    var box = $('test-diagnostics');
    if (!box) return;
    box.innerHTML = '';
    if (!info) return;
    var wrap = document.createElement('div');
    wrap.className = 'diag';
    var msg = document.createElement('div');
    msg.textContent = 'Message: ' + rawText;
    wrap.appendChild(msg);
    if (info.sentText && info.sentText !== rawText) {
      var sent = document.createElement('div');
      sent.textContent = 'Sent as: ' + info.sentText;
      wrap.appendChild(sent);
    }
    var facts = document.createElement('div');
    facts.textContent = 'Length: ' + info.length + ' characters · Encoding: ' + info.encoding
      + ' · Parts: ' + info.parts + (info.unicode ? ' · Unicode (Arabic script)' : '');
    wrap.appendChild(facts);
    if (info.encoding === 'UCS-2' && info.offenders && info.offenders.length) {
      var off = document.createElement('div');
      off.textContent = 'Characters outside the GSM alphabet: ' + info.offenders.map(function (o) {
        return '"' + o.char + '" (' + o.code + ')';
      }).join(', ');
      wrap.appendChild(off);
    }
    box.appendChild(wrap);
  }

  // Fetches (and caches per message text) the diagnostics
  // for the current real message. Fire-and-forget safe: it
  // resolves null when the plugin cannot answer, and never
  // repaints mid-test (the running test paints its own) -
  // unless called with force from runSendTest itself.
  function refreshTestDiagnostics(force) {
    if (state.testRunning && !force) return Promise.resolve(state.testInfo);
    if (!SmsSender || !SmsSender.messageInfo) return Promise.resolve(null);
    var text = sampleRealText();
    if (state.testInfo && state.testInfoFor === text) {
      paintTestDiagnostics(state.testInfo, text);
      return Promise.resolve(state.testInfo);
    }
    var call;
    try { call = SmsSender.messageInfo({ text: text }); } catch (e) { return Promise.resolve(null); }
    return Promise.race([
      Promise.resolve(call),
      delay(10000).then(function () { return null; }),
    ]).then(function (info) {
      if (info && info.encoding) {
        state.testInfo = info;
        state.testInfoFor = text;
      } else {
        info = null;
      }
      paintTestDiagnostics(info, text);
      return info;
    }).catch(function () { return null; });
  }

  function paintTestResults(results, runningLabel, verdictText) {
    var box = $('test-results');
    if (!box) return;
    box.innerHTML = '';
    results.forEach(function (r) {
      var line = document.createElement('div');
      line.className = 'test-line ' + (r.cls || (r.ok ? 'ok' : 'bad'));
      line.textContent = r.label + ' — ' + (r.outcome || (r.ok ? '✔ Sent' : '✗ ' + r.reason));
      box.appendChild(line);
    });
    if (runningLabel) {
      var run = document.createElement('div');
      run.className = 'test-line running';
      run.textContent = '⏳ ' + runningLabel;
      box.appendChild(run);
    }
    var v = $('test-verdict');
    if (v) v.textContent = verdictText || '';
  }

  // Adopts the ladder's winning combination - the method AND
  // the receipt style together - for every later send, and
  // repaints the SIM bar's "Sending method" line. A ladder
  // win also clears any GSM-strict adoption: the plain text
  // just proved it sends as-is, so no cleaning is needed.
  function adoptWinner(step) {
    store.sendMethod = step.method;
    store.sendStyle = step.style;
    store.sendGsmStrict = false;
    paintMethod();
  }

  // Adopts the GSM-STRICT treatment (v1.1.8): Test 6 proved
  // the strict-cleaned text sends through `method`, so from
  // now on that method carries every send and attemptSend
  // flags non-Arabic texts 'strict' for the plugin to clean.
  // Test 6 sends with the original 'tracked' receipt style,
  // so that is the style adopted alongside.
  function adoptGsmStrict(method) {
    store.sendMethod = method;
    store.sendStyle = 'tracked';
    store.sendGsmStrict = true;
    paintMethod();
  }

  function runSendTest() {
    if (state.testRunning) return;
    if (!SmsSender || !SmsSender.sendTest) {
      paintTestResults([], '', 'The sending test is not available in this app build.');
      return;
    }
    var to = ($('test-to').value || '').trim();
    if (!to) {
      paintTestResults([], '', 'Enter the number to test first.');
      return;
    }
    state.testRunning = true;
    var btn = $('btn-test');
    btn.disabled = true;
    btn.textContent = '⏳ Testing…';
    var realText = sampleRealText();
    var subId = null;
    try { subId = sendSubId(); } catch (e) { subId = null; }
    function subArgs(base) {
      if (subId !== null && subId !== undefined) base.subscriptionId = subId;
      return base;
    }
    // THE LADDER (v1.1.7, receipt styles v1.1.9, simple-first
    // v1.2.1): the SAME real attendance message, tried through
    // the combinations IN ORDER, stopping at the first
    // success. The rungs are (method x receipt STYLE), and
    // the ORDER is the adoption priority. Since v1.2.1 the
    // SIMPLE sends lead: on the user's Huawei every tracked
    // style was refused with generic failure (receipt v2 and
    // original, SIM and System default alike) and both
    // delivery-report styles timed out - the carrier/EMUI
    // never answers delivery reports - while SIM · simple
    // delivered the test message to the other phone and
    // drained the whole queue. The tracked/delivery rungs
    // stay in the ladder as fallback diagnostics for phones
    // that DO honour a receipt (a tracked pass restores the
    // phone's real verdict for every parent SMS).
    var steps = [
      { method: 'subscription', style: 'simple',   label: 'Method 1 · SIM, simple send',                           args: subArgs({ to: to, text: realText, method: 'subscription', style: 'simple', tracked: false }) },
      { method: 'default',      style: 'simple',   label: 'Method 2 · System default, simple send',                args: { to: to, text: realText, method: 'default', style: 'simple', tracked: false } },
      { method: 'subscription', style: 'tracked2', label: 'Method 3 · SIM, tracked send (receipt v2)',             args: subArgs({ to: to, text: realText, method: 'subscription', style: 'tracked2', tracked: true }) },
      { method: 'default',      style: 'tracked2', label: 'Method 4 · System default, tracked send (receipt v2)',  args: { to: to, text: realText, method: 'default', style: 'tracked2', tracked: true } },
      { method: 'subscription', style: 'delivery', label: 'Method 5 · SIM, delivery-report send',                   args: subArgs({ to: to, text: realText, method: 'subscription', style: 'delivery', tracked: true }) },
      { method: 'default',      style: 'delivery', label: 'Method 6 · System default, delivery-report send',        args: { to: to, text: realText, method: 'default', style: 'delivery', tracked: true } },
      { method: 'subscription', style: 'tracked',  label: 'Method 7 · SIM, tracked send',                           args: subArgs({ to: to, text: realText, method: 'subscription', style: 'tracked', tracked: true }) },
      { method: 'default',      style: 'tracked',  label: 'Method 8 · System default, tracked send',                args: { to: to, text: realText, method: 'default', style: 'tracked', tracked: true } },
    ];
    var results = [];
    var winner = null;
    var info = null;          // the message diagnostics (v1.1.8)
    var test5 = null;         // the length-control outcome (v1.1.8)
    var strictWinner = null;  // the method that carried the GSM-strict text (v1.1.8)
    paintTestResults(results, 'Analysing the message…', '');
    // PHASE 0 (v1.1.8): the diagnostics go on the card BEFORE
    // any test send - text, length, encoding, parts, and the
    // offending characters when the message is UCS-2.
    var chain = refreshTestDiagnostics(true).then(function (i) { info = i; });
    steps.forEach(function (step, idx) {
      chain = chain.then(function () {
        if (winner) return null; // the ladder stops at the first success
        if (idx > 0) return delay(TEST_GAP_MS);
        return null;
      }).then(function () {
        if (winner) return null;
        paintTestResults(results, step.label + ' — sending…', '');
        return testSendOnce(step.args);
      }).then(function (r) {
        if (winner || !r) return;
        results.push({
          label: step.label, ok: r.ok,
          // Say HOW a success was proven: a tracked success
          // was CONFIRMED by the phone's sent-result verdict,
          // a delivery success by the NETWORK's delivery
          // report, and a simple success was only ACCEPTED by
          // the phone (no report exists for an untracked send).
          outcome: r.ok
            ? (step.style === 'simple' ? '✔ Accepted'
              : step.style === 'delivery' ? '✔ Delivered' : '✔ Sent')
            : ('✗ ' + r.reason),
        });
        paintTestResults(results, '', '');
        if (r.ok) winner = step;
      });
    });
    // PHASE B (v1.1.8) - only when the ladder found nothing:
    // the real message failed by every method, so separate
    // LENGTH from CONTENT, then try the likely cure.
    //  Test 5 · LENGTH CONTROL: a filler of EXACTLY the real
    //    message's character length, built only of repeated
    //    "Test " words (pure GSM letters and spaces), sent
    //    via the currently adopted/best method. If it sends,
    //    length alone is innocent and a character/encoding
    //    inside the real message is the blocker; if it is
    //    refused too, length itself is the trigger.
    //  Test 6 · GSM-STRICT: the real message after the
    //    plugin's strict sanitizer (GSM 03.38 characters
    //    only), via System default, then via SIM if needed.
    //    A pass adopts the strict treatment for every later
    //    non-Arabic send. Arabic-script messages skip the
    //    test: they are Unicode by nature and sent as-is.
    function runLengthControl() {
      var len = info ? info.length : realText.length;
      if (!len) return Promise.resolve();
      var filler = '';
      while (filler.length < len) filler += 'Test ';
      filler = filler.substring(0, len);
      var method = store.sendMethod || 'default';
      var args = { to: to, text: filler, method: method, style: effectiveStyle(), tracked: effectiveTracked() };
      if (method === 'subscription') args = subArgs(args);
      var label = 'Test 5 · length control (' + len + ' plain characters) · '
        + (method === 'default' ? 'System default' : 'SIM') + ' method';
      paintTestResults(results, label + ' — sending…', '');
      return delay(TEST_GAP_MS).then(function () { return testSendOnce(args); }).then(function (r) {
        test5 = r;
        results.push({
          label: label, ok: r.ok,
          outcome: r.ok
            ? '✔ Sent — length alone is innocent: a character or the encoding of the real message is the blocker'
            : '✗ ' + r.reason + ' — even a plain message of this length is refused: length itself is the trigger',
        });
        paintTestResults(results, '', '');
      });
    }
    function runGsmStrict() {
      var label6 = 'Test 6 · GSM-strict message';
      if (isArabicText(realText) || (info && info.unicode)) {
        results.push({
          label: label6, cls: 'note', ok: false,
          outcome: 'skipped — this message is Unicode (Arabic script): it is always sent exactly as written and cannot be GSM-cleaned',
        });
        paintTestResults(results, '', '');
        return Promise.resolve();
      }
      paintTestResults(results, label6 + ' · System default method — sending…', '');
      return delay(TEST_GAP_MS).then(function () {
        return testSendOnce({ to: to, text: realText, method: 'default', style: 'tracked', tracked: true, strict: true });
      }).then(function (r1) {
        results.push({
          label: label6 + ' · System default method', ok: r1.ok,
          outcome: r1.ok ? '✔ Sent' : '✗ ' + r1.reason,
        });
        paintTestResults(results, '', '');
        if (r1.ok) { strictWinner = 'default'; return null; }
        paintTestResults(results, label6 + ' · SIM method — sending…', '');
        return delay(TEST_GAP_MS).then(function () {
          return testSendOnce(subArgs({ to: to, text: realText, method: 'subscription', style: 'tracked', tracked: true, strict: true }));
        }).then(function (r2) {
          results.push({
            label: label6 + ' · SIM method', ok: r2.ok,
            outcome: r2.ok ? '✔ Sent' : '✗ ' + r2.reason,
          });
          paintTestResults(results, '', '');
          if (r2.ok) strictWinner = 'subscription';
        });
      });
    }
    chain = chain.then(function () {
      if (winner) return null; // the ladder solved it - nothing left to diagnose
      return runLengthControl().then(function () { return runGsmStrict(); });
    });
    chain.then(function () {
      state.testRunning = false;
      btn.disabled = false;
      btn.textContent = '▶ Run test';
      if (winner) {
        adoptWinner(winner);
        paintTestResults(results, '', '✓ ' + winner.label + ' works — the app will use it for all parent SMS from now on.'
          + (winner.style === 'simple'
            ? ' Simple sends have no delivery report: "sent" means the phone accepted the message.'
            : winner.style === 'delivery'
              ? ' This style proves delivery: a message counts as sent only when the network confirms the parent\'s phone received it.'
              : ' Sends are confirmed by the phone\'s real verdict again.'));
      } else if (strictWinner) {
        adoptGsmStrict(strictWinner);
        paintTestResults(results, '', '✓ The GSM-strict text works — a character or the encoding inside the message was the blocker. '
          + 'The app will now clean every non-Arabic message to GSM-safe text before sending; Arabic-script messages are sent as-is.');
      } else {
        paintTestResults(results, '', '✗ No method worked — not even the GSM-strict text. '
          + (test5 && !test5.ok
            ? 'Even a plain message of the same length was refused, so length itself is the trigger on this phone. '
            : '')
          + 'The lines above show exactly what this phone accepts and refuses — send a screenshot of this card.');
      }
    });
  }

  // ---------- pending messages ----------
  function refreshPending() {
    if (!store.token) return Promise.resolve();
    return api('/api/device/pending-messages').then(function (res) {
      if (res.status === 401) { showSetup('The login expired. Please log in again.'); return; }
      if (res.status !== 200) {
        noteCheckFail('The computer answered with an error (' + res.status + ') — is the backend running?');
        return;
      }
      state.pending = (res.json && res.json.messages) || [];
      noteCheckOk();
      // Prefill the sending-test number with the first waiting
      // message's parent number (until the user types their own).
      var testTo = $('test-to');
      if (testTo && !testTo.value && state.pending.length) testTo.value = state.pending[0].to;
      // Forget local last-try notes for messages that are gone
      // (sent by anyone, or deleted on the PC).
      var alive = {};
      state.pending.forEach(function (m) { alive[m.id] = true; });
      Object.keys(state.lastTry).forEach(function (id) { if (!alive[id]) delete state.lastTry[id]; });
      renderMessages();
      refreshTestDiagnostics(); // cached per text - repaints the test card's diagnostics when the real message changes
      if (store.autosend && state.pending.length) processQueue();
    }).catch(function () {
      // Offline for now; the next poll retries - and the
      // queue pulse (v1.2.0) says so in red, with the reason.
      noteCheckFail('Computer not reachable — is the backend running and the phone on the school Wi-Fi?');
    });
  }

  function isGenericFailure(reason) {
    return /generic failure/i.test(reason || '');
  }

  // The kind chip on a message card (v1.2.1): the backend's
  // sms_log kind ('entry' | 'exit' | 'absent' | 'late', or
  // anything else for manual/test rows) as a small colored
  // label next to the student's name.
  function kindChip(kind) {
    var known = {
      entry: ['Entry', 'kind-entry'], exit: ['Exit', 'kind-exit'],
      absent: ['Absent', 'kind-absent'], late: ['Late', 'kind-late'],
    };
    var k = String(kind || '').toLowerCase();
    var chip = document.createElement('span');
    if (known[k]) {
      chip.className = 'kind-chip ' + known[k][1];
      chip.textContent = known[k][0];
    } else if (k) {
      chip.className = 'kind-chip kind-other';
      chip.textContent = k.charAt(0).toUpperCase() + k.slice(1);
    } else {
      return null;
    }
    return chip;
  }

  // The "07:32" out of a created_at stamp ("2026-12-09
  // 07:32:11"), or '' when there is nothing readable.
  function msgTime(createdAt) {
    var m = /(\d{2}:\d{2})/.exec(String(createdAt || ''));
    return m ? m[1] : '';
  }

  function renderMessages() {
    var n = state.pending.length;
    var badge = $('msg-badge');
    badge.textContent = n;
    badge.classList.toggle('hidden', n === 0);
    // Big summary counts (v1.2.1); the legacy one-line
    // summary is still written (it lives hidden in the card).
    var sw = $('stat-waiting'); if (sw) sw.textContent = n;
    var ss = $('stat-sent'); if (ss) ss.textContent = state.sentCount;
    var sf = $('stat-failed'); if (sf) sf.textContent = state.failedCount;
    $('msg-summary').textContent =
      'Waiting to send: ' + n + ' · Sent by this phone: ' + state.sentCount + ' · Failed: ' + state.failedCount;
    paintPulse(); // keep the pulse's waiting count honest on every repaint
    var notes = [];
    if (state.infoNote) notes.push(state.infoNote);
    if (state.failedCount > 0) {
      notes.push('Failed messages stay in the list with their reason and are retried. Check the SIM card and signal.');
    }
    $('msg-note').textContent = notes.join(' ');
    var list = $('msg-list');
    list.innerHTML = '';
    if (!n) {
      var empty = document.createElement('div');
      empty.className = 'empty-note';
      empty.textContent = '🎉 No messages waiting. Everything has been sent.';
      list.appendChild(empty);
    }
    state.pending.forEach(function (m) {
      var card = document.createElement('div');
      card.className = 'msg-card';
      // Header (v1.2.1): the student's name in bold, the kind
      // as a colored chip, then the parent's number and the
      // message time under it, and the text in a soft bubble.
      var head = document.createElement('div');
      head.className = 'msg-head';
      var student = document.createElement('span'); student.className = 'student-name'; student.textContent = m.studentName || 'Parent';
      head.appendChild(student);
      var chip = kindChip(m.kind);
      if (chip) head.appendChild(chip);
      card.appendChild(head);
      var sub = document.createElement('div'); sub.className = 'msg-sub';
      var t = msgTime(m.created_at);
      sub.textContent = m.to + (t ? ' · ' + t : '');
      card.appendChild(sub);
      var text = document.createElement('div'); text.className = 'msg-bubble'; text.textContent = m.text;
      card.appendChild(text);
      // GSM-strict adoption (v1.1.8): Arabic-script messages
      // are exempt from the cleaning and go out exactly as
      // written (Unicode/UCS-2 is the only way to carry
      // Pashto/Dari) - say so on the card, so nobody wonders
      // why this one message was not "cleaned" like the rest.
      if (store.sendGsmStrict && isArabicText(m.text)) {
        var uni = document.createElement('div'); uni.className = 'wa-note';
        uni.textContent = 'Unicode message — sent as-is';
        card.appendChild(uni);
      }
      // REASON CONTRACT (v1.1.5): the server returns a reason
      // ONLY when it is THIS phone's own earlier send result
      // (reason_origin='device' on the PC). Anything the PC
      // backend wrote itself - a modem/gateway complaint like
      // "Phone gateway address is not set in Settings", or the
      // device-mode waiting note - comes back as reason=null
      // and must NEVER be shown here as a phone failure. A null
      // reason (plus no local last-try note) simply means the
      // message has not been tried yet: show the neutral
      // waiting line. Red failure styling is reserved for a
      // real reason: the server's device-origin one, or this
      // session's own last-try result (state.lastTry) when the
      // report has not reached the server yet.
      var failReason = m.reason || state.lastTry[m.id] || '';
      // Status chip (v1.2.1): one glance says where the
      // message stands - amber while it is being sent, red
      // with the reason under it when the phone refused it,
      // gray while it simply waits its turn.
      var flying = !!state.inFlight[m.id];
      var statusChip = document.createElement('span');
      if (flying) {
        statusChip.className = 'status-chip status-sending';
        statusChip.textContent = '⏳ Sending…';
        card.appendChild(statusChip);
      } else if (failReason) {
        statusChip.className = 'status-chip status-failed';
        statusChip.textContent = '✘ Failed';
        card.appendChild(statusChip);
        var reason = document.createElement('div'); reason.className = 'reason';
        reason.textContent = '⚠️ ' + failReason;
        card.appendChild(reason);
      } else {
        statusChip.className = 'status-chip status-waiting';
        statusChip.textContent = '⏳ Waiting';
        card.appendChild(statusChip);
      }
      var actions = document.createElement('div'); actions.className = 'actions';
      var bSms = document.createElement('button'); bSms.className = 'btn btn-success';
      // In-flight feedback (v1.1.5): while THIS message is
      // being sent, its button says so and cannot be tapped
      // again - in v1.1.4 the button gave no sign of life and
      // the in-flight guard swallowed the tap, so the button
      // looked completely dead. Any failure lands back here
      // as the red reason above (failReason), never only in
      // the console: sendOne's synchronous surprises are
      // caught below and written onto the card too.
      var flying = !!state.inFlight[m.id];
      bSms.textContent = flying ? '⏳ Sending…' : '✉️ Send SMS';
      bSms.disabled = flying;
      bSms.addEventListener('click', function () {
        try {
          sendOne(m).then(refreshPending).catch(function () { renderMessages(); });
        } catch (e) {
          state.lastTry[m.id] = 'Send could not start: ' + String((e && e.message) || e);
          renderMessages();
        }
      });
      actions.appendChild(bSms);
      // Manual fallback when a direct send failed: open the
      // phone's Messages app with everything filled in.
      if (failReason) {
        var bApp = document.createElement('button'); bApp.className = 'btn btn-primary'; bApp.textContent = '📩 Open in Messages app';
        bApp.addEventListener('click', function () { openComposer(m); });
        actions.appendChild(bApp);
      }
      // A "generic failure" on a dual-SIM phone usually means
      // the message went out on the SIM WITHOUT the SMS package.
      // Offer a one-tap resend through the other SIM.
      if (isGenericFailure(failReason) && state.sims.length >= 2) {
        var eff = effectiveSim();
        var other = null;
        state.sims.forEach(function (s) {
          if (!other && (!eff || s.subscriptionId !== eff.subscriptionId)) other = s;
        });
        if (other) {
          var bSim = document.createElement('button'); bSim.className = 'btn btn-success';
          bSim.textContent = '🔁 Try other SIM';
          (function (o) {
            bSim.addEventListener('click', function () { sendOne(m, o.subscriptionId).then(refreshPending); });
          })(other);
          actions.appendChild(bSim);
        }
      }
      var bWa = document.createElement('button'); bWa.className = 'btn btn-wa'; bWa.textContent = '💬 WhatsApp';
      bWa.addEventListener('click', function () { openWhatsApp(m); });
      var bMark = document.createElement('button'); bMark.className = 'btn btn-ghost'; bMark.textContent = 'Mark sent';
      bMark.addEventListener('click', function () { reportResult(m.id, true, '').then(refreshPending); });
      actions.appendChild(bWa); actions.appendChild(bMark);
      var note = document.createElement('div'); note.className = 'wa-note';
      note.textContent = 'WhatsApp opens with the message ready — you tap Send there yourself (Android cannot send WhatsApp silently).';
      card.appendChild(actions); card.appendChild(note);
      list.appendChild(card);
    });
    // Sent history (v1.2.1): this session's sent messages
    // under the waiting list - same card shape, a green
    // ✔ Sent chip, no buttons (there is nothing left to do
    // with them). Fed by reportResult's bookkeeping.
    var sentWrap = $('sent-wrap');
    var sentList = $('sent-list');
    if (sentWrap && sentList) {
      sentList.innerHTML = '';
      sentWrap.classList.toggle('hidden', !state.sentLog.length);
      state.sentLog.forEach(function (s) {
        var card = document.createElement('div');
        card.className = 'msg-card';
        var head = document.createElement('div');
        head.className = 'msg-head';
        var student = document.createElement('span'); student.className = 'student-name'; student.textContent = s.studentName || 'Parent';
        head.appendChild(student);
        var chip = kindChip(s.kind);
        if (chip) head.appendChild(chip);
        card.appendChild(head);
        var sub = document.createElement('div'); sub.className = 'msg-sub';
        sub.textContent = s.to + ' · ' + fmtClock(s.at);
        card.appendChild(sub);
        var text = document.createElement('div'); text.className = 'msg-bubble'; text.textContent = s.text;
        card.appendChild(text);
        var statusChip = document.createElement('span');
        statusChip.className = 'status-chip status-sent';
        statusChip.textContent = '✔ Sent';
        card.appendChild(statusChip);
        sentList.appendChild(card);
      });
    }
  }

  function openComposer(m) {
    if (SmsSender && SmsSender.openComposer) {
      SmsSender.openComposer({ to: m.to, text: m.text }).catch(function () {
        window.open('sms:' + encodeURIComponent(m.to) + '?&body=' + encodeURIComponent(m.text || ''), '_system');
      });
    } else {
      window.open('sms:' + encodeURIComponent(m.to) + '?&body=' + encodeURIComponent(m.text || ''), '_system');
    }
  }

  function openWhatsApp(m) {
    var d = String(m.to || '').replace(/\D/g, '');
    if (d.charAt(0) === '0') d = '93' + d.slice(1);
    else if (d.length >= 9 && d.length <= 10 && d.indexOf('93') !== 0) d = '93' + d;
    var url = 'https://wa.me/' + d + '?text=' + encodeURIComponent(m.text || '');
    window.open(url, '_system');
  }

  function startPolling() {
    stopPolling();
    state.pollTimer = setInterval(function () {
      if (state.tab === 'messages') refreshPending();
      else api('/api/device/pending-messages').then(function (res) {
        if (res.status === 200) {
          state.pending = res.json.messages || [];
          noteCheckOk();
          var badge = $('msg-badge');
          badge.textContent = state.pending.length;
          badge.classList.toggle('hidden', state.pending.length === 0);
          if (store.autosend && state.pending.length) processQueue();
        } else if (res.status !== 401) {
          noteCheckFail('The computer answered with an error (' + res.status + ') — is the backend running?');
        }
      }).catch(function () {
        noteCheckFail('Computer not reachable — is the backend running and the phone on the school Wi-Fi?');
      });
    }, 15000);
  }
  function stopPolling() { if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; } }

  // ---------- ENTRY / EXIT mode toggle ----------
  function paintMode() {
    var m = store.mode;
    $('btn-mode-in').classList.toggle('active-in', m === 'in');
    $('btn-mode-out').classList.toggle('active-out', m === 'out');
    $('scan-overlay-text').textContent = m === 'out'
      ? 'Point the camera at the card — recording EXIT (leaving school)'
      : 'Point the camera at the card — recording ENTRY (arriving)';
  }
  function setMode(m) { store.mode = m; paintMode(); }

  // ---------- wiring ----------
  document.addEventListener('DOMContentLoaded', function () {
    $('btn-mode-in').addEventListener('click', function () { setMode('in'); });
    $('btn-mode-out').addEventListener('click', function () { setMode('out'); });
    paintMode();
    $('chk-autosend').checked = store.autosend;
    $('chk-autosend').addEventListener('change', function () {
      store.autosend = $('chk-autosend').checked;
      if (store.autosend) processQueue();
    });
    $('btn-login').addEventListener('click', doLogin);
    $('in-pass').addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });
    $('btn-scan-qr').addEventListener('click', function () { state.qrForSetup = true; startScanning(); });
    $('btn-logout').addEventListener('click', doLogout);
    $('tabbtn-scan').addEventListener('click', function () { switchTab('scan'); });
    $('tabbtn-messages').addEventListener('click', function () { switchTab('messages'); });
    $('btn-start-scan').addEventListener('click', startScanning);
    $('btn-stop-scan').addEventListener('click', function () { state.qrForSetup = false; stopScanning(); });
    $('btn-manual').addEventListener('click', function () {
      var code = $('in-manual-code').value.trim();
      if (!code) return;
      $('in-manual-code').value = '';
      state.handling = true;
      submitScan(code.toUpperCase());
    });
    $('btn-refresh').addEventListener('click', refreshPending);
    $('btn-send-all').addEventListener('click', function () { refreshPending().then(function () { sendAllNow(); }); });
    ['sim-select-setup', 'sim-select', 'sim-select-bar'].forEach(function (id) {
      var sel = $(id);
      if (sel) sel.addEventListener('change', function () { onSimPick(sel.value); });
    });
    // The pinned bar's permission button: listSims() itself
    // asks for READ_PHONE_STATE when it is missing, then the
    // SIM list (and the picker) refreshes.
    var btnPerm = $('btn-sim-permission');
    if (btnPerm) btnPerm.addEventListener('click', function () { loadSims(); });
    loadSims();
    // Default-SMS-app status + request button (v1.1.4). The
    // status is re-read whenever the app returns to the
    // foreground, because the system's role dialog happens
    // outside the app.
    var btnDef = $('btn-defsms');
    if (btnDef) btnDef.addEventListener('click', onRequestDefaultSms);
    loadDefaultSms();
    // Proven-method lock (v1.2.0): one tap force-adopts
    // SIM · simple, the combination confirmed end-to-end.
    var btnLock = $('btn-lock');
    if (btnLock) btnLock.addEventListener('click', onProvenLock);
    // Keep-alive (v1.2.0): battery-exemption status + the
    // system's exemption dialog.
    var btnBattery = $('btn-battery');
    if (btnBattery) btnBattery.addEventListener('click', onRequestBattery);
    loadBattery();
    paintPulse();
    // SMS sending test (v1.1.6).
    var btnTest = $('btn-test');
    if (btnTest) btnTest.addEventListener('click', runSendTest);
    // Advanced section (v1.2.1): collapsed by default - the
    // SIM details, default-SMS-app status and the sending
    // test live behind this one tap.
    var btnAdv = $('btn-advanced');
    if (btnAdv) btnAdv.addEventListener('click', function () {
      var body = $('advanced-body');
      if (!body) return;
      var nowHidden = body.classList.toggle('hidden');
      btnAdv.textContent = nowHidden ? '🔧 Advanced ▸' : '🔧 Advanced ▾';
    });
    paintMethod();
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { loadDefaultSms(); loadBattery(); }
    });

    if (store.token && store.server) {
      api('/api/me').then(function (res) {
        if (res.status === 200) showMain();
        else { store.token = ''; showSetup('The login expired. Please log in again.'); }
      }).catch(function () { showSetup(); });
    } else {
      showSetup();
    }
  });
})();
