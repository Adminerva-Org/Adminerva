package io.adminerva.mobilepilot;

import android.content.Intent;
import android.net.Uri;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Diagnostic only; no credentials, private webviews, or arbitrary URL opening. */
@CapacitorPlugin(name = "AdminervaPilotHost")
public class PilotHostPlugin extends Plugin {
    private static final String TEST_URL = "https://adminerva-org.github.io/Adminerva/downloads.html";

    @PluginMethod
    public void capabilities(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            JSObject result = new JSObject();
            result.put("platform", "android");
            result.put("protocol", 1);
            result.put("profileSupported", WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE));
            result.put("privateSessionReady", false);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void openAuthorization(PluginCall call) {
        // Do not permit real account authorization from a diagnostic build.
        call.reject("Private session host is not enabled");
    }

    @PluginMethod
    public void openBrowserTest(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(TEST_URL));
                intent.addCategory(Intent.CATEGORY_BROWSABLE);
                getActivity().startActivity(intent);
                JSObject result = new JSObject();
                result.put("completed", true);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("System browser unavailable");
            }
        });
    }
}
