package com.warmdevs.optimusdesk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OriginPolicyTest {

    @Test
    fun `allows exact app origin and rejects spoofed hosts schemes ports and userinfo`() {
        assertTrue(OriginPolicy.isAppOrigin("https://optimus.warmdevs.com/"))
        assertTrue(OriginPolicy.isAppOrigin("https://OPTIMUS.WARMDEVS.COM:443/api/screenshots/latest"))

        assertFalse(OriginPolicy.isAppOrigin("http://optimus.warmdevs.com/"))
        assertFalse(OriginPolicy.isAppOrigin("https://optimus.warmdevs.com:8443/"))
        assertFalse(OriginPolicy.isAppOrigin("https://optimus.warmdevs.com.evil.com/"))
        assertFalse(OriginPolicy.isAppOrigin("https://evil.com/https://optimus.warmdevs.com/"))
        assertFalse(OriginPolicy.isAppOrigin("https://optimus.warmdevs.com@evil.com/"))
        assertFalse(OriginPolicy.isAppOrigin("https://optimus.warmdevs.com\\@evil.com/"))
        assertFalse(OriginPolicy.isAppOrigin("https://optimus.warmdevs.com./"))
        assertFalse(OriginPolicy.isAppOrigin("javascript:alert(1)"))
        assertFalse(OriginPolicy.isAppOrigin("file:///data/data/com.warmdevs.optimusdesk/"))
        assertFalse(OriginPolicy.isAppOrigin(null))
    }

    @Test
    fun `keeps only app and cloudflare access auth hosts inside webview`() {
        assertTrue(OriginPolicy.shouldStayInWebView("https://optimus.warmdevs.com/#chat"))
        assertTrue(
            OriginPolicy.shouldStayInWebView(
                "https://tao-zero-trust.cloudflareaccess.com/cdn-cgi/access/login/optimus.warmdevs.com",
            ),
        )
        assertTrue(
            OriginPolicy.shouldStayInWebView(
                "https://dash.cloudflare.com/oauth2/auth?client_id=123",
            ),
        )
        assertTrue(
            OriginPolicy.shouldStayInWebView(
                "https://oauth-callbacks.cloudflareaccess.com/cdn-cgi/access/outbound-oauth-callback",
            ),
        )
        assertTrue(OriginPolicy.shouldStayInWebView("https://challenges.cloudflare.com/turnstile"))
        assertTrue(
            OriginPolicy.shouldStayInWebView(
                "https://accounts.google.com/o/oauth2/v2/auth",
                currentTopLevelUrl = "https://dash.cloudflare.com/login",
            ),
        )
        assertFalse(
            OriginPolicy.shouldStayInWebView(
                "https://accounts.google.com/o/oauth2/v2/auth",
                currentTopLevelUrl = "https://optimus.warmdevs.com/#chat",
            ),
        )

        assertFalse(OriginPolicy.shouldStayInWebView("https://github.com/artile/t3code"))
        assertFalse(OriginPolicy.shouldStayInWebView("https://evil-cloudflareaccess.com/"))
        assertFalse(OriginPolicy.shouldStayInWebView("http://optimus.warmdevs.com/"))
    }

    @Test
    fun `authenticated app page excludes login and sandboxed card paths`() {
        assertTrue(OriginPolicy.isAuthenticatedAppPage("https://optimus.warmdevs.com/"))
        assertTrue(OriginPolicy.isAuthenticatedAppPage("https://optimus.warmdevs.com/#chat"))
        assertTrue(OriginPolicy.isAuthenticatedAppPage("https://optimus.warmdevs.com/?share=abc#chat"))
        assertTrue(OriginPolicy.isAuthenticatedAppPage("https://optimus.warmdevs.com/index.html"))

        assertFalse(OriginPolicy.isAuthenticatedAppPage("https://optimus.warmdevs.com/login"))
        assertFalse(OriginPolicy.isAuthenticatedAppPage("https://optimus.warmdevs.com/login.html"))
        assertFalse(OriginPolicy.isAuthenticatedAppPage("https://optimus.warmdevs.com/card/env/123"))
        assertFalse(
            OriginPolicy.isAuthenticatedAppPage("https://tao-zero-trust.cloudflareaccess.com/"),
        )
    }

    @Test
    fun `latest screenshot intercept requires exact origin same-origin fetch and authenticated shell`() {
        val validHeaders = mapOf(
            "Sec-Fetch-Site" to "same-origin",
            "Referer" to "https://optimus.warmdevs.com/",
        )
        assertTrue(
            OriginPolicy.isLatestScreenshotRequest(
                requestUrl = "https://optimus.warmdevs.com/api/screenshots/latest",
                method = "GET",
                isForMainFrame = false,
                topLevelUrl = "https://optimus.warmdevs.com/#chat",
                headers = validHeaders,
            ),
        )

        // Works when Referrer-Policy: no-referrer omits Referer header
        assertTrue(
            OriginPolicy.isLatestScreenshotRequest(
                requestUrl = "https://optimus.warmdevs.com/api/screenshots/latest",
                method = "GET",
                isForMainFrame = false,
                topLevelUrl = "https://optimus.warmdevs.com/#cards",
                headers = mapOf("Sec-Fetch-Site" to "same-origin"),
            ),
        )

        // Rejects requests when all three origin/fetch-site proof headers are absent
        assertFalse(
            OriginPolicy.isLatestScreenshotRequest(
                requestUrl = "https://optimus.warmdevs.com/api/screenshots/latest",
                method = "GET",
                isForMainFrame = false,
                topLevelUrl = "https://optimus.warmdevs.com/#cards",
                headers = emptyMap(),
            ),
        )
        assertFalse(
            OriginPolicy.isLatestScreenshotRequest(
                requestUrl = "https://optimus.warmdevs.com/api/screenshots/latest",
                method = "GET",
                isForMainFrame = false,
                topLevelUrl = "https://optimus.warmdevs.com/#cards",
                headers = null,
            ),
        )

        // Blocks sandboxed card iframe (Origin: null, Sec-Fetch-Site: cross-site)
        assertFalse(
            OriginPolicy.isLatestScreenshotRequest(
                requestUrl = "https://optimus.warmdevs.com/api/screenshots/latest",
                method = "GET",
                isForMainFrame = false,
                topLevelUrl = "https://optimus.warmdevs.com/#cards",
                headers = mapOf("Origin" to "null", "Sec-Fetch-Site" to "cross-site"),
            ),
        )

        // Blocks card path referer
        assertFalse(
            OriginPolicy.isLatestScreenshotRequest(
                requestUrl = "https://optimus.warmdevs.com/api/screenshots/latest",
                method = "GET",
                isForMainFrame = false,
                topLevelUrl = "https://optimus.warmdevs.com/#cards",
                headers = mapOf(
                    "Sec-Fetch-Site" to "same-origin",
                    "Referer" to "https://optimus.warmdevs.com/card/e1/p1",
                ),
            ),
        )

        // Blocks top-level navigation, POST, CF Access page, login page, and wrong path
        assertFalse(
            OriginPolicy.isLatestScreenshotRequest(
                requestUrl = "https://optimus.warmdevs.com/api/screenshots/latest",
                method = "GET",
                isForMainFrame = true,
                topLevelUrl = "https://optimus.warmdevs.com/#chat",
                headers = validHeaders,
            ),
        )
        assertFalse(
            OriginPolicy.isLatestScreenshotRequest(
                requestUrl = "https://optimus.warmdevs.com/api/screenshots/latest",
                method = "POST",
                isForMainFrame = false,
                topLevelUrl = "https://optimus.warmdevs.com/#chat",
                headers = validHeaders,
            ),
        )
        assertFalse(
            OriginPolicy.isLatestScreenshotRequest(
                requestUrl = "https://optimus.warmdevs.com/api/screenshots/latest",
                method = "GET",
                isForMainFrame = false,
                topLevelUrl = "https://optimus.warmdevs.com/login",
                headers = validHeaders,
            ),
        )
        assertFalse(
            OriginPolicy.isLatestScreenshotRequest(
                requestUrl = "https://optimus.warmdevs.com/api/screenshots/latest/extra",
                method = "GET",
                isForMainFrame = false,
                topLevelUrl = "https://optimus.warmdevs.com/#chat",
                headers = validHeaders,
            ),
        )
    }

    @Test
    fun `parses native share routes strictly by uuid and bounded file index`() {
        val token = "123e4567-e89b-12d3-a456-426614174000"
        val headers = mapOf("Sec-Fetch-Site" to "same-origin")

        val meta = OriginPolicy.parseNativeShareRequest(
            requestUrl = "https://optimus.warmdevs.com/api/_native/share/$token",
            method = "GET",
            isForMainFrame = false,
            topLevelUrl = "https://optimus.warmdevs.com/#chat",
            headers = headers,
        )
        assertEquals(NativeShareRoute.Metadata(token), meta)

        val file = OriginPolicy.parseNativeShareRequest(
            requestUrl = "https://optimus.warmdevs.com/api/_native/share/$token/file/3",
            method = "GET",
            isForMainFrame = false,
            topLevelUrl = "https://optimus.warmdevs.com/#chat",
            headers = headers,
        )
        assertEquals(NativeShareRoute.FilePart(token, 3), file)

        val written = OriginPolicy.parseNativeShareRequest(
            requestUrl = "https://optimus.warmdevs.com/api/_native/share/$token/written?attempt=1",
            method = "POST",
            isForMainFrame = false,
            topLevelUrl = "https://optimus.warmdevs.com/#chat",
            headers = headers,
        )
        assertEquals(NativeShareRoute.Written(token, 1L), written)

        val ack = OriginPolicy.parseNativeShareRequest(
            requestUrl = "https://optimus.warmdevs.com/api/_native/share/$token/ack?attempt=42",
            method = "POST",
            isForMainFrame = false,
            topLevelUrl = "https://optimus.warmdevs.com/#chat",
            headers = headers,
        )
        assertEquals(NativeShareRoute.Ack(token, 42L), ack)

        val defer = OriginPolicy.parseNativeShareRequest(
            requestUrl = "https://optimus.warmdevs.com/api/_native/share/$token/defer?attempt=7",
            method = "POST",
            isForMainFrame = false,
            topLevelUrl = "https://optimus.warmdevs.com/#chat",
            headers = headers,
        )
        assertEquals(NativeShareRoute.Defer(token, 7L), defer)

        val recheck = OriginPolicy.parseNativeShareRequest(
            requestUrl = "https://optimus.warmdevs.com/api/_native/share/$token/recheck?attempt=9",
            method = "POST",
            isForMainFrame = false,
            topLevelUrl = "https://optimus.warmdevs.com/#chat",
            headers = headers,
        )
        assertEquals(NativeShareRoute.Recheck(token, 9L), recheck)

        val fail = OriginPolicy.parseNativeShareRequest(
            requestUrl = "https://optimus.warmdevs.com/api/_native/share/$token/fail?attempt=3",
            method = "POST",
            isForMainFrame = false,
            topLevelUrl = "https://optimus.warmdevs.com/#chat",
            headers = headers,
        )
        assertEquals(NativeShareRoute.Fail(token, 3L), fail)

        assertNull(
            OriginPolicy.parseNativeShareRequest(
                requestUrl = "https://optimus.warmdevs.com/api/_native/share/$token/defer",
                method = "GET",
                isForMainFrame = false,
                topLevelUrl = "https://optimus.warmdevs.com/#chat",
                headers = headers,
            ),
        )

        assertNull(
            OriginPolicy.parseNativeShareRequest(
                requestUrl = "https://optimus.warmdevs.com/api/_native/share/$token/ack",
                method = "GET",
                isForMainFrame = false,
                topLevelUrl = "https://optimus.warmdevs.com/#chat",
                headers = headers,
            ),
        )

        assertNull(
            OriginPolicy.parseNativeShareRequest(
                requestUrl = "https://optimus.warmdevs.com/api/_native/share/$token/file/6",
                method = "GET",
                isForMainFrame = false,
                topLevelUrl = "https://optimus.warmdevs.com/#chat",
                headers = headers,
            ),
        )
        assertNull(
            OriginPolicy.parseNativeShareRequest(
                requestUrl = "https://optimus.warmdevs.com/api/_native/share/../etc/passwd",
                method = "GET",
                isForMainFrame = false,
                topLevelUrl = "https://optimus.warmdevs.com/#chat",
                headers = headers,
            ),
        )
    }

    @Test
    fun `classifies external urls safely and blocks dangerous schemes`() {
        assertEquals(ExternalUrlAction.CUSTOM_TAB, OriginPolicy.classifyExternalUrl("https://github.com/pingdotgg"))
        assertEquals(ExternalUrlAction.CUSTOM_TAB, OriginPolicy.classifyExternalUrl("http://example.com"))
        assertEquals(ExternalUrlAction.SYSTEM_VIEW, OriginPolicy.classifyExternalUrl("t3-thread://v2/env/thread"))
        assertEquals(ExternalUrlAction.SYSTEM_VIEW, OriginPolicy.classifyExternalUrl("mailto:test@example.com"))
        assertEquals(ExternalUrlAction.BLOCK, OriginPolicy.classifyExternalUrl("intent://scan/#Intent;end"))
        assertEquals(ExternalUrlAction.BLOCK, OriginPolicy.classifyExternalUrl("file:///etc/passwd"))
        assertEquals(ExternalUrlAction.BLOCK, OriginPolicy.classifyExternalUrl("content://com.example/secret"))
        assertEquals(ExternalUrlAction.BLOCK, OriginPolicy.classifyExternalUrl("javascript:alert(1)"))
    }

    @Test
    fun `strips webview wv marker from user agent`() {
        val raw =
            "Mozilla/5.0 (Linux; Android 15; Pixel 8 Pro Build/AP3A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36"
        val sanitized = OriginPolicy.sanitizeUserAgent(raw)
        assertFalse(sanitized.contains("; wv"))
        assertTrue(sanitized.contains("Pixel 8 Pro Build/AP3A)"))
        assertNotNull(OriginPolicy.parseStrictHttpsUri(OriginPolicy.APP_URL))
    }
}
