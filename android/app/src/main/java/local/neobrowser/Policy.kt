package local.neobrowser

import java.net.URI

/** What the Forge page may load from the internet. The same rules as the desktop app. */
object Policy {
    /**
     * Forge Neo's page always asks for these but works the same without them.
     * They can be allowed again in the app.
     */
    val DEFAULT_BLOCKED = setOf("cdnjs.cloudflare.com", "fonts.googleapis.com", "fonts.gstatic.com")

    /** Nothing listens here, so anything sent to this proxy goes nowhere. */
    const val DEAD_PROXY = "http://127.0.0.1:9"

    val LOCAL_NETWORKS = listOf(
        "localhost", "*.localhost", "127.0.0.0/8", "[::1]",
        "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10", "fc00::/7", "fe80::/10",
        "*.local", "*.lan", "*.home", "*.internal", "*.home.arpa", "*.ts.net",
    )

    private val IN_PAGE = setOf("blob", "data", "about")
    private val NETWORK = setOf("http", "https", "ws", "wss")

    /** [host] is set only for internet sites, which are listed in the app. */
    data class Verdict(val allow: Boolean, val host: String? = null)

    fun decide(url: String, isPage: Boolean, webData: Boolean, blocked: Set<String>): Verdict {
        val scheme = url.substringBefore(':', "").lowercase()
        if (scheme in IN_PAGE) return Verdict(true)
        if (scheme !in NETWORK) return Verdict(false)
        val host = hostOf(url) ?: return Verdict(false)
        if (Address.isLocal(host)) return Verdict(true)
        return Verdict(allow = !isPage && webData && host !in blocked, host = host)
    }

    /** Pages, as opposed to the data they load, only ever come from local addresses. */
    fun canOpenPage(url: String): Boolean {
        if (url == "about:blank") return true
        val inner = url.removePrefix("blob:")
        return isHttp(inner) && Address.isLocal(hostOf(inner))
    }

    fun isWebLink(url: String) = isHttp(url) && !canOpenPage(url)

    private fun isHttp(url: String) = Regex("(?i)^https?://.*").containsMatchIn(url)

    fun hostOf(url: String): String? {
        // Only the part before the path, which may hold characters URI refuses.
        val authority = url.substringAfter("://", "").takeWhile { it !in "/?#\\" }
        if (authority.isEmpty()) return null
        val host = runCatching { URI("x://$authority").host }.getOrNull()
            ?: authority.substringAfterLast('@').substringBeforeLast(':')
        return host.lowercase().ifEmpty { null }
    }
}
