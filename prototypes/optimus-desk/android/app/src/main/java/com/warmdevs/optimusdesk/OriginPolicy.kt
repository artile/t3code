package com.warmdevs.optimusdesk

import java.net.URI
import java.util.Locale

enum class ExternalUrlAction {
    CUSTOM_TAB,
    SYSTEM_VIEW,
    BLOCK,
}

sealed interface NativeShareRoute {
    data class Metadata(val token: String) : NativeShareRoute
    data class FilePart(val token: String, val index: Int) : NativeShareRoute
    data class Written(val token: String, val attemptId: Long?) : NativeShareRoute
    data class Ack(val token: String, val attemptId: Long?) : NativeShareRoute
    data class Defer(val token: String, val attemptId: Long?) : NativeShareRoute
    data class Recheck(val token: String, val attemptId: Long?) : NativeShareRoute
    data class Fail(val token: String, val attemptId: Long?) : NativeShareRoute
}

/**
 * Pure URL/origin security policy for Optimus Desk WebView.
 * All native capabilities are strictly pinned to https://optimus.warmdevs.com.
 */
object OriginPolicy {
    const val APP_HOST = "optimus.warmdevs.com"
    const val APP_ORIGIN = "https://$APP_HOST"
    const val APP_URL = "$APP_ORIGIN/"
    const val LATEST_SCREENSHOT_PATH = "/api/screenshots/latest"
    const val NATIVE_SHARE_PREFIX = "/api/_native/share/"

    private val IN_APP_HOSTS = setOf(
        APP_HOST,
        "tao-zero-trust.cloudflareaccess.com",
        "oauth-callbacks.cloudflareaccess.com",
        "dash.cloudflare.com",
        "challenges.cloudflare.com",
        "sso.cloudflare.com",
        "accounts.cloudflare.com",
    )

    private val AUTH_FLOW_HOSTS = setOf(
        "tao-zero-trust.cloudflareaccess.com",
        "oauth-callbacks.cloudflareaccess.com",
        "dash.cloudflare.com",
        "challenges.cloudflare.com",
        "sso.cloudflare.com",
        "accounts.cloudflare.com",
        "accounts.google.com",
    )

    private val AUTH_DELEGATED_IDP_HOSTS = setOf(
        "accounts.google.com",
        "accounts.youtube.com",
    )

    private val SHARE_METADATA_REGEX =
        Regex("^/api/_native/share/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$")
    private val SHARE_FILE_REGEX =
        Regex("^/api/_native/share/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/file/([0-5])$")
    private val SHARE_WRITTEN_REGEX =
        Regex("^/api/_native/share/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/written$")
    private val SHARE_ACK_REGEX =
        Regex("^/api/_native/share/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/ack$")
    private val SHARE_DEFER_REGEX =
        Regex("^/api/_native/share/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/defer$")
    private val SHARE_RECHECK_REGEX =
        Regex("^/api/_native/share/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/recheck$")
    private val SHARE_FAIL_REGEX =
        Regex("^/api/_native/share/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/fail$")
    private val ATTEMPT_QUERY_REGEX = Regex("(?:^|&)attempt=([0-9]{1,18})(?:&|$)")
    private val WV_TOKEN_REGEX = Regex(";\\s*wv(?=\\s*[;)])")

    fun parseStrictHttpsUri(rawUrl: String?): URI? {
        if (rawUrl.isNullOrBlank()) return null
        val trimmed = rawUrl.trim()
        val uri = try {
            URI(trimmed)
        } catch (_: Exception) {
            return null
        }
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return null
        if (scheme != "https") return null
        if (uri.rawUserInfo != null) return null
        val rawAuthority = uri.rawAuthority ?: return null
        if (rawAuthority.contains('\\') || rawAuthority.contains('@')) return null
        val host = uri.host?.lowercase(Locale.ROOT) ?: return null
        if (host.isEmpty() || host.endsWith(".")) return null
        if (uri.port != -1 && uri.port != 443) return null
        return uri
    }

