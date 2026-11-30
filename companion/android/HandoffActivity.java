package dev.blueraddish.ucli.companion;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.widget.FrameLayout;
import android.widget.Toast;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class HandoffActivity extends Activity {
    private static final int OPEN = 10, SAVE = 11, LIMIT = 256 * 1024;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private WebView page;
    private int pending;
    private byte[] payload;
    private Uri original;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        FrameLayout frame = new FrameLayout(this);
        frame.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        page = new WebView(this);
        frame.addView(page);
        setContentView(frame);
        WebSettings settings = page.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setJavaScriptEnabled(true);
        page.setSaveEnabled(false);
        page.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }
        });
        page.setWebChromeClient(new WebChromeClient()); // Local discard confirmation.
        page.addJavascriptInterface(new Files(), "UcliFiles");
        try (InputStream asset = getAssets().open("index.html")) {
            String html = new String(read(asset), StandardCharsets.UTF_8);
            page.loadDataWithBaseURL("https://ucli.invalid/", html, "text/html", "UTF-8", null);
        } catch (IOException ex) {
            Toast.makeText(this, "The bundled page could not be opened.", Toast.LENGTH_LONG).show();
            finish();
        }
    }

    private static byte[] read(InputStream input) throws IOException {
        if (input == null) throw new IOException();
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        for (int n; (n = input.read(chunk)) != -1;) {
            if (buffer.size() + n > LIMIT) throw new IOException();
            buffer.write(chunk, 0, n);
        }
        return buffer.toByteArray();
    }

    public final class Files {
        @JavascriptInterface public void open() {
            runOnUiThread(() -> choose(OPEN, null));
        }
        @JavascriptInterface public void save(String text) {
            final byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
            runOnUiThread(() -> choose(SAVE, bytes));
        }
    }

    private void choose(int mode, byte[] bytes) {
        if (pending != 0 || page == null) return;
        pending = mode;
        payload = bytes;
        if (mode == SAVE && (bytes.length == 0 || bytes.length > LIMIT)) {
            done("ucliSaved(false)");
            return;
        }
        Intent intent = new Intent(mode == OPEN ? Intent.ACTION_OPEN_DOCUMENT : Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE).setType(mode == OPEN ? "*/*" : "application/json")
            .putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        if (mode == SAVE) intent.putExtra(Intent.EXTRA_TITLE, "ucli-" + UUID.randomUUID() + ".json");
        try { startActivityForResult(intent, mode); }
        catch (RuntimeException ex) { done(mode == OPEN ? "ucliOpened('')" : "ucliSaved(false)"); }
    }

    @Override protected void onActivityResult(int mode, int code, Intent result) {
        super.onActivityResult(mode, code, result);
        if (pending != mode || (mode != SAVE && mode != OPEN)) return;
        Uri uri = result == null ? null : result.getData();
        if (code != RESULT_OK || uri == null || !"content".equals(uri.getScheme())) {
            done(mode == OPEN ? "ucliOpened(null)" : "ucliSaved(false)");
            return;
        }
        final byte[] bytes = payload;
        if (mode == SAVE && uri.equals(original)) {
            done("ucliSaved(false)");
            return;
        }
        io.execute(() -> {
            try {
                if (mode == OPEN) {
                    String data;
                    try (InputStream input = getContentResolver().openInputStream(uri)) {
                        data = Base64.encodeToString(read(input), Base64.NO_WRAP);
                    }
                    final String encoded = data;
                    runOnUiThread(() -> {
                        original = uri;
                        done("ucliOpened('" + encoded + "')");
                    });
                } else {
                    try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                        if (out == null) throw new IOException();
                        out.write(bytes);
                    }
                    runOnUiThread(() -> done("ucliSaved(true)"));
                }
            } catch (Exception error) {
                runOnUiThread(() -> done(mode == OPEN ? "ucliOpened('')" : "ucliSaved(false)"));
            }
        });
    }

    private void done(String script) {
        pending = 0;
        payload = null;
        if (page != null) page.evaluateJavascript(script, null);
    }

    @Override protected void onDestroy() {
        io.shutdownNow();
        if (page != null) {
            page.removeJavascriptInterface("UcliFiles");
            page.destroy();
            page = null;
        }
        super.onDestroy();
    }
}
