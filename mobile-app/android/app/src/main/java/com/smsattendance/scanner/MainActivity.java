package com.smsattendance.scanner;

import android.os.Bundle;
import android.util.Log;
import android.widget.ScrollView;
import android.widget.TextView;

import com.getcapacitor.BridgeActivity;

import java.io.PrintWriter;
import java.io.StringWriter;

public class MainActivity extends BridgeActivity {

    private static final String TAG = "SmsScanner";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        try {
            // Local plugin: sends real SMS from the phone's own SIM.
            registerPlugin(SmsSenderPlugin.class);
            super.onCreate(savedInstanceState);
        } catch (Throwable t) {
            // Last-resort safety net: if startup ever fails again, the
            // user must see the REAL cause on a plain native screen
            // (and can screenshot it for support) instead of the app
            // silently closing - which is all a raw crash shows.
            Log.e(TAG, "App startup failed", t);
            showStartupError(t);
        }
    }

    private void showStartupError(Throwable t) {
        try {
            StringWriter sw = new StringWriter();
            t.printStackTrace(new PrintWriter(sw));
            TextView tv = new TextView(this);
            tv.setText("SMS Attendance Scanner could not start.\n\n"
                + "Please take a screenshot of this screen and send it to support.\n\n"
                + "Error: " + t + "\n\n" + sw.toString());
            tv.setTextSize(13);
            int pad = (int) (16 * getResources().getDisplayMetrics().density);
            tv.setPadding(pad, pad, pad, pad);
            tv.setTextIsSelectable(true);
            ScrollView sv = new ScrollView(this);
            sv.addView(tv);
            setContentView(sv);
        } catch (Throwable ignored) {
            // Nothing more can be done on screen; the error is in the log.
        }
    }
}
