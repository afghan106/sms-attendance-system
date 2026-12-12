package com.smsattendance.scanner;

import android.Manifest;
import android.app.Activity;
import android.app.PendingIntent;
import android.app.role.RoleManager;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.provider.Telephony;
import android.telephony.SmsManager;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Sends a real SMS from THIS phone's own SIM card, in the
 * background (no messaging app opens). This is a small local
 * plugin because the published Capacitor SMS plugins only open
 * the messaging app with a pre-filled message - they never send.
 *
 * JS:  SmsSender.send({ to: '0700000001', text: '...' })
 *      SmsSender.send({ to: '...', text: '...', subscriptionId: 2 })
 *      SmsSender.send({ to: '...', text: '...', method: 'default' })
 *      SmsSender.send({ to: '...', text: '...', tracked: false })
 *      SmsSender.send / sendTest also accept { style: '...' }
 *           (v1.1.9) - WHICH receipt a send asks the phone for:
 *           'simple' | 'tracked' | 'tracked2' | 'delivery'
 *           (see RECEIPT STYLES below). When 'style' is absent
 *           the older 'tracked' flag decides (true -> 'tracked',
 *           false -> 'simple').
 *      SmsSender.sendTest({ to: '...', text: '...', method: 'default'|'subscription', tracked: true|false })
 *           -> resolves { ok, reason, resultCode, timedOut } (never rejects)
 *      SmsSender.send / sendTest also accept { strict: true }
 *           (v1.1.8) to route the text through the GSM-strict
 *           sanitizer (normalizeStrictText) before sending.
 *      SmsSender.messageInfo({ text: '...' })   (v1.1.8)
 *           -> resolves { text, sentText, length, encoding,
 *              parts, offenders, unicode } - analysis only,
 *              nothing is sent (see the method's section).
 *      SmsSender.listSims()  -> { permissionGranted, sims: [...] }
 *      SmsSender.openComposer({ to: '0700000001', text: '...' })
 *      SmsSender.defaultSmsStatus() -> { isDefault, defaultPackage, package }
 *      SmsSender.requestDefaultSms() -> asks Android to make this
 *           app the default SMS app (see below)
 *      SmsSender.batteryStatus() -> { supported, ignoring } (v1.2.0)
 *      SmsSender.requestBatteryExemption() -> asks Android to
 *           exempt this app from battery optimization (v1.2.0,
 *           see KEEP-ALIVE below)
 *
 * Dual-SIM support: listSims() returns the ACTIVE subscriptions
 * (needs READ_PHONE_STATE; without it the list is empty and the
 * app falls back to the system default). send() accepts an
 * optional subscriptionId so the app can pin every send to the
 * SIM the user picked - on a dual-SIM phone the SMS package /
 * balance often lives on the OTHER SIM than the system default,
 * which otherwise surfaces as RESULT_ERROR_GENERIC_FAILURE.
 *
 * send() resolves ONLY when Android reports the message was
 * actually sent (the sent-result broadcast), and rejects with
 * the REAL Android reason when it was not - generic failure,
 * no service, radio off, null PDU. Defences against the classic
 * "not sent. check options" dead end:
 *  - the destination number is sanitized first (parent numbers
 *    are stored with spaces, e.g. "0700 123 456", and
 *    SmsManager rejects such addresses);
 *  - the SmsManager of the DEFAULT SMS subscription is used
 *    explicitly (or the user-picked one), so dual-SIM phones
 *    send from the right SIM;
 *  - the text is normalized to GSM-safe characters first and
 *    long messages are sent PART BY PART with sendTextMessage,
 *    never with sendMultipartTextMessage (see normalizeText
 *    and doSend - Huawei EMUI generic-fails multipart sends
 *    from apps that are not the default SMS app);
 *  - when a direct send still fails, the app offers an
 *    "Open in Messages app" button (openComposer) as a manual
 *    fallback, and can ask Android to make this app the
 *    DEFAULT SMS app (requestDefaultSms), which on EMUI is
 *    the other known way to make sends reliable.
 *
 * SENDING METHODS (v1.1.6): two ways to obtain an SmsManager -
 *  - 'subscription' (the original path): smsManagerFor() -
 *    the manager OF a specific SIM subscription (the picked /
 *    learned / default SMS subscription);
 *  - 'default': SmsManager.getDefault() with NO subscription
 *    involved at all (that static exists since API 1).
 * On the user's Huawei both subscription sends kept ending in
 * RESULT_ERROR_GENERIC_FAILURE while the stock Messages app
 * sent fine, so sendTest() lets the phone itself reveal which
 * method it accepts: the app runs short + real messages
 * through BOTH methods, adopts the winner (persisted in the
 * web layer) and routes every later send() through it -
 * send() honours the same optional 'method' argument.
 *
 * TRACKED vs SIMPLE (v1.1.7): one ingredient of every send
 * above never changed - each sendTextMessage carried a
 * sent-result PendingIntent, and the call waited for the
 * result broadcast ("tracked" sending). Some OEM firmware
 * (Huawei EMUI is the suspect here) refuses TRACKED sends
 * from third-party apps with RESULT_ERROR_GENERIC_FAILURE
 * while accepting the plain fire-and-forget call. send() and
 * sendTest() therefore accept an optional 'tracked' flag
 * (default true, the historical behavior):
 *  - tracked=true: as before - every part carries its own
 *    sent-result PendingIntent, and the call settles with
 *    the phone's real verdict (PendingSend aggregate).
 *  - tracked=false ("simple"): sendTextMessage is called
 *    with null intents for every part - NOTHING is attached
 *    and nothing is awaited. Success means only "the phone
 *    accepted the message without throwing" (a
 *    SecurityException or any other Throwable is a failure
 *    with its reason); there is NO delivery confirmation.
 * The web layer's sending test now climbs a METHOD LADDER -
 * SIM (tracked), System default (tracked), SIM (simple),
 * System default (simple) - and adopts the first combination
 * this phone accepts for all later sends.
 *
 * DIAGNOSTICS + GSM-STRICT (v1.1.8): the ladder came back
 * with a decisive split on the user's phone (from the 1.1.6
 * matrix): a short "Test 123" SENT by both methods, but the
 * real attendance message was REFUSED by both - same app,
 * same SIM, same number, same minute. The blocker is inside
 * the real message itself: its length, its encoding (ONE
 * character outside the GSM 03.38 alphabet flips the whole
 * text to UCS-2 and doubles the parts), or a specific
 * character. This build pinpoints it and ships the likely
 * cure:
 *  - messageInfo({ text }) analyses the text exactly as a
 *    send would transmit it (i.e. after normalizeText):
 *    length, the encoding the phone will use (GSM-7 vs
 *    UCS-2, computed by checking every character against
 *    the GSM 03.38 basic + extension alphabet below), the
 *    part count from SmsManager.divideMessage, and - for a
 *    UCS-2 text - the list of offending characters with
 *    their Unicode code points, so a hidden character
 *    becomes visible on the test card.
 *  - normalizeStrictText() maps a text onto the GSM 03.38
 *    alphabet ONLY: smart punctuation is mapped as in
 *    normalizeText, any other character becomes a space
 *    (runs collapsed). EXCEPTION: a text containing
 *    Arabic-script characters (Pashto/Dari) is NEVER
 *    strict-sanitized - that would destroy the language;
 *    it is marked "Unicode" and sent with the existing
 *    normalizeText path.
 *  - send()/sendTest() accept an optional 'strict' flag;
 *    when the test card's Test 6 (the strict text) passes,
 *    the web layer adopts the treatment and passes the
 *    flag with every later non-Arabic send.
 *
 * RECEIPT STYLES (v1.1.9): the story so far on the user's
 * Huawei - the SIMPLE style sends the real attendance
 * message fine, but every TRACKED send of that same message
 * is refused with RESULT_ERROR_GENERIC_FAILURE, via both
 * managers - while a SHORT tracked test text ("Test 123")
 * passed. So the refusal is specific to tracked sends of
 * full messages on this firmware, and the one tracked
 * ingredient never yet varied is HOW the receipt
 * PendingIntent is built: the original style uses an
 * implicit, package-scoped action caught by a receiver this
 * plugin registers DYNAMICALLY at startup. Two new receipt
 * constructions are tried before falling back:
 *  - 'tracked2': the sent-result PendingIntent is IMMUTABLE
 *    (FLAG_IMMUTABLE, API 23+ - the original style sets that
 *    flag too) and names its receiver EXPLICITLY: the
 *    manifest-declared SmsSentReceiver component, so the
 *    result is delivered by component, not by action
 *    matching against a runtime-registered receiver.
 *  - 'delivery': NO sent-result intent at all - only a
 *    DELIVERY-report PendingIntent (same explicit-component
 *    + immutable construction). The send settles when the
 *    network reports the message DELIVERED to the other
 *    handset: the strongest confirmation Android offers.
 *    Delivery reports depend on the carrier, so on a
 *    carrier without them this style can only fail (by the
 *    60 s timeout) - that is data about the carrier, not a
 *    bug. A throw is a failure too, as before.
 * The result plumbing is shared: whichever receiver catches
 * a result broadcast forwards (token, resultCode) to the
 * static handleResult(), which settles the PendingSend
 * aggregate exactly like the original style always did -
 * per-send unique tokens AND unique PendingIntent request
 * codes keep concurrent sends correlated. The web layer's
 * ladder now tries tracked2 and delivery BEFORE the original
 * tracked and simple styles, and any tracked style that
 * passes is adopted over simple: it restores the phone's
 * real verdict instead of "accepted".
 *
 * KEEP-ALIVE (v1.2.0): the app polls the school PC every
 * 15 seconds and auto-sends queued parent SMS - but only
 * while Android lets it run. EMUI's battery optimization
 * kills background apps aggressively, which silently stops
 * the poll (the queue then looks "stuck" although nothing
 * is wrong with sending itself - the v1.1.8 ladder proved
 * SIM + simple delivers end to end on the user's phone).
 * batteryStatus() reports whether this app is exempt from
 * battery optimization (PowerManager
 * .isIgnoringBatteryOptimizations, API 23+, gated; on
 * API < 23 there is no battery-optimization list and the
 * call answers supported=false), and
 * requestBatteryExemption() opens the system's exemption
 * dialog (Settings.ACTION_REQUEST_IGNORE_BATTERY_
 * OPTIMIZATIONS with this app's package URI, API 23+,
 * gated), falling back to the battery-optimization
 * settings list when the direct dialog cannot open. The
 * manifest declares REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
 * for the dialog. Both methods are Throwable-proof, like
 * everything else in this plugin.
 */
@CapacitorPlugin(
    name = "SmsSender",
    permissions = {
        @Permission(alias = "sms", strings = { Manifest.permission.SEND_SMS }),
        @Permission(alias = "phone", strings = { Manifest.permission.READ_PHONE_STATE })
    }
)
public class SmsSenderPlugin extends Plugin {

    private static final String TAG = "SmsSenderPlugin";
    private static final String ACTION_SENT = "com.smsattendance.scanner.SMS_SENT";
    // v1.1.9: the actions the manifest-declared SmsSentReceiver
    // is addressed with - explicitly, by component - for the
    // 'tracked2' (sent-result) and 'delivery' (delivery-report)
    // receipt styles.
    private static final String ACTION_SENT2 = "com.smsattendance.scanner.SMS_SENT2";
    private static final String ACTION_DELIVERED = "com.smsattendance.scanner.SMS_DELIVERED";
    private static final long SEND_TIMEOUT_MS = 60000;

    // Receipt styles (v1.1.9) - see the class javadoc. The
    // 'style' argument of send/sendTest picks one; the older
    // boolean 'tracked' flag maps onto 'tracked' / 'simple'.
    private static final String STYLE_SIMPLE = "simple";
    private static final String STYLE_TRACKED = "tracked";
    private static final String STYLE_TRACKED2 = "tracked2";
    private static final String STYLE_DELIVERY = "delivery";

    /** One in-flight send: the JS call plus how many parts are
     *  still unreported and the FIRST part error seen. A send
     *  only resolves when EVERY part reported OK, and rejects
     *  with the first failing part's reason otherwise.
     *  In testMode (sendTest) the call ALWAYS resolves, with a
     *  structured { ok, reason, resultCode, timedOut } object,
     *  so the in-app sending test can show the real outcome of
     *  every method instead of a rejected promise. */
    private static class PendingSend {
        final PluginCall call;
        final boolean testMode;
        int remaining;
        String firstError = null;
        int firstErrorCode = Activity.RESULT_OK;
        boolean done = false;
        PendingSend(PluginCall call, int parts, boolean testMode) {
            this.call = call;
            this.remaining = parts;
            this.testMode = testMode;
        }
    }

    /** Settles a sendTest call with its structured result. */
    private static void resolveTest(PluginCall call, boolean ok, String reason,
                                    int resultCode, boolean timedOut) {
        JSObject out = new JSObject();
        out.put("ok", ok);
        out.put("reason", reason == null ? "" : reason);
        out.put("resultCode", resultCode);
        out.put("timedOut", timedOut);
        call.resolve(out);
    }

    // Static since v1.1.9: the manifest-declared SmsSentReceiver
    // is created by Android, not by this plugin instance, and it
    // reports results through the static handleResult() below -
    // so the pending-send table and the timeout handler must be
    // reachable without an instance. One app process = one
    // plugin instance in practice, so nothing changes for the
    // original dynamic-receiver path.
    private static final Map<String, PendingSend> pendingSends = new ConcurrentHashMap<>();
    private final AtomicInteger counter = new AtomicInteger(0);
    private static final Handler mainHandler = new Handler(Looper.getMainLooper());
    private BroadcastReceiver sentReceiver;

    @Override
    public void load() {
        // Startup safety: this runs while the app is opening. NOTHING
        // in here may ever throw out of load() - a failure to register
        // the sent-result receiver only means sends report through the
        // timeout path instead; it must never close the app.
        try {
            loadReceiver();
        } catch (Throwable t) {
            Log.e(TAG, "load() failed - SMS sending continues without the result receiver", t);
            sentReceiver = null;
        }
    }

    /** The user-facing reason for a sent-result code, or null
     *  when the part was sent fine. */
    private static String errorTextFor(int resultCode) {
        switch (resultCode) {
            case Activity.RESULT_OK:
                return null;
            case SmsManager.RESULT_ERROR_GENERIC_FAILURE:
                return "The phone's SMS service refused the message (generic failure). Check the SIM balance and that the number can receive SMS.";
            case SmsManager.RESULT_ERROR_NO_SERVICE:
                return "No mobile service right now - the phone has no signal for SMS. Move to a place with signal and retry.";
            case SmsManager.RESULT_ERROR_RADIO_OFF:
                return "The phone radio is off (airplane mode?). Turn it off airplane mode and retry.";
            case SmsManager.RESULT_ERROR_NULL_PDU:
                return "The message could not be built for this number (null PDU). Check the phone number.";
            default:
                return "SMS send failed on the phone (error " + resultCode + ").";
        }
    }

    private void loadReceiver() {
        sentReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                try {
                    handleResult(intent.getStringExtra("token"), getResultCode());
                } catch (Throwable t) {
                    Log.e(TAG, "sent-result receiver failed", t);
                }
            }
        };
        IntentFilter filter = new IntentFilter(ACTION_SENT);
        if (Build.VERSION.SDK_INT >= 33) {
            getContext().registerReceiver(sentReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            getContext().registerReceiver(sentReceiver, filter);
        }
    }

    /** Settles ONE part result for the pending send named by
     *  token: the send finishes when EVERY part has reported,
     *  and its outcome is "all parts OK" or the FIRST part
     *  error. Called by BOTH result receivers - the dynamic
     *  one above (the original 'tracked' style) and the
     *  manifest-declared SmsSentReceiver (the v1.1.9 'tracked2'
     *  and 'delivery' styles, whose PendingIntents name that
     *  receiver by explicit component). For 'delivery' the
     *  result code is the DELIVERY verdict: RESULT_OK means
     *  the network delivered the part to the other handset.
     *  Static + Throwable-proof: a result broadcast must never
     *  crash anything, whoever delivered it. */
    static void handleResult(String token, int resultCode) {
        try {
            if (token == null) return;
            PendingSend ps = pendingSends.get(token);
            if (ps == null) return; // already timed out / finished
            boolean finish = false;
            synchronized (ps) {
                if (ps.done) return;
                String err = errorTextFor(resultCode);
                if (err != null && ps.firstError == null) {
                    ps.firstError = err;
                    ps.firstErrorCode = resultCode;
                }
                ps.remaining--;
                if (ps.remaining <= 0) {
                    ps.done = true;
                    finish = true;
                }
            }
            if (finish) {
                pendingSends.remove(token);
                settle(ps);
            }
        } catch (Throwable t) {
            Log.e(TAG, "handleResult failed", t);
        }
    }

    /** Settles a finished pending send's JS call with its
     *  aggregate outcome: resolve (or the structured test
     *  result) when every part was OK, reject with the first
     *  part's reason otherwise. */
    private static void settle(PendingSend ps) {
        if (ps.testMode) {
            resolveTest(ps.call, ps.firstError == null,
                ps.firstError, ps.firstErrorCode, false);
        } else if (ps.firstError == null) {
            ps.call.resolve();
        } else {
            ps.call.reject(ps.firstError);
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (sentReceiver != null) {
            try { getContext().unregisterReceiver(sentReceiver); } catch (Throwable ignored) {}
            sentReceiver = null;
        }
        super.handleOnDestroy();
    }

    /** Keep one leading '+' (if present) and digits only. */
    static String sanitize(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        StringBuilder sb = new StringBuilder();
        if (s.startsWith("+")) sb.append('+');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c >= '0' && c <= '9') sb.append(c);
        }
        return sb.toString();
    }

    /** True when the text contains Arabic-script characters
     *  (Pashto / Dari / Arabic / Urdu letters). Such text can
     *  only be carried as UCS-2 - there is no GSM 7-bit form
     *  for it - and it must never be "cleaned up". */
    static boolean containsArabicScript(String s) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if ((c >= 0x0600 && c <= 0x06FF)      // Arabic
                || (c >= 0x0750 && c <= 0x077F)   // Arabic Supplement
                || (c >= 0x08A0 && c <= 0x08FF)   // Arabic Extended-A
                || (c >= 0xFB50 && c <= 0xFDFF)   // Arabic Presentation Forms-A
                || (c >= 0xFE70 && c <= 0xFEFF))  // Arabic Presentation Forms-B
                return true;
        }
        return false;
    }

    /** Step 1 of every normalization: smart punctuation ->
     *  its plain ASCII twin (the replacements listed in the
     *  NORMALIZATION RULE below). Shared by normalizeText and
     *  normalizeStrictText so the two can never drift apart.
     *  The caller handles the null check. */
    private static String smartMap(String s) {
        return s
            .replace('\u2013', '-')   // en dash
            .replace('\u2014', '-')   // em dash
            .replace('\u2015', '-')   // horizontal bar
            .replace('\u2011', '-')   // non-breaking hyphen
            .replace('\u2018', '\'')  // left single quote
            .replace('\u2019', '\'')  // right single quote
            .replace('\u201C', '"')   // left double quote
            .replace('\u201D', '"')   // right double quote
            .replace("\u2026", "...") // horizontal ellipsis
            .replace('\u00A0', ' ');  // non-breaking space
    }

    /**
     * NORMALIZATION RULE (v1.1.4) - read before changing.
     *
     * One "smart" character outside the GSM 7-bit alphabet -
     * like the en-dash in the school's message template
     * ("...at 10:48. – khair al bayan") - forces the WHOLE
     * message into UCS-2 encoding, where ~85 characters no
     * longer fit in one SMS and the send becomes multipart.
     * Huawei EMUI is widely reported to answer such multipart
     * sends from non-default apps with RESULT_ERROR_GENERIC_
     * FAILURE. So before sending:
     *
     *  1. Smart punctuation is replaced by its plain ASCII
     *     twin: – — ― and the non-breaking hyphen become "-",
     *     ‘ ’ become "'", “ ” become '"', … becomes "...",
     *     and the non-breaking space becomes a normal space.
     *     This applies to EVERY message - punctuation only,
     *     never letters.
     *  2. If the text contains Arabic-script characters
     *     (Pashto/Dari names or messages) it is returned right
     *     after step 1: the letters stay EXACTLY as written
     *     and the message legitimately travels as UCS-2.
     *     Letters are never transliterated or stripped.
     *  3. Otherwise, any remaining character that is not
     *     printable Latin-1 is replaced by a space (control
     *     characters are dropped), so a stray emoji or symbol
     *     cannot silently push an otherwise-plain message
     *     into UCS-2 either.
     */
    static String normalizeText(String raw) {
        if (raw == null) return null;
        String s = smartMap(raw);
        if (containsArabicScript(s)) return s;
        StringBuilder sb = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\n') {
                sb.append(c); // newline is GSM-safe and meaningful
            } else if (c >= 0x20 && c <= 0x7E) {
                sb.append(c); // printable ASCII
            } else if (c >= 0xA1 && c <= 0xFF && c != 0xAD) {
                sb.append(c); // printable Latin-1 (é, ü, ...)
            } else if (c < 0x20) {
                // control characters: dropped
            } else {
                sb.append(' '); // anything else (emoji, symbols)
            }
        }
        return sb.toString();
    }

    // ----------------------------------------------------------
    //  GSM 03.38 ALPHABET + STRICT SANITIZER (v1.1.8)
    //
    //  The character set of the GSM 7-bit default alphabet,
    //  from 3GPP TS 23.038 (formerly GSM 03.38) - the single
    //  source of truth for THREE things in this build:
    //   1. the encoding diagnostic (isGsmEncodable): a text
    //      is GSM-7-encodable iff EVERY character is in the
    //      basic table or the extension table; one outsider
    //      flips the whole message to UCS-2;
    //   2. the offenders list (gsmOffenders): the outsiders,
    //      named with their Unicode code points;
    //   3. the strict sanitizer's keep-set
    //      (normalizeStrictText).
    //
    //  GSM_BASIC holds the basic table in septet order
    //  0x00-0x7F (128 characters: @ £ $ ¥ è é ù ì ò Ç LF Ø ø
    //  CR Å å, the Greek capitals Δ Φ Γ Λ Ω Π Ψ Σ Θ Ξ, ESC,
    //  Æ æ ß É, the ASCII punctuation range with ¤ and ¡,
    //  A-Z with Ä Ö Ñ Ü § ¿, a-z with ä ö ñ ü à). Note which
    //  Latin-1 letters are NOT in it: á í ó ú â ê ô ã õ ë ï
    //  and friends never made it into GSM 03.38, so they pass
    //  normalizeText (Latin-1 is kept there) yet still force
    //  UCS-2 - exactly the hidden-character trap the test
    //  card's diagnostics exist to expose.
    //  GSM_EXTENDED holds the extension table (form feed,
    //  ^ { } \ [ ~ ] | and €): encodable, but each costs TWO
    //  septets (escape prefix + code).
    // ----------------------------------------------------------
    private static final String GSM_BASIC =
        "@\u00A3$\u00A5\u00E8\u00E9\u00F9\u00EC\u00F2\u00C7\n\u00D8\u00F8\r\u00C5\u00E5"
        + "\u0394_\u03A6\u0393\u039B\u03A9\u03A0\u03A8\u03A3\u0398\u039E\u001B\u00C6\u00E6\u00DF\u00C9"
        + " !\"#\u00A4%&'()*+,-./0123456789:;<=>?\u00A1"
        + "ABCDEFGHIJKLMNOPQRSTUVWXYZ\u00C4\u00D6\u00D1\u00DC\u00A7\u00BF"
        + "abcdefghijklmnopqrstuvwxyz\u00E4\u00F6\u00F1\u00FC\u00E0";
    private static final String GSM_EXTENDED = "\u000C^{}\\[~]|\u20AC";
    private static final java.util.Set<Character> GSM_SET = buildGsmSet();

    private static java.util.Set<Character> buildGsmSet() {
        java.util.Set<Character> set = new HashSet<>();
        String all = GSM_BASIC + GSM_EXTENDED;
        for (int i = 0; i < all.length(); i++) set.add(all.charAt(i));
        return set;
    }

    /** True when c belongs to the GSM 03.38 alphabet (basic
     *  or extension table). */
    static boolean isGsmChar(char c) {
        return GSM_SET.contains(c);
    }

    /** True when EVERY character of s is GSM-encodable, so
     *  the phone will send it as GSM-7 instead of UCS-2. */
    static boolean isGsmEncodable(String s) {
        if (s == null) return true;
        for (int i = 0; i < s.length(); i++) {
            if (!isGsmChar(s.charAt(i))) return false;
        }
        return true;
    }

    /** The distinct characters of s that are OUTSIDE the GSM
     *  alphabet, in order of first appearance - the hidden
     *  characters that flip a message to UCS-2. */
    static List<Character> gsmOffenders(String s) {
        LinkedHashSet<Character> found = new LinkedHashSet<>();
        if (s != null) {
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                if (!isGsmChar(c)) found.add(c);
            }
        }
        return new ArrayList<>(found);
    }

    /** "U+2013"-style label for a character. */
    static String codePointLabel(char c) {
        return String.format("U+%04X", (int) c);
    }

    /**
     * STRICT SANITIZER (v1.1.8) - the likely cure, applied
     * only when a send carries the 'strict' flag (adopted by
     * the test card after its Test 6 passes):
     *  1. A text containing Arabic-script characters is
     *     NEVER sanitized: Pashto/Dari has no GSM form, and
     *     replacing its letters with spaces would destroy
     *     the message. It is returned via the existing
     *     normalizeText path and travels as UCS-2 - the web
     *     layer marks such messages "Unicode".
     *  2. Otherwise the text is smart-mapped (step 1 of
     *     normalizeText), then every character is kept iff
     *     it belongs to the GSM 03.38 alphabet; ANY other
     *     character becomes a space, runs of spaces collapse
     *     to one, and the result is trimmed. What comes out
     *     is guaranteed GSM-7-encodable, so it can never be
     *     flipped to UCS-2 by a hidden character.
     */
    static String normalizeStrictText(String raw) {
        if (raw == null) return null;
        if (containsArabicScript(raw)) return normalizeText(raw);
        String s = smartMap(raw);
        StringBuilder sb = new StringBuilder(s.length());
        boolean lastWasSpace = false;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            char out = isGsmChar(c) ? c : ' ';
            if (out == ' ') {
                if (lastWasSpace) continue; // collapse repeats
                lastWasSpace = true;
            } else {
                lastWasSpace = false;
            }
            sb.append(out);
        }
        return sb.toString().trim();
    }

    /** Part count by the book, used only when no SmsManager
     *  is available for divideMessage (messageInfo fallback):
     *  GSM-7 packs 160 septets in one SMS, 153 per part when
     *  concatenated (extension-table characters cost 2);
     *  UCS-2 packs 70 characters, 67 per part. */
    static int countPartsFallback(String s, boolean gsm) {
        if (s == null || s.length() == 0) return 1;
        if (!gsm) {
            int len = s.length();
            return len <= 70 ? 1 : (len + 66) / 67;
        }
        int septets = 0;
        for (int i = 0; i < s.length(); i++) {
            septets += GSM_EXTENDED.indexOf(s.charAt(i)) >= 0 ? 2 : 1;
        }
        return septets <= 160 ? 1 : (septets + 152) / 153;
    }

    /** The SmsManager for an explicitly requested subscription
     *  (the SIM the user picked in the app), or for the DEFAULT
     *  SMS subscription when none was requested (dual-SIM safe),
     *  with the platform default as fallback.
     *
     *  API-LEVEL NOTE (the v1.1.0 crash): SmsManager.createForSubscriptionId
     *  only exists on API 31+. The previous version called it under a
     *  ">= 24" check, so on Android 10 (API 29) it threw
     *  NoSuchMethodError - an Error, which the old catch (Exception)
     *  could not catch, so the first send attempt after opening the
     *  app killed the process. The correct factory on API 22-30 is
     *  the static SmsManager.getSmsManagerForSubscriptionId. Every
     *  branch below is gated on the API level its methods need, and
     *  the whole lookup catches Throwable so it can never throw. */
    private SmsManager smsManagerFor(Integer requestedSubId) {
        try {
            int subId = SubscriptionManager.INVALID_SUBSCRIPTION_ID;
            if (requestedSubId != null
                    && requestedSubId != SubscriptionManager.INVALID_SUBSCRIPTION_ID) {
                subId = requestedSubId;
            } else if (Build.VERSION.SDK_INT >= 24) {
                try {
                    SubscriptionManager sm = (SubscriptionManager) getContext()
                        .getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE);
                    if (sm != null) {
                        subId = SubscriptionManager.getDefaultSmsSubscriptionId();
                    }
                } catch (Throwable ignored) { /* no subscription info: use default */ }
            }
            if (subId != SubscriptionManager.INVALID_SUBSCRIPTION_ID) {
                SmsManager forSub = null;
                if (Build.VERSION.SDK_INT >= 31) {
                    SmsManager base = getContext().getSystemService(SmsManager.class);
                    if (base != null) forSub = base.createForSubscriptionId(subId);
                } else if (Build.VERSION.SDK_INT >= 22) {
                    forSub = SmsManager.getSmsManagerForSubscriptionId(subId);
                }
                if (forSub != null) return forSub;
            }
        } catch (Throwable t) {
            Log.e(TAG, "smsManagerFor: subscription lookup failed, using platform default", t);
        }
        try {
            return SmsManager.getDefault();
        } catch (Throwable t) {
            Log.e(TAG, "smsManagerFor: SmsManager.getDefault() failed", t);
            return null;
        }
    }

    /** Picks the SmsManager for a send/sendTest call:
     *   method 'default'      -> SmsManager.getDefault(), the
     *     platform manager with NO subscription involved
     *     (exists since API 1 - no API-level risk at all);
     *   anything else / unset -> smsManagerFor(), the
     *     subscription path (explicit subscriptionId, else the
     *     default SMS subscription).
     *  Never throws; null means "no SMS service on this phone". */
    private SmsManager managerForCall(PluginCall call) {
        try {
            if ("default".equals(call.getString("method"))) {
                try {
                    return SmsManager.getDefault();
                } catch (Throwable t) {
                    Log.e(TAG, "managerForCall: SmsManager.getDefault() failed", t);
                    return null;
                }
            }
        } catch (Throwable ignored) { /* fall through to the subscription path */ }
        return smsManagerFor(call.getInt("subscriptionId"));
    }

    /** Lists the ACTIVE SIM subscriptions so the app can show a
     *  SIM picker on dual-SIM phones. Needs READ_PHONE_STATE -
     *  requested here if missing; if the user denies it, the call
     *  still resolves, with an empty list and
     *  permissionGranted=false, and the app degrades to the
     *  system-default behavior. getActiveSubscriptionInfoList
     *  and the SubscriptionInfo getters are API 22+; the default
     *  SMS subscription lookup is API 24+; both are gated.
     *  Nothing in here may throw - every step is Throwable-safe. */
    @PluginMethod
    public void listSims(PluginCall call) {
        try {
            if (getPermissionState("phone") != PermissionState.GRANTED) {
                requestPermissionForAlias("phone", call, "listSimsCallback");
                return;
            }
        } catch (Throwable t) {
            Log.e(TAG, "listSims: permission check failed, answering empty", t);
        }
        doListSims(call);
    }

    @PermissionCallback
    private void listSimsCallback(PluginCall call) {
        // Granted or denied, answer with whatever can be read.
        doListSims(call);
    }

    private void doListSims(PluginCall call) {
        JSObject out = new JSObject();
        JSArray sims = new JSArray();
        boolean granted = false;
        try { granted = getPermissionState("phone") == PermissionState.GRANTED; }
        catch (Throwable ignored) { /* treat as not granted */ }
        out.put("permissionGranted", granted);
        try {
            if (Build.VERSION.SDK_INT >= 22) {
                SubscriptionManager sm = (SubscriptionManager) getContext()
                    .getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE);
                if (sm != null) {
                    List<SubscriptionInfo> infos = null;
                    try {
                        infos = sm.getActiveSubscriptionInfoList();
                    } catch (Throwable t) {
                        Log.e(TAG, "getActiveSubscriptionInfoList failed", t);
                    }
                    int defaultSmsSubId = SubscriptionManager.INVALID_SUBSCRIPTION_ID;
                    if (Build.VERSION.SDK_INT >= 24) {
                        try {
                            defaultSmsSubId = SubscriptionManager.getDefaultSmsSubscriptionId();
                        } catch (Throwable ignored) { /* leave invalid */ }
                    }
                    if (infos != null) {
                        for (SubscriptionInfo info : infos) {
                            if (info == null) continue;
                            JSObject o = new JSObject();
                            int subId = SubscriptionManager.INVALID_SUBSCRIPTION_ID;
                            int slot = -1;
                            String carrier = "", display = "", number = "";
                            try { subId = info.getSubscriptionId(); } catch (Throwable ignored) {}
                            try { slot = info.getSimSlotIndex(); } catch (Throwable ignored) {}
                            try {
                                CharSequence c = info.getCarrierName();
                                if (c != null) carrier = c.toString();
                            } catch (Throwable ignored) {}
                            try {
                                CharSequence d = info.getDisplayName();
                                if (d != null) display = d.toString();
                            } catch (Throwable ignored) {}
                            try {
                                String n = info.getNumber();
                                if (n != null) number = n;
                            } catch (Throwable ignored) {}
                            o.put("subscriptionId", subId);
                            o.put("slotIndex", slot);
                            o.put("carrierName", carrier);
                            o.put("displayName", display);
                            o.put("number", number);
                            o.put("isDefault", defaultSmsSubId
                                != SubscriptionManager.INVALID_SUBSCRIPTION_ID
                                && subId == defaultSmsSubId);
                            sims.put(o);
                        }
                    }
                }
            }
        } catch (Throwable t) {
            Log.e(TAG, "doListSims failed", t);
        }
        out.put("sims", sims);
        call.resolve(out);
    }

    @PluginMethod
    public void send(PluginCall call) {
        // Throwable-guarded like listSims: if the permission
        // check itself ever blows up, fall through to doSend -
        // its SecurityException catch rejects with the readable
        // "permission was not granted" reason. The call must
        // ALWAYS settle; a silent hang here is exactly the
        // "Send SMS button does nothing" dead end.
        boolean granted = false;
        try {
            granted = getPermissionState("sms") == PermissionState.GRANTED;
        } catch (Throwable t) {
            Log.e(TAG, "send: permission check failed, trying the send anyway", t);
            granted = true;
        }
        if (!granted) {
            requestPermissionForAlias("sms", call, "sendCallback");
            return;
        }
        doSend(call);
    }

    @PermissionCallback
    private void sendCallback(PluginCall call) {
        if (getPermissionState("sms") == PermissionState.GRANTED) {
            doSend(call);
        } else {
            call.reject("SMS permission was not granted on this phone");
        }
    }

    private void doSend(final PluginCall call) {
        String to = sanitize(call.getString("to"));
        String rawText = call.getString("text");
        // The 'strict' flag (v1.1.8): the GSM-strict treatment
        // the sending test adopted - non-Arabic texts are
        // mapped onto the GSM 03.38 alphabet before sending.
        String text = strictForCall(call) ? normalizeStrictText(rawText) : normalizeText(rawText);
        if (to.isEmpty()) {
            call.reject("No phone number given");
            return;
        }
        if (text == null || text.isEmpty()) {
            call.reject("No message text given");
            return;
        }
        SmsManager smsManager = managerForCall(call);
        if (smsManager == null) {
            call.reject("This phone has no SMS service (no SIM?)");
            return;
        }
        performSend(call, smsManager, to, text, false, styleForCall(call));
    }

    // ----------------------------------------------------------
    //  sendTest (v1.1.6, ladder v1.1.7) - the self-diagnosing
    //  send test.
    //
    //  Same inputs as send() ({ to, text, method,
    //  subscriptionId?, tracked?, style? }) and the same
    //  normalize + part-by-part machinery, but the call ALWAYS
    //  resolves with the structured outcome { ok, reason,
    //  resultCode, timedOut } instead of resolving/rejecting -
    //  the Messages screen's "SMS sending test" card climbs a
    //  METHOD LADDER with one real attendance message,
    //  stopping at the first combination the phone accepts
    //  and adopting it for all later sends. Since v1.1.9 the
    //  ladder's rungs are (method x receipt STYLE): the two
    //  tracked2 rungs and the two delivery rungs first - a
    //  tracked style restores the phone's real verdict - then
    //  the original tracked rungs, then the simple ones.
    // ----------------------------------------------------------

    @PluginMethod
    public void sendTest(PluginCall call) {
        // Same Throwable-guarded permission flow as send().
        boolean granted = false;
        try {
            granted = getPermissionState("sms") == PermissionState.GRANTED;
        } catch (Throwable t) {
            Log.e(TAG, "sendTest: permission check failed, trying the send anyway", t);
            granted = true;
        }
        if (!granted) {
            requestPermissionForAlias("sms", call, "sendTestCallback");
            return;
        }
        doSendTest(call);
    }

    @PermissionCallback
    private void sendTestCallback(PluginCall call) {
        if (getPermissionState("sms") == PermissionState.GRANTED) {
            doSendTest(call);
        } else {
            resolveTest(call, false, "SMS permission was not granted on this phone",
                Activity.RESULT_OK, false);
        }
    }

    private void doSendTest(final PluginCall call) {
        String to = sanitize(call.getString("to"));
        String rawText = call.getString("text");
        String text = strictForCall(call) ? normalizeStrictText(rawText) : normalizeText(rawText);
        if (to.isEmpty()) {
            resolveTest(call, false, "No phone number given", Activity.RESULT_OK, false);
            return;
        }
        if (text == null || text.isEmpty()) {
            resolveTest(call, false, "No message text given", Activity.RESULT_OK, false);
            return;
        }
        SmsManager smsManager = managerForCall(call);
        if (smsManager == null) {
            resolveTest(call, false, "This phone has no SMS service (no SIM?)",
                Activity.RESULT_OK, false);
            return;
        }
        performSend(call, smsManager, to, text, true, styleForCall(call));
    }

    /** The call's 'tracked' flag (v1.1.7): true (the default
     *  when the flag is absent, preserving pre-1.1.7 behavior)
     *  attaches a sent-result PendingIntent to every part and
     *  waits for the phone's verdict; false sends SIMPLE -
     *  null intents, nothing awaited. Never throws. */
    private boolean trackedForCall(PluginCall call) {
        try {
            Boolean b = call.getBoolean("tracked");
            return b == null || b.booleanValue();
        } catch (Throwable ignored) {
            return true;
        }
    }

    /** The call's 'strict' flag (v1.1.8): true routes the
     *  text through normalizeStrictText (the GSM 03.38-only
     *  treatment) instead of normalizeText. Absent = false,
     *  the historical behavior. Never throws. */
    private boolean strictForCall(PluginCall call) {
        try {
            Boolean b = call.getBoolean("strict");
            return b != null && b.booleanValue();
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** The call's receipt STYLE (v1.1.9): which confirmation
     *  the send asks the phone for - 'simple', 'tracked',
     *  'tracked2' or 'delivery' (see the class javadoc). A
     *  known 'style' argument wins; otherwise the v1.1.7
     *  'tracked' flag decides (true -> 'tracked', false ->
     *  'simple'), so older web layers keep working unchanged.
     *  Never throws. */
    private String styleForCall(PluginCall call) {
        try {
            String s = call.getString("style");
            if (STYLE_SIMPLE.equals(s) || STYLE_TRACKED.equals(s)
                || STYLE_TRACKED2.equals(s) || STYLE_DELIVERY.equals(s)) {
                return s;
            }
        } catch (Throwable ignored) { /* fall through to the flag */ }
        return trackedForCall(call) ? STYLE_TRACKED : STYLE_SIMPLE;
    }

    /** A result PendingIntent for the v1.1.9 receipt styles:
     *  it names the manifest-declared SmsSentReceiver
     *  EXPLICITLY, by component, and is IMMUTABLE
     *  (FLAG_IMMUTABLE - an API 23 constant, gated exactly
     *  like the original style's flags; on this phone's
     *  API 29 it is always set). The original 'tracked' style
     *  instead broadcasts an implicit, package-scoped action
     *  to a receiver registered at runtime - the construction
     *  this variant exists to differ from. The token extra
     *  correlates the broadcast with its PendingSend, and the
     *  caller passes a per-part unique request code so each
     *  part's PendingIntent stays a distinct object
     *  (PendingIntent identity ignores extras). */
    private PendingIntent explicitResultIntent(String action, String token, int requestCode) {
        Intent intent = new Intent(action);
        intent.setComponent(new ComponentName(getContext(), SmsSentReceiver.class));
        intent.putExtra("token", token);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(getContext(), requestCode, intent, flags);
    }

    // ----------------------------------------------------------
    //  messageInfo (v1.1.8) - the test card's diagnostics.
    //
    //  Analyses a message EXACTLY as a normal send would
    //  transmit it (the text goes through normalizeText
    //  first, like doSend) and resolves:
    //    { text, sentText, length, encoding, parts,
    //      offenders: [{char, code}], unicode }
    //   - text:     the message as passed in;
    //   - sentText: the text as it will actually be sent
    //               (after normalizeText) - shown on the card
    //               when it differs, so a mapped character is
    //               visible instead of a surprise;
    //   - length:   sentText's length in characters;
    //   - encoding: 'GSM-7' when every character of sentText
    //               is in the GSM 03.38 alphabet (checked
    //               against the tables above), else 'UCS-2';
    //   - parts:    SmsManager.divideMessage(sentText) part
    //               count - the segmentation the phone will
    //               really use (formula fallback when no
    //               SmsManager exists on the device);
    //   - offenders: the distinct non-GSM characters with
    //               their code points (empty for GSM-7);
    //   - unicode:  sentText contains Arabic-script
    //               characters (Pashto/Dari) - such messages
    //               are legitimately UCS-2 and are never
    //               strict-sanitized.
    //  Pure analysis: nothing is sent. Never throws.
    // ----------------------------------------------------------

    @PluginMethod
    public void messageInfo(PluginCall call) {
        JSObject out = new JSObject();
        String raw = call.getString("text");
        if (raw == null) raw = "";
        String sent = normalizeText(raw);
        if (sent == null) sent = "";
        out.put("text", raw);
        out.put("sentText", sent);
        out.put("length", sent.length());
        boolean unicode = false;
        try { unicode = containsArabicScript(sent); } catch (Throwable ignored) { /* leave false */ }
        out.put("unicode", unicode);
        boolean gsm = true;
        List<Character> offenders = new ArrayList<>();
        try {
            gsm = isGsmEncodable(sent);
            if (!gsm) offenders = gsmOffenders(sent);
        } catch (Throwable t) {
            Log.e(TAG, "messageInfo: GSM check failed", t);
        }
        out.put("encoding", gsm ? "GSM-7" : "UCS-2");
        JSArray off = new JSArray();
        for (Character c : offenders) {
            JSObject o = new JSObject();
            o.put("char", String.valueOf(c.charValue()));
            o.put("code", codePointLabel(c.charValue()));
            off.put(o);
        }
        out.put("offenders", off);
        int parts = -1;
        try {
            SmsManager mgr = null;
            try { mgr = SmsManager.getDefault(); } catch (Throwable ignored) { /* try the other path */ }
            if (mgr == null) mgr = smsManagerFor(null);
            if (mgr != null) {
                ArrayList<String> p = mgr.divideMessage(sent);
                if (p != null && !p.isEmpty()) parts = p.size();
            }
        } catch (Throwable t) {
            Log.e(TAG, "messageInfo: divideMessage failed", t);
        }
        if (parts < 0) parts = countPartsFallback(sent, gsm);
        out.put("parts", parts);
        call.resolve(out);
    }

    /** The shared send core: divide the (already normalized)
     *  text and send it PART BY PART through the given manager.
     *  Every receipt style except 'simple' settles the call
     *  when every part has reported - as a resolve/reject for
     *  a normal send, or as the structured result object for
     *  a test send; WHICH report settles it depends on the
     *  style (v1.1.9):
     *   - 'tracked':  the sent-result broadcast, implicit
     *     package-scoped action, dynamic receiver (original);
     *   - 'tracked2': the sent-result broadcast, explicit
     *     component intent to the manifest SmsSentReceiver;
     *   - 'delivery': the DELIVERY-report broadcast only
     *     (sentIntent null) - the call settles when the
     *     network confirms delivery, or by the timeout when
     *     the carrier sends no reports;
     *   - 'simple':   NO intent at all - settles as soon as
     *     the phone has accepted every part without throwing.
     *  Never throws. */
    private void performSend(final PluginCall call, SmsManager smsManager,
                             String to, String text, final boolean testMode,
                             final String style) {
        final String token = "sms-" + counter.incrementAndGet() + "-" + System.currentTimeMillis();
        try {
            ArrayList<String> parts = smsManager.divideMessage(text);
            if (parts == null || parts.isEmpty()) {
                parts = new ArrayList<>(Arrays.asList(text));
            }

            if (STYLE_SIMPLE.equals(style)) {
                // SIMPLE / UNTRACKED send (v1.1.7): no sent-result
                // PendingIntent at all - sendTextMessage with null
                // intents, part by part like the tracked path.
                // Some OEM firmware refuses TRACKED sends from
                // third-party apps (RESULT_ERROR_GENERIC_FAILURE
                // on every attempt) while accepting this plain
                // fire-and-forget call. Success here is judged by
                // "no exception thrown": there is NO result
                // broadcast to wait for and NO delivery
                // confirmation - the SecurityException / Throwable
                // catches below turn a refusal into the failure.
                for (int i = 0; i < parts.size(); i++) {
                    smsManager.sendTextMessage(to, null, parts.get(i), null, null);
                }
                if (testMode) {
                    resolveTest(call, true, "", Activity.RESULT_OK, false);
                } else {
                    call.resolve();
                }
                return;
            }

            final PendingSend ps = new PendingSend(call, parts.size(), testMode);
            pendingSends.put(token, ps);
            // Safety net: if Android never answers for some part,
            // fail cleanly instead of hanging the app's send queue.
            mainHandler.postDelayed(() -> {
                PendingSend stuck = pendingSends.remove(token);
                if (stuck != null) {
                    synchronized (stuck) {
                        if (stuck.done) return;
                        stuck.done = true;
                    }
                    String reason = "The phone's SMS service did not answer in time (timed out). Check the signal and retry.";
                    if (stuck.testMode) {
                        resolveTest(stuck.call, false, reason, stuck.firstErrorCode, true);
                    } else {
                        stuck.call.reject(reason);
                    }
                }
            }, SEND_TIMEOUT_MS);

            // PART BY PART, never sendMultipartTextMessage: EMUI
            // generic-fails multipart sends from non-default apps,
            // while single sendTextMessage calls are accepted.
            // Each part carries its own result PendingIntent -
            // which slot it fills, and how the intent is built,
            // is the receipt STYLE (see the method javadoc);
            // the PendingSend resolves only when ALL parts are
            // OK and rejects with the FIRST failing part's
            // reason. Per-part request codes are unique, so the
            // PendingIntents never collapse into one another.
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            for (int i = 0; i < parts.size(); i++) {
                int requestCode = counter.incrementAndGet();
                PendingIntent sentPI = null;
                PendingIntent deliveryPI = null;
                if (STYLE_DELIVERY.equals(style)) {
                    // Delivery reports only: no sent-result
                    // intent at all - the network's delivery
                    // verdict is the one and only confirmation.
                    deliveryPI = explicitResultIntent(ACTION_DELIVERED, token, requestCode);
                } else if (STYLE_TRACKED2.equals(style)) {
                    sentPI = explicitResultIntent(ACTION_SENT2, token, requestCode);
                } else {
                    // The original 'tracked' construction:
                    // implicit action, package-scoped, caught
                    // by the dynamically registered receiver.
                    Intent intent = new Intent(ACTION_SENT);
                    intent.putExtra("token", token);
                    intent.setPackage(getContext().getPackageName());
                    sentPI = PendingIntent.getBroadcast(
                        getContext(), requestCode, intent, flags);
                }
                smsManager.sendTextMessage(to, null, parts.get(i), sentPI, deliveryPI);
            }
        } catch (SecurityException e) {
            pendingSends.remove(token);
            if (testMode) {
                resolveTest(call, false, "SMS permission was not granted on this phone",
                    Activity.RESULT_OK, false);
            } else {
                call.reject("SMS permission was not granted on this phone");
            }
        } catch (Throwable e) {
            // Throwable, not Exception: a linkage Error (e.g. a method
            // missing on this Android version) must become a clean
            // rejection the app can show, never a dead process.
            pendingSends.remove(token);
            Log.e(TAG, "performSend failed", e);
            if (testMode) {
                resolveTest(call, false, "SMS send failed: " + e, Activity.RESULT_OK, false);
            } else {
                call.reject("SMS send failed: " + e);
            }
        }
    }

    /** Manual fallback: open the phone's Messages app with the
     *  number and text filled in - a person taps Send there. */
    @PluginMethod
    public void openComposer(PluginCall call) {
        String to = sanitize(call.getString("to"));
        String text = call.getString("text");
        if (to.isEmpty()) {
            call.reject("No phone number given");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:" + to));
            if (text != null) intent.putExtra("sms_body", text);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Throwable e) {
            call.reject("No messaging app was found on this phone");
        }
    }

    // ----------------------------------------------------------
    //  Default SMS app (v1.1.4)
    //
    //  Huawei EMUI may only let the DEFAULT SMS app send
    //  reliably; other apps get RESULT_ERROR_GENERIC_FAILURE
    //  no matter which SIM or encoding is used. The manifest
    //  declares the three components Android requires for the
    //  SMS role (SENDTO activity, SMS_DELIVER receiver,
    //  RESPOND_VIA_MESSAGE service - all harmless stubs), and
    //  these two methods let the app ask the user to grant it.
    //  The user stays in control: the system shows its own
    //  confirmation dialog, and the choice is reversible in
    //  phone Settings -> Apps -> Default apps.
    // ----------------------------------------------------------

    /** { isDefault, defaultPackage, package }: whether THIS
     *  app currently is the phone's default SMS app. Uses
     *  Telephony.Sms.getDefaultSmsPackage (API 24+); on
     *  API 29+ it also cross-checks RoleManager.isRoleHeld
     *  (RoleManager exists only on API 29+, so that call sits
     *  behind the SDK_INT >= 29 gate). Never throws. */
    @PluginMethod
    public void defaultSmsStatus(PluginCall call) {
        JSObject out = new JSObject();
        String pkg = "";
        String defPkg = "";
        boolean isDefault = false;
        try { pkg = getContext().getPackageName(); } catch (Throwable ignored) {}
        try {
            if (Build.VERSION.SDK_INT >= 24) {
                String d = Telephony.Sms.getDefaultSmsPackage(getContext());
                if (d != null) defPkg = d;
            }
        } catch (Throwable t) {
            Log.e(TAG, "getDefaultSmsPackage failed", t);
        }
        isDefault = !pkg.isEmpty() && pkg.equals(defPkg);
        if (!isDefault && Build.VERSION.SDK_INT >= 29) {
            try {
                RoleManager rm = (RoleManager) getContext()
                    .getSystemService(Context.ROLE_SERVICE);
                if (rm != null && rm.isRoleAvailable(RoleManager.ROLE_SMS)
                        && rm.isRoleHeld(RoleManager.ROLE_SMS)) {
                    isDefault = true;
                }
            } catch (Throwable t) {
                Log.e(TAG, "RoleManager.isRoleHeld failed", t);
            }
        }
        out.put("isDefault", isDefault);
        out.put("defaultPackage", defPkg);
        out.put("package", pkg);
        call.resolve(out);
    }

    /** Asks Android to make this app the default SMS app.
     *  API 29+: RoleManager.createRequestRoleIntent(ROLE_SMS)
     *  (RoleManager is API 29+, gated). Older APIs, and any
     *  failure of the role intent, fall back to the classic
     *  Telephony.Sms.Intents.ACTION_CHANGE_DEFAULT dialog
     *  (API 19+). Resolves as soon as the dialog is launched -
     *  the app re-reads defaultSmsStatus when it comes back
     *  to the foreground. Never throws. */
    @PluginMethod
    public void requestDefaultSms(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                try {
                    RoleManager rm = (RoleManager) getContext()
                        .getSystemService(Context.ROLE_SERVICE);
                    if (rm != null && rm.isRoleAvailable(RoleManager.ROLE_SMS)) {
                        if (rm.isRoleHeld(RoleManager.ROLE_SMS)) {
                            JSObject out = new JSObject();
                            out.put("launched", false);
                            out.put("alreadyDefault", true);
                            call.resolve(out);
                            return;
                        }
                        Intent roleIntent = rm.createRequestRoleIntent(RoleManager.ROLE_SMS);
                        Activity act = getActivity();
                        if (act != null && roleIntent != null) {
                            act.startActivity(roleIntent);
                            JSObject out = new JSObject();
                            out.put("launched", true);
                            call.resolve(out);
                            return;
                        }
                    }
                } catch (Throwable t) {
                    Log.e(TAG, "role request failed, falling back to ACTION_CHANGE_DEFAULT", t);
                }
            }
            // Fallback (API < 29, or the role intent failed):
            // the pre-role default-SMS dialog.
            Intent intent = new Intent(Telephony.Sms.Intents.ACTION_CHANGE_DEFAULT);
            intent.putExtra(Telephony.Sms.Intents.EXTRA_PACKAGE_NAME,
                getContext().getPackageName());
            Activity act = getActivity();
            if (act != null) {
                act.startActivity(intent);
            } else {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            JSObject out = new JSObject();
            out.put("launched", true);
            call.resolve(out);
        } catch (Throwable t) {
            Log.e(TAG, "requestDefaultSms failed", t);
            call.reject("This phone would not open the default-SMS-app dialog: " + t);
        }
    }

    // ----------------------------------------------------------
    //  Keep-alive (v1.2.0) - battery-optimization exemption.
    //
    //  The Messages queue only drains while the app is alive:
    //  it polls the school PC every 15 seconds and auto-sends.
    //  Android's battery optimization (and EMUI's Optimizer on
    //  top of it) kills background apps, which stops the poll
    //  silently - the queue then looks stuck even though the
    //  sending method itself is proven. These two methods let
    //  the user exempt the app. Everything here is API 23+:
    //  battery optimization exists since API 23, so below
    //  that batteryStatus answers supported=false and the
    //  request resolves without opening anything. Both the
    //  PowerManager call and the Settings action constants
    //  sit behind SDK_INT >= 23 gates (the Settings strings
    //  are compile-time constants and inline, so the only
    //  gated framework METHOD is
    //  PowerManager.isIgnoringBatteryOptimizations).
    //  Never throws.
    // ----------------------------------------------------------

    /** { supported, ignoring }: whether THIS app is exempt
     *  from battery optimization. supported=false on
     *  API < 23 (no battery-optimization list exists there);
     *  ignoring is PowerManager.isIgnoringBatteryOptimizations
     *  for this app's package when readable, else false. */
    @PluginMethod
    public void batteryStatus(PluginCall call) {
        JSObject out = new JSObject();
        boolean supported = Build.VERSION.SDK_INT >= 23;
        boolean ignoring = false;
        if (supported) {
            try {
                PowerManager pm = (PowerManager) getContext()
                    .getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    ignoring = pm.isIgnoringBatteryOptimizations(
                        getContext().getPackageName());
                }
            } catch (Throwable t) {
                Log.e(TAG, "batteryStatus failed", t);
            }
        }
        out.put("supported", supported);
        out.put("ignoring", ignoring);
        call.resolve(out);
    }

    /** Asks Android to exempt this app from battery
     *  optimization: the system dialog for THIS app
     *  (Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
     *  with the package: URI, API 23+). When that intent
     *  cannot open (some OEM builds), falls back to the
     *  battery-optimization settings list
     *  (Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
     *  where the user can find the app manually. Resolves
     *  { launched } once a dialog is on its way; the app
     *  re-reads batteryStatus when it returns to the
     *  foreground. Never throws. */
    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        if (Build.VERSION.SDK_INT < 23) {
            JSObject out = new JSObject();
            out.put("launched", false);
            out.put("reason", "This Android version has no battery optimization settings.");
            call.resolve(out);
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            startSettingsActivity(intent);
            JSObject out = new JSObject();
            out.put("launched", true);
            call.resolve(out);
        } catch (Throwable t) {
            Log.e(TAG, "battery exemption dialog failed, opening the settings list", t);
            try {
                Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                startSettingsActivity(fallback);
                JSObject out = new JSObject();
                out.put("launched", true);
                call.resolve(out);
            } catch (Throwable t2) {
                Log.e(TAG, "battery settings list failed", t2);
                call.reject("This phone would not open the battery settings: " + t2);
            }
        }
    }

    /** Launches a Settings activity from whichever context is
     *  available: the foreground Activity when there is one,
     *  else the application context with NEW_TASK. */
    private void startSettingsActivity(Intent intent) {
        Activity act = getActivity();
        if (act != null) {
            act.startActivity(intent);
        } else {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        }
    }
}
