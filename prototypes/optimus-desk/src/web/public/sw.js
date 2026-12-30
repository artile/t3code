/* Optimus Desk Service Worker: PWA shell, Web Share Target, Web Push notifications, and App Badging. */
/* Never caches /api/*, /card/*, or auth endpoints so Cloudflare Access and live data stay fresh. */

const SHARE_DB = "optimus-desk-share";
const SHARE_STORE = "shares";
const SHARE_TTL_MS = 15 * 60 * 1000;
const MAX_SHARED_FILES = 6;
const MAX_SHARED_FILE_BYTES = 50 * 1024 * 1024;
const MAX_STORED_SHARES = 10;

const MIME_BY_EXT = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".avif": "image/avif",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".m4v": "video/mp4",
  ".mkv": "video/x-matroska",
  ".3gp": "video/3gpp",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".opus": "audio/opus",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".zip": "application/zip",
};

const EXT_BY_MIME = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "application/json": "json",
  "application/zip": "zip",
};

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE)) {
        db.createObjectStore(SHARE_STORE, { keyPath: "token" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveSharedPayload(record) {
  const db = await openShareDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, "readwrite");
      const store = tx.objectStore(SHARE_STORE);
      const getAll = store.getAll();
      getAll.onsuccess = () => {
        const now = Date.now();
        const kept = (getAll.result || [])
          .filter(
            (item) =>
              item && typeof item.createdAt === "number" && now - item.createdAt <= SHARE_TTL_MS,
          )
          .sort((a, b) => b.createdAt - a.createdAt);
        const keepTokens = new Set(kept.slice(0, MAX_STORED_SHARES - 1).map((item) => item.token));
        for (const item of getAll.result || []) {
          if (item && !keepTokens.has(item.token)) store.delete(item.token);
        }
        store.put(record);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

function makeShareToken() {
  if (self.crypto && typeof self.crypto.randomUUID === "function") {
    return self.crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function inferMime(name, rawType) {
  const normalized =
    typeof rawType === "string" ? rawType.split(";", 1)[0].trim().toLowerCase() : "";
  if (normalized && normalized !== "application/octet-stream") return normalized;
  const lowerName = typeof name === "string" ? name.toLowerCase() : "";
  const dot = lowerName.lastIndexOf(".");
  if (dot >= 0) {
    const ext = lowerName.slice(dot);
    if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  }
  return normalized || "application/octet-stream";
}

function defaultShareName(mimeType, idx) {
  const ext = EXT_BY_MIME[mimeType] || "bin";
  return `shared-${idx + 1}.${ext}`;
}

function collectSharedFiles(form) {
  const media = form.getAll("media").filter((entry) => entry && typeof entry !== "string");
  if (media.length > 0) return media;
  const fallback = [];
  for (const [, entry] of form.entries()) {
    if (entry && typeof entry !== "string") fallback.push(entry);
  }
  return fallback;
}

async function handleSharePost(req) {
  const token = makeShareToken();
  try {
    const form = await req.formData();
    const readStr = (name, limit) => {
      const val = form.get(name);
      return typeof val === "string" ? val.trim().slice(0, limit) : "";
    };
    const title = readStr("title", 1000);
    const text = readStr("text", 16_000);
    const url = readStr("url", 4000);
    const rawFiles = collectSharedFiles(form);
    const valid = [];
    let droppedEmpty = 0;
    let droppedTooLarge = 0;
    for (const entry of rawFiles) {
      const size = typeof entry.size === "number" ? entry.size : 0;
      if (size <= 0) {
        droppedEmpty += 1;
        continue;
      }
      if (size > MAX_SHARED_FILE_BYTES) {
        droppedTooLarge += 1;
        continue;
      }
      valid.push(entry);
    }
    const accepted = valid.slice(0, MAX_SHARED_FILES);
    const droppedTooMany = valid.length - accepted.length;
    const droppedCount = droppedEmpty + droppedTooLarge + droppedTooMany;
    const files = accepted.map((file, idx) => {
      const rawName = typeof file.name === "string" ? file.name.trim() : "";
      const type = inferMime(rawName, file.type);
      return {
        name: rawName || defaultShareName(type, idx),
        type,
        blob: file,
      };
    });
    await saveSharedPayload({
      token,
      createdAt: Date.now(),
      title,
      text,
      url,
      files,
      droppedCount,
      droppedTooLarge,
      droppedTooMany,
      droppedEmpty,
    });
    return Response.redirect(
      new URL(`/?share=${encodeURIComponent(token)}#chat`, self.location.origin).href,
      303,
    );
  } catch {
    return Response.redirect(new URL("/?share_error=1#chat", self.location.origin).href, 303);
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.method === "POST" && url.pathname === "/share") {
    event.respondWith(handleSharePost(req));
    return;
  }
  if (req.method === "GET" && url.pathname === "/share") {
    event.respondWith(Response.redirect(new URL("/#chat", self.location.origin).href, 302));
    return;
  }
  if (req.method !== "GET" || req.mode !== "navigate" || req.destination !== "document") return;
  if (url.pathname.startsWith("/cdn-cgi/") || url.pathname.startsWith("/card/")) return;
  // Pass top-level navigation straight to the network; only show a tiny offline page on network error.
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
});

async function clearStaleNotifications() {
  if (typeof self.registration?.getNotifications !== "function") return;
  try {
    const open = await self.registration.getNotifications();
    for (const note of open) note.close();
  } catch {
    // Ignore notification cleanup failures.
  }
}

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "badge" && data.count === 0) {
    event.waitUntil(clearStaleNotifications());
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
      await self.registration.showNotification(payload.title, {
        body: payload.body,
        badge: "/badge-96.png",
        tag: payload.tag,
        renotify: true,
        requireInteraction: payload.urgent,
        data: { url: payload.url, count: payload.count },
      });
      try {
        if (payload.count > 0 && typeof self.navigator?.setAppBadge === "function") {
          await self.navigator.setAppBadge(payload.count);
        } else if (payload.count === 0 && typeof self.navigator?.clearAppBadge === "function") {
          await self.navigator.clearAppBadge();
        }
      } catch {
        // Badging API inside SW is optional.
      }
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
