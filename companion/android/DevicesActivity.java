package dev.blueraddish.ucli.companion;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.view.View;
import android.view.WindowManager;
import android.webkit.*;
import android.widget.*;
import java.io.ByteArrayInputStream;
import java.io.IOException;

/** The dashboard has no file bridge, persistent sign-in or general navigation. */
public final class DevicesActivity extends Activity {
    private LinearLayout root;
    private WebView dashboard, source;
    private static final int OPEN_WAV = 66;
    private ValueCallback<Uri[]> pending;

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.WHITE);
        root.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        setContentView(root);
        home();
    }

    private TextView line(LinearLayout layout, String value, int size) {
        TextView text = new TextView(this);
        text.setText(value);
        text.setTextSize(size);
        text.setTextColor(Color.rgb(35, 48, 60));
        text.setPadding(0, dp(12), 0, dp(8));
        layout.addView(text);
        return text;
    }

    private Button action(LinearLayout layout, String label, View.OnClickListener listener) {
        Button button = new Button(this);
        button.setAllCaps(false);
        button.setText(label);
        button.setOnClickListener(listener);
        layout.addView(button);
        return button;
    }

    private void home() {
        dispose();
        ScrollView scroll = new ScrollView(this);
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setPadding(dp(24), dp(20), dp(24), dp(24));
        scroll.addView(form);
        root.addView(scroll);
        line(form, "UCLI Devices", 26);
        line(form, "Open Devices in the editor. Forward its port to this phone over your private connection, then enter the same port here.", 16);
        EditText port = new EditText(this);
        port.setHint("Local port");
        port.setInputType(InputType.TYPE_CLASS_NUMBER);
        port.setFilters(new InputFilter[]{new InputFilter.LengthFilter(5)});
        port.setSaveEnabled(false);
        form.addView(port);
        action(form, "Connect", v -> {
            int number;
            try { number = Integer.parseInt(port.getText().toString()); }
            catch (NumberFormatException e) { number = 0; }
            if (number < 24000 || number >= 47000) {
                port.setError("Use the port shown in Devices (24000–46999).");
                return;
            }
            connect("http://127.0.0.1:" + number);
        });
        line(form, "Match the approval characters in UCLI. Revoke access in Devices when finished. Closing this view drops unsent changes.", 15);
        action(form, "Open handoff file", v -> startActivity(new Intent(this, HandoffActivity.class)));
        line(form, "To update, install a newer Devices APK signed by the same developer.", 14);
    }

    private WebResourceResponse blocked() {
        return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
    }

    private void connect(String origin) {
        root.removeAllViews();
        action(root, "Close session", v -> confirmClose());
        dashboard = new WebView(this);
        root.addView(dashboard, new LinearLayout.LayoutParams(-1, 0, 1));
        WebSettings settings = dashboard.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setJavaScriptEnabled(true);
        CookieManager.getInstance().setAcceptCookie(false);
        dashboard.setSaveEnabled(false);
        dashboard.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                                        FileChooserParams params) {
                return pick(view, origin, callback, params);
            }
        });
        dashboard.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if ("POST".equals(request.getMethod()) && url.equals(origin + "/device")) return null;
                if (!"GET".equals(request.getMethod())) return blocked();
                String name, type;
                if (url.equals(origin + "/")) { name = "devices.html"; type = "text/html"; }
                else if (url.equals(origin + "/mobile.js")) { name = "mobile.js"; type = "text/javascript"; }
                else if (url.equals(origin + "/mobile.css")) { name = "mobile.css"; type = "text/css"; }
                else return blocked();
                try { return new WebResourceResponse(type, "UTF-8", getAssets().open(name)); }
                catch (IOException e) { return blocked(); }
            }
        });
        dashboard.loadUrl(origin + "/");
    }

    // Never hand a broad URI permission, FileProvider URL or camera intent to
    // the dashboard. Only the system document picker's single local WAV.
    private boolean pick(WebView view, String origin, ValueCallback<Uri[]> callback,
                         WebChromeClient.FileChooserParams params) {
        boolean allowed = view == dashboard && (origin + "/").equals(view.getUrl()) &&
            pending == null && params != null && params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN &&
            !params.isCaptureEnabled();
        String[] types = params == null ? null : params.getAcceptTypes();
        if (types == null || types.length == 0) allowed = false;
        else for (String type : types)
            if (!"audio/wav".equals(type) && !"audio/x-wav".equals(type)) allowed = false;
        if (!allowed) {
            callback.onReceiveValue(null);
            return true;
        }
        pending = callback;
        source = view;
        Intent request = new Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE).setType("audio/*")
            .putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"audio/wav", "audio/x-wav", "audio/wave"})
            .putExtra(Intent.EXTRA_LOCAL_ONLY, true)
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, false);
        try { startActivityForResult(request, OPEN_WAV); }
        catch (RuntimeException unavailable) { finishPick(null); }
        return true;
    }

    private void finishPick(Uri uri) {
        ValueCallback<Uri[]> callback = pending;
        pending = null;
        source = null;
        if (callback != null) callback.onReceiveValue(uri == null ? null : new Uri[]{uri});
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != OPEN_WAV || pending == null) return;
        Uri chosen = null;
        if (result == RESULT_OK && data != null && source == dashboard && data.getClipData() == null) {
            Uri uri = data.getData();
            try {
                if (uri != null && "content".equals(uri.getScheme()) &&
                    DocumentsContract.isDocumentUri(this, uri) && !DocumentsContract.isTreeUri(uri) &&
                    checkUriPermission(uri, android.os.Process.myPid(), android.os.Process.myUid(),
                        Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED) chosen = uri;
            } catch (RuntimeException unavailable) { /* Invalid or inaccessible provider. */ }
        }
        finishPick(chosen);
    }

    private void confirmClose() {
        new android.app.AlertDialog.Builder(this).setTitle("Close this session?")
            .setMessage("Unsent changes will be lost. Revoke access in the editor or use Disconnect this tab before closing.")
            .setPositiveButton("Close", (d, which) -> home()).setNegativeButton("Stay", null).show();
    }

    @Override public void onBackPressed() {
        if (dashboard == null) super.onBackPressed();
        else confirmClose();
    }

    private void dispose() {
        finishPick(null);
        root.removeAllViews();
        if (dashboard != null) {
            dashboard.stopLoading();
            dashboard.destroy();
            dashboard = null;
        }
    }

    @Override protected void onDestroy() {
        dispose();
        super.onDestroy();
    }
}
