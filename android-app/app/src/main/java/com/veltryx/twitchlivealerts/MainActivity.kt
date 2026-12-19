package com.veltryx.twitchlivealerts

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessaging
import com.veltryx.twitchlivealerts.push.FcmTokenRegistrar
import com.veltryx.twitchlivealerts.push.InstallationStore

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private lateinit var progress: ProgressBar
    private lateinit var errorPanel: LinearLayout
    private lateinit var notificationButton: Button
    private var activeUserId: String? = null
    private var pendingDestination: String? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        pendingDestination = notificationDestination(intent)
        buildInterface()
        configureWebView()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (::webView.isInitialized && webView.canGoBack()) webView.goBack() else finish()
            }
        })
        if (savedInstanceState == null) webView.loadUrl(pendingDestination ?: TwitchAlertsApp.DASHBOARD_URL)
        else webView.restoreState(savedInstanceState)
        updateNotificationButton()
    }

    private fun buildInterface() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
        }
        val toolbar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(18), dp(10), dp(12), dp(10))
            setBackgroundColor(Color.rgb(23, 20, 31))
        }
        val brand = TextView(this).apply {
            text = "Twitch Live Alerts"
            textSize = 18f
            setTextColor(Color.WHITE)
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            layoutParams = LinearLayout.LayoutParams(0, dp(44), 1f)
            gravity = Gravity.CENTER_VERTICAL
        }
        notificationButton = Button(this).apply {
            text = "Notifications"
            isAllCaps = false
            setOnClickListener { onNotificationButtonClicked() }
        }
        toolbar.addView(brand)
        toolbar.addView(notificationButton, LinearLayout.LayoutParams(-2, dp(44)))
        root.addView(toolbar)

        val frame = FrameLayout(this)
        webView = WebView(this)
        frame.addView(webView, FrameLayout.LayoutParams(-1, -1))
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            progress = 0
            max = 100
            progressTintList = android.content.res.ColorStateList.valueOf(Color.rgb(145, 70, 255))
            indeterminateTintList = android.content.res.ColorStateList.valueOf(Color.rgb(145, 70, 255))
        }
        frame.addView(progress, FrameLayout.LayoutParams(-1, dp(3), Gravity.TOP))
        errorPanel = createErrorPanel()
        frame.addView(errorPanel, FrameLayout.LayoutParams(-1, -1))
        errorPanel.visibility = View.GONE
        root.addView(frame, LinearLayout.LayoutParams(-1, 0, 1f))
        setContentView(root)
    }

    private fun createErrorPanel() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER
        setPadding(dp(32), dp(24), dp(32), dp(24))
        setBackgroundColor(Color.WHITE)
        addView(TextView(this@MainActivity).apply {
            text = getString(R.string.offline_title)
            textSize = 22f
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            setTextColor(Color.rgb(23, 20, 31))
            gravity = Gravity.CENTER
        })
        addView(TextView(this@MainActivity).apply {
            text = getString(R.string.offline_message)
            textSize = 15f
            setTextColor(Color.rgb(107, 102, 117))
            gravity = Gravity.CENTER
            setPadding(0, dp(12), 0, dp(18))
        })
        addView(Button(this@MainActivity).apply {
            text = getString(R.string.retry)
            setOnClickListener { retryLoad() }
        })
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            loadsImagesAutomatically = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            allowFileAccess = false
            allowContentAccess = false
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            userAgentString = "$userAgentString TwitchLiveAlertsAndroid/1.0"
        }
        webView.addJavascriptInterface(NativeBridge(), "AndroidTLA")
        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                progress.progress = newProgress
                progress.visibility = if (newProgress >= 100) View.GONE else View.VISIBLE
            }
        }
        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                super.onPageStarted(view, url, favicon)
                val host = url?.let { Uri.parse(it).host }
                if (host == Uri.parse(TwitchAlertsApp.DASHBOARD_URL).host) {
                    webView.addJavascriptInterface(NativeBridge(), "AndroidTLA")
                } else {
                    // Do not expose the app bridge to Twitch or other third-party pages.
                    webView.removeJavascriptInterface("AndroidTLA")
                }
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                return if (isTrustedSite(uri)) false else {
                    try { startActivity(Intent(Intent.ACTION_VIEW, uri)) } catch (_: Exception) { }
                    true
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                errorPanel.visibility = View.GONE
                CookieManager.getInstance().flush()
                pendingDestination = null
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true && !hasNetwork()) showOfflineError()
            }

            override fun onReceivedHttpError(view: WebView?, request: WebResourceRequest?, errorResponse: android.webkit.WebResourceResponse?) {
                super.onReceivedHttpError(view, request, errorResponse)
                if (request?.isForMainFrame == true && (errorResponse?.statusCode ?: 0) >= 500) showOfflineError()
            }
        }
    }

    private fun isTrustedSite(uri: Uri): Boolean = uri.scheme == "https" &&
        (uri.host == Uri.parse(TwitchAlertsApp.DASHBOARD_URL).host || uri.host == "www.twitch.tv" || uri.host == "id.twitch.tv")

    private fun showOfflineError() {
        runOnUiThread {
            if (!hasNetwork()) errorPanel.visibility = View.VISIBLE
        }
    }

    private fun retryLoad() {
        errorPanel.visibility = View.GONE
        if (hasNetwork()) webView.reload() else Toast.makeText(this, R.string.offline_message, Toast.LENGTH_SHORT).show()
    }

    private fun hasNetwork(): Boolean {
        val manager = getSystemService(ConnectivityManager::class.java)
        val network = manager.activeNetwork ?: return false
        val caps = manager.getNetworkCapabilities(network) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    private fun onNotificationButtonClicked() {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
            return
        }
        if (activeUserId != null) FcmTokenRegistrar.onSessionReady(this, activeUserId!!)
        else Toast.makeText(this, "Sign in to enable notifications.", Toast.LENGTH_SHORT).show()
        updateNotificationButton()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQUEST_NOTIFICATIONS) {
            if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
                if (activeUserId != null) FcmTokenRegistrar.onSessionReady(this, activeUserId!!)
                Toast.makeText(this, "Notifications enabled for this device.", Toast.LENGTH_SHORT).show()
            } else Toast.makeText(this, "Allow notifications in Android Settings to receive live alerts.", Toast.LENGTH_LONG).show()
            updateNotificationButton()
        }
    }

    private fun updateNotificationButton() {
        val granted = Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        notificationButton.text = if (granted) "Alerts on" else "Enable alerts"
    }

    private inner class NativeBridge {
        @JavascriptInterface fun isNative(): Boolean = true
        @JavascriptInterface fun installationId(): String = InstallationStore.installationId(this@MainActivity)
        @JavascriptInterface fun sessionReady(userId: String) {
            if (userId.isBlank()) return
            runOnUiThread {
                activeUserId = userId
                updateNotificationButton()
                if (Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
                    FcmTokenRegistrar.onSessionReady(this@MainActivity, userId)
                }
            }
        }
        @JavascriptInterface fun onLoggedOut() {
            runOnUiThread {
                activeUserId = null
                FcmTokenRegistrar.unregister(this@MainActivity)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val destination = notificationDestination(intent) ?: return
        if (::webView.isInitialized) webView.loadUrl(destination)
    }

    private fun notificationDestination(intent: Intent?): String? {
        val uri = intent?.data ?: return null
        return if (uri.scheme == "https" && (uri.host == Uri.parse(TwitchAlertsApp.DASHBOARD_URL).host || uri.host == "www.twitch.tv")) uri.toString() else null
    }

    override fun onSaveInstanceState(outState: Bundle) {
        webView.saveState(outState)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        if (::webView.isInitialized) {
            webView.removeJavascriptInterface("AndroidTLA")
            webView.destroy()
        }
        super.onDestroy()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    companion object {
        const val ACTION_OPEN_NOTIFICATION = "com.veltryx.twitchlivealerts.OPEN_NOTIFICATION"
        private const val REQUEST_NOTIFICATIONS = 7301
    }
}
