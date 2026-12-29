package local.neobrowser

import android.app.Activity
import android.app.Dialog
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.inputmethod.InputMethodManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.Toast
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.Executors
import org.json.JSONObject
import kotlin.math.roundToInt

class MainActivity : Activity(), Browser.Events {
    /** What the window is showing. */
    sealed interface Screen {
        data object Welcome : Screen
        data object Connecting : Screen
        data object Waiting : Screen
        data object Connected : Screen
        data class Certificate(val host: String, val fingerprint: String, val changed: Boolean) : Screen
        data class OtherProtocol(val address: String) : Screen
        data class Failed(val detail: String) : Screen
        data object Crashed : Screen
    }

    internal lateinit var store: Store
    internal lateinit var browser: Browser
    private lateinit var root: FrameLayout
    private lateinit var layout: LinearLayout
    private lateinit var barHolder: FrameLayout
    private lateinit var screenHolder: FrameLayout
    private lateinit var addressField: EditText
    private lateinit var ui: Ui

    var screen: Screen = Screen.Welcome
        private set
    private var fullScreen = false
    private var pageView: View? = null
    private var sheet: Dialog? = null
    private var refreshSheet: (() -> Unit)? = null
    private var fileRequest: ValueCallback<Array<Uri>>? = null

    private val main = Handler(Looper.getMainLooper())
    private val background = Executors.newCachedThreadPool()
    @Volatile private var attempt = 0
    private var retriedCrash = false
    @Volatile private var visible = false
    private var refreshPending = false
    private var lastTheme: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this)
        browser = Browser(this, store, this)

        barHolder = FrameLayout(this)
        screenHolder = FrameLayout(this).apply { isClickable = true }
        val stage = FrameLayout(this).apply {
            addView(browser.container, MATCH_PARENT, MATCH_PARENT)
            addView(screenHolder, MATCH_PARENT, MATCH_PARENT)
        }
        layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(barHolder, MATCH_PARENT, WRAP_CONTENT)
            addView(stage, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        }
        root = FrameLayout(this).apply { addView(layout, MATCH_PARENT, MATCH_PARENT) }
        window.setDecorFitsSystemWindows(false)
        root.setOnApplyWindowInsetsListener { _, insets ->
            val bars = if (fullScreen || pageView != null) 0 else WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()
            val edge = insets.getInsets(bars or WindowInsets.Type.ime())
            layout.setPadding(edge.left, edge.top, edge.right, edge.bottom)
            WindowInsets.CONSUMED
        }
        browser.container.addOnLayoutChangeListener { _, left, _, right, _, oldLeft, _, oldRight, _ ->
            if (right - left != oldRight - oldLeft) main.post(::fitPage)
        }
        setContentView(root)
        paint()
        browser.applyRules { runOnUiThread(::connect) }
    }

    override fun onStart() {
        super.onStart()
        visible = true
        main.post(themeCheck)
    }

    override fun onStop() {
        visible = false
        main.removeCallbacks(themeCheck)
        super.onStop()
    }

    override fun onDestroy() {
        attempt++
        main.removeCallbacksAndMessages(null)
        sheet?.dismiss()
        browser.destroy()
        background.shutdown() // Lets a file that's being saved finish.
        super.onDestroy()
    }

    // Folding, rotating and resizing keep the page exactly as it is.
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        sheet?.dismiss()
        paint()
    }

    @Deprecated("Still the way back works for this target version")
    override fun onBackPressed() {
        when {
            pageView != null -> browser.run("document.exitFullscreen()")
            browser.closePopup() -> Unit
            fullScreen -> setFullScreen(false)
            screen == Screen.Connected && browser.page.canGoBack() -> browser.page.goBack()
            // Leaving would lose what's on the page, so step aside instead.
            else -> moveTaskToBack(true)
        }
    }

    // ---- connecting --------------------------------------------------------

    /** Opens an address someone typed. Returns what's wrong with it, or null. */
    fun open(input: String): String? = when (val parsed = Address.parse(input)) {
        is Address.Bad -> parsed.reason
        is Address.Ok -> {
            store.address = parsed.url
            addressField.setText(parsed.url)
            hideKeyboard()
            connect()
            null
        }
    }

    private fun connect() {
        if (isDestroyed) return
        val target = Address.parse(store.address) as? Address.Ok ?: return show(Screen.Welcome)
        val current = ++attempt
        fun stale() = current != attempt || isDestroyed
        show(Screen.Connecting)
        background.execute {
            var waited = false
            // Doesn't knock while the app is in the background.
            while ((waited && !visible) || !isListening(target)) {
                if (stale()) return@execute
                if (!waited) runOnUiThread { if (!stale()) show(Screen.Waiting) }
                waited = true
                Thread.sleep(RETRY_MS)
            }
            val question = askAboutCertificate(target)
            runOnUiThread {
                if (stale()) return@runOnUiThread
                if (question != null) return@runOnUiThread show(question)
                if (waited) show(Screen.Connecting)
                browser.load(target)
            }
        }
    }

    private fun isListening(target: Address.Ok) = runCatching {
        Socket().use { it.connect(InetSocketAddress(target.host.removeSurrounding("[", "]"), target.port), 3000) }
    }.isSuccess

    private fun askAboutCertificate(target: Address.Ok): Screen.Certificate? {
        if (!target.secure || target.kind == HostKind.LOOPBACK) return null
        val seen = Certificates.read(target.host, target.port) ?: return null
        val trusted = store.trustedCertificate(target.host)
        if (seen.valid || trusted == seen.fingerprint) return null
        return Screen.Certificate(target.host, seen.fingerprint, changed = trusted != null)
    }

    override fun onPageShown() {
        if (screen != Screen.Connecting) return
        retriedCrash = false
        browser.page.clearHistory()
        fitPage()
        show(Screen.Connected)
    }

    override fun onPageFailed(description: String) {
        val address = store.address.orEmpty()
        when {
            RETRY.containsMatchIn(description) -> {
                show(Screen.Waiting)
                val current = attempt
                main.postDelayed({ if (current == attempt) connect() }, RETRY_MS)
            }
            OTHER_PROTOCOL.containsMatchIn(description) -> show(
                Screen.OtherProtocol(
                    if (address.startsWith("https:")) address.replaceFirst("https:", "http:") else address.replaceFirst("http:", "https:"),
                ),
            )
            else -> show(Screen.Failed(description))
        }
    }

    override fun onPageCrashed() {
        if (screen == Screen.Connecting && !retriedCrash) {
            retriedCrash = true
            connect()
        } else {
            show(Screen.Crashed)
        }
    }

    private fun reload() {
        if (screen == Screen.Connected) browser.page.reload() else connect()
    }

    // ---- looks -------------------------------------------------------------

    private val themeCheck = object : Runnable {
        override fun run() {
            if (screen == Screen.Connected) {
                browser.run(PageScripts.READ_THEME) { theme ->
                    // Seen twice in a row, so a colour that is fading isn't followed.
                    if (theme != null && theme == lastTheme && theme != store.theme && Palette.parse(theme) != null) {
                        store.theme = theme
                        paint()
                    }
                    lastTheme = theme
                }
            }
            main.postDelayed(this, THEME_CHECK_MS)
        }
    }

    private fun palette() = Palette.parse(store.theme) ?: run {
        val night = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        if (night == Configuration.UI_MODE_NIGHT_YES) Palette.DARK else Palette.LIGHT
    }

    private fun paint() {
        ui = Ui(this, palette())
        val palette = ui.palette
        root.setBackgroundColor(palette.background)
        browser.page.setBackgroundColor(palette.background)
        val dark = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
        window.insetsController?.setSystemBarsAppearance(if (palette.isDark) 0 else dark, dark)

        addressField = ui.addressField(store.address.orEmpty()) { typed ->
            val problem = open(typed)
            addressField.error = problem
            if (problem == null) addressField.clearFocus()
        }
        val bar = with(ui) {
            row(
                iconButton(R.drawable.ic_reload, "Reload", ::reload),
                addressField.apply { layoutParams = LinearLayout.LayoutParams(0, dp(40), 1f) },
                iconButton(R.drawable.ic_web, "Internet data", ::showWebSheet),
                iconButton(R.drawable.ic_menu, "Menu", ::showMenuSheet),
                gap = 0,
            )
        }
        bar.setPadding(ui.dp(2), ui.dp(2), ui.dp(2), ui.dp(2))
        barHolder.removeAllViews()
        barHolder.addView(ui.column(bar, ui.line()), MATCH_PARENT, WRAP_CONTENT)
        show(screen)
        refreshSheet?.invoke()
    }

    private fun show(next: Screen) {
        screen = next
        val connected = next == Screen.Connected
        // Covered, not hidden: Android never reports a hidden page as loaded.
        screenHolder.visibility = if (connected) View.GONE else View.VISIBLE
        screenHolder.setBackgroundColor(ui.palette.background)
        browser.container.importantForAccessibility =
            if (connected) View.IMPORTANT_FOR_ACCESSIBILITY_AUTO else View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        barHolder.visibility = if (fullScreen || next == Screen.Welcome) View.GONE else View.VISIBLE
        screenHolder.removeAllViews()
        if (connected) return

        val content = ui.column(*screenContent(next).toTypedArray(), gap = 12)
        val holder = FrameLayout(this).apply {
            setPadding(ui.dp(24), ui.dp(24), ui.dp(24), ui.dp(24))
            addView(content, FrameLayout.LayoutParams(minOf(resources.displayMetrics.widthPixels - ui.dp(48), ui.dp(460)), WRAP_CONTENT, Gravity.CENTER))
        }
        screenHolder.addView(
            ScrollView(this).apply {
                isFillViewport = true
                addView(holder, MATCH_PARENT, WRAP_CONTENT)
            },
            MATCH_PARENT, MATCH_PARENT,
        )
    }

    private fun screenContent(next: Screen): List<View> = with(ui) {
        val address = store.address.orEmpty()
        val change = { addressField.requestFocus(); showKeyboard(addressField) }
        when (next) {
            Screen.Connected -> emptyList()
            Screen.Welcome -> {
                val problem = text("", color = palette.text).apply {
                    visibility = View.GONE
                    accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
                }
                lateinit var field: EditText
                val go = {
                    val error = open(field.text.toString())
                    problem.text = error
                    problem.visibility = if (error == null) View.GONE else View.VISIBLE
                }
                field = addressField("https://") { go() }.apply {
                    setSelectAllOnFocus(false)
                    setSelection(text.length)
                    hint = "https://192.168.1.20:7868"
                    minHeight = dp(48)
                }
                listOf(
                    title("Where is Forge Neo running?"),
                    text("Enter your PC’s address and Forge’s port. For example:\nhttps://192.168.1.20:7868\n\nA Tailscale address works too, for when you’re away from home."),
                    field,
                    problem,
                    button("Connect", primary = true, onClick = go),
                    text(ON_THE_PC, 14f),
                )
            }
            Screen.Connecting -> listOf(progress(), title("Opening Forge Neo"), text(address))
            Screen.Waiting -> {
                val here = (Address.parse(address) as? Address.Ok)?.kind == HostKind.LOOPBACK
                listOf(
                    progress(),
                    title("Waiting for Forge Neo"),
                    text("Nothing is answering at $address yet. This connects by itself as soon as something does."),
                    text(if (here) "On a phone, localhost means the phone itself. Use your PC’s address instead, such as 192.168.1.20." else ON_THE_PC, 14f),
                    button("Change address", onClick = change),
                )
            }
            is Screen.Certificate -> listOf(
                title(if (next.changed) "This server’s certificate has changed" else "Trust this server’s certificate?"),
                text(
                    if (next.changed) "${next.host} is using a different certificate from the one you trusted. If you didn’t replace it, don’t continue."
                    else "${next.host} made its own certificate, so nobody else vouches for it. That’s normal for your own PC. Continue only if this is it.",
                ),
                text(next.fingerprint, 12f).apply { setTextIsSelectable(true) },
                button("Trust and connect", primary = !next.changed) {
                    store.trustCertificate(next.host, next.fingerprint)
                    connect()
                },
                button("Change address", onClick = change),
            )
            is Screen.OtherProtocol -> listOf(
                title("Forge Neo closed the connection"),
                text("Something is running at $address, but it may use ${next.address.substringBefore(':')} instead."),
                button("Use ${next.address}", primary = true) { open(next.address) },
                button("Try again") { connect() },
            )
            Screen.Crashed -> listOf(
                title("The page stopped working"),
                text("Forge Neo itself may still be running. Reload to reconnect to it."),
                button("Reload", primary = true) { connect() },
            )
            is Screen.Failed -> listOf(
                title("Forge Neo couldn’t be opened"),
                text("Opening $address failed: ${next.detail}"),
                button("Try again", primary = true) { connect() },
                button("Change address", onClick = change),
            )
        }
    }

    private fun progress() = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
        isIndeterminate = true
        indeterminateTintList = ColorStateList.valueOf(ui.palette.accent)
    }

    private fun setFullScreen(on: Boolean) {
        fullScreen = on
        applyFullScreen()
        if (on) toast("Go back to leave full screen")
    }

    private fun applyFullScreen() {
        val hidden = fullScreen || pageView != null
        window.insetsController?.apply {
            systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            if (hidden) hide(WindowInsets.Type.systemBars()) else show(WindowInsets.Type.systemBars())
        }
        barHolder.visibility = if (fullScreen || screen == Screen.Welcome) View.GONE else View.VISIBLE
        root.requestApplyInsets()
    }

    override fun onFullScreenView(view: View?) {
        pageView?.let(root::removeView)
        pageView = view
        view?.let {
            it.setBackgroundColor(Color.BLACK)
            root.addView(it, MATCH_PARENT, MATCH_PARENT)
        }
        applyFullScreen()
    }

    private fun fitPage() {
        val size = store.pageSize
        val width = browser.container.width / resources.displayMetrics.density
        if (width > 0) browser.run(PageScripts.fitWidth(if (size == 100) null else (width * 100 / size).roundToInt()))
    }

    // ---- panels ------------------------------------------------------------

    private fun openSheet(content: () -> View) {
        sheet?.dismiss()
        hideKeyboard()
        val holder = FrameLayout(this)
        val fill = {
            val edge = ui.dp(16)
            holder.background = ui.box(ui.palette.background, ui.palette.line, 16)
            holder.setPadding(edge, edge, edge, edge)
            holder.removeAllViews()
            holder.addView(content())
        }
        fill()
        refreshSheet = fill
        sheet = ui.sheet(holder).apply {
            setOnDismissListener { refreshSheet = null }
            show()
        }
    }

    override fun onTraffic() {
        if (refreshPending || refreshSheet == null) return
        refreshPending = true
        main.postDelayed({ refreshPending = false; refreshSheet?.invoke() }, 500)
    }

    private fun changeRules(change: () -> Unit) {
        change()
        browser.applyRules()
        refreshSheet?.invoke()
    }

    private fun showWebSheet() = openSheet {
        with(ui) {
            val blocked = store.blocked
            val seen = browser.sites
            val rows = (blocked + seen.keys).sorted().map { host ->
                val count = seen[host]
                val detail = when {
                    count == null -> if (host in blocked) "Always blocked" else "Allowed"
                    else -> listOfNotNull(
                        "${count.allowed} loaded".takeIf { count.allowed > 0 },
                        "${count.blocked} blocked".takeIf { count.blocked > 0 },
                    ).joinToString()
                }
                val isBlocked = host in blocked
                val action = button(if (isBlocked) "Allow" else "Block", small = true) {
                    changeRules { store.blocked = if (isBlocked) blocked - host else blocked + host }
                }
                action.contentDescription = "${action.text} $host"
                row(column(text(host, 15f, palette.text), text(detail, 13f)).wide(), action)
            }
            column(
                title("Internet data", 20f),
                choice("Forge Neo can load web data", "For things like CivitAI previews and LoRA details.", store.webData) {
                    changeRules { store.webData = true }
                },
                choice("Local only", "The page can’t reach the internet at all.", !store.webData) {
                    changeRules { store.webData = false }
                },
                text("Sites since you opened the app", 14f, palette.text, bold = true),
                *rows.toTypedArray(),
                text("This covers the page only. Forge Neo on your PC downloads models and extensions separately.", 13f),
                gap = 8,
            )
        }
    }

    private fun showMenuSheet() = openSheet {
        with(ui) {
            fun size(step: Int) {
                store.pageSize += step
                fitPage()
                refreshSheet?.invoke()
            }
            fun act(action: () -> Unit) = { sheet?.dismiss(); action() }
            column(
                row(
                    column(text("Page size", 16f, palette.text), text("Smaller fits more on the screen.", 13f)).wide(),
                    button("−", small = true) { size(-10) }.apply { contentDescription = "Smaller"; minWidth = dp(48) },
                    text("${store.pageSize}%", 15f, palette.text).apply { gravity = Gravity.CENTER; minWidth = dp(48) },
                    button("+", small = true) { size(10) }.apply { contentDescription = "Larger"; minWidth = dp(48) },
                    gap = 4,
                ).apply { setPadding(dp(8), 0, 0, dp(8)) },
                item("Full screen", act { setFullScreen(true) }),
                item("Reload", act(::reload)),
                item("Clear saved browser data…", act(::askToClear)),
                text("Neo Browser ${BuildConfig.VERSION_NAME}, ${engine()}", 13f).apply { setPadding(dp(8), dp(8), dp(8), 0) },
            )
        }
    }

    private fun engine() = WebView.getCurrentWebViewPackage()
        ?.let { "Chromium ${it.versionName?.substringBefore(' ')}" } ?: "no web engine found"

    /** A question, with what can be done about it. Dismissing it does nothing. */
    private fun ask(title: String, message: String?, vararg actions: Pair<String, () -> Unit>) = openSheet {
        with(ui) {
            val buttons = actions.map { (label, action) -> button(label) { sheet?.dismiss(); action() } }
            column(title(title, 20f), *listOfNotNull(message?.let { text(it) }).toTypedArray(), *buttons.toTypedArray(), gap = 10)
        }
    }

    private fun askToClear() = ask(
        "Clear everything Forge Neo has saved in this app?",
        "This removes sign-ins and page preferences kept by the app. Your images, models and Forge’s own settings are not touched.",
        "Clear" to { browser.clearData(); connect() },
        "Cancel" to {},
    )

    // ---- things the page asks for ------------------------------------------

    override fun onWebLink(url: String) = ask(
        "This link goes to the internet",
        "${url.take(300)}\n\nNeo Browser only opens pages on your own network.",
        "Copy link" to { copy(url) },
        "Open in my usual browser" to { openElsewhere(url) },
        "Cancel" to {},
    )

    private fun openElsewhere(url: String) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) {
            toast("No browser is installed")
        }
    }

    override fun onLinkHeld(url: String) = copy(url)

    override fun onImageHeld(url: String) = ask(
        "Image", null,
        "Save image" to { onSave(url, null, "image/png") },
        "Share image" to { save(url, null, "image/png", ::share) },
    )

    override fun onSave(url: String, disposition: String?, mime: String?) =
        save(url, disposition, mime) { toast("Saved to ${it.folder}") }

    private fun save(url: String, disposition: String?, mime: String?, done: (Saver.Saved) -> Unit) {
        if (url.startsWith("blob:")) return browser.run(PageScripts.sendBlob(JSONObject.quote(url)))
        toast("Saving…")
        background.execute {
            val result = runCatching { Saver(applicationContext, store).save(url, disposition, mime) }
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                result.onSuccess(done).onFailure { toast("Couldn’t save the file. ${it.message.orEmpty()}") }
            }
        }
    }

    private fun share(saved: Saver.Saved) {
        val send = Intent(Intent.ACTION_SEND).setType(saved.mime).putExtra(Intent.EXTRA_STREAM, saved.uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        startActivity(Intent.createChooser(send, null))
    }

    override fun onChooseFile(params: WebChromeClient.FileChooserParams, done: ValueCallback<Array<Uri>>) {
        fileRequest?.onReceiveValue(null)
        fileRequest = done
        // Pages may ask by extension (".png"), which Android's picker doesn't know.
        val types = params.acceptTypes.filter { it.contains('/') }
        val pick = Intent(Intent.ACTION_GET_CONTENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(types.singleOrNull() ?: "*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE)
        if (types.size > 1) pick.putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
        try {
            startActivityForResult(pick, CHOOSE_FILE)
        } catch (_: ActivityNotFoundException) {
            fileRequest = null
            done.onReceiveValue(null)
            toast("No app can choose files")
        }
    }

    @Deprecated("Avoids a library for one call")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != CHOOSE_FILE) return super.onActivityResult(requestCode, resultCode, data)
        val clip = data?.clipData
        val chosen = when {
            resultCode != RESULT_OK -> null
            clip != null -> Array(clip.itemCount) { clip.getItemAt(it).uri }
            else -> data?.data?.let { arrayOf(it) }
        }
        fileRequest?.onReceiveValue(chosen)
        fileRequest = null
    }

    // ---- small helpers -----------------------------------------------------

    private fun copy(text: String) {
        getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("Link", text))
        toast("Link copied")
    }

    private fun toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_SHORT).show()

    private fun showKeyboard(view: View) {
        getSystemService(InputMethodManager::class.java)?.showSoftInput(view, 0)
    }

    private fun hideKeyboard() {
        getSystemService(InputMethodManager::class.java)?.hideSoftInputFromWindow(root.windowToken, 0)
    }

    private companion object {
        const val RETRY_MS = 1500L
        const val THEME_CHECK_MS = 750L
        const val CHOOSE_FILE = 1
        const val ON_THE_PC = "On the PC, Forge Neo needs --listen in its start-up options, and Windows Firewall must allow Python on private networks."

        /** Forge is still starting, has stopped, or the network dropped. */
        val RETRY = Regex("ERR_(CONNECTION_REFUSED|CONNECTION_FAILED|CONNECTION_TIMED_OUT|TIMED_OUT|ADDRESS_UNREACHABLE|INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED)")

        /** Usually an https address answered by an http server, or the other way round. */
        val OTHER_PROTOCOL = Regex("ERR_(SSL_PROTOCOL_ERROR|EMPTY_RESPONSE|CONNECTION_RESET|CONNECTION_CLOSED|INVALID_HTTP_RESPONSE)")
    }
}
