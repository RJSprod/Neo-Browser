package local.neobrowser

import android.content.Context
import android.content.SharedPreferences

/** Settings kept on this device. */
class Store(context: Context) {
    private val prefs = context.getSharedPreferences("neo", Context.MODE_PRIVATE)

    var address: String?
        get() = (Address.parse(prefs.getString("address", null)) as? Address.Ok)?.url
        set(value) = save { putString("address", value) }

    /** Whether the Forge page may load data from internet sites. */
    var webData: Boolean
        get() = prefs.getBoolean("webData", true)
        set(value) = save { putBoolean("webData", value) }

    var blocked: Set<String>
        get() = prefs.getStringSet("blocked", null)?.toSet() ?: Policy.DEFAULT_BLOCKED
        set(value) = save { putStringSet("blocked", value) }

    /** Percent. Smaller fits more of Forge on the screen. */
    var pageSize: Int
        get() = prefs.getInt("pageSize", 100).coerceIn(50, 150)
        set(value) = save { putInt("pageSize", value.coerceIn(50, 150)) }

    var theme: String?
        get() = prefs.getString("theme", null)
        set(value) = save { putString("theme", value) }

    private fun save(change: SharedPreferences.Editor.() -> Unit) = prefs.edit().apply(change).apply()

    fun trustedCertificate(host: String): String? = prefs.getString("cert:$host", null)
    fun trustCertificate(host: String, fingerprint: String) = save { putString("cert:$host", fingerprint) }
}
