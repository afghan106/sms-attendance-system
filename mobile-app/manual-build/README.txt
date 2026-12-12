HOW THE SHIPPED APK WAS BUILT (fallback method)
================================================
The normal way to build this app is Android Studio or
`npm run build:apk` (Gradle). The APK delivered with this
project (sms-attendance-scanner.apk, v1.0) was instead built
on a Linux sandbox where the Gradle daemon could not run:
that sandbox intercepts loopback TCP connections made by Java
processes, and the Gradle client talks to its daemon over
loopback TCP, so every Gradle build failed with "Could not
receive a message from the daemon".

The two scripts here reproduce the fallback pipeline that
produced the shipped APK:
  resolve.py - walks Maven POMs (Google Maven + Maven Central),
               newest-version-wins like Gradle, downloads the
               74 AAR/JAR dependencies of the app.
  build.py   - extracts the AARs, merges their manifests into
               the app manifest, compiles + links all resources
               with aapt2, compiles the Java sources (app +
               Capacitor + ML Kit plugin) with javac, dexes
               with d8, then zipalign + apksigner (debug key).
Paths inside the scripts point at that sandbox's layout
(~/apkbuild-work, ~/android-tools) - adjust them before reuse.
The result was verified: package com.smsattendance.scanner,
version 1.0, minSdk 22, targetSdk 34, signature valid.

