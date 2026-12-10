package om.nu.athar;

import android.view.WindowManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * حماية رموز الحضور: تمنع لقطات الشاشة وتسجيل الشاشة وتُخفي المعاينة في قائمة التطبيقات الأخيرة
 * أثناء عرض صفحات الرموز (جلسة QR، تسجيل الحضور، البطاقة الرقمية).
 */
@CapacitorPlugin(name = "ScreenGuard")
public class ScreenGuardPlugin extends Plugin {

    @PluginMethod
    public void enable(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            JSObject r = new JSObject(); r.put("secure", true); call.resolve(r);
        });
    }

    @PluginMethod
    public void disable(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            JSObject r = new JSObject(); r.put("secure", false); call.resolve(r);
        });
    }

    @PluginMethod
    public void status(PluginCall call) {
        boolean on = (getActivity().getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0;
        JSObject r = new JSObject(); r.put("secure", on); call.resolve(r);
    }
}
