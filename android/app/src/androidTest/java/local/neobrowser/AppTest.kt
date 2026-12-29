package local.neobrowser

import android.content.Context
import android.provider.MediaStore
import android.webkit.CookieManager
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.regex.Pattern
import kotlin.concurrent.thread
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** Drives the real app on a device, against a small stand-in for Forge Neo running beside it. */
@RunWith(AndroidJUnit4::class)
class AppTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    private val store = Store(context)
    private val servers = mutableListOf<MockWebServer>()
    private var app: ActivityScenario<MainActivity>? = null

    /** The device's own address on its network, which the app treats like a PC at home. */
    private val lan = NetworkInterface.getNetworkInterfaces().asSequence()
        .flatMap { it.inetAddresses.asSequence() }
        .filterIsInstance<Inet4Address>().first { it.isSiteLocalAddress }.hostAddress!!

    private val png = android.util.Base64.decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", 0,
    )

    @Before fun reset() {
        context.getSharedPreferences("neo", Context.MODE_PRIVATE).edit().clear().commit()
    }

    @After fun close() {
        app?.close()
        servers.forEach { runCatching { it.shutdown() } }
    }

    @Test fun connectsToAComputerOnTheNetwork() {
        val server = forge(secure = true)
        val address = "https://$lan:${server.port}/"
        launch()
        assertNotNull(see("Where is Forge Neo running?"))
        shot("1-welcome")

        val field = device.findObject(By.desc("Forge Neo address"))
        field.text = "https://civitai.com"
        device.findObject(By.text("Connect")).click()
        assertNotNull(see(Pattern.compile("civitai.com is on the internet.*")))
        field.text = address
        device.findObject(By.text("Connect")).click()

        // A certificate made at home is asked about once, before anything is sent.
        val trust = see("Trust and connect")
        assertEquals(0, server.requestCount)
        shot("2-certificate")
        trust!!.click()
        waitFor("the page") { screen() == MainActivity.Screen.Connected }

        waitFor("Forge's colours") { store.theme?.contains("#010203") == true }
        assertEquals("true", js("document.adoptedStyleSheets.length === 1 && innerWidth === document.documentElement.clientWidth"))
        val sent = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("GET / HTTP/1.1", sent.requestLine)
        assertTrue(sent.getHeader("User-Agent")!!, "; wv" !in sent.getHeader("User-Agent")!!)
        shot("3-connected")

        // Typing goes to the page.
        see(Pattern.compile("a red fox"))!!.click()
        Thread.sleep(1000)
        device.executeShellCommand("input text zz")
        waitFor("the typed text") { "zz" in js("document.querySelector('textarea').value") }

        // Opening it again goes straight in.
        app!!.recreate()
        waitFor("the page again") { screen() == MainActivity.Screen.Connected }
    }

    @Test fun aReplacedCertificateIsNotAccepted() {
        val server = forge(secure = true)
        store.trustCertificate(lan, "sha256/somethingElse")
        launch("https://$lan:${server.port}")
        assertNotNull(see("This server’s certificate has changed"))
        assertEquals(0, server.requestCount)
    }

    @Test fun waitsForForgeAndConnectsByItself() {
        val port = ServerSocket(0).use { it.localPort }
        launch("http://$lan:$port")
        assertNotNull(see("Waiting for Forge Neo"))
        shot("4-waiting")
        forge(port = port)
        waitFor("the page") { screen() == MainActivity.Screen.Connected }
    }

    @Test fun canBeClosedWhileWaiting() {
        val port = ServerSocket(0).use { it.localPort }
        launch("http://$lan:$port")
        assertNotNull(see("Waiting for Forge Neo"))
        app!!.close()
        Thread.sleep(3000) // A crash here would end the whole test run.
    }

    @Test fun aWrongProtocolIsExplained() {
        // Answers like Forge's own server: at once, even when it can't read the request.
        ServerSocket(0).use { server ->
            thread {
                while (true) {
                    val client = runCatching { server.accept() }.getOrNull() ?: break
                    thread {
                        runCatching {
                            client.use {
                                val encrypted = it.getInputStream().read() == 0x16
                                val answer = if (encrypted) "HTTP/1.1 400 Bad Request\r\n\r\n"
                                else "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${PAGE.length}\r\nConnection: close\r\n\r\n$PAGE"
                                it.getOutputStream().write(answer.toByteArray())
                                Thread.sleep(300)
                            }
                        }
                    }
                }
            }
            launch("https://$lan:${server.localPort}")
            see("Use http://$lan:${server.localPort}/")!!.click()
            waitFor("the page") { screen() == MainActivity.Screen.Connected }
        }
    }

    @Test fun pageSizeFitsMoreOnTheScreen() {
        val server = forge()
        launch("http://$lan:${server.port}")
        waitFor("the page") { screen() == MainActivity.Screen.Connected }
        val normal = js("document.documentElement.clientWidth").toDouble()
        press("Menu")
        // The panel follows Forge's colours even when they arrive while it's open.
        waitFor("Forge's colours") { store.theme != null }
        shot("5-menu-recoloured")
        for (size in listOf("90%", "80%", "70%")) {
            press("Smaller")
            assertNotNull(see(size))
        }
        waitFor("a wider page") { js("document.documentElement.clientWidth").toDouble() > normal * 1.35 }
        waitFor("all of it to fit") { js("Math.abs(visualViewport.width - document.documentElement.clientWidth) < 2") == "true" }
        shot("5-menu")
        assertEquals(70, store.pageSize)
    }

    /** Checks what really leaves the device, by counting connections at the far end. */
    @Test fun webDataRulesHoldForEveryKindOfConnection() {
        // A public name that leads back to this device, so no real site is contacted.
        val name = "$lan.nip.io"
        assumeTrue("nip.io is reachable", runCatching { InetAddress.getByName(name) }.isSuccess)
        val server = forge()

        fun arrivals(): List<String> {
            val lines = CopyOnWriteArrayList<String>()
            ServerSocket(0).use { spy ->
                thread {
                    while (true) {
                        val client = runCatching { spy.accept() }.getOrNull() ?: break
                        lines += "connection"
                        thread {
                            runCatching {
                                client.soTimeout = 3000
                                client.getInputStream().bufferedReader().lineSequence().takeWhile { it.isNotEmpty() }.forEach(lines::add)
                                client.close()
                            }
                        }
                    }
                }
                val at = "$name:${spy.localPort}"
                js(
                    """(() => {
                        const link = document.createElement('link');
                        link.rel = 'preconnect'; link.href = 'http://$at'; document.head.append(link);
                        new Image().src = 'http://$at/image';
                        fetch('http://$at/fetch').catch(() => {});
                        new WebSocket('ws://$at/socket');
                    })()""",
                )
                Thread.sleep(5000)
            }
            return lines
        }

        launch("http://$lan:${server.port}")
        waitFor("the page") { screen() == MainActivity.Screen.Connected }
        val open = arrivals()
        assertTrue("$open", open.any { it.startsWith("GET /fetch") } && open.any { it.startsWith("GET /socket") })
        assertTrue("$open", open.none { it.startsWith("Referer") || it.startsWith("Cookie") })

        rules { store.blocked = setOf(name) }
        assertEquals(emptyList<String>(), arrivals())
        press("Internet data")
        assertNotNull(see(name))
        shot("6-internet-data")
        device.pressBack()

        rules { store.blocked = emptySet(); store.webData = false }
        assertEquals(emptyList<String>(), arrivals())
        assertEquals("\"complete\"", js("document.readyState"))
    }

    @Test fun savesPicturesAndOffersInternetLinks() {
        val server = forge(secure = true)
        val address = "https://$lan:${server.port}"
        store.trustCertificate(lan, Certificates.read(lan, server.port)!!.fingerprint)
        launch(address)
        waitFor("the page") { screen() == MainActivity.Screen.Connected }
        CookieManager.getInstance().setCookie(address, "access-token=yes")

        val saved = Saver(context, store).save("$address/file=C:%5Cout%20put%5C00001-7.png")
        context.contentResolver.query(saved.uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)!!.use {
            assertTrue(it.moveToFirst())
            assertEquals("00001-7.png", it.getString(0))
        }
        assertEquals(png.size, context.contentResolver.openInputStream(saved.uri)!!.use { it.readBytes() }.size)
        context.contentResolver.delete(saved.uri, null, null)

        val before = savedCount()
        js("document.querySelector('#made').click()")
        waitFor("the file the page made") { savedCount() == before + 1 }

        see("Model page")!!.click()
        assertNotNull(see("This link goes to the internet"))
        shot("7-link")
        device.pressBack()
        assertEquals(MainActivity.Screen.Connected, screen())
        assertEquals("An empty window was left over the page", 0, popups())

        // A picture opened in its own window stays until Back closes it.
        js("(() => { const a = document.createElement('a'); a.href = '/file=x.png'; a.target = '_blank'; a.textContent = 'Picture'; document.querySelector('.gradio-container').prepend(a); })()")
        see("Picture")!!.click()
        waitFor("the picture's window") { popups() == 1 }
        shot("8-picture")
        assertEquals(1, popups())
        device.pressBack()
        waitFor("it to close") { popups() == 0 }
    }

    // ---- helpers -----------------------------------------------------------

    private fun savedCount() = context.contentResolver.query(
        MediaStore.Downloads.EXTERNAL_CONTENT_URI, arrayOf(MediaStore.MediaColumns._ID),
        "${MediaStore.MediaColumns.RELATIVE_PATH} LIKE ?", arrayOf("%Neo Browser%"), null,
    )!!.use { it.count }

    private fun launch(address: String? = null) {
        if (address != null) store.address = (Address.parse(address) as Address.Ok).url
        app = ActivityScenario.launch(MainActivity::class.java)
    }

    private fun rules(change: () -> Unit) {
        change()
        val done = CountDownLatch(1)
        app!!.onActivity { it.browser.applyRules(done::countDown) }
        assertTrue(done.await(5, TimeUnit.SECONDS))
    }

    private fun popups(): Int {
        var count = -1
        app!!.onActivity { count = it.browser.openPopups }
        return count
    }

    private fun screen(): MainActivity.Screen {
        lateinit var current: MainActivity.Screen
        app!!.onActivity { current = it.screen }
        return current
    }

    private fun js(script: String): String {
        val done = CountDownLatch(1)
        var result = "null"
        app!!.onActivity { it.browser.run(script) { value -> result = value ?: "null"; done.countDown() } }
        assertTrue("The page answered", done.await(10, TimeUnit.SECONDS))
        return result
    }

    /** Tries again when the button is redrawn just as it's pressed. */
    private fun press(description: String) {
        repeat(5) {
            try {
                return device.wait(Until.findObject(By.desc(description)), 5000).click()
            } catch (_: StaleObjectException) {
                Thread.sleep(300)
            }
        }
        throw AssertionError("$description could not be pressed")
    }

    private fun see(text: String) = device.wait(Until.findObject(By.text(text)), 15_000)
    private fun see(text: Pattern) = device.wait(Until.findObject(By.text(text)), 15_000)

    private fun waitFor(what: String, check: () -> Boolean) {
        val end = System.currentTimeMillis() + 20_000
        while (!check()) {
            assertTrue("Timed out waiting for $what (${screen()})", System.currentTimeMillis() < end)
            Thread.sleep(150)
        }
    }

    private fun shot(name: String) {
        Thread.sleep(1200)
        device.executeShellCommand("screencap -p /sdcard/neo-$name.png")
    }

    private fun forge(secure: Boolean = false, port: Int = 0) = MockWebServer().apply {
        if (secure) {
            val own = HeldCertificate.Builder().commonName("localhost").addSubjectAlternativeName("localhost").build()
            useHttps(HandshakeCertificates.Builder().heldCertificate(own).build().sslSocketFactory(), false)
        }
        dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) = when {
                request.path == "/" -> MockResponse().setHeader("Content-Type", "text/html; charset=utf-8").setBody(PAGE)
                request.path!!.startsWith("/file=") && request.getHeader("Cookie") == "access-token=yes" ->
                    MockResponse().setHeader("Content-Type", "image/png").setBody(Buffer().write(png))
                else -> MockResponse().setResponseCode(404)
            }
        }
        start(InetAddress.getByName("0.0.0.0"), port)
        servers += this
    }

    private companion object {
        const val PAGE = """<!doctype html><html><head><title>Forge</title>
            <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no">
            <style>body { margin: 0; background: #fff } gradio-app { display: block; background: #010203 } .gradio-container { color: #eee; min-height: 3000px;
            --color-accent: #40a0ff; --border-color-primary: #334455; padding: 16px; font: 16px sans-serif }
            textarea { background: #0a0b0c; color: #eee; width: 100% } a { display: block; padding: 24px 0; color: #40a0ff }</style></head>
            <body><gradio-app><div class="gradio-container"><div id="txt2img_prompt"><textarea>a red fox</textarea></div>
            <a href="https://civitai.com/models/1" target="_blank">Model page</a><a id="made" download="x.json">Export</a></div></gradio-app>
            <script>made.href = URL.createObjectURL(new Blob(['{"a":1}'], { type: 'application/json' }));</script></body></html>"""
    }
}