v1.0.1 REBUILD (launch-crash fix)
=================================
The v1.0 APK installed but closed immediately when opened on a
Huawei nova 5T. Audit found the fault in this script's manifest
merger, which was lossy compared with AGP's merger:
  1. It never substituted ${applicationId}: the shipped manifest
     literally contained "${applicationId}.mlkitinitprovider",
     "${applicationId}.androidx-startup",
     "${applicationId}.fileprovider" and a
     "${applicationId}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION".
     AGP substitutes the real applicationId; runtime lookups
     (FileProvider, AppInitializer, ML Kit's provider) expect the
     real authorities.
  2. When two AARs declared the same component it kept only the
     first copy and dropped the other's children. That silently
     removed ML Kit's CommonComponentRegistrar from
     MlKitComponentDiscoveryService (the barcode components depend
     on ExecutorSelector/MlKitThreadPool, which only the common
     registrar provides - ML Kit then fails inside
     MlKitInitProvider during process start), and dropped
     ProcessLifecycleInitializer + ProfileInstallerInitializer
     from androidx.startup's InitializationProvider.
  3. It ignored library <application> attributes
     (android:appComponentFactory from androidx.core).
Fixes now in build.py: duplicate components get their children
UNIONED (AGP semantics), ${applicationId} is substituted
everywhere, library application attributes are merged, and the
application gets explicit android:extractNativeLibs="true" and
android:usesCleartextTraffic="true" (the app calls the school PC
over plain LAN http, blocked by default on Android 9+). Native
libs are also stored UNCOMPRESSED in the zip. The signing key
now lives at ~/apkbuild-work/debug.keystore (outside the wiped
work dir) so rebuilds keep the same signature and install as
updates; v1.0.1 is versionCode 2.

v1.1.1 REBUILD (v1.1.0 crash-on-open regression, API 29)
========================================================
v1.1.0 installed but closed on open again on the same Huawei
nova 5T (Android 10 / API 29) - a different cause from v1.0.
The 1.1.0 merged manifest was re-audited and is CLEAN (no
${applicationId} leftovers, all three ML Kit registrars, all
three androidx.startup initializers, extractNativeLibs +
usesCleartextTraffic set): the merger did NOT regress.
The fault was in the rewritten SmsSenderPlugin: its
defaultSmsManager() called SmsManager.createForSubscriptionId,
which only exists on API 31+, under an "SDK_INT >= 24" check.
On API 29 the first send attempt (the app auto-sends queued
parent SMS right after opening) threw NoSuchMethodError - a
java.lang.Error, which the surrounding catch (Exception) blocks
could not catch, so it killed the process.
Fixes in the app sources (versionCode 4 / versionName 1.1.1,
same debug certificate, installs as an update):
  - defaultSmsManager() uses the correct factory per API level:
    SmsManager.getSmsManagerForSubscriptionId (static, API 22+)
    below 31, createForSubscriptionId only on API 31+, and the
    whole lookup catches Throwable.
  - SmsSenderPlugin.load() and every send path catch Throwable;
    a plugin failure now becomes a readable rejection in the app,
    never a dead process.
  - MainActivity.onCreate is wrapped in try/catch: on any
    startup failure the app shows a plain native error screen
    with the exception class, message and stack trace, so the
    real cause can be screenshotted instead of a silent close.
API-29 safety was verified statically (no device available):
every Android framework reference made by the app's own classes
(MainActivity, SmsSenderPlugin) was listed from the final dex
and cross-checked against the SDK's api-versions.xml; the only
reference above API 29 is createForSubscriptionId, now behind
an SDK_INT >= 31 gate in the compiled bytecode.

v1.1.2 REBUILD (dual-SIM sending-SIM picker)
============================================
Device evidence from the user's dual-SIM Huawei nova 5T: the
app opened, scanned and queued fine, but native SMS sends
failed - one message with RESULT_ERROR_GENERIC_FAILURE,
another by sent-result timeout. A leading cause on dual-SIM
phones: the app sent via the DEFAULT SMS subscription, while
the user's SMS package/balance may live on the OTHER SIM.
Changes (versionCode 5 / versionName 1.1.2, same debug
certificate as 1.0/1.0.1/1.1.0/1.1.1, installs as an update):
  - SmsSenderPlugin.listSims(): returns the ACTIVE
    subscriptions from SubscriptionManager
    .getActiveSubscriptionInfoList() as
    [{subscriptionId, slotIndex, carrierName, displayName,
    number, isDefault}]. It uses a new "phone" permission alias
    (READ_PHONE_STATE, also added to the manifest): requested
    on first use; if denied, the call still resolves with an
    empty list and permissionGranted=false and the app falls
    back to the old default-only behavior.
  - SmsSender.send() accepts an optional subscriptionId. The
    old defaultSmsManager() became smsManagerFor(Integer):
    an explicit id wins, otherwise the default SMS
    subscription is used, with the same per-API factory as
    1.1.1 (createForSubscriptionId only on API 31+,
    getSmsManagerForSubscriptionId on API 22-30) and the same
    Throwable-proofing everywhere.
  - App UI: a "Sending SIM" section on the setup screen and a
    "Sending SIM: <carrier> (SIM n)" line in the Messages
    card, each with a picker (Automatic + one entry per SIM)
    shown when 2+ active SIMs exist. The pick persists in
    localStorage (sas_sim) and is passed with every send,
    automatic and manual.
  - A message whose last failure was a generic failure gets a
    "Try other SIM" button (when another active SIM exists):
    it resends that one message through the other subscription
    and reports the result to the server as usual.
API audit of the NEW framework calls, cross-checked against
the SDK's api-versions.xml: getActiveSubscriptionInfoList
(API 22), SubscriptionInfo.getSubscriptionId / getSimSlotIndex
/ getCarrierName / getDisplayName / getNumber (all API 22),
getDefaultSmsSubscriptionId (API 24, gated >= 24 as before).
Nothing new above API 24; the only >29 reference in the app's
own classes remains createForSubscriptionId behind its
SDK_INT >= 31 gate (re-verified in the 1.1.2 bytecode).
Verified statically: badging 5 / 1.1.2, cert SHA-1 unchanged,
dex contains listSims + the subscription APIs, bundled web
assets contain the picker ("Sending SIM", "Try other SIM",
#sim-select / #sim-select-setup). Whether the package SIM
then actually sends can only be confirmed on the user's phone.

v1.1.3 REBUILD (SIM selection that cannot be missed + auto-select)
==================================================================
Device evidence after 1.1.2: the user's Messages screenshot
showed NO "Sending SIM" line at all. The in-card picker only
appears when the plugin returns 2+ SIMs, and the list comes
back empty when READ_PHONE_STATE was never granted - so on
his phone the whole SIM feature was invisible, and sends kept
failing on the wrong SIM. His words: "Apk should select sims".
Changes (versionCode 6 / versionName 1.1.3, same debug
certificate as all previous versions, installs as an update).
ALL changes are in the web layer (www/); no Java source was
touched, so there are NO new Android framework calls - the
only >API-29 reference remains createForSubscriptionId behind
its SDK_INT >= 31 gate, bytecode-identical to 1.1.2.
  - PINNED SIM BAR on the Messages screen: a sticky bar above
    the message list (always on screen while the list scrolls)
    with the "Sending SIM: ..." line and a THIRD picker
    (#sim-select-bar, synced with the two existing ones). The
    bar's picker is shown even for a SINGLE SIM (Automatic +
    that SIM) so the user always sees which SIM will send.
  - PERMISSION ESCAPE HATCH: when listSims() reports
    permissionGranted=false or returns an empty list, the bar
    shows a full-width button "Allow phone permission to
    choose SIM" (or "Tap to find the SIMs in this phone" when
    permission exists but no SIM was read). Tapping it calls
    listSims() again - the plugin itself requests
    READ_PHONE_STATE - and the picker appears.
  - AUTO-SELECT: on the automatic path (no override, picker
    on Automatic), a send that fails with a definite generic
    failure (RESULT_ERROR_GENERIC_FAILURE) is retried ONCE
    via the other active subscription. Bounds: a TIMEOUT
    never auto-retries (the message may already be on its
    way; a retry could duplicate it); other errors (no
    service, radio off, permission) never retry; a MANUAL
    pick is respected strictly (no auto-switch, never
    overwritten - manual users keep the "Try other SIM"
    button, whose success is noted as "Sent via other SIM").
    The server receives exactly ONE result per message: the
    final outcome; the failed first attempt is not reported.
  - LEARNING: when the automatic retry succeeds, that
    subscription is saved in localStorage (sas_sim_learned,
    kept apart from the manual pick sas_sim) and used for
    every later send while the picker stays on Automatic.
    The pinned bar shows the one-time notice "✓ Learned:
    <carrier> (SIM n) sends successfully — using it from now
    on." and the SIM line gains a "✓ learned" marker. A
    learned SIM that leaves the phone is forgotten.
Verified statically: badging 6 / 1.1.3, cert SHA-1 unchanged
(5d4c65f3...), bundled assets contain the bar, the permission
button, the "Learned:" notice text and sas_sim_learned; the
dex still carries the untouched 1.1.2 plugin (both SmsManager
factories, getActiveSubscriptionInfoList). Whether the
learned SIM then delivers on his phone can only be confirmed
on the device itself.

v1.1.4 REBUILD (generic failure on BOTH SIMs - attack the
send itself: multipart/Unicode + default-SMS-app role)
==================================================================
Device evidence after 1.1.3: sends generic-fail on the DEFAULT
SIM to both a local number (0777662450) and an international
one (+93766883345), and the other SIM is at least visible
("Try other SIM" renders). With number format and SIM choice
both covered, suspicion moves to HOW the message is sent.
Two code-level suspects, both attacked in this build
(versionCode 7 / versionName 1.1.4, same debug certificate,
installs as an update):

1. MULTIPART + UNICODE. The school template contains an
   en-dash ("...at 10:48. - khair al bayan"): one character
   outside the GSM 7-bit alphabet forces the WHOLE message
   into UCS-2, ~85 chars stop fitting in one SMS, and the
   send became a 2-part sendMultipartTextMessage - which
   Huawei EMUI is widely reported to generic-fail from apps
   that are not the default SMS app.
   - normalizeText() in SmsSenderPlugin, applied to every
     send. THE RULE: (a) smart punctuation is replaced by its
     plain ASCII twin (- for en/em dash, ' for curly quotes,
     " for curly double quotes, "..." for the ellipsis, a
     plain space for the non-breaking space) - punctuation
     only, never letters, in every message; (b) if the text
     contains Arabic-script characters (Pashto/Dari) it is
     then left EXACTLY as written - those letters have no GSM
     form, the message legitimately travels as UCS-2, and
     nothing is transliterated or stripped; (c) otherwise
     any remaining character that is not printable Latin-1
     becomes a space (control characters are dropped), so a
     stray symbol cannot push a plain message into UCS-2.
   - sendMultipartTextMessage is GONE. doSend divides the
     (normalized) text with SmsManager.divideMessage and
     sends the parts ONE BY ONE with sendTextMessage, each
     part with its own sent-result PendingIntent. A small
     PendingSend aggregate tracks the parts: the JS call
     resolves only when ALL parts report OK and rejects with
     the FIRST failing part's reason; the 60-second timeout
     covers the whole send. Single-part messages take the
     same path with one part. After normalization the
     school's normal entry/exit messages are single-part
     again, so in practice this is the plain 1.1.1 path.
2. DEFAULT SMS APP PATH. EMUI may only let the DEFAULT SMS
   app send reliably, whatever the encoding. The app can now
   hold the SMS role:
   - Manifest components (all harmless, Throwable-guarded
     stubs): MainActivity gained an ACTION_SENDTO intent
     filter (sms/smsto/mms/mmsto); SmsDeliverReceiver for
     SMS_DELIVER (permission BROADCAST_SMS) - a no-op that
     never reads incoming SMS; MmsWapPushReceiver for
     WAP_PUSH_DELIVER - same no-op; HeadlessSmsSendService
     for ACTION_RESPOND_VIA_MESSAGE (permission
     SEND_RESPOND_VIA_MESSAGE) - stops itself, never replies
     on anyone's behalf. RECEIVE_SMS / RECEIVE_MMS /
     RECEIVE_WAP_PUSH uses-permissions were added because the
     role requires them; nothing in the app reads messages.
   - SmsSender.defaultSmsStatus() reports whether this app
     is the default SMS app (Telephony.Sms
     .getDefaultSmsPackage, API 24+, cross-checked with
     RoleManager.isRoleHeld on API 29+).
     SmsSender.requestDefaultSms() fires RoleManager
     .createRequestRoleIntent(ROLE_SMS) on API 29+ and falls
     back to Telephony.Sms.Intents.ACTION_CHANGE_DEFAULT
     (API 19+) on older versions or if the role intent fails.
   - UI: the pinned SIM bar on the Messages screen shows
     "Default SMS app: this app / another app" and, while it
     is another app, a "Make this app the default SMS app"
     button with the one-line note that it is reversible in
     phone Settings. Status re-reads on tab open and on
     returning to the foreground.
WHICH FIX IS THE REAL CURE? Most likely #1 (multipart +
Unicode): the en-dash is verifiably in the template, the
length math verifiably forces 2 UCS-2 parts, and the failure
mode matches EMUI's known multipart behavior. TRY ORDER for
the user: just install 1.1.4 and send - do NOT touch the
default-SMS-app button first. Only if part-by-part sends
STILL generic-fail, tap "Make this app the default SMS app",
confirm the system dialog, and send again.
Verified statically: badging 7 / 1.1.4, minSdk 22, targetSdk
34; cert SHA-1 5d4c65f351f4253f3ddc660e27188d99158a0bf0 -
identical to every previous version, so it installs as an
update. Merged manifest re-checked line by line: the three
new components with their actions, schemes and permissions,
the SENDTO filter, the three RECEIVE permissions, zero
${applicationId} leftovers, all ML Kit registrars and
androidx.startup initializers, appComponentFactory,
extractNativeLibs + usesCleartextTraffic. Dex audit:
sendMultipartTextMessage has ZERO references in the entire
dex; SmsSenderPlugin.doSend calls normalizeText ->
divideMessage -> sendTextMessage (loop body); the new stub
classes are present. API audit of the app's own classes
against api-versions.xml: RoleManager + its methods are
API 29 and sit behind const-29/if-lt gates in BOTH new
methods (bytecode-verified, the request method jumping to
the ACTION_CHANGE_DEFAULT fallback below 29);
getDefaultSmsPackage is API 24 behind a 24 gate;
ACTION_CHANGE_DEFAULT is API 19; the only >29 reference
remains createForSubscriptionId behind its SDK_INT >= 31
gate (re-verified). Everything else from 1.1.1-1.1.3 is
untouched: Throwable-proofing, the startup error screen,
SIM picker + pinned bar, auto-select with learning,
composer fallback. As before, only the phone itself can
confirm that sends now deliver.

