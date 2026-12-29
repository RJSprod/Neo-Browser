package local.neobrowser

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.net.Uri
import android.net.http.SslError
import android.os.Message
import android.view.View
import android.view.ViewGroup.LayoutParams
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.ScriptHandler
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONObject

/** The Forge page, any windows it opens, and the privacy rules they run under. */
@SuppressLint("SetJavaScriptEnabled")
class Browser(private val activity: Activity, private val store: Store, private val events: Events) {
    interface Events {
        fun onPageShown()
        fun onPageFailed(description: String)
        fun onPageCrashed()
        fun onTraffic()
        fun onWebLink(url: String)
        fun onSave(url: String, disposition: String?, mime: String?)
        fun onImageHeld(url: String)
        fun onLinkHeld(url: String)
        fun onChooseFile(params: WebChromeClient.FileChooserParams, done: ValueCallback<Array<Uri>>)
        fun onFullScreenView(view: View?)
    }

    class Count(val allowed: Int, val blocked: Int)

    val container = FrameLayout(activity)
    var page: WebView = newPage()
        private set
    private val popups = ArrayDeque<WebView>()
    private val usedPopups = mutableSetOf<WebView>()

    /** Windows the page opened that are still there. */
    val openPopups get() = popups.size

    private var startScript: ScriptHandler? = null
    private var failed = false
    private var host: String? = null

    // Read by WebView's own threads.
    @Volatile private var webData = store.webData
    @Volatile private var blocked = store.blocked
    private val traffic = ConcurrentHashMap<String, Count>()

    /** Internet sites the page asked for since the app started. Never written to storage. */
    val sites: Map<String, Count> get() = traffic

    fun load(address: Address.Ok) {
        failed = false
        host = address.host
        closePopups()
        prepare(page, address)
        page.loadUrl(address.url)
    }