    fun isAppOrigin(rawUrl: String?): Boolean {
        val uri = parseStrictHttpsUri(rawUrl) ?: return false
        return uri.host.lowercase(Locale.ROOT) == APP_HOST
    }

    /**
     * True only for the main authenticated app shell on https://optimus.warmdevs.com/
     * (never /login, /card/... sandboxed iframes, or Cloudflare Access pages).
     */
    fun isAuthenticatedAppPage(rawUrl: String?): Boolean {
        val uri = parseStrictHttpsUri(rawUrl) ?: return false
        if (uri.host.lowercase(Locale.ROOT) != APP_HOST) return false
        val path = uri.rawPath ?: ""
        return path.isEmpty() || path == "/" || path == "/index.html"
    }

    fun shouldStayInWebView(rawUrl: String?, currentTopLevelUrl: String? = null): Boolean {
        val uri = parseStrictHttpsUri(rawUrl) ?: return false
        val host = uri.host.lowercase(Locale.ROOT)
        if (host in IN_APP_HOSTS) return true
        val currentHost = parseStrictHttpsUri(currentTopLevelUrl)?.host?.lowercase(Locale.ROOT)
        return currentHost in AUTH_FLOW_HOSTS && host in AUTH_DELEGATED_IDP_HOSTS
    }

    fun classifyExternalUrl(rawUrl: String?): ExternalUrlAction {
        if (rawUrl.isNullOrBlank()) return ExternalUrlAction.BLOCK
        val uri = try {
            URI(rawUrl.trim())
        } catch (_: Exception) {
            return ExternalUrlAction.BLOCK
        }
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return ExternalUrlAction.BLOCK
        return when (scheme) {
            "https", "http" -> {
                val host = uri.host
                if (host.isNullOrBlank() || uri.rawAuthority?.contains('\\') == true) {
                    ExternalUrlAction.BLOCK
                } else {
                    ExternalUrlAction.CUSTOM_TAB
                }
            }
            "mailto", "tel", "t3-thread" -> ExternalUrlAction.SYSTEM_VIEW
            else -> ExternalUrlAction.BLOCK
        }
    }

    /**
     * Verifies a WebView subresource request is a legitimate same-origin fetch from the main
     * https://optimus.warmdevs.com app shell. Requires at least one positive origin/fetch-site
     * proof header (never passes when all three headers are absent) so opaque-origin sandboxed
     * card iframes and cross-origin scripts cannot invoke native endpoints.
     */
    fun isAllowedNativeApiRequest(
        requestUrl: String?,
        method: String?,
        expectedMethod: String = "GET",
        isForMainFrame: Boolean,
        topLevelUrl: String?,
        headers: Map<String, String>?,
    ): Boolean {
        if (isForMainFrame) return false
        if (!method.equals(expectedMethod, ignoreCase = true)) return false
        if (!isAppOrigin(requestUrl)) return false
        if (!isAuthenticatedAppPage(topLevelUrl)) return false

        val secFetchSite = headerValue(headers, "Sec-Fetch-Site")
        val originHeader = headerValue(headers, "Origin")
        val refererHeader = headerValue(headers, "Referer")

        if (secFetchSite == null && originHeader == null && refererHeader == null) {
            return false
        }
        if (secFetchSite != null && !secFetchSite.equals("same-origin", ignoreCase = true)) {
            return false
        }
        if (originHeader != null && !isAppOrigin(originHeader)) {
            return false
        }
        if (refererHeader != null && !isAuthenticatedAppPage(refererHeader)) {
            return false
        }
        return true
    }

    fun isLatestScreenshotRequest(
        requestUrl: String?,
        method: String?,
        isForMainFrame: Boolean,
        topLevelUrl: String?,
        headers: Map<String, String>?,
    ): Boolean {
        if (!isAllowedNativeApiRequest(
                requestUrl = requestUrl,
                method = method,
                expectedMethod = "GET",
                isForMainFrame = isForMainFrame,
                topLevelUrl = topLevelUrl,
                headers = headers,
            )
        ) {
            return false
        }
        val uri = parseStrictHttpsUri(requestUrl) ?: return false
        return uri.rawPath == LATEST_SCREENSHOT_PATH
    }

