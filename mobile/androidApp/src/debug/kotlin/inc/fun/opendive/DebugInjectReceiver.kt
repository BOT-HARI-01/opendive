package inc.`fun`.opendive

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/** Debug-only hook for driving a live text turn from adb during latency tests. */
internal class DebugInjectReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != "inc.fun.opendive.DEBUG_SEND_TEXT") return
        val text = intent.getStringExtra("text")?.trim().orEmpty()
        if (text.isEmpty()) return
        val ok = SkydiveForeground.active?.debugSendText(text) == true
        Log.i("Opendive", "Debug text inject ok=$ok len=${text.length}")
    }
}
