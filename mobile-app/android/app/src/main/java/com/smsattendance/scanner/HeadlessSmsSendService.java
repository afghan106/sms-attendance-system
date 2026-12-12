package com.smsattendance.scanner;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;
import android.util.Log;

/**
 * Stub service for TelephonyManager.ACTION_RESPOND_VIA_MESSAGE
 * ("respond via message" - e.g. replying with a quick text when
 * declining a call). Android requires a default SMS app to
 * declare this service (protected by SEND_RESPOND_VIA_MESSAGE).
 *
 * Deliberate NO-OP: this school app never sends a respond-via
 * message on anyone's behalf, so the service just stops itself.
 * That is a clean, failure-safe answer - the caller simply gets
 * no response, exactly as if the user had not chosen to reply.
 * Throwable-guarded throughout.
 */
public class HeadlessSmsSendService extends Service {

    private static final String TAG = "HeadlessSmsSendService";

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            Log.i(TAG, "RESPOND_VIA_MESSAGE received; no-op by design (this app never auto-replies)");
        } catch (Throwable ignored) {
            // Never fail loudly from a stub.
        }
        try { stopSelf(startId); } catch (Throwable ignored) {}
        return START_NOT_STICKY;
    }
}