v1.1.5 REBUILD (two-sided reason-origin fix + the silent
"Send SMS" button)
==================================================================
Backend half (ships in sms-attendance.zip /
sms-attendance-backend.zip, no APK involvement): sms_log
gained a reason_origin column ('backend' | 'device' | NULL,
idempotent migration). Backend send attempts stamp their
reasons 'backend'; POST /api/device/message-result stamps
the phone's reported reason 'device' (success clears reason
AND origin) - and the audit confirmed that handler never
called attemptSend, so a phone failure was never overwritten
by the PC; the leak was display-only. GET
/api/device/pending-messages now returns reason ONLY for
origin='device' rows, otherwise null - a backend complaint
like "Phone gateway address is not set in Settings" can no
longer reach the phone dressed as the phone's own failure.
The web SMS Log is unchanged (full reasons, plus the origin).

APK changes (versionCode 8 / versionName 1.1.5, same debug
certificate, installs as an update; web layer + one Java
hardening, no new framework calls):

1. WAITING vs FAILED. A pending message whose reason is
   null now shows the neutral line "Waiting to send"
   (muted .waiting style) instead of any error. The red
   failure block (reason text, "Open in Messages app",
   "Try other SIM") appears ONLY for a real reason: the
   server's device-origin reason, or this session's own
   last-try result (new state.lastTry map, set by sendOne
   on every final failure, cleared on success, pruned when
   a message leaves the pending list) - the local copy
   covers the case where the result report itself could
   not reach the server.

