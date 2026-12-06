package io.github.robertwalterj.lector;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ShareInPlugin.class);
        registerPlugin(FileInPlugin.class);
        registerPlugin(UpdaterPlugin.class);
        registerPlugin(OcrPlugin.class);
        registerPlugin(ReaderPlugin.class);
        registerPlugin(ExporterPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
