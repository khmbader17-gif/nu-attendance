package om.nu.athar;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // يجب تسجيل الإضافات المحلية قبل super.onCreate
        registerPlugin(ScreenGuardPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
