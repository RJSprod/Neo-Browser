package local.neobrowser

import java.net.Inet4Address
import java.net.InetAddress
import java.net.URI

/** Where an address leads. Neo Browser never opens pages at [PUBLIC] ones. */
enum class HostKind { LOOPBACK, LAN, PUBLIC }

object Address {
    // The last one is Tailscale, a private network between your own devices.
    private val LAN_SUFFIXES = listOf(".local", ".lan", ".home", ".internal", ".home.arpa", ".ts.net")
    private val QUAD = Regex("""(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})""")
    private val HOST_NAME = Regex("""[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*""")

    fun hostKind(hostname: String?): HostKind {
        val host = hostname.orEmpty().lowercase().removeSurrounding("[", "]").removeSuffix(".")
        if (host.contains(':')) return ipv6Kind(host)
        if (!HOST_NAME.matches(host)) return HostKind.PUBLIC
        if (host == "localhost" || host.endsWith(".localhost")) return HostKind.LOOPBACK
        // Browsers read "134744072" and "0x8.8.8.8" as IP addresses too. Only the
        // ordinary form is accepted, so nothing public can pass as a computer name.
        val last = host.substringAfterLast('.')
        if (last.all(Char::isDigit) || last.startsWith("0x")) return ipv4Kind(host)
        if (!host.contains('.') || LAN_SUFFIXES.any(host::endsWith)) return HostKind.LAN
        return HostKind.PUBLIC
    }

    fun isLocal(hostname: String?) = hostKind(hostname) != HostKind.PUBLIC

    private fun ipv4Kind(host: String): HostKind {
        val parts = QUAD.matchEntire(host)?.groupValues?.drop(1)?.map(String::toInt) ?: return HostKind.PUBLIC
        val (a, b) = parts
        return when {
            parts.any { it > 255 } -> HostKind.PUBLIC
            a == 127 -> HostKind.LOOPBACK
            a == 10 || (a == 172 && b in 16..31) || (a == 192 && b == 168) || (a == 169 && b == 254) -> HostKind.LAN
            a == 100 && b in 64..127 -> HostKind.LAN // Tailscale
            else -> HostKind.PUBLIC
        }
    }

    private fun ipv6Kind(host: String): HostKind {
        // A name can't contain ':', so this only parses and never looks anything up.
        val ip = runCatching { InetAddress.getByName(host) }.getOrNull() ?: return HostKind.PUBLIC
        if (ip is Inet4Address) return ipv4Kind(ip.hostAddress.orEmpty())
        return when {
            ip.isLoopbackAddress -> HostKind.LOOPBACK
            ip.isLinkLocalAddress || (ip.address[0].toInt() and 0xfe) == 0xfc -> HostKind.LAN
            else -> HostKind.PUBLIC
        }
    }

    sealed interface Parsed
    data class Ok(val url: String, val host: String, val port: Int, val secure: Boolean) : Parsed {
        val kind get() = hostKind(host)
        val origin get() = url.substringBefore("//") + "//" + url.substringAfter("//").substringBefore('/')
    }
    data class Bad(val reason: String) : Parsed

    /** Turns what someone typed into a URL, or explains why it can't be used. */
    fun parse(input: String?): Parsed {
        var text = input.orEmpty().trim()
        if (text.isEmpty()) return Bad("Enter your PC’s address, such as https://192.168.1.20:7868.")
        if (!Regex("(?i)^[a-z][a-z0-9+.-]*://.*").matches(text)) text = "https://$text"
        val uri = runCatching { URI(text) }.getOrNull()
        val scheme = uri?.scheme?.lowercase()
        if (scheme != null && scheme != "https" && scheme != "http") {
            return Bad("Only http:// and https:// addresses can be opened.")
        }
        // URI gives no host for names with underscores, so read those by hand.
        val authority = uri?.rawAuthority?.substringAfterLast('@').orEmpty()
        val host = (uri?.host ?: authority.substringBeforeLast(':')).lowercase()
        val port = if (uri?.host != null) uri.port else authority.substringAfterLast(':', "-1").toIntOrNull() ?: 0
        if (uri == null || scheme == null || host.isEmpty() || !(port == -1 || port in 1..65535)) {
            return Bad("That isn’t a valid address. Try something like https://192.168.1.20:7868.")
        }
        if (host == "0.0.0.0") {
            return Bad("0.0.0.0 means “every address” on your PC. Use your PC’s own address, such as 192.168.1.20.")
        }
        if (!isLocal(host)) {
            return Bad("$host is on the internet. Neo Browser only opens addresses on your own network.")
        }
        val secure = scheme == "https"
        val shownPort = if (port == -1) "" else ":$port"
        val path = uri.rawPath.orEmpty().ifEmpty { "/" } + (uri.rawQuery?.let { "?$it" } ?: "")
        return Ok("$scheme://$host$shownPort$path", host, if (port == -1) (if (secure) 443 else 80) else port, secure)
    }
}