    private fun prepare(view: WebView, address: Address.Ok) {
        val origins = setOf(address.origin)
        startScript?.remove()
        startScript = null
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            startScript = WebViewCompat.addDocumentStartJavaScript(view, PageScripts.START, origins)
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.removeWebMessageListener(view, PageScripts.SAVE_CHANNEL)
            WebViewCompat.addWebMessageListener(view, PageScripts.SAVE_CHANNEL, origins) { _, message, _, isMainFrame, _ ->
                val data = message.data
                if (isMainFrame && data != null && data.startsWith("data:")) events.onSave(data, null, null)
            }
        }
    }

    fun run(script: String, done: (String?) -> Unit = {}) = page.evaluateJavascript(script) { done(it.takeIf { r -> r != "null" }) }

    /**
     * Applies the web data rules, then calls [done]. Blocked sites are also sent to
     * a proxy that doesn't exist, because WebSockets and connections opened ahead
     * of time never reach shouldInterceptRequest.
     */
    fun applyRules(done: () -> Unit = {}) {
        webData = store.webData
        blocked = store.blocked
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) return done()
        val controller = ProxyController.getInstance()
        val direct = Runnable::run
        if (!webData) {
            val config = ProxyConfig.Builder().addProxyRule(Policy.DEAD_PROXY).bypassSimpleHostnames()
            Policy.LOCAL_NETWORKS.forEach(config::addBypassRule)
            controller.setProxyOverride(config.build(), direct, done)
        } else if (blocked.isNotEmpty() && WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE_REVERSE_BYPASS)) {
            val config = ProxyConfig.Builder().addProxyRule(Policy.DEAD_PROXY).setReverseBypassEnabled(true)
            blocked.forEach(config::addBypassRule)
            controller.setProxyOverride(config.build(), direct, done)
        } else {
            controller.clearProxyOverride(direct, done)
        }
    }

    /** A window opened only for a download or an internet link has nothing to show. */
    private fun closeIfEmpty(view: WebView) {
        if (view in popups && view !in usedPopups) view.post { closePopup(view) }
    }

    private fun closePopup(view: WebView) {
        if (!popups.remove(view)) return
        usedPopups.remove(view)
        container.removeView(view)
        view.destroy()
    }

    /** Closes the newest window the page opened. Returns false if there was none. */
    fun closePopup(): Boolean {
        closePopup(popups.lastOrNull() ?: return false)
        return true
    }

    private fun closePopups() {
        while (closePopup()) Unit
    }

    fun clearData() {
        CookieManager.getInstance().removeAllCookies(null)
        WebStorage.getInstance().deleteAllData()
        page.clearCache(true)
    }

    fun destroy() {
        closePopups()
        container.removeAllViews()
        page.destroy()
    }

    private fun newPage(): WebView = WebView(activity).also { view ->
        container.addView(view, LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
        view.isVerticalScrollBarEnabled = false
        view.isHorizontalScrollBarEnabled = false
        view.overScrollMode = View.OVER_SCROLL_NEVER
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            safeBrowsingEnabled = false // Checks addresses with Google.
            allowFileAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            mediaPlaybackRequiresUserGesture = false // Forge's "finished" sound.
            setSupportMultipleWindows(true)
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = true
            displayZoomControls = false
            textZoom = 100
            setGeolocationEnabled(false)
            userAgentString = plainUserAgent(userAgentString)
            // Otherwise every site is told which app is asking. Some WebView versions accept this but do it anyway.
            if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
                WebSettingsCompat.setRequestedWithHeaderOriginAllowList(this, emptySet())
            }
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false)
        view.webViewClient = Client()
        view.webChromeClient = Chrome()
        view.setDownloadListener { url, _, disposition, mime, _ ->
            if (url.startsWith("blob:")) {
                run(PageScripts.sendBlob(JSONObject.quote(url)))
            } else {
                events.onSave(url, disposition, mime)
            }
            closeIfEmpty(view)
        }
        view.setOnLongClickListener {
            val hit = view.hitTestResult
            val target = hit.extra
            when {
                target == null -> false
                hit.type == WebView.HitTestResult.IMAGE_TYPE || hit.type == WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE -> {
                    events.onImageHeld(target)
                    true
                }
                hit.type == WebView.HitTestResult.SRC_ANCHOR_TYPE -> {
                    events.onLinkHeld(target)
                    true
                }
                else -> false
            }
        }
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url.toString()
            if (!request.isForMainFrame || Policy.canOpenPage(url)) return false
            if (Policy.isWebLink(url)) events.onWebLink(url)
            closeIfEmpty(view)
            return true
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val verdict = Policy.decide(request.url.toString(), request.isForMainFrame, webData, blocked)
            verdict.host?.let { host ->
                traffic.merge(host, Count(if (verdict.allow) 1 else 0, if (verdict.allow) 0 else 1)) { a, b ->
                    Count(a.allowed + b.allowed, a.blocked + b.blocked)
                }
                activity.runOnUiThread(events::onTraffic)
            }
            if (verdict.allow) return null
            return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), "".byteInputStream())
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            val host = Policy.hostOf(error.url)
            val certificate = error.certificate.x509Certificate
            // Traffic from this phone to itself never leaves it.
            val accepted = Address.hostKind(host) == HostKind.LOOPBACK ||
                (host != null && certificate != null && store.trustedCertificate(host) == Certificates.fingerprint(certificate))
            if (accepted) return handler.proceed()
            handler.cancel()
            if (view === page && host == this@Browser.host) {
                failed = true
                events.onPageFailed("its certificate isn’t the one you trusted.")
            }
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (view !== page || !request.isForMainFrame) return
            failed = true
            events.onPageFailed(error.description.toString())
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            if (view !in popups) return
            usedPopups += view
            view.visibility = View.VISIBLE
        }

        override fun onPageFinished(view: WebView, url: String) {
            // Some extensions open an empty window and write into it.
            if (view in popups) view.visibility = View.VISIBLE
        }

        override fun onPageCommitVisible(view: WebView, url: String) {
            if (view === page && !failed && url != "about:blank") {
                events.onPageShown()
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            if (view !== page) {
                closePopup(view)
                return true
            }
            closePopups()
            container.removeView(view)
            startScript = null
            view.destroy()
            page = newPage()
            events.onPageCrashed()
            return true
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, result: Message): Boolean {
            val popup = newPage()
            popup.setBackgroundColor(Color.BLACK)
            popup.visibility = View.INVISIBLE // Until it has something to show.
            popups.addLast(popup)
            (result.obj as WebView.WebViewTransport).webView = popup
            result.sendToTarget()
            return true
        }

        override fun onCloseWindow(window: WebView) {
            closePopup(window)
        }

        override fun onShowFileChooser(view: WebView, done: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            events.onChooseFile(params, done)
            return true
        }

        override fun onShowCustomView(view: View, callback: CustomViewCallback) = events.onFullScreenView(view)
        override fun onHideCustomView() = events.onFullScreenView(null)
    }

    private companion object {
        /** Leaves out the phone's model and that this is an app, which every site would see. */
        fun plainUserAgent(original: String): String {
            val chrome = Regex("""Chrome/(\d+)""").find(original)?.groupValues?.get(1) ?: return original
            return "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/$chrome.0.0.0 Mobile Safari/537.36"
        }
    }
}