2. THE SILENT BUTTON - root cause found by tracing the
   manual path end to end. The plugin side was clean: all
   five @PluginMethod names (send, listSims, openComposer,
   defaultSmsStatus, requestDefaultSms) match the JS calls;
   the PendingSend timeout IS armed before the parts loop
   and rejects at 60 s for single- and multi-part sends;
   the SEND_SMS permission flow is correct (aliases 'sms'
   and 'phone' declared in @CapacitorPlugin AND in the
   manifest; denial rejects readably via sendCallback);
   and no SIM/default-status refresh sits in the click
   path. The deadness was in the WEB layer:
   - sendOne() early-returns when the message is in
     state.inFlight, and the automatic queue (autosend ON
     by default, re-triggered by every refresh, including
     the 15-second poll) holds a message in flight for up
     to the full 60 s whenever the sent-result broadcast
     is slow or never arrives on EMUI - a state already
     observed on this phone in v1.1.1 ("did not answer in
     time"). During that window EVERY manual tap was
     swallowed with zero visual feedback: the button never
     changed, nothing was disabled, no spinner - the tap
     quite literally did nothing on screen.
   - Worse, if the Capacitor bridge call itself ever
     wedged without settling, inFlight would block that
     message for the whole session.
   Fixes: the button now shows a disabled "Sending..."
   state while its message is in flight, and sendOne
   repaints on start and on every settle; attemptSend is
   wrapped in a settle-once promise with a 70-second JS
   watchdog ("The phone did not answer the send request -
   check the app's SMS permission, then close and reopen
   the app.") and a try/catch that turns a synchronous
   plugin throw into a normal failure; every failure -
   rejection, exception, watchdog - lands on the card in
   red via state.lastTry. sendSubId() is guarded (a throw
   falls back to the system default SIM), the queue chain
   wraps up on rejection too (state.sending can no longer
   stick), and the Java send() permission check is now
   Throwable-guarded like listSims (falls through to
   doSend, whose SecurityException catch rejects
   readably) so the native call always settles as well.
Verified statically: badging 8 / 1.1.5, minSdk 22,
targetSdk 34; cert SHA-1
5d4c65f351f4253f3ddc660e27188d99158a0bf0 - identical to
every previous version. Merged manifest re-checked: zero
${applicationId} leftovers, all three ML Kit registrars,
androidx.startup InitializationProvider,
appComponentFactory, extractNativeLibs +
usesCleartextTraffic, the 1.1.4 SMS-role stub components,
SEND_SMS + READ_PHONE_STATE permissions. Dex spot-checks:
all plugin methods, normalizeText, both SmsManager
factories, getActiveSubscriptionInfoList present;
sendMultipartTextMessage still has ZERO references.
Bundled assets contain "Waiting to send", the .waiting
style, the "Sending..." button state, state.lastTry and
the watchdog text. API audit unchanged from 1.1.4 (the
only Java change is a try/catch around an existing call;
the only >API-29 reference remains createForSubscriptionId
behind its SDK_INT >= 31 gate). Backend regression suite
for the origin contract: 34/34 (gateway-no-address scan
row -> pending reason null; device report stores the
phone's reason verbatim with origin 'device' and causes
ZERO backend attempts against a recording mock gateway;
device-mode behavior unchanged; legacy-DB migration;
web log completeness). As always, real-device sending
can only be confirmed on the user's phone.

v1.1.6 REBUILD (self-diagnosing send test - let the phone
reveal which send method works)
==================================================================
Device evidence after 1.1.5: sends STILL end in
RESULT_ERROR_GENERIC_FAILURE on the user's dual-SIM Huawei
nova 5T (Android 10 / EMUI) with every known factor green -
ATOMA SIM 1 selected AND the system default, SEND_SMS
permission Allow, the app IS the default SMS app, the SIM
has full balance, and a manual send from Huawei's own
Messages app to the same numbers delivers fine. Rather than
guessing a sixth cause, this build makes the app DIAGNOSE
itself on the phone (versionCode 9 / versionName 1.1.6, same
debug certificate, installs as an update):

1. TWO SEND METHODS in SmsSenderPlugin:
   - 'subscription' - the original path: smsManagerFor(),
     the SmsManager OF a SIM subscription (picked / learned
     / default SMS subscription).
   - 'default' - NEW: SmsManager.getDefault() with NO
     subscription involved at all. getDefault() exists since
     API 1, so this path adds zero API-level risk.
   A new managerForCall() picks between them from the call's
   optional 'method' argument; send() honours it too, and
   doSend was refactored so send and sendTest share ONE send
   core (performSend: normalizeText -> divideMessage ->
   part-by-part sendTextMessage with the PendingSend
   aggregate and the 60 s timeout, all Throwable-proof).

2. sendTest({ to, text, method, subscriptionId? }): same
   machinery, but the call ALWAYS resolves with the
   structured outcome { ok, reason, resultCode, timedOut } -
   resultCode is the real Android sent-result code of the
   first failing part (-1 = RESULT_OK) - instead of
   resolving/rejecting like send(). Permission flow mirrors
   send() (Throwable-guarded, readable denial).

3. THE TEST CARD (Messages screen, "SMS sending test"):
   a number field (prefilled with the first pending
   message's number whenever the queue refreshes and the
   field is still empty) and a Run test button. The test
   runs FOUR sends to that number, 3 seconds apart:
     Test 1: "Test 123"            via System default
     Test 2: "Test 123"            via SIM
     Test 3: a real attendance message (the first pending
             message's actual text, else a sample entry
             message)              via System default
     Test 4: the same real message via SIM
   Each finished line shows the method + "Sent" or the exact
   failure reason; a running line shows the step in flight;
   a note under the card warns that the other phone will
   receive up to 4 test messages. Every test send goes
   through testSendOnce(), which carries the same 70-second
   JS watchdog as normal sends, so the test can never hang
   silently either.

4. AUTO-ADOPT: when the test finishes, the FIRST method
   (System default checked before SIM) that delivered BOTH
   its short and its real message is adopted: persisted in
   localStorage (sas_send_method) and used by ALL later
   sends, automatic and manual - attemptSend passes
   method:'default', and sendOne stops pinning a
   subscription while 'default' is adopted, so the manual
   SIM picker only applies while the method is the SIM one
   (an explicit "Try other SIM" tap still forces the
   subscription path for that one message). If only a
   method's SHORT text passed, that method is adopted anyway
   and the verdict warns that long messages still fail on
   it. If nothing passed, nothing is adopted. The pinned SIM
   bar gains the line "Sending method: System default /
   SIM (found by test)" (or "SIM (automatic)" before any
   test). Re-running the test re-evaluates and can change
   the adopted method.
Verified statically: badging 9 / 1.1.6, minSdk 22,
targetSdk 34; cert SHA-1
5d4c65f351f4253f3ddc660e27188d99158a0bf0 - identical to
every previous version. Merged manifest re-checked: zero
${applicationId} leftovers, all three ML Kit registrars,
all three androidx.startup initializers, appComponentFactory,
extractNativeLibs + usesCleartextTraffic, the SMS-role stub
components (SMS_DELIVER, WAP_PUSH_DELIVER /
RESPOND_VIA_MESSAGE, SENDTO), SEND_SMS + READ_PHONE_STATE.
Dex: sendTest, managerForCall, both SmsManager factories
and normalizeText present; sendMultipartTextMessage still
ZERO references; bundled assets contain the test card, the
four test labels, sas_send_method and the "Sending method"
line; www/js/app.js passes node --check. API audit: the
only NEW framework call is SmsManager.getDefault() (API 1);
javap of the shipped bytecode re-confirms
createForSubscriptionId still sits behind its bipush-31
gate with getSmsManagerForSubscriptionId on the else
branch - safe on the user's API 29 phone. Which method his
EMUI accepts can, as ever, only be proven on the phone
itself - that is exactly what the test is for.

v1.1.7 REBUILD (simple/untracked sends - the method ladder)
==================================================================
One ingredient of EVERY send in every build so far never
changed: each sendTextMessage carried a sent-result
PendingIntent, and the app waited for the result broadcast
("tracked" sending). Some OEM firmware refuses TRACKED sends
from third-party apps while accepting the plain
fire-and-forget call - and on the user's Huawei every tracked
send, by either method, kept ending in
RESULT_ERROR_GENERIC_FAILURE. This build adds the untracked
variant and makes the test climb a ladder to find the
working combination automatically (versionCode 10 /
versionName 1.1.7, same debug certificate, installs as an
update):

1. PLUGIN - the 'tracked' flag. performSend (the shared core
   behind send and sendTest) now takes a tracked flag, read
   from the call's optional 'tracked' argument
   (trackedForCall; absent = true, the historical behavior):
   - tracked=true: unchanged - each part carries its own
     sent-result PendingIntent, the PendingSend aggregate
     settles the call with the phone's real verdict, the
     60 s timeout guards the whole send.
   - tracked=false ("simple"): each part is sent with
     sendTextMessage(to, null, part, null, null) - NO intents
     at all, nothing registered, nothing awaited. Success is
     judged by "no exception thrown"; a SecurityException or
     any other Throwable lands in the same catches as the
     tracked path and becomes the failure with its reason.
     There is NO delivery confirmation for a simple send.
   send() and sendTest() both honour the flag; sendTest still
   always resolves with { ok, reason, resultCode, timedOut }
   (an accepted simple send resolves ok=true, resultCode
   -1/RESULT_OK, timedOut=false).

2. THE METHOD LADDER (web layer). "Run test" no longer runs
   the 1.1.6 four-message matrix. It sends ONE real
   attendance-style text (the first pending message's text,
   else the sample) to the test number, trying combinations
   IN ORDER, a few seconds apart, and STOPS at the first
   success:
     Method 1 - SIM (tracked)
     Method 2 - System default (tracked)
     Method 3 - SIM (simple)
     Method 4 - System default (simple)
   One line per attempt: the label plus "Sent" (a tracked
   success, confirmed by the phone), "Accepted" (a simple
   success - the phone took it, no report exists) or the
   exact failure reason. The note under the card now reads
   "the other phone receives one message per try (up to 4)".

3. AUTO-ADOPT of the winning COMBINATION. The winner's
   method goes to localStorage sas_send_method (as before)
   and its tracked flag to the new sas_send_tracked ('1'/'0';
   absent = tracked). attemptSend passes tracked=
   effectiveTracked() with EVERY send, so the automatic
   queue, the manual Send SMS buttons and the scan-triggered
   sends all use the adopted combination. While the method
   is 'default', sends keep routing through
   SmsManager.getDefault() with no subscription pinning; a
   tapped "Try other SIM" still forces the subscription path
   for that one message, keeping the adopted tracked flag.
   An untracked success is reported to the server as sent
   exactly like a tracked one, and the Messages screen notes
   it plainly: "Sent (untracked - the phone accepted it, no
   delivery report)". The SIM bar line becomes "Sending
   method: <SIM/System default> - <tracked/simple> (found by
   test)" ("SIM - tracked (automatic)" before any test). If
   no combination works, nothing is adopted.
   The 1.1.3 auto-select is unaffected: a generic failure
   (which only a tracked send can produce) on the automatic
   path still retries once via the other SIM and learns it.

