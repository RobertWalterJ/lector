package io.github.robertwalterj.lector;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /** Launches Google's consent screen (an IntentSender); the answer goes to GoogleAuthPlugin. */
    private ActivityResultLauncher<IntentSenderRequest> googleConsent;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ShareInPlugin.class);
        registerPlugin(FileInPlugin.class);
        registerPlugin(GoogleAuthPlugin.class);
        registerPlugin(UpdaterPlugin.class);
        registerPlugin(OcrPlugin.class);
        registerPlugin(ReaderPlugin.class);
        registerPlugin(ExporterPlugin.class);
        googleConsent = registerForActivityResult(
            new ActivityResultContracts.StartIntentSenderForResult(),
            result -> GoogleAuthPlugin.onConsentResult(this, result.getResultCode(), result.getData())
        );
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    void launchGoogleConsent(IntentSenderRequest request) {
        googleConsent.launch(request);
    }
}
