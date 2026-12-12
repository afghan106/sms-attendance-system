package com.smsattendance.scanner;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/**
 * Stub receiver for android.provider.Telephony.SMS_DELIVER.
 *
 * Android only lets an app become the DEFAULT SMS app when it
 * declares this receiver (protected by the BROADCAST_SMS
 * permission, so only the system can trigger it). This app
 * exists to SEND parent SMS, never to read incoming ones:
 * onReceive deliberately does nothing with the message - it
 * does not read, store, forward or reply to it - and simply
 * completes. Throwable-guarded so it can never crash anything.
 */
public class SmsDeliverReceiver extends BroadcastReceiver {

    private static final String TAG = "SmsDeliverReceiver";

    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            Log.i(TAG, "SMS_DELIVER received and ignored by design (this app only sends)");
        } catch (Throwable ignored) {
            // A stub that does nothing cannot be allowed to fail loudly.
        }
    }
}