Verified statically: badging 10 / 1.1.7, minSdk 22,
targetSdk 34; cert SHA-1
5d4c65f351f4253f3ddc660e27188d99158a0bf0 - identical to
every previous version. Merged manifest re-checked: zero
${applicationId} leftovers, all three ML Kit registrars
(Barcode, Common, VisionCommon), all three androidx.startup
initializers, appComponentFactory, extractNativeLibs +
usesCleartextTraffic, the SMS-role stub components
(SMS_DELIVER, WAP_PUSH_DELIVER / RESPOND_VIA_MESSAGE,
SENDTO), SEND_SMS + READ_PHONE_STATE. Bytecode audit of
performSend (javap): the method takes (call, manager, to,
text, testMode, tracked); an iload/ifne on the tracked flag
branches to the PendingSend path, and the fall-through
untracked loop calls sendTextMessage with aconst_null for
BOTH PendingIntent arguments (and a null scAddress), then
settles immediately - while the tracked loop still builds
its PendingIntent via getBroadcast. Dex: sendTest,
trackedForCall, managerForCall, normalizeText and both
SmsManager factories present; sendMultipartTextMessage
still ZERO references in all dex files. Bundled assets
contain the ladder labels, sas_send_tracked, the untracked
note and the new card text; www/js/app.js passes
node --check. API audit: NO new Android framework calls at
all (the flag is read via Capacitor's PluginCall.getBoolean;
a simple send is the same sendTextMessage with null
arguments), so the 1.1.6 audit carries over unchanged - the
only >API-29 reference remains createForSubscriptionId
behind its bipush-31 gate (re-verified in this build's
bytecode), safe on the user's API 29 phone. Whether a
simple send finally delivers on his EMUI can only be proven
on the phone itself - that is exactly what the ladder is
for.

v1.1.8 REBUILD (message diagnostics + GSM-strict - pinpoint
the blocker inside the message itself)
==================================================================
Breakthrough data from the user's phone (the 1.1.6 matrix,
run on the real Huawei): a short "Test 123" SENT by BOTH
methods (System default and SIM), but the real attendance
message was REFUSED by both - same app, same SIM, same
number, same minute. So the blocker is not the method, the
SIM or the phone's permission: it is inside the real
message itself - its length, its encoding (ONE character
outside the GSM 03.38 alphabet flips the whole text to
UCS-2 and doubles the parts), or a specific character.
This build pinpoints which, and ships the likely cure
(versionCode 11 / versionName 1.1.8, same debug
certificate, installs as an update):

1. GSM 03.38 TABLES (plugin). One source of truth, from
   3GPP TS 23.038 (formerly GSM 03.38): GSM_BASIC, the
   basic table in septet order 0x00-0x7F (128 chars), and
   GSM_EXTENDED, the extension table (form feed, ^ { } \
   [ ~ ] | and the euro sign - encodable, but each costs
   TWO septets). The set drives the encoding check, the
   offenders list and the strict sanitizer's keep-set.
   Note the trap it exposes: Latin-1 letters like a-acute,
   i-acute, o-acute are NOT in GSM 03.38 (only the grave
   forms and a few others are), so they sail through
   normalizeText (which keeps Latin-1) yet still force
   UCS-2 on the wire.

2. messageInfo({ text }) - DIAGNOSTICS, sends nothing.
   Analyses the text exactly as a normal send transmits
   it (through normalizeText first) and resolves
   { text, sentText, length, encoding, parts, offenders,
   unicode }: length in characters; encoding 'GSM-7' iff
   every character is in the tables above, else 'UCS-2';
   parts from SmsManager.divideMessage on the sent text
   (formula fallback - 160/153 septets GSM, 70/67 chars
   UCS-2 - when no SmsManager exists); offenders = the
   distinct non-GSM characters with code points ("U+00E1"
   style) so a hidden character becomes visible; unicode
   = the text contains Arabic-script characters. The test
   card paints all of it BEFORE any test send, and
   repaints it (cached per text) whenever the first
   pending message changes.

3. THE STRICT SANITIZER - normalizeStrictText(), behind
   the send flag 'strict'. Smart punctuation is mapped
   exactly as in normalizeText (the mapping was factored
   into smartMap(), shared by both), then every character
   is kept iff it is in the GSM 03.38 tables; ANY other
   character becomes a space, runs of spaces collapse to
   one, and the result is trimmed - the output is
   guaranteed GSM-7-encodable. EXCEPTION: a text with
   Arabic-script characters is never sanitized (Pashto/
   Dari has no GSM form; replacing letters with spaces
   would destroy it) - it returns via normalizeText and
   travels as UCS-2, marked "Unicode".

4. TEST CARD - the ladder stays, two pinpoint steps are
   appended. Run test now: (0) paints the diagnostics;
   (A) climbs the 1.1.7 ladder as before (SIM tracked,
   System default tracked, SIM simple, System default
   simple; stops and adopts at the first success - a
   ladder win also clears any strict adoption, the plain
   text having proved itself); (B) only when the ladder
   finds NO winner -
     Test 5 - LENGTH CONTROL: a filler of EXACTLY the
       real message's character length, built only of
       repeated "Test " words (pure GSM), sent via the
       currently adopted/best method with the adopted
       tracked flag. Pass = length alone is innocent (a
       character/encoding is the blocker); fail = length
       itself is the trigger. The line says which.
     Test 6 - GSM-STRICT: the real message with
       strict=true, via System default, then via SIM if
       needed. Skipped with a note when the message is
   Unicode (Arabic script).
   The other phone now receives up to 7 test messages.

5. ADOPTION of the cure. A Test 6 pass persists
   sas_send_gsmstrict='1' ALONGSIDE sas_send_method (set
   to the winning method) and sas_send_tracked (set to
   tracked, the flag Test 6 used). attemptSend then passes
   strict=true with every non-Arabic send (automatic
   queue, manual buttons, scan-triggered); Arabic-script
   texts are exempt in the web layer AND refused
   sanitizing in the plugin, and their cards gain the
   note "Unicode message - sent as-is". The SIM bar line
   becomes "Sending method: <SIM/System default> -
   <tracked/simple> - GSM-strict text (found by test)".

