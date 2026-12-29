package local.neobrowser

import android.content.Context
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeNotNull
import org.junit.Test
import org.junit.runner.RunWith

/** Opens a real Forge Neo, when the test run is given the address of one ("-e forge https://..."). */
@RunWith(AndroidJUnit4::class)
class RealForgeTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    private lateinit var app: ActivityScenario<MainActivity>
    private var tapAt = 0 to 0

    @Test fun showsForgeNeo() {
        val address = InstrumentationRegistry.getArguments().getString("forge")
        assumeNotNull(address)
        context.getSharedPreferences("neo", Context.MODE_PRIVATE).edit().clear().commit()
        val store = Store(context)
        store.address = (Address.parse(address) as Address.Ok).url

        app = ActivityScenario.launch(MainActivity::class.java)
        device.wait(Until.findObject(By.text("Trust and connect")), 20_000).click()
        until("Forge to load") { js("!!document.querySelector('#txt2img_prompt textarea')") == "true" }
        until("Forge's colours") { store.theme != null }
        shot("forge-1")

        // A real touch and real key presses.
        tap("#txt2img_prompt textarea")
        Thread.sleep(1500)
        shot("forge-keyboard")
        // The app reads the page now and then for its colours. That must never cost a letter.
        val seen = mutableListOf<String>()
        fun value() = js("document.querySelector('#txt2img_prompt textarea').value").also(seen::add)
        for (word in listOf("one", "red", "fox", "in", "deep", "snow")) {
            device.executeShellCommand("input text $word%s")
            repeat(5) { value() }
        }
        Thread.sleep(1000)
        shot("forge-typed")
        assertEquals("$seen", "\"one red fox in deep snow \"", value())
        js("document.activeElement.blur()")

        for (tab in listOf("img2img", "Settings", "txt2img")) {
            js("[...document.querySelectorAll('#tabs > .tab-nav button')].find((b) => b.textContent.trim() === '$tab').click()")
            Thread.sleep(1500)
            shot("forge-$tab")
        }
        // Forge's server answers through the page, not just the first load.
        val before = js("document.querySelector('#txt2img_steps input').value")
        js("(() => { const i = document.querySelector('#txt2img_steps input'); i.value = 7; i.dispatchEvent(new Event('input', { bubbles: true })); })()")
        assertTrue(before != "\"7\"")
        assertEquals("\"7\"", js("document.querySelector('#txt2img_steps input').value"))

        store.pageSize = 70
        app.onActivity { it.recreate() }
        until("Forge to load again") { js("!!document.querySelector('#txt2img_prompt textarea')") == "true" }
        Thread.sleep(2000)
        assertEquals("true", js("Math.abs(visualViewport.width - document.documentElement.clientWidth) < 2 && document.documentElement.scrollWidth <= innerWidth"))
        shot("forge-70-percent")
        app.close()
    }

    private fun tap(selector: String) {
        val (x, y) = js("(() => { const r = document.querySelector('$selector').getBoundingClientRect(); return (r.x + r.width / 2) + ',' + (r.y + r.height / 2); })()")
            .trim('"').split(',').map(String::toDouble)
        app.onActivity {
            val corner = IntArray(2).also(it.browser.page::getLocationOnScreen)
            val density = it.resources.displayMetrics.density
            tapAt = (corner[0] + x * density).toInt() to (corner[1] + y * density).toInt()
        }
        device.click(tapAt.first, tapAt.second)
    }

    private fun js(script: String): String {
        val done = CountDownLatch(1)
        var result = "null"
        app.onActivity { it.browser.run(script) { value -> result = value ?: "null"; done.countDown() } }
        assertTrue("The page answered", done.await(30, TimeUnit.SECONDS))
        return result
    }

    private fun until(what: String, check: () -> Boolean) {
        val end = System.currentTimeMillis() + 90_000
        while (!check()) {
            assertTrue("Timed out waiting for $what", System.currentTimeMillis() < end)
            Thread.sleep(300)
        }
    }

    private fun shot(name: String) {
        Thread.sleep(1200)
        device.executeShellCommand("screencap -p /sdcard/neo-$name.png")
    }
}
