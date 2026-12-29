package local.neobrowser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RulesTest {
    private fun url(input: String) = (Address.parse(input) as? Address.Ok)?.url

    @Test fun `addresses are read the way people type them`() {
        mapOf(
            "192.168.1.20:7868" to "https://192.168.1.20:7868/",
            " https://192.168.1.20:7868 " to "https://192.168.1.20:7868/",
            "http://my-pc:7860/" to "http://my-pc:7860/",
            "MY_PC:7868" to "https://my_pc:7868/",
            "https://pc.tail1234.ts.net:7868/forge/?__theme=dark" to "https://pc.tail1234.ts.net:7868/forge/?__theme=dark",
            "https://user:pass@10.0.0.5:7868" to "https://10.0.0.5:7868/",
            "https://[fd00::5]:7868" to "https://[fd00::5]:7868/",
            "pc.local" to "https://pc.local/",
        ).forEach { (input, expected) -> assertEquals(input, expected, url(input)) }
        val parsed = Address.parse("https://192.168.1.20:7868/forge") as Address.Ok
        assertEquals("https://192.168.1.20:7868", parsed.origin)
        assertEquals(7868, parsed.port)
        assertEquals(443, (Address.parse("https://pc.local") as Address.Ok).port)
    }

    @Test fun `internet addresses, other schemes and nonsense are refused`() {
        listOf(
            "", "   ", "https://civitai.com", "8.8.8.8:7868", "file:///sdcard/x", "javascript://localhost/%0aalert(1)",
            "https://", "https://192.168.1.20:99999", "https://192.168.1.20:0", "0.0.0.0:7868", "https://a b", "https://192.168.1.20:x",
        ).forEach { assertTrue(it, Address.parse(it) is Address.Bad) }
    }

    @Test fun `lookalike hosts are not mistaken for local ones`() {
        val expected = mapOf(
            HostKind.LOOPBACK to listOf("localhost", "LOCALHOST.", "127.5.5.5", "[::1]", "[::ffff:127.0.0.1]"),
            HostKind.LAN to listOf("10.0.0.1", "172.31.0.1", "192.168.0.9", "100.64.0.1", "100.127.9.9", "my-pc", "pc.local", "pc.x.ts.net", "[fd00::1]", "[fe80::1]"),
            HostKind.PUBLIC to listOf(
                "172.32.0.1", "192.169.0.1", "100.63.0.1", "100.128.0.1", "localhost.evil.com", "127.0.0.1.evil.com",
                "evil-localhost.com", "10.evil.com", "ts.net.evil.com", "[2001:db8::1]", "[::ffff:8.8.8.8]", "",
                "134744072", "0x08080808", "8.8.2056", "010.0.0.1", "10.0.0.0x1", "10.0.0.999", "a b",
            ),
        )
        for ((kind, hosts) in expected) for (host in hosts) assertEquals(host, kind, Address.hostKind(host))
    }

    @Test fun `the page may load web data, but internet pages never open`() {
        fun ask(url: String, webData: Boolean = true, isPage: Boolean = false) =
            Policy.decide(url, isPage, webData, Policy.DEFAULT_BLOCKED)

        assertEquals(Policy.Verdict(true, "civitai.com"), ask("https://civitai.com/api/v1/models?q=a b|c"))
        assertEquals(Policy.Verdict(false, "civitai.com"), ask("https://civitai.com/", isPage = true))
        assertEquals(Policy.Verdict(false, "fonts.gstatic.com"), ask("https://fonts.gstatic.com/x.woff2"))
        assertFalse(ask("file:///data/data/local.neobrowser/x").allow)
        assertFalse(ask("content://media/1").allow)
        assertEquals(Policy.Verdict(false, "evil.com"), ask("https://localhost@evil.com/", webData = false))

        assertFalse(ask("https://civitai.com/api", webData = false).allow)
        assertFalse(ask("wss://civitai.com/", webData = false).allow)
        assertEquals(Policy.Verdict(true), ask("https://192.168.1.20:7868/file=C:\\out put\\a.png", webData = false))
        assertTrue(ask("blob:https://192.168.1.20:7868/1", webData = false).allow)
    }

    @Test fun `only local pages can be opened`() {
        listOf("https://192.168.1.20:7868/file=a.png", "blob:https://pc.local:7868/1", "about:blank").forEach { assertTrue(it, Policy.canOpenPage(it)) }
        listOf("https://civitai.com", "blob:https://civitai.com/1", "file:///x", "intent://x", "javascript:1", "x").forEach { assertFalse(it, Policy.canOpenPage(it)) }
        assertTrue(Policy.isWebLink("https://civitai.com/models/1"))
        assertFalse(Policy.isWebLink("intent://civitai.com"))
    }
}