Verified statically: badging 11 / 1.1.8, minSdk 22,
targetSdk 34; cert SHA-1
5d4c65f351f4253f3ddc660e27188d99158a0bf0 - identical to
every previous version. Merged manifest re-checked: zero
${applicationId} leftovers, all three ML Kit registrars
(BarcodeRegistrar, CommonComponentRegistrar,
VisionCommonRegistrar), all three androidx.startup
initializers, appComponentFactory, extractNativeLibs +
usesCleartextTraffic, the SMS-role stub components
(SMS_DELIVER, WAP_PUSH_DELIVER / RESPOND_VIA_MESSAGE,
SENDTO), SEND_SMS + READ_PHONE_STATE. BEHAVIOR harness
(reflection against the compiled plugin class from this
very build): 26/26 - GSM_BASIC is 128 chars, GSM_EXTENDED
10, the union set 138; "Test 123" and the euro sign are
GSM-encodable, a-acute is not (offender list
[a-acute U+00E1, i-acute U+00ED], in order); the en-dash
sample normalizes to the hyphen form and is GSM; strict
turns "a..b" with a-acute into "a b", keeps "Cafe" with
e-acute and the euro/caret text untouched, collapses an
emoji to a single space, and returns Arabic text via
normalizeText with its letters intact; the parts formula
gives 160 GSM chars = 1 part, 161 = 2, 70 UCS-2 chars
= 1, 71 = 2, 80 euro signs (160 septets) = 1, 81 = 2.
Dex: messageInfo, normalizeStrictText, isGsmEncodable,
strictForCall, the GSM-7/UCS-2 labels and the U+%04X
format all present; sendMultipartTextMessage still ZERO
references; bundled assets contain sas_send_gsmstrict,
the diagnostics block, Test 5 / Test 6 and the Unicode
note; www/js/app.js passes node --check. API audit: the
only new framework call is SmsManager.divideMessage -
no "since" attribute in the SDK's api-versions.xml, i.e.
baseline API, far below the phone's API 29 - and
createForSubscriptionId (since 31) remains the ONLY
>API-29 reference, re-verified behind its bipush-31 gate
in this build's bytecode. Whether the strict text finally
delivers on his EMUI can only be proven on the phone:
install 1.1.8, open Messages, read the diagnostics block
(it names the guilty characters if the message is UCS-2),
then Run test - if the ladder still fails and Test 6
passes, every parent SMS is GSM-cleaned from then on.

v1.1.9 REBUILD (receipt styles - win back the phone's
real verdict for tracked sends)
==================================================================
Device evidence after 1.1.8: the ladder proved the real
81-character GSM-7 attendance message is REFUSED with
RESULT_ERROR_GENERIC_FAILURE by every TRACKED send (SIM and
System default alike), while the SIMPLE send (no receipt
attached) is ACCEPTED - and the app adopted "SIM - simple",
so parent SMS go out, but "sent" only means "the phone
accepted it": no confirmation exists. A short "Test 123"
tracked send DID pass earlier, so the refusal is specific
to tracked sends of full messages on this firmware. The
one tracked ingredient never yet varied is HOW the receipt
PendingIntent is built: the original style uses an
implicit, package-scoped action caught by a receiver the
plugin registers DYNAMICALLY at startup. This build adds
two new receipt constructions and lets the ladder try them
FIRST (versionCode 12 / versionName 1.1.9, same debug
certificate, installs as an update):

1. RECEIPT STYLES (plugin). send/sendTest accept a 'style'
   argument - 'simple' | 'tracked' | 'tracked2' |
   'delivery' (styleForCall; a known style wins, otherwise
   the v1.1.7 'tracked' boolean maps true->'tracked',
   false->'simple', so older web layers are unaffected):
   - 'tracked2': the sent-result PendingIntent is built
     with FLAG_IMMUTABLE (API 23+, gated exactly like the
     original style - which sets that flag too; the NEW
     ingredient is the addressing) and names its receiver
     EXPLICITLY by component: the new manifest-declared
     SmsSentReceiver. Per-part unique request codes plus
     the per-send token extra keep the PendingSend
     aggregate correlated (PendingIntent identity ignores
     extras, hence the unique codes).
   - 'delivery': NO sent-result intent at all - only a
     DELIVERY-report PendingIntent (same explicit-component
     + immutable construction, action ...SMS_DELIVERED).
     The send settles when the network reports the message
     DELIVERED to the other handset - the strongest
     confirmation Android offers. Delivery reports depend
     on the carrier: where the carrier sends none, this
     style can only fail by the 60 s timeout, and a throw
     fails it too - that outcome is data about the carrier,
     not a bug.
   Result plumbing is shared: pendingSends and the timeout
   handler went static, and BOTH receivers (the dynamic one
   for 'tracked', SmsSentReceiver for 'tracked2'/'delivery')
   forward (token, resultCode) to the static
   SmsSenderPlugin.handleResult(), which settles the
   aggregate exactly as before. SmsSentReceiver is declared
   exported=false: a PendingIntent is delivered with its
   creator's identity, so the telephony stack reaches it
   while no other app can forge a result. It never reads
   message content (result broadcasts carry none).

2. THE LADDER (web layer) is now EIGHT rungs - (method x
   style), in adoption-priority order, stopping at the
   first success: 1) SIM tracked2, 2) System default
   tracked2, 3) SIM delivery, 4) System default delivery,
   5) SIM tracked (original), 6) System default tracked
   (original), 7) SIM simple, 8) System default simple.
   ANY tracked style that passes is adopted over simple -
   it restores a real verdict instead of "accepted".
   Success lines say how the send was proven: "Sent"
   (phone's sent-result), "Delivered" (network's delivery
   report), "Accepted" (simple). Phase B (Test 5 length
   control, Test 6 GSM-strict) is unchanged and runs only
   when no rung wins; Test 6 still sends with the original
   'tracked' style and adopts it. The other phone can now
   receive up to 11 test messages.

3. ADOPTION RECORD: localStorage sas_send_style
   ('simple'|'tracked'|'tracked2'|'delivery') replaces the
   v1.1.7 boolean as the source of truth, persisted
   alongside sas_send_method. A pre-1.1.9 record migrates
   on read (tracked '1' -> 'tracked', '0' -> 'simple' - so
   this phone's adopted "SIM - simple" survives the
   update), and the style setter keeps sas_send_tracked in
   sync (simple is the only untracked style). attemptSend
   passes style (and the boolean, in agreement) with every
   send; "Try other SIM" still forces only the
   subscription, keeping the adopted style. The SIM bar
   line names the winning receipt, e.g. "Sending method:
   SIM - tracked (receipt v2, found by test)" or "tracked
   (delivery report, found by test)". Cards stay honest:
   for tracked styles the only success the app reports is
   the real verdict (a delivery-style success adds the
   note "Delivered (the network confirmed the parent's
   phone received it)"); the untracked note appears only
   while 'simple' is adopted. SIM LEARNING is untouched:
   it keys off a definite tracked generic failure (a
   timeout - including a delivery-report timeout - never
   auto-retries, and simple sends produce no failure
   verdict to learn from).

