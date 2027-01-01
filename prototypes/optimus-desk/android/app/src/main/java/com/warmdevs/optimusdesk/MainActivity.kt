package com.warmdevs.optimusdesk

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.provider.Settings
import android.view.View
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.ProgressBar
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updatePadding
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.net.URLEncoder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: View
    private lateinit var webView: WebView
    private lateinit var loadingBar: ProgressBar
    private lateinit var offlineContainer: View
    private lateinit var retryButton: Button

    private lateinit var screenshotRepository: MediaStoreScreenshotRepository
    private lateinit var shareStore: NativeShareStore

    private val shareExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private val cleanupScheduler: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor()

    @Volatile
    private var currentTopLevelUrl: String? = null

    @Volatile
    private var isAppShellReady: Boolean = false

    @Volatile
    private var pendingShareToken: String? = null

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingWebAudioRequest: PermissionRequest? = null

    private val photoPermissionLock = Any()
    private var pendingPhotoPermissionLatch: CountDownLatch? = null
    private var settingsDialogShownForCurrentTap = AtomicBoolean(false)

    private val filePickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val callback = filePathCallback
        filePathCallback = null
        if (callback == null) return@registerForActivityResult

        if (result.resultCode != RESULT_OK || result.data == null) {
            callback.onReceiveValue(null)
            return@registerForActivityResult
        }

        val data = result.data!!
        val uris = mutableListOf<Uri>()
        val clip = data.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let { uris += it }
            }
        } else {
            data.data?.let { uris += it }
        }
        callback.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
    }

    private val audioPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        val request = pendingWebAudioRequest
        pendingWebAudioRequest = null
        if (request == null) return@registerForActivityResult
        if (granted) {
            request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        } else {
            request.deny()
        }
    }

    private val photoPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) {
        synchronized(photoPermissionLock) {
            pendingPhotoPermissionLatch?.countDown()
            pendingPhotoPermissionLatch = null
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        rootContainer = findViewById(R.id.root_container)
        webView = findViewById(R.id.web_view)
        loadingBar = findViewById(R.id.loading_bar)
        offlineContainer = findViewById(R.id.offline_container)
        retryButton = findViewById(R.id.retry_button)

        screenshotRepository = MediaStoreScreenshotRepository(contentResolver)
        shareStore = NativeShareStore(cacheDir)

        setupWindowInsets()
        setupWebView()
        setupBackNavigation()

        retryButton.setOnClickListener {
            offlineContainer.visibility = View.GONE
            webView.visibility = View.VISIBLE
            if (webView.url.isNullOrBlank() || webView.url == "about:blank") {
                webView.loadUrl(OriginPolicy.APP_URL)
            } else {
                webView.reload()
            }
        }

        handleIncomingShareIntent(intent)

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
            currentTopLevelUrl = webView.url
        } else {
            webView.loadUrl(OriginPolicy.APP_URL)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingShareIntent(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onPause() {
        CookieManager.getInstance().flush()
        super.onPause()
    }

    override fun onDestroy() {
        synchronized(photoPermissionLock) {
            pendingPhotoPermissionLatch?.countDown()
            pendingPhotoPermissionLatch = null
        }
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        pendingWebAudioRequest?.deny()
        pendingWebAudioRequest = null

        CookieManager.getInstance().flush()
        shareExecutor.shutdownNow()
        cleanupScheduler.shutdownNow()
        shareStore.clearAll()

        webView.stopLoading()
        webView.webChromeClient = null
        webView.destroy()
        super.onDestroy()
    }

    private fun setupWindowInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, windowInsets ->
            val systemBars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
            view.updatePadding(
                left = systemBars.left,
                top = systemBars.top,
                right = systemBars.right,
                bottom = max(systemBars.bottom, ime.bottom),
            )
            WindowInsetsCompat.CONSUMED
        }
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                        isEnabled = true
                    }
                }
            },
        )
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        webView.setBackgroundColor(Color.BLACK)

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            @Suppress("DEPRECATION")
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = false
            displayZoomControls = false
            setSupportZoom(false)
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = false
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = OriginPolicy.sanitizeUserAgent(userAgentString)
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest,
            ): Boolean {
                val url = request.url?.toString() ?: return true
                if (OriginPolicy.shouldStayInWebView(url, currentTopLevelUrl)) {
                    return false
                }
                openExternalUrl(url)
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                currentTopLevelUrl = url
                isAppShellReady = false
                offlineContainer.visibility = View.GONE
                webView.visibility = View.VISIBLE
                super.onPageStarted(view, url, favicon)
            }

            override fun onPageCommitVisible(view: WebView, url: String?) {
                currentTopLevelUrl = url
                super.onPageCommitVisible(view, url)
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                currentTopLevelUrl = url
                super.doUpdateVisitedHistory(view, url, isReload)
            }

            override fun onPageFinished(view: WebView, url: String?) {
                currentTopLevelUrl = url
                isAppShellReady = OriginPolicy.isAuthenticatedAppPage(url)
                loadingBar.visibility = View.GONE
                CookieManager.getInstance().flush()
                if (isAppShellReady) {
                    maybePromptPhotoPermissionOnce()
                    deliverPendingShareIfReady()
                }
                super.onPageFinished(view, url)
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                if (request.isForMainFrame && error.errorCode != ERROR_UNSUPPORTED_SCHEME) {
                    loadingBar.visibility = View.GONE
                    webView.visibility = View.INVISIBLE
                    offlineContainer.visibility = View.VISIBLE
                }
                super.onReceivedError(view, request, error)
            }

            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? {
                val requestUrl = request.url?.toString() ?: return null
                val method = request.method
                val headers = request.requestHeaders
                val topUrl = currentTopLevelUrl

                if (OriginPolicy.isLatestScreenshotRequest(
                        requestUrl = requestUrl,
                        method = method,
                        isForMainFrame = request.isForMainFrame,
                        topLevelUrl = topUrl,
                        headers = headers,
                    )
                ) {
                    return handleLatestScreenshotRequest()
                }

                val shareRoute = OriginPolicy.parseNativeShareRequest(
                    requestUrl = requestUrl,
                    method = method,
                    isForMainFrame = request.isForMainFrame,
                    topLevelUrl = topUrl,
                    headers = headers,
                )
                if (shareRoute != null) {
                    return handleNativeShareRequest(shareRoute)
                }

                return null
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (newProgress in 1..99) {
                    loadingBar.visibility = View.VISIBLE
                    loadingBar.progress = newProgress
                } else {
                    loadingBar.visibility = View.GONE
                }
            }

            override fun onShowFileChooser(
                webView: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams,
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback

                val allowMultiple = fileChooserParams.mode == FileChooserParams.MODE_OPEN_MULTIPLE
                val acceptTypes = fileChooserParams.acceptTypes
                    .orEmpty()
                    .map { it.trim() }
                    .filter { it.isNotEmpty() && it.contains('/') }
                    .distinct()

                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, allowMultiple)
                    if (acceptTypes.size == 1) {
                        type = acceptTypes.first()
                    } else {
                        type = "*/*"
                        if (acceptTypes.size > 1) {
                            putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes.toTypedArray())
                        }
                    }
                }

                return try {
                    filePickerLauncher.launch(intent)
                    true
                } catch (_: ActivityNotFoundException) {
                    this@MainActivity.filePathCallback = null
                    filePathCallback.onReceiveValue(null)
                    Toast.makeText(this@MainActivity, R.string.file_picker_error, Toast.LENGTH_SHORT).show()
                    false
                }
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                val origin = request.origin?.toString()
                val asksAudio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                if (!OriginPolicy.isAppOrigin(origin) || !asksAudio) {
                    request.deny()
                    return
                }

                runOnUiThread {
                    if (ContextCompat.checkSelfPermission(
                            this@MainActivity,
                            Manifest.permission.RECORD_AUDIO,
                        ) == PackageManager.PERMISSION_GRANTED
                    ) {
                        request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                    } else {
                        pendingWebAudioRequest?.deny()
                        pendingWebAudioRequest = request
                        audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                    }
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                if (pendingWebAudioRequest === request) {
                    pendingWebAudioRequest = null
                }
            }

            override fun onCreateWindow(
                view: WebView,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?,
            ): Boolean {
                if (!isUserGesture || resultMsg == null) return false
                val tempWebView = WebView(view.context)
                val destroyed = AtomicBoolean(false)
                val destroyOnce = {
                    if (destroyed.compareAndSet(false, true)) {
                        tempWebView.stopLoading()
                        tempWebView.destroy()
                    }
                }
                tempWebView.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(
                        popupView: WebView,
                        request: WebResourceRequest,
                    ): Boolean {
                        val url = request.url?.toString()
                        if (!url.isNullOrBlank()) {
                            if (OriginPolicy.shouldStayInWebView(url, currentTopLevelUrl)) {
                                webView.loadUrl(url)
                            } else {
                                openExternalUrl(url)
                            }
                        }
                        destroyOnce()
                        return true
                    }
                }
                tempWebView.postDelayed(destroyOnce, 5_000L)
                val transport = resultMsg.obj as? WebView.WebViewTransport ?: run {
                    destroyOnce()
                    return false
                }
                transport.webView = tempWebView
                resultMsg.sendToTarget()
                return true
            }
        }
    }

    private fun requiredPhotoPermission(): String {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Manifest.permission.READ_MEDIA_IMAGES
        } else {
            Manifest.permission.READ_EXTERNAL_STORAGE
        }
    }

    private fun hasFullPhotoPermission(): Boolean {
        return ContextCompat.checkSelfPermission(this, requiredPhotoPermission()) ==
            PackageManager.PERMISSION_GRANTED
    }

    private fun hasPartialPhotoPermission(): Boolean {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
            ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED,
            ) == PackageManager.PERMISSION_GRANTED
    }

    private fun maybePromptPhotoPermissionOnce() {
        if (hasFullPhotoPermission()) return
        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        if (prefs.getBoolean(KEY_PHOTO_PROMPTED_ONCE, false)) return
        prefs.edit().putBoolean(KEY_PHOTO_PROMPTED_ONCE, true).apply()
        photoPermissionLauncher.launch(requiredPhotoPermission())
    }

    private fun requestPhotoPermissionAndAwait(): Boolean {
        if (hasFullPhotoPermission()) return true

        val permission = requiredPhotoPermission()
        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        val alreadyPrompted = prefs.getBoolean(KEY_PHOTO_PROMPTED_ONCE, false)

        val latch: CountDownLatch
        var shouldLaunchPrompt = false
        synchronized(photoPermissionLock) {
            val existing = pendingPhotoPermissionLatch
            if (existing != null) {
                latch = existing
            } else {
                latch = CountDownLatch(1)
                pendingPhotoPermissionLatch = latch
                shouldLaunchPrompt = true
            }
        }

        if (shouldLaunchPrompt) {
            settingsDialogShownForCurrentTap.set(false)
            runOnUiThread {
                if (isFinishing || isDestroyed) {
                    synchronized(photoPermissionLock) {
                        pendingPhotoPermissionLatch?.countDown()
                        pendingPhotoPermissionLatch = null
                    }
                    return@runOnUiThread
                }
                val canAskAgain = !alreadyPrompted || shouldShowRequestPermissionRationale(permission)
                if (!canAskAgain && !hasPartialPhotoPermission()) {
                    synchronized(photoPermissionLock) {
                        pendingPhotoPermissionLatch?.countDown()
                        pendingPhotoPermissionLatch = null
                    }
                    if (settingsDialogShownForCurrentTap.compareAndSet(false, true)) {
                        showOpenSettingsDialog()
                    }
                } else {
                    prefs.edit().putBoolean(KEY_PHOTO_PROMPTED_ONCE, true).apply()
                    photoPermissionLauncher.launch(permission)
                }
            }
        }

        try {
            // Stay safely below optimus-desk-ui's 8_000 ms screenshot fetch timeout.
            latch.await(PERMISSION_WAIT_MS, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
        return hasFullPhotoPermission() || hasPartialPhotoPermission()
    }

    private fun showOpenSettingsDialog() {
        AlertDialog.Builder(this)
            .setTitle(R.string.permission_photos_title)
            .setMessage(R.string.permission_photos_message)
            .setPositiveButton(R.string.permission_photos_settings) { _, _ ->
                val settingsIntent = Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", packageName, null),
                )
                try {
                    startActivity(settingsIntent)
                } catch (_: ActivityNotFoundException) {
                    // Ignore missing Settings handler.
                }
            }
            .setNegativeButton(R.string.permission_cancel, null)
            .show()
    }

    private fun handleLatestScreenshotRequest(): WebResourceResponse {
        val grantedFull = hasFullPhotoPermission()
        val hasAccess = if (grantedFull) true else requestPhotoPermissionAndAwait()

        if (!hasAccess) {
            // Never return 401/403 here: optimus.warmdevs.com treats 401/403 as session logout/revocation.
            return jsonResponse(
                statusCode = 428,
                reasonPhrase = "Precondition Required",
                message = "Надай доступ до фото, щоб прикріплювати останній скріншот в 1 тап.",
            )
        }

        val latest = try {
            screenshotRepository.loadLatestScreenshot()
        } catch (_: SecurityException) {
            return jsonResponse(
                statusCode = 428,
                reasonPhrase = "Precondition Required",
                message = "Немає доступу до скріншотів. Увімкни «Дозволити все» у налаштуваннях фото.",
            )
        } catch (_: Exception) {
            return jsonResponse(
                statusCode = 500,
                reasonPhrase = "Internal Server Error",
                message = "Не вдалося прочитати скріншот із пам'яті телефону.",
            )
        }

        if (latest == null) {
            if (!hasFullPhotoPermission() && hasPartialPhotoPermission()) {
                return jsonResponse(
                    statusCode = 428,
                    reasonPhrase = "Precondition Required",
                    message = "Обрано частковий доступ до фото. Увімкни «Дозволити все», щоб бачити нові скріншоти в 1 тап.",
                )
            }
            return WebResourceResponse(
                "application/octet-stream",
                null,
                204,
                "No Content",
                baseApiHeaders(),
                ByteArrayInputStream(ByteArray(0)),
            )
        }

        val encodedName = URLEncoder.encode(latest.name, "UTF-8").replace("+", "%20")
        val headers = baseApiHeaders() + mapOf(
            "Content-Length" to latest.bytes.size.toString(),
            "X-Screenshot-Id" to latest.id,
            "X-Screenshot-Name" to encodedName,
            "X-Screenshot-Uploaded-At" to latest.readAtIso,
            "X-Screenshot-Captured-At" to latest.capturedAtIso,
        )
        return WebResourceResponse(
            latest.mimeType,
            null,
            200,
            "OK",
            headers,
            ByteArrayInputStream(latest.bytes),
        )
    }

    private fun handleNativeShareRequest(route: NativeShareRoute): WebResourceResponse {
        return when (route) {
            is NativeShareRoute.Metadata -> {
                val jsonBytes = shareStore.readMetadataJson(route.token)
                    ?: return emptyResponse(404, "Not Found")
                cleanupScheduler.schedule(
                    { shareStore.release(route.token) },
                    SHARE_CONSUMED_CLEANUP_SEC,
                    TimeUnit.SECONDS,
                )
                WebResourceResponse(
                    "application/json",
                    "utf-8",
                    200,
                    "OK",
                    baseApiHeaders() + mapOf("Content-Length" to jsonBytes.size.toString()),
                    ByteArrayInputStream(jsonBytes),
                )
            }
            is NativeShareRoute.FilePart -> {
                val (mimeType, stream) = shareStore.openFileStream(route.token, route.index)
                    ?: return emptyResponse(404, "Not Found")
                WebResourceResponse(
                    mimeType,
                    null,
                    200,
                    "OK",
                    baseApiHeaders(),
                    stream,
                )
            }
        }
    }

    private fun handleIncomingShareIntent(intent: Intent?) {
        if (intent == null) return
        val action = intent.action
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return

        val copy = Intent(intent)
        shareExecutor.execute {
            val token = shareStore.stageFromIntent(copy, contentResolver) ?: return@execute
            pendingShareToken = token
            runOnUiThread {
                if (!isFinishing && !isDestroyed) {
                    deliverPendingShareIfReady()
                }
            }
        }
    }

    private fun deliverPendingShareIfReady() {
        val token = pendingShareToken ?: return
        if (!isAppShellReady || !OriginPolicy.isAuthenticatedAppPage(currentTopLevelUrl)) return
        val script = NativeShareStore.buildDeliveryScript(token) ?: return
        pendingShareToken = null
        webView.evaluateJavascript(script, null)
    }

    private fun openExternalUrl(rawUrl: String) {
        when (OriginPolicy.classifyExternalUrl(rawUrl)) {
            ExternalUrlAction.CUSTOM_TAB -> {
                val uri = Uri.parse(rawUrl)
                try {
                    val colors = CustomTabColorSchemeParams.Builder()
                        .setToolbarColor(Color.BLACK)
                        .setNavigationBarColor(Color.BLACK)
                        .build()
                    val customTabsIntent = CustomTabsIntent.Builder()
                        .setDefaultColorSchemeParams(colors)
                        .setShowTitle(true)
                        .build()
                    customTabsIntent.launchUrl(this, uri)
                } catch (_: ActivityNotFoundException) {
                    launchBrowsableIntent(uri)
                }
            }
            ExternalUrlAction.SYSTEM_VIEW -> launchBrowsableIntent(Uri.parse(rawUrl))
            ExternalUrlAction.BLOCK -> Unit
        }
    }

    private fun launchBrowsableIntent(uri: Uri) {
        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
            addCategory(Intent.CATEGORY_BROWSABLE)
        }
        try {
            startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, R.string.external_link_error, Toast.LENGTH_SHORT).show()
        }
    }

    private fun baseApiHeaders(): Map<String, String> = mapOf(
        "Cache-Control" to "no-store",
        "X-Content-Type-Options" to "nosniff",
        "Referrer-Policy" to "no-referrer",
        "Cross-Origin-Resource-Policy" to "same-origin",
    )

    private fun jsonResponse(statusCode: Int, reasonPhrase: String, message: String): WebResourceResponse {
        val bytes = JSONObject().put("error", message).toString().toByteArray(Charsets.UTF_8)
        return WebResourceResponse(
            "application/json",
            "utf-8",
            statusCode,
            reasonPhrase,
            baseApiHeaders() + mapOf("Content-Length" to bytes.size.toString()),
            ByteArrayInputStream(bytes),
        )
    }

    private fun emptyResponse(statusCode: Int, reasonPhrase: String): WebResourceResponse {
        return WebResourceResponse(
            "application/octet-stream",
            null,
            statusCode,
            reasonPhrase,
            baseApiHeaders() + mapOf("Content-Length" to "0"),
            ByteArrayInputStream(ByteArray(0)),
        )
    }

    companion object {
        private const val PREFS_NAME = "optimus_desk_prefs"
        private const val KEY_PHOTO_PROMPTED_ONCE = "photo_permission_prompted_once"
        private const val PERMISSION_WAIT_MS = 6_000L
        private const val SHARE_CONSUMED_CLEANUP_SEC = 60L
    }
}
