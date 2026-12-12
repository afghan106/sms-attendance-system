package com.smsattendance.scanner;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/**
 * Manifest-declared receiver for the v1.1.9 receipt styles
 * of SmsSenderPlugin ('tracked2' and 'delivery').
 *
 * The original 'tracked' style broadcasts an implicit,
 * package-scoped action and is caught by a receiver the
 * plugin registers DYNAMICALLY at startup. On the user's
 * Huawei (EMUI, Android 10) tracked sends of the full
 * attendance message are refused with
 * RESULT_ERROR_GENERIC_FAILURE while untracked sends are
 * accepted - so this build tries receipts addressed
 * EXPLICITLY, by component, to a receiver that exists in
 * the manifest whether or not the plugin has loaded:
 *  - action ...SMS_SENT2:     the sent-result broadcast of
 *                             a 'tracked2' send;
 *  - action ...SMS_DELIVERED: the DELIVERY-report broadcast
 *                             of a 'delivery' send (the
 *                             network confirming the other
 *                             handset received the message).
 * The receiver does exactly one thing: it forwards the
 * per-send token extra and the broadcast's result code to
 * SmsSenderPlugin.handleResult(), which settles the
 * matching PendingSend. It never reads message content -
 * result broadcasts carry none. Declared exported=false in
 * the manifest: a PendingIntent is delivered with its
 * creator's identity, so the telephony stack can reach this
 * receiver while no other app can forge a result.
 * Throwable-guarded so it can never crash anything.
 */
public class SmsSentReceiver extends BroadcastReceiver {

    private static final String TAG = "SmsSentReceiver";

    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            if (intent == null) return;
            SmsSenderPlugin.handleResult(intent.getStringExtra("token"), getResultCode());
        } catch (Throwable t) {
            Log.e(TAG, "onReceive failed", t);
        }
    }
}