Verified statically: badging 12 / 1.1.9, minSdk 22,
targetSdk 34; cert SHA-1
5d4c65f351f4253f3ddc660e27188d99158a0bf0 - identical to
every previous version. Merged manifest re-checked: zero
${applicationId} leftovers; SmsSentReceiver present with
exported=false and BOTH actions (SMS_SENT2,
SMS_DELIVERED); all three ML Kit registrars, all three
androidx.startup initializers, appComponentFactory,
extractNativeLibs + usesCleartextTraffic, the 1.1.4
SMS-role stub components, SEND_SMS + READ_PHONE_STATE.
Bytecode audit (javap of the shipped classes):
explicitResultIntent calls ComponentName.<init> +
Intent.setComponent, reads SDK_INT with a bipush-23 gate
before ldc 67108864 (FLAG_IMMUTABLE), then
PendingIntent.getBroadcast; performSend loads both
SMS_SENT2 and SMS_DELIVERED and calls the 5-argument
sendTextMessage with the receipt in the sent slot
(tracked/tracked2) or the delivery slot (delivery);
SmsSentReceiver.onReceive forwards getResultCode() to
SmsSenderPlugin.handleResult; sendMultipartTextMessage
still has ZERO references in all dex files. API audit:
the only NEW framework calls are ComponentName's
constructor and Intent.setComponent - both API 1 - and
FLAG_IMMUTABLE remains an inlined constant behind its
API-23 gate, so the 1.1.8 audit carries over: the only
>API-29 reference is still createForSubscriptionId
behind its bipush-31 gate (re-verified). Bundled assets
are the synced copies (www -> android/app/src/main/assets
/public): byte-size-identical app.js containing
sas_send_style, the receipt-v2 and delivery-report ladder
labels and the Delivered note; www/js/app.js passes
node --check. Which receipt style his EMUI finally
honours can, as ever, only be proven on the phone: install
1.1.9, open Messages, Run test - the ladder now starts
with the two new tracked constructions.

v1.2.0 REBUILD ("lock it in" - the proven method, a queue
that cannot silently stall, and keep-alive)
==================================================================
Device evidence after 1.1.9: the user CONFIRMED the v1.1.8
ladder's test message actually ARRIVED on the other phone -
SIM + simple (untracked) is proven END TO END on his Huawei.
Yet everyday queued parent messages were still reported
"not sending". Three suspects, all engineered away in this
build (versionCode 13 / versionName 1.2.0, same debug
certificate, installs as an update). ALL changes are in the
web layer plus two small plugin methods:

1. PROVEN-METHOD LOCK + RULE-1 FALLBACK.
   - The pinned SIM bar gains a full-width button "Use the
     proven method: SIM - simple send". One tap calls
     adoptProvenSimple(): sas_send_method='subscription',
     sas_send_style='simple', GSM-strict OFF - exactly the
     combination that was proven, nothing added - and shows
     the confirmation line "Proven method locked in: SIM -
     simple send". Locking also clears the LEARNED SIM
     (sas_sim_learned) and its notice: learning was a
     tracked-era diagnostic that would pin sends to another
     SIM than the default SMS subscription, i.e. state that
     conflicts with the lock. A MANUAL SIM pick stays (it
     only chooses WHICH SIM the simple send uses). SIM
     learning can never override the lock afterwards: the
     auto-select block in sendOne now also requires
     effectiveTracked(), and a simple send produces no
     verdict to learn from anyway.
   - RULE-1 FALLBACK (inside sendOne, between the primary
     attempt and the legacy SIM auto-select): when a style
     the test ADOPTED (a sas_send_style / sas_send_method
     record exists - the 1.1.9 ladder could re-adopt a
     tracked/delivery style that passes ONE test send) fails
     a REAL send with a definite outcome, the message is
     retried ONCE with SIM - simple (attemptSendStyle: the
     subscription path, plain text, no GSM-strict). On
     success the proven method is adopted and the note says
     "Switched to the proven simple method". Bounds: never
     for a manual "Try other SIM" override; never when
     'simple' is already adopted; never when nothing was
     ever adopted (the legacy SIM auto-select remains the
     fresh-install diagnostic); never on a TIMEOUT - the
     outcome is unknown and a resend could double-send (the
     rule that has bounded the auto-select since 1.1.3).
     attemptSend was refactored into buildSendArgs +
     pluginSendRaw (the raw outcome now carries timedOut)
     so the fallback and the delivery attempt share one
     watchdog/settle-once core; testSendOnce is untouched.
   - DELIVERY PATIENCE + THE NO-DOUBLE-SEND RULE: a
     delivery-style send in the real queue races the plugin
     call against 25 s (DELIVERY_PATIENCE_MS) instead of
     the plugin's 60 s. Outcomes: resolved = Delivered;
     REJECTED within 25 s = the send itself errored (a
     throw rejects within milliseconds - the SMS never left
     the phone - or a failure verdict arrived), so the
     rule-1 simple resend is safe and DOES happen; NOT
     SETTLED at 25 s = UNPROVEN: sendTextMessage did not
     throw, only the delivery REPORT is missing (carriers
     may never send one), so the SMS may already be on its
     way and is NEVER resent - it is counted sent
     (accepted), reported to the server as sent, and the
     adoption switches to SIM - simple for FUTURE messages.
     The abandoned plugin call settles on its own later and
     is ignored (settle-once), and the plugin cleans up its
     own pending send at its 60 s timeout.
2. SEND ALL NOW. The Parent SMS card's button (relabeled
   "Send all waiting now") refreshes the queue, then walks
   the snapshot one message at a time through sendOne
   (adopted style + rule-1 fallback), painting "Sending
   3 of 7... (name)" into #sendall-progress and finishing
   with "Send-all finished: X sent - Y failed - of Z
   waiting." state.sending is held for the whole walk so
   the 15 s poll's automatic queue cannot double-work the
   same messages; the button disables meanwhile.
3. QUEUE PULSE. Under the card's summary, #queue-pulse
   shows "Last checked the computer: HH:MM:SS - N waiting"
   after every poll (both the Messages-tab refresh and the
   Scan-tab background poll record into state.lastCheck),
   repainted on every renderMessages so the count stays
   honest. A failed poll turns it red: "Could not check
   the computer at HH:MM:SS - Computer not reachable - is
   the backend running and the phone on the school Wi-Fi?"
   (or the HTTP error variant). A dead backend or a
   background-killed app is now visible at a glance instead
   of looking like a sending failure.
