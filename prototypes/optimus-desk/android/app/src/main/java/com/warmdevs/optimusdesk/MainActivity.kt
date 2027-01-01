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
import android.os.Handler
import android.os.Looper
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
import java.util.Collections
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.max

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: View
    private lateinit var webView: WebView
    private lateinit var loadingBar: ProgressBar
    private lateinit var offlineContainer: View
    private lateinit var retryButton: Button

    private lateinit var screenshotRepository: MediaStoreScreenshotRepository
    private lateinit var shareStore: NativeShareStore

    private val mainHandler = Handler(Looper.getMainLooper())
    private val shareExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private val pickerValidationExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private val activePopupWebViews = Collections.synchronizedSet(mutableSetOf<WebView>())

    @Volatile
    private var currentTopLevelUrl: String? = null

    @Volatile
    private var isAppShellReady: Boolean = false

    @Volatile
    private var mainFrameHttpError: Boolean = false

    private val shareCoordinator = ShareDeliveryCoordinator()
    private val shareCheckInFlight = AtomicBoolean(false)
    private val shareTimers = AttemptTimerRegistry<Runnable>()

    private val activeFilePathCallback = AtomicReference<ValueCallback<Array<Uri>>?>(null)
    private var pendingWebAudioRequest: PermissionRequest? = null
    private val photoPermissionPromptInFlight = AtomicBoolean(false)

    private val filePickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val callback = activeFilePathCallback.get() ?: return@registerForActivityResult

        if (result.resultCode != RESULT_OK || result.data == null) {
            if (activeFilePathCallback.compareAndSet(callback, null)) {
                callback.onReceiveValue(null)
            }
            return@registerForActivityResult
        }

        val data = result.data!!
        val rawUris = LinkedHashSet<Uri>()
        val clip = try {
            data.clipData
        } catch (_: Exception) {
            null
        }
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                val uri = try {
                    clip.getItemAt(i)?.uri
                } catch (_: Exception) {
                    null
                }
                if (uri != null && uri.scheme.equals("content", ignoreCase = true)) {
                    rawUris += uri
                }
            }
        } else {
            val uri = data.data
            if (uri != null && uri.scheme.equals("content", ignoreCase = true)) {
                rawUris += uri
            }
        }
        if (rawUris.isEmpty()) {
            if (activeFilePathCallback.compareAndSet(callback, null)) {
                callback.onReceiveValue(null)
            }
            return@registerForActivityResult
        }

        val candidates = rawUris.toList()
        pickerValidationExecutor.execute {
            val valid = candidates.filter { isReadableContentUri(it) }
            mainHandler.post {
                if (activeFilePathCallback.compareAndSet(callback, null)) {
                    callback.onReceiveValue(if (valid.isEmpty()) null else valid.toTypedArray())
                }
            }
        }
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

    private val photoPermissionsLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) {
        photoPermissionPromptInFlight.set(false)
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
        shareExecutor.execute { shareStore.cleanOrphanedOnStartup() }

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

        if (savedInstanceState == null) {
            handleIncomingShareIntent(intent)
            webView.loadUrl(OriginPolicy.APP_URL)
        } else {
            webView.restoreState(savedInstanceState)
            currentTopLevelUrl = webView.url
            if (OriginPolicy.isAuthenticatedAppPage(currentTopLevelUrl)) {
                verifyLiveAppShellAndNotify()
            }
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

    override fun onResume() {
        super.onResume()
        if (!isAppShellReady && !mainFrameHttpError && OriginPolicy.isAuthenticatedAppPage(currentTopLevelUrl)) {
            verifyLiveAppShellAndNotify()
        } else if (shareCoordinator.hasPending()) {
            deliverNextPendingShare()
        }
    }

    override fun onPause() {
        CookieManager.getInstance().flush()
        super.onPause()
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        shareTimers.clear()

        val popups = synchronized(activePopupWebViews) {
            val copy = activePopupWebViews.toList()
            activePopupWebViews.clear()
            copy
        }
        for (popup in popups) {
            popup.stopLoading()
            popup.destroy()
        }

        activeFilePathCallback.getAndSet(null)?.onReceiveValue(null)
        pendingWebAudioRequest?.deny()
        pendingWebAudioRequest = null

        CookieManager.getInstance().flush()
        shareExecutor.shutdownNow()
        pickerValidationExecutor.shutdownNow()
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
                if (request.isForMainFrame && request.hasGesture()) {
                    openExternalUrl(url)
                }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                currentTopLevelUrl = url
                isAppShellReady = false
                mainFrameHttpError = false
                requeueInFlightShareOnNavigation()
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

            override fun onReceivedHttpError(
                view: WebView,
                request: WebResourceRequest,
                errorResponse: WebResourceResponse,
            ) {
                if (request.isForMainFrame && errorResponse.statusCode >= 400) {
                    mainFrameHttpError = true
                    isAppShellReady = false
                }
                super.onReceivedHttpError(view, request, errorResponse)
            }

            override fun onPageFinished(view: WebView, url: String?) {
                currentTopLevelUrl = url
                loadingBar.visibility = View.GONE
                CookieManager.getInstance().flush()
                if (!mainFrameHttpError && OriginPolicy.isAuthenticatedAppPage(url)) {
                    verifyLiveAppShellAndNotify()
                } else {
                    isAppShellReady = false
                }
                super.onPageFinished(view, url)
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                if (request.isForMainFrame && error.errorCode != ERROR_UNSUPPORTED_SCHEME) {
                    isAppShellReady = false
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
                if (!isAppShellReady) return null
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
                activeFilePathCallback.getAndSet(filePathCallback)?.onReceiveValue(null)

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
                    activeFilePathCallback.compareAndSet(filePathCallback, null)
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
                activePopupWebViews += tempWebView
                val destroyed = AtomicBoolean(false)
                lateinit var cleanupRunnable: Runnable
                val destroyOnce = {
                    if (destroyed.compareAndSet(false, true)) {
                        mainHandler.removeCallbacks(cleanupRunnable)
                        activePopupWebViews -= tempWebView
                        tempWebView.stopLoading()
                        tempWebView.destroy()
                    }
                }
                cleanupRunnable = Runnable { destroyOnce() }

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
                mainHandler.postDelayed(cleanupRunnable, POPUP_CLEANUP_DELAY_MS)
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

    /**
     * Confirms the loaded document is the real authenticated Optimus Desk shell (not a cached SW
     * offline 503 page or an auth-denied lockout screen) before prompting permissions or delivering shares.
     */
    private fun verifyLiveAppShellAndNotify(deliverShares: Boolean = true) {
        val checkScript =
            "(function(){return window.location.origin==='${OriginPolicy.APP_ORIGIN}'&&document.getElementById('root')!==null&&document.documentElement.dataset.authDenied!=='1';})()"
        webView.evaluateJavascript(checkScript) { raw ->
            if (isFinishing || isDestroyed) return@evaluateJavascript
            val ready = raw?.trim() == "true" && OriginPolicy.isAuthenticatedAppPage(currentTopLevelUrl)
            isAppShellReady = ready
            if (ready) {
                maybePromptPhotoPermissionOnce()
                if (deliverShares) {
                    deliverNextPendingShare()
                }
            }
        }
    }

    private fun requiredFullPhotoPermission(): String {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Manifest.permission.READ_MEDIA_IMAGES
        } else {
            Manifest.permission.READ_EXTERNAL_STORAGE
        }
    }

    private fun photoPermissionsToRequest(): Array<String> {
        return when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE -> arrayOf(
                Manifest.permission.READ_MEDIA_IMAGES,
                Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED,
            )
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> arrayOf(
                Manifest.permission.READ_MEDIA_IMAGES,
            )
            else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
        }
    }

    private fun hasFullPhotoPermission(): Boolean {
        return ContextCompat.checkSelfPermission(this, requiredFullPhotoPermission()) ==
            PackageManager.PERMISSION_GRANTED
    }

    private fun hasPartialOnlyPhotoPermission(): Boolean {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
            !hasFullPhotoPermission() &&
            ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED,
            ) == PackageManager.PERMISSION_GRANTED
    }

    private fun maybePromptPhotoPermissionOnce() {
        if (hasFullPhotoPermission()) return
        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        if (prefs.getBoolean(KEY_PHOTO_PROMPTED_ONCE, false)) return
        if (!photoPermissionPromptInFlight.compareAndSet(false, true)) return
        prefs.edit().putBoolean(KEY_PHOTO_PROMPTED_ONCE, true).apply()
        photoPermissionsLauncher.launch(photoPermissionsToRequest())
    }

    private fun triggerPhotoPermissionUiFromTap() {
        runOnUiThread {
            if (isFinishing || isDestroyed || hasFullPhotoPermission()) return@runOnUiThread
            if (!photoPermissionPromptInFlight.compareAndSet(false, true)) return@runOnUiThread

            val fullPermission = requiredFullPhotoPermission()
            val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            val alreadyPrompted = prefs.getBoolean(KEY_PHOTO_PROMPTED_ONCE, false)
            val partialOnly = hasPartialOnlyPhotoPermission()
            val canRequestAgain = !alreadyPrompted || partialOnly || shouldShowRequestPermissionRationale(fullPermission)

            if (!canRequestAgain) {
                photoPermissionPromptInFlight.set(false)
                showOpenSettingsDialog()
            } else {
                prefs.edit().putBoolean(KEY_PHOTO_PROMPTED_ONCE, true).apply()
                photoPermissionsLauncher.launch(photoPermissionsToRequest())
            }
        }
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
        if (!hasFullPhotoPermission()) {
            val partialOnly = hasPartialOnlyPhotoPermission()
            triggerPhotoPermissionUiFromTap()
            // Never return 401/403 here: optimus.warmdevs.com treats 401/403 as session logout/revocation.
            val msg = if (partialOnly) {
                "Обрано частковий доступ до фото. Обери «Дозволити все» і натисни ще раз."
            } else {
                "Надай доступ до фото (оберіть «Дозволити все») і натисни кнопку скріншота ще раз."
            }
            return jsonResponse(
                statusCode = 428,
                reasonPhrase = "Precondition Required",
                message = msg,
            )
        }

        val latest = try {
            screenshotRepository.loadLatestScreenshot()
        } catch (_: SecurityException) {
            return jsonResponse(
                statusCode = 428,
                reasonPhrase = "Precondition Required",
                message = "Немає повного доступу до скріншотів. Увімкни «Дозволити все» у налаштуваннях фото.",
            )
        } catch (_: Exception) {
            return jsonResponse(
                statusCode = 500,
                reasonPhrase = "Internal Server Error",
                message = "Не вдалося прочитати скріншот із пам'яті телефону.",
            )
        }

        if (latest == null) {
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
            is NativeShareRoute.Written -> {
                val accepted = shareCoordinator.markWritten(route.token, route.attemptId)
                if (accepted) {
                    emptyResponse(204, "No Content")
                } else {
                    emptyResponse(409, "Conflict")
                }
            }
            is NativeShareRoute.Ack -> {
                val accepted = shareCoordinator.complete(route.token, route.attemptId)
                if (!accepted) {
                    emptyResponse(409, "Conflict")
                } else {
                    val finishedAttemptId = route.attemptId!!
                    shareStore.release(route.token)
                    mainHandler.post { onShareDeliveryCompletedUi(finishedAttemptId) }
                    emptyResponse(204, "No Content")
                }
            }
            is NativeShareRoute.Defer -> {
                val accepted = shareCoordinator.defer(
                    token = route.token,
                    attemptId = route.attemptId,
                    markVerifyOnly = false,
                    isActive = { shareStore.hasActive(it) },
                )
                if (!accepted) {
                    emptyResponse(409, "Conflict")
                } else {
                    val deferredAttemptId = route.attemptId!!
                    mainHandler.post { onShareDeliveryDeferredUi(deferredAttemptId) }
                    emptyResponse(204, "No Content")
                }
            }
            is NativeShareRoute.Recheck -> {
                val accepted = shareCoordinator.defer(
                    token = route.token,
                    attemptId = route.attemptId,
                    markVerifyOnly = true,
                    isActive = { shareStore.hasActive(it) },
                )
                if (!accepted) {
                    emptyResponse(409, "Conflict")
                } else {
                    val deferredAttemptId = route.attemptId!!
                    mainHandler.post { onShareDeliveryDeferredUi(deferredAttemptId) }
                    emptyResponse(204, "No Content")
                }
            }
            is NativeShareRoute.Fail -> {
                val accepted = shareCoordinator.complete(route.token, route.attemptId)
                if (!accepted) {
                    emptyResponse(409, "Conflict")
                } else {
                    val finishedAttemptId = route.attemptId!!
                    shareStore.release(route.token)
                    mainHandler.post { onShareDeliveryCompletedUi(finishedAttemptId) }
                    emptyResponse(204, "No Content")
                }
            }
        }
    }

    private fun handleIncomingShareIntent(intent: Intent?) {
        if (intent == null) return
        val action = intent.action
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return
        if (intent.getBooleanExtra(EXTRA_SHARE_HANDLED, false)) return
        intent.putExtra(EXTRA_SHARE_HANDLED, true)

        val copy = Intent(intent)
        shareExecutor.execute {
            val token = shareStore.stageFromIntent(copy, contentResolver) ?: return@execute
            shareCoordinator.enqueue(token)
            mainHandler.post {
                if (!isFinishing && !isDestroyed) {
                    if (isAppShellReady) {
                        deliverNextPendingShare()
                    } else if (!mainFrameHttpError && OriginPolicy.isAuthenticatedAppPage(currentTopLevelUrl)) {
                        verifyLiveAppShellAndNotify()
                    }
                }
            }
        }
    }

    private fun deliverNextPendingShare() {
        if (!isAppShellReady || !OriginPolicy.isAuthenticatedAppPage(currentTopLevelUrl)) return
        if (!shareCoordinator.hasPending() || shareCoordinator.isInFlight()) return
        if (!shareCheckInFlight.compareAndSet(false, true)) return

        val checkScript =
            "(function(){return window.location.origin==='${OriginPolicy.APP_ORIGIN}'&&document.getElementById('root')!==null&&document.documentElement.dataset.authDenied!=='1';})()"
        webView.evaluateJavascript(checkScript) { raw ->
            shareCheckInFlight.set(false)
            if (isFinishing || isDestroyed) return@evaluateJavascript
            val live = raw?.trim() == "true" && OriginPolicy.isAuthenticatedAppPage(currentTopLevelUrl)
            if (!live) {
                isAppShellReady = false
                return@evaluateJavascript
            }

            val attempt = shareCoordinator.beginNextAttempt { shareStore.hasActive(it) } ?: return@evaluateJavascript
            val script = NativeShareStore.buildDeliveryScript(
                token = attempt.token,
                attemptId = attempt.attemptId,
                verifyOnly = attempt.verifyOnly,
            )
            if (script == null) {
                shareCoordinator.abortInvalidAttempt(attempt.token, attempt.attemptId)
                shareStore.release(attempt.token)
                deliverNextPendingShare()
                return@evaluateJavascript
            }

            val timeout = Runnable {
                shareTimers.take(attempt.attemptId)
                val timedOut = shareCoordinator.deferOnTimeout(
                    token = attempt.token,
                    attemptId = attempt.attemptId,
                    isActive = { shareStore.hasActive(it) },
                )
                if (timedOut) {
                    onShareDeliveryDeferredUi(attempt.attemptId)
                }
            }
            shareTimers.register(attempt.attemptId, timeout)
            mainHandler.postDelayed(timeout, SHARE_DELIVERY_TIMEOUT_MS)
            webView.evaluateJavascript(script, null)
        }
    }

    private fun cancelShareTimeout(attemptId: Long) {
        shareTimers.take(attemptId)?.let { mainHandler.removeCallbacks(it) }
    }

    private fun requeueInFlightShareOnNavigation() {
        val requeued = shareCoordinator.requeueOnNavigation { shareStore.hasActive(it) } ?: return
        if (requeued.attemptId > 0L) {
            cancelShareTimeout(requeued.attemptId)
        }
    }

    private fun onShareDeliveryDeferredUi(attemptId: Long) {
        cancelShareTimeout(attemptId)
        if (!isFinishing && !isDestroyed && OriginPolicy.isAuthenticatedAppPage(currentTopLevelUrl)) {
            // Re-verify live shell state without stranding MediaStore screenshot reads if the page is healthy.
            verifyLiveAppShellAndNotify(deliverShares = false)
        } else {
            isAppShellReady = false
        }
    }

    private fun onShareDeliveryCompletedUi(attemptId: Long) {
        cancelShareTimeout(attemptId)
        if (!isFinishing && !isDestroyed && shareCoordinator.hasPending()) {
            mainHandler.postDelayed({ deliverNextPendingShare() }, SHARE_QUEUE_NEXT_DELAY_MS)
        }
    }

    private fun isReadableContentUri(uri: Uri): Boolean {
        if (!uri.scheme.equals("content", ignoreCase = true)) return false
        return try {
            contentResolver.openAssetFileDescriptor(uri, "r")?.use { true } ?: false
        } catch (_: Exception) {
            false
        }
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
        private const val EXTRA_SHARE_HANDLED = "com.warmdevs.optimusdesk.EXTRA_SHARE_HANDLED"
        private const val POPUP_CLEANUP_DELAY_MS = 5_000L
        private const val SHARE_DELIVERY_TIMEOUT_MS = 40_000L
        private const val SHARE_QUEUE_NEXT_DELAY_MS = 150L
    }
}
