package io.github.lexsv.generalproject

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.net.http.SslError
import android.os.Bundle
import android.text.InputType
import android.view.*
import android.webkit.*
import android.widget.*
import android.window.OnBackInvokedDispatcher
import java.net.HttpURLConnection
import java.net.URL

class MainActivity : Activity() {
    companion object {
        // Isolate this app version from the earlier unrestricted WebView profile.
        init { WebView.setDataDirectorySuffix("restricted") }
    }
    private val prefs by lazy { getSharedPreferences("server", MODE_PRIVATE) }
    private lateinit var root: LinearLayout
    private lateinit var progress: ProgressBar
    private lateinit var status: TextView
    private lateinit var retry: Button
    private lateinit var recovery: LinearLayout
    private lateinit var help: TextView
    private var origin: Origin? = null
    private var browser: WebView? = null
    private var upload: ValueCallback<Array<Uri>>? = null
    private var download: String? = null

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.setDecorFitsSystemWindows(false)
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setOnApplyWindowInsetsListener { view, insets ->
                val safe = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
                WindowInsets.CONSUMED
            }
        }
        val toolbar = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        toolbar.addView(TextView(this).apply {
            text = getString(R.string.mobile_version, BuildConfig.VERSION_NAME)
            gravity = Gravity.CENTER
        }, LinearLayout.LayoutParams(0, -2, 1f))
        toolbar.addView(Button(this, null, android.R.attr.borderlessButtonStyle).apply {
            setText(R.string.settings)
            setOnClickListener { configure() }
        })
        root.addView(toolbar)
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal)
        status = TextView(this).apply { gravity = Gravity.CENTER }
        retry = Button(this).apply {
            setText(R.string.retry)
            setOnClickListener { origin?.let { open(it) } }
        }
        help = TextView(this)
        recovery = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(status)
            addView(help)
            addView(retry)
            addView(Button(this@MainActivity).apply {
                setText(R.string.edit)
                setOnClickListener { configure() }
            })
        }
        listOf(progress, recovery).forEach { it.visibility = View.GONE; root.addView(it) }
        setContentView(root)
        onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) {
            val current = browser
            if (current != null && current.canGoBack()) current.goBack() else moveTaskToBack(true)
        }
        WebView.setWebContentsDebuggingEnabled(false)
        Origin.parse(prefs.getString("origin", "")!!, BuildConfig.DEBUG)?.let { open(it) } ?: configure()
    }

    private fun configure() {
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setHint(R.string.address)
            setText(origin?.url)
            selectAll()
        }
        val dialog = AlertDialog.Builder(this).setTitle(R.string.settings).setView(input)
            .setPositiveButton(R.string.connect, null).setNegativeButton(android.R.string.cancel, null).show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val address = Origin.parse(input.text.toString(), BuildConfig.DEBUG)
            if (address == null) input.error = getString(R.string.invalid)
            else {
                prefs.edit().putString("origin", address.url).apply()
                dialog.dismiss()
                open(address)
            }
        }
    }

    private fun dispose() {
        upload?.onReceiveValue(null)
        upload = null
        download = null
        val old = browser ?: return
        browser = null
        root.removeView(old)
        old.stopLoading()
        old.destroy()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun open(address: Origin) {
        dispose()
        origin = address
        retry.isEnabled = false
        status.setText(R.string.connecting)
        help.visibility = View.GONE
        recovery.visibility = View.VISIBLE
        progress.visibility = View.VISIBLE
        val page = WebView(this)
        browser = page
        CookieManager.getInstance().setAcceptThirdPartyCookies(page, false)
        root.addView(page, LinearLayout.LayoutParams(-1, 0, 1f))
        page.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = false
            cacheMode = WebSettings.LOAD_NO_CACHE
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
        }
        page.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (address.allowsResource(request.url.toString(), request.isForMainFrame, BuildConfig.DEBUG)) return false
                notice(R.string.blocked)
                return true
            }
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                if (address.allowsResource(request.url.toString(), request.isForMainFrame, BuildConfig.DEBUG)) null else
                    WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), null)

            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                handler.cancel()
                fail(view, R.string.certificate)
            }
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) fail(view, R.string.unavailable)
            }
            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, error: WebResourceResponse) {
                if (request.isForMainFrame) fail(view, R.string.unavailable)
            }
        }
        page.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, value: Int) {
                if (view !== browser || retry.isEnabled) return
                if (value == 100) recovery.visibility = View.GONE
                progress.progress = value
                progress.visibility = if (value == 100) View.GONE else View.VISIBLE
            }
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                if (view !== browser || upload != null || !address.permits(view.url ?: "")) return false
                upload = callback
                startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE), 1)
                return true
            }
        }
        page.setDownloadListener { url, _, _, type, _ ->
            if (page !== browser || download != null || !address.permits(url) ||
                type !in setOf("application/pdf", "application/json", "text/plain", "text/csv", "text/markdown")) {
                notice(R.string.blocked)
            } else {
                download = url
                startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(type).putExtra(Intent.EXTRA_TITLE, URLUtil.guessFileName(url, null, type)), 2)
            }
        }
        page.loadUrl(address.url + "/mobile")
    }

    private fun fail(view: WebView, message: Int) {
        if (view !== browser || retry.isEnabled) return
        view.visibility = View.GONE
        progress.visibility = View.GONE
        status.setText(message)
        help.setText(if (message == R.string.certificate) R.string.tls_help else R.string.recovery)
        help.visibility = View.VISIBLE
        recovery.visibility = View.VISIBLE
        retry.isEnabled = true
    }

    private fun notice(message: Int) = Toast.makeText(this, message, Toast.LENGTH_SHORT).show()

    @Deprecated("Framework document picker callback")
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        val documents = data?.takeIf { result == RESULT_OK }
        if (code == 1) {
            val files = documents?.clipData?.let { clip -> List(clip.itemCount) { clip.getItemAt(it).uri } }
                ?: listOfNotNull(documents?.data)
            upload?.onReceiveValue(files.filter { it?.scheme == "content" }.filterNotNull()
                .takeIf { it.isNotEmpty() }?.toTypedArray())
            upload = null
        } else if (code == 2) {
            val link = download ?: return
            download = null
            val destination = documents?.data?.takeIf { it.scheme == "content" } ?: return
            Thread {
                val saved = runCatching {
                    val request = URL(link).openConnection() as HttpURLConnection
                    try {
                        request.instanceFollowRedirects = false
                        request.connectTimeout = 15000
                        request.readTimeout = 30000
                        check(request.responseCode == 200)
                        request.inputStream.use { input ->
                            checkNotNull(contentResolver.openOutputStream(destination)).use { input.copyTo(it) }
                        }
                    } finally { request.disconnect() }
                }.isSuccess
                runOnUiThread { if (!isDestroyed) notice(if (saved) R.string.saved else R.string.error) }
            }.start()
        }
    }

    override fun onPause() { browser?.onPause(); super.onPause() }
    override fun onResume() { super.onResume(); browser?.onResume() }
    override fun onDestroy() { dispose(); super.onDestroy() }
}