4. KEEP-ALIVE (plugin + UI). New plugin methods
   batteryStatus() -> { supported, ignoring } and
   requestBatteryExemption(): the system exemption dialog
   (Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
   with the package: URI), falling back to the
   battery-optimization settings list when the dialog
   intent cannot open; both Throwable-proof. The manifest
   gains REQUEST_IGNORE_BATTERY_OPTIMIZATIONS. The SIM bar
   shows the status ("Battery: this app is allowed to keep
   working in the background" / "Android may stop this app
   in the background - waiting SMS then only send while the
   app is open."), the "Keep this app alive" button while
   not exempt, and - always, while supported - the EMUI
   note: "Also in Optimizer -> App launch -> SMS Attendance
   Scanner -> Manage manually -> turn ON Auto-launch,
   Secondary launch, Run in background." Status re-reads
   on Messages-tab open and on returning to the foreground.
Verified statically: badging 13 / 1.2.0, minSdk 22,
targetSdk 34; cert SHA-1
5d4c65f351f4253f3ddc660e27188d99158a0bf0 - identical to
every previous version. Merged manifest re-checked: zero
${applicationId} leftovers; REQUEST_IGNORE_BATTERY_
OPTIMIZATIONS present; SmsSentReceiver with both actions;
all three ML Kit registrars, all three androidx.startup
initializers, appComponentFactory, extractNativeLibs +
usesCleartextTraffic, the SMS-role stubs, SEND_SMS +
READ_PHONE_STATE. Dex: batteryStatus +
requestBatteryExemption + isIgnoringBatteryOptimizations
+ both Settings action strings present;
sendMultipartTextMessage still ZERO references. Bytecode
API audit (javap): isIgnoringBatteryOptimizations sits
behind an SDK_INT bipush-23 gate in batteryStatus;
requestBatteryExemption returns early below 23
(if_icmpge over the <23 resolve) before the Settings
intent is built; the Settings action strings are
compile-time constants (inlined - no field reference);
Intent.setData / Uri.parse / startActivity are API 1;
createForSubscriptionId remains the ONLY >API-29
reference, re-verified behind its bipush-31 gate.
Bundled assets are the synced copies (www ->
android/app/src/main/assets/public), byte-identical to
www, containing the lock button, the pulse, the send-all
progress element and the battery section; www/js/app.js
passes node --check. Whether the queue now drains on its
own on his phone - the fallback firing, the pulse alive,
EMUI leaving the app running after the exemption - can
only be proven on the device, as ever.

v1.2.1 REBUILD (simple is the main method + Messages UI
refresh)
==================================================================
Device evidence after v1.1.9/v1.2.0: the user ran the
v1.1.9 ladder himself - EVERY tracked style refused with
generic failure (receipt v2 and original, SIM and System
default), BOTH delivery-report styles TIMED OUT (the
carrier/EMUI never answers delivery reports), and SIM -
simple remained the only working method. The app had
already adopted it, and his queue fully drained ("No
messages waiting. Everything has been sent."). His words:
"Update the apk too and the UI of messages too."
(versionCode 14 / versionName 1.2.1, same debug
certificate, installs as an update.) ALL changes are in
the web layer (www/) - NO Java source was touched, so
there are NO new Android framework calls and the API
audit of every previous build carries over unchanged.

1. SIMPLE IS THE MAIN METHOD (test ladder only - actual
   sending is untouched):
   - The ladder is reordered: 1) SIM (simple), 2) System
     default (simple), then the fallback diagnostics
     3) SIM (tracked, receipt v2), 4) System default
     (tracked, receipt v2), 5) SIM (delivery report),
     6) System default (delivery report), 7) SIM
     (tracked), 8) System default (tracked). It still
     stops at the first success and adoptWinner() adopts
     that combination exactly as before; Phase B (Test 5
     length control, Test 6 GSM-strict) is unchanged and
     still runs only when no rung wins. On the user's
     phone the already-adopted SIM - simple record is
     not disturbed by this build: re-running the test
     now confirms it at Method 1 instead of after six
     refusals and two timeouts.
   - The test card's built-in sample fallback text is
     now the backend's single-line SMS format:
     "Assalamu Alaikum. Test Student (Grade 1 - A) has
     arrived at khair al bayan today at 07:32." - the
     tplEntrySms style the backend has queued since the
     channel-split templates (the old two-line sample
     could itself trip the phone's SMS path).
   - NOTHING in the send path changed: buildSendArgs,
     attemptSend, the rule-1 fallback, the delivery
     patience / no-double-send rule, SIM learning, the
     proven-method lock (adoptProvenSimple) - all
     byte-identical logic. The lock still lands on
     exactly SIM - simple.

2. MESSAGES SCREEN UI REFRESH (same functions, cleaner
   layout; the everyday screen is now summary -> waiting
   messages -> sent history):
   - SUMMARY CARD on top: three big stat blocks (Waiting
     / Sent / Failed counts, fed by the same counters as
     before), the queue pulse line ("Last checked the
     computer..."), and the sending-method line - which
     now turns GREEN and gains "Proven method" when the
     adopted combination is exactly SIM - simple
     (paintMethod). The proven-method lock button and
     the keep-alive (battery) line/button/note stay in
     this card: they are everyday controls. The autosend
     checkbox, Send-all/Refresh buttons, send-all
     progress and the note line stay too. The old
     one-line #msg-summary element is kept (hidden) and
     still written, so nothing that read it breaks.
   - MESSAGE CARDS redesigned: the student's name in
     bold with the message KIND as a small colored chip
     (Entry green, Exit red, Absent gray, Late amber -
     from sms_log.kind, which pending-messages already
     returned), the parent's number and the message time
     (from created_at) under it, the message text in a
     soft bubble (the --bg/--border surface), and ONE
     clear status chip: Waiting (gray), Sending...
     (amber, while in flight), Failed (red chip with
     the reason in red text under it). A sent message
     leaves the waiting list as before and now also
     appears in the sent history with a green Sent chip.
     All buttons keep their exact behavior: Send SMS
     (with the v1.1.5 in-flight disabled "Sending..."
     state), Open in Messages app (only with a failure
     reason), Try other SIM (generic failure + 2 SIMs),
     WhatsApp, Mark sent, and the WhatsApp note.
   - SENT HISTORY: reportResult() now keeps session
     bookkeeping - when a result is reported ok, the
     message (looked up in state.pending before the
     refresh replaces it, each id once, capped at 30)
     is unshifted into state.sentLog and rendered under
     the waiting list as "Sent by this phone" cards.
     Bookkeeping only: the API call, its payload and
     every send decision are unchanged.
   - ADVANCED: the technical sections moved under a
     collapsed "Advanced" card (closed by default):
     the sending-SIM line + picker + permission button
     + learned notice, the default-SMS-app status and
     button, the in-card SIM line/picker, and the whole
     SMS sending test card with its diagnostics. All
     element ids are unchanged, so every existing
     painter/wiring finds its nodes; the toggle is one
     new click handler. Inside Advanced the SIM bar
     loses its sticky pinning (it is a settings block
     now, not a bar).
   - Layout uses the existing CSS variables and flex
     with min-width:0 stat blocks and wrapping card
     headers - no horizontal overflow at 360 px. (The
     APK web layer has no i18n/theme switcher of its
     own - strings are English and colors come from the
     shared variables, as in every previous build; the
     EN/PS + light/dark machinery lives in the PC web
     frontend and is untouched.)

Verified statically: badging 14 / 1.2.1, minSdk 22,
targetSdk 34; cert SHA-1
5d4c65f351f4253f3ddc660e27188d99158a0bf0 - identical to
every previous version. Merged manifest re-checked: zero
${...} placeholders; all three ML Kit registrars, all
three androidx.startup initializers, appComponentFactory,
extractNativeLibs + usesCleartextTraffic, the SMS-role
stub components, SmsSentReceiver, REQUEST_IGNORE_BATTERY_
OPTIMIZATIONS, SEND_SMS + READ_PHONE_STATE. Bundled
assets are the synced copies (www -> android/app/src/main
/assets/public) and are BYTE-IDENTICAL to the www
sources (index.html, js/app.js, css/style.css compared
with cmp); the bundled app.js contains the new ladder
(Method 1 - SIM, simple send ... Method 8 - System
default, tracked send, in that order), the new sample
text, sentLog and the Advanced toggle; www/js/app.js
passes node --check, and every $('id') the JS looks up
exists in the new index.html. No Java was recompiled
from changed sources, so the dex and the API audit are
the v1.2.0 ones. On the phone, the flow to confirm:
install 1.2.1 -> Messages shows the new summary with the
green Proven method line (his adopted SIM - simple is
untouched) -> waiting cards carry kind + status chips
-> sent messages collect under "Sent by this phone" ->
Advanced stays closed until tapped.
