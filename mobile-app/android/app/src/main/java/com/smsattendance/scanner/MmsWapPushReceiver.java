package com.smsattendance.scanner;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/**
 * Stub receiver for android.provider.Telephony.WAP_PUSH_DELIVER
 * (incoming MMS). Part of the component set Android expects
 * from a default SMS app. Like SmsDeliverReceiver it is a
 * deliberate no-op: MMS messages are never read or stored.
 * Throwable-guarded.
 */
public class MmsWapPushReceiver extends BroadcastReceiver {

    private static final String TAG = "MmsWapPushReceiver";

    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            Log.i(TAG, "WAP_PUSH_DELIVER received and ignored by design (this app only sends SMS)");
        } catch (Throwable ignored) {
            // A stub that does nothing cannot be allowed to fail loudly.
        }
    }
}