    fun parseNativeShareRequest(
        requestUrl: String?,
        method: String?,
        isForMainFrame: Boolean,
        topLevelUrl: String?,
        headers: Map<String, String>?,
    ): NativeShareRoute? {
        val uri = parseStrictHttpsUri(requestUrl) ?: return null
        val path = uri.rawPath ?: return null

        val attemptId = uri.rawQuery?.let { query ->
            ATTEMPT_QUERY_REGEX.find(query)?.groupValues?.get(1)?.toLongOrNull()
        }

        SHARE_WRITTEN_REGEX.matchEntire(path)?.let { match ->
            if (!isAllowedNativeApiRequest(
                    requestUrl = requestUrl,
                    method = method,
                    expectedMethod = "POST",
                    isForMainFrame = isForMainFrame,
                    topLevelUrl = topLevelUrl,
                    headers = headers,
                )
            ) {
                return null
            }
            return NativeShareRoute.Written(match.groupValues[1], attemptId)
        }

        SHARE_ACK_REGEX.matchEntire(path)?.let { match ->
            if (!isAllowedNativeApiRequest(
                    requestUrl = requestUrl,
                    method = method,
                    expectedMethod = "POST",
                    isForMainFrame = isForMainFrame,
                    topLevelUrl = topLevelUrl,
                    headers = headers,
                )
            ) {
                return null
            }
            return NativeShareRoute.Ack(match.groupValues[1], attemptId)
        }

        SHARE_DEFER_REGEX.matchEntire(path)?.let { match ->
            if (!isAllowedNativeApiRequest(
                    requestUrl = requestUrl,
                    method = method,
                    expectedMethod = "POST",
                    isForMainFrame = isForMainFrame,
                    topLevelUrl = topLevelUrl,
                    headers = headers,
                )
            ) {
                return null
            }
            return NativeShareRoute.Defer(match.groupValues[1], attemptId)
        }

        SHARE_RECHECK_REGEX.matchEntire(path)?.let { match ->
            if (!isAllowedNativeApiRequest(
                    requestUrl = requestUrl,
                    method = method,
                    expectedMethod = "POST",
                    isForMainFrame = isForMainFrame,
                    topLevelUrl = topLevelUrl,
                    headers = headers,
                )
            ) {
                return null
            }
            return NativeShareRoute.Recheck(match.groupValues[1], attemptId)
        }

        SHARE_FAIL_REGEX.matchEntire(path)?.let { match ->
            if (!isAllowedNativeApiRequest(
                    requestUrl = requestUrl,
                    method = method,
                    expectedMethod = "POST",
                    isForMainFrame = isForMainFrame,
                    topLevelUrl = topLevelUrl,
                    headers = headers,
                )
            ) {
                return null
            }
            return NativeShareRoute.Fail(match.groupValues[1], attemptId)
        }

        if (!isAllowedNativeApiRequest(
                requestUrl = requestUrl,
                method = method,
                expectedMethod = "GET",
                isForMainFrame = isForMainFrame,
                topLevelUrl = topLevelUrl,
                headers = headers,
            )
        ) {
            return null
        }
        SHARE_METADATA_REGEX.matchEntire(path)?.let { match ->
            return NativeShareRoute.Metadata(match.groupValues[1])
        }
        SHARE_FILE_REGEX.matchEntire(path)?.let { match ->
            val index = match.groupValues[2].toIntOrNull() ?: return null
            return NativeShareRoute.FilePart(match.groupValues[1], index)
        }
        return null
    }

    /** Removes the `; wv` marker so OAuth/IdP login flows do not reject the embedded WebView. */
    fun sanitizeUserAgent(rawUa: String): String {
        return WV_TOKEN_REGEX.replace(rawUa, "").replace(Regex("\\s{2,}"), " ").trim()
    }

    private fun headerValue(headers: Map<String, String>?, name: String): String? {
        if (headers.isNullOrEmpty()) return null
        for ((key, value) in headers) {
            if (key.equals(name, ignoreCase = true)) {
                return value.trim().takeIf { it.isNotEmpty() }
            }
        }
        return null
    }
}
