# Optimus Desk Android (2-in-1 WebView APK)

Thin native Kotlin WebView wrapper for `https://optimus.warmdevs.com` with direct 1-tap latest screenshot access via Android `MediaStore` (zero MacroDroid, zero background uploads, zero Tailscale dependency for screenshots).

## What it does

- Opens `https://optimus.warmdevs.com` edge-to-edge in dark mode (`#000000`) with persistent cookies (`CF_Authorization`), `domStorageEnabled`, `databaseEnabled`, hardware Back history navigation, and IME `adjustResize` / `visualViewport` support.
- Supports Cloudflare Access login (Email OTP and Cloudflare OAuth) inside the WebView while stripping `; wv` from the User-Agent and keeping all external links in Chrome Custom Tabs / system browser.
- Intercepts `GET https://optimus.warmdevs.com/api/screenshots/latest` strictly on the authenticated `https://optimus.warmdevs.com` origin and returns the newest screenshot directly from Android `MediaStore` (`<= 15 MB`, verified image magic bytes, `X-Screenshot-Id` / `X-Screenshot-Name` / `X-Screenshot-Captured-At`).
- Keeps full PWA parity: native multi-file chooser (`onShowFileChooser`), origin-pinned microphone capture (`RECORD_AUDIO` for dictation & voice calls), and Android Share target (`ACTION_SEND` / `ACTION_SEND_MULTIPLE`) routed into Optimus Desk's IndexedDB share consumer (`optimus-desk-share`).

## Build and test

```bash
chmod +x prototypes/optimus-desk/android/build-apk.sh
prototypes/optimus-desk/android/build-apk.sh
```

The signing keystore lives outside Git at `/var/lib/optimus-desk-bridge/optimus-desk-android.jks` (`0600`) with password in `/var/lib/optimus-desk-bridge/optimus-desk-android.keypass` (`0600`), and the signed APK is written to `/var/lib/optimus-desk-bridge/optimus-desk.apk`.
