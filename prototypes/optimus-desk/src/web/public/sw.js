/* Optimus Desk Service Worker: PWA shell, Web Push notifications, and App Badging. */
/* Never caches /api/*, /card/*, or auth endpoints so Cloudflare Access and live data stay fresh. */

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/cdn-cgi/")) return;
  // Pass everything straight through to the network; only show a tiny offline message on failed navigation.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(
        () =>
          new Response(
            '<!doctype html><html lang="uk"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
              '<title>Optimus — офлайн</title><body style="margin:0;min-height:100dvh;display:grid;place-items:center;background:#000;color:#e5e5e5;font:15px/1.5 system-ui,sans-serif;padding:24px;text-align:center">' +
              '<div><p style="margin:0 0 12px;font-weight:600">Немає зв\'язку з Optimus</p>' +
              '<button onclick="location.reload()" style="padding:10px 18px;border:0;border-radius:10px;background:#fff;color:#000;font:600 14px system-ui,sans-serif">Оновити</button></div></body></html>',
            { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
          ),
      ),
    );
  }
});

async function applyBadge(count) {
  const n =
    typeof count === "number" && Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  try {
    if (n > 0 && typeof self.navigator?.setAppBadge === "function") {
      await self.navigator.setAppBadge(n);
    } else if (n === 0 && typeof self.navigator?.clearAppBadge === "function") {
      await self.navigator.clearAppBadge();
    }
  } catch {
    // Badging API is optional on some browsers.
  }
  if (n === 0 && typeof self.registration?.getNotifications === "function") {
    try {
      const open = await self.registration.getNotifications();
      for (const note of open) note.close();
    } catch {
      // Ignore notification cleanup failures.
    }
  }
}

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "badge") {
    event.waitUntil(applyBadge(data.count));
  }
});

self.addEventListener("push", (event) => {
  let payload = {
    title: "Optimus",
    body: "Нова картка чекає на відповідь",
    count: 1,
    tag: "optimus-cards",
    url: "/#cards",
    urgent: false,
  };
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === "object") {
        payload = {
          title: typeof parsed.title === "string" && parsed.title ? parsed.title : payload.title,
          body: typeof parsed.body === "string" ? parsed.body : payload.body,
          count:
            typeof parsed.count === "number" && Number.isFinite(parsed.count)
              ? Math.max(0, Math.floor(parsed.count))
              : payload.count,
          tag: typeof parsed.tag === "string" && parsed.tag ? parsed.tag : payload.tag,
          url:
            typeof parsed.url === "string" && parsed.url.startsWith("/") ? parsed.url : "/#cards",
          urgent: parsed.urgent === true,
        };
      }
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  event.waitUntil(
    (async () => {
      await applyBadge(payload.count);
      await self.registration.showNotification(payload.title, {
        body: payload.body,
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        tag: payload.tag,
        renotify: true,
        requireInteraction: payload.urgent,
        data: { url: payload.url, count: payload.count },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawUrl = event.notification?.data?.url;
  const targetPath = typeof rawUrl === "string" && rawUrl.startsWith("/") ? rawUrl : "/#cards";
  const targetUrl = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of all) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        if ("focus" in client) {
          await client.focus();
          if (targetPath.startsWith("/#") && "navigate" in client && client.url !== targetUrl) {
            try {
              await client.navigate(targetUrl);
            } catch {
              // Focusing the existing PWA window is enough if navigate is blocked.
            }
          }
          return;
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })(),
  );
});
