package com.warmdevs.optimusdesk

import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

data class StagedShareFile(
    val name: String,
    val mimeType: String,
    val file: File,
    val sizeBytes: Long,
)

data class StagedShare(
    val token: String,
    val createdAtMs: Long,
    val title: String,
    val text: String,
    val files: List<StagedShareFile>,
    val droppedCount: Int,
    val droppedTooLarge: Int,
    val droppedTooMany: Int,
    val droppedEmpty: Int,
    val dir: File,
)

/**
 * Stages Android ACTION_SEND / ACTION_SEND_MULTIPLE payloads in app-private cache so they can be
 * delivered cleanly into Optimus Desk's existing IndexedDB share consumer (`optimus-desk-share`).
 * Only accepts `content://` URIs (never `file://`) to prevent local file exfiltration.
 */
class NativeShareStore(
    cacheDir: File,
) {
    private val rootDir = File(cacheDir, "native-shares")
    private val entries = ConcurrentHashMap<String, StagedShare>()

    /** Deletes leftover share directories from prior crashed/killed sessions. */
    fun cleanOrphanedOnStartup() {
        val activeTokens = entries.keys.toSet()
        rootDir.listFiles()?.forEach { child ->
            if (child.name !in activeTokens) {
                child.deleteRecursively()
            }
        }
    }

    fun stageFromIntent(intent: Intent, contentResolver: ContentResolver): String? {
        pruneExpired()
        val action = intent.action
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return null

        val title = try {
            intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim()?.take(1000).orEmpty()
        } catch (_: Exception) {
            ""
        }
        val text = try {
            intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim()?.take(16_000).orEmpty()
        } catch (_: Exception) {
            ""
        }

        val incomingUris = collectContentUris(intent)
        if (title.isEmpty() && text.isEmpty() && incomingUris.isEmpty()) return null

        val token = UUID.randomUUID().toString().lowercase(Locale.ROOT)
        val shareDir = File(rootDir, token).apply { mkdirs() }

        val stagedFiles = mutableListOf<StagedShareFile>()
        var droppedEmpty = 0
        var droppedTooLarge = 0
        var droppedTooMany = 0
        var totalBytes = 0L

        for (uri in incomingUris) {
            if (stagedFiles.size >= MAX_SHARED_FILES) {
                droppedTooMany += 1
                continue
            }
            val staged = copyContentUri(uri, contentResolver, shareDir, stagedFiles.size, totalBytes)
            when (staged) {
                is CopyResult.Ok -> {
                    stagedFiles += staged.file
                    totalBytes += staged.file.sizeBytes
                }
                CopyResult.Empty -> droppedEmpty += 1
                CopyResult.TooLarge -> droppedTooLarge += 1
            }
        }

        val droppedCount = droppedEmpty + droppedTooLarge + droppedTooMany
        if (title.isEmpty() && text.isEmpty() && stagedFiles.isEmpty() && droppedCount == 0) {
            shareDir.deleteRecursively()
            return null
        }

        val record = StagedShare(
            token = token,
            createdAtMs = System.currentTimeMillis(),
            title = title,
            text = text,
            files = stagedFiles,
            droppedCount = droppedCount,
            droppedTooLarge = droppedTooLarge,
            droppedTooMany = droppedTooMany,
            droppedEmpty = droppedEmpty,
            dir = shareDir,
        )
        entries[token] = record
        return token
    }

    fun readMetadataJson(token: String): ByteArray? {
        pruneExpired()
        val share = entries[token] ?: return null
        val filesJson = JSONArray()
        share.files.forEachIndexed { index, file ->
            filesJson.put(
                JSONObject()
                    .put("index", index)
                    .put("name", file.name)
                    .put("type", file.mimeType)
                    .put("size", file.sizeBytes),
            )
        }
        val payload = JSONObject()
            .put("token", share.token)
            .put("createdAt", share.createdAtMs)
            .put("title", share.title)
            .put("text", share.text)
            .put("url", "")
            .put("files", filesJson)
            .put("droppedCount", share.droppedCount)
            .put("droppedTooLarge", share.droppedTooLarge)
            .put("droppedTooMany", share.droppedTooMany)
            .put("droppedEmpty", share.droppedEmpty)
        return payload.toString().toByteArray(Charsets.UTF_8)
    }

    fun openFileStream(token: String, index: Int): Pair<String, InputStream>? {
        pruneExpired()
        val share = entries[token] ?: return null
        val staged = share.files.getOrNull(index) ?: return null
        if (!staged.file.isFile) return null
        return try {
            staged.mimeType to FileInputStream(staged.file)
        } catch (_: Exception) {
            null
        }
    }

    fun hasActive(token: String): Boolean {
        pruneExpired()
        return entries.containsKey(token)
    }

    fun release(token: String) {
        val removed = entries.remove(token)
        removed?.dir?.deleteRecursively()
    }

    fun clearAll() {
        entries.clear()
        rootDir.deleteRecursively()
    }

    private fun pruneExpired() {
        val now = System.currentTimeMillis()
        val expiredTokens = entries.values
            .filter { now - it.createdAtMs > SHARE_TTL_MS }
            .map { it.token }
        for (token in expiredTokens) {
            release(token)
        }
    }

    private fun collectContentUris(intent: Intent): List<Uri> {
        val unique = LinkedHashSet<Uri>()
        try {
            if (intent.action == Intent.ACTION_SEND) {
                val streamUri = getParcelableExtraCompat(intent, Intent.EXTRA_STREAM)
                if (streamUri != null && streamUri.scheme.equals("content", ignoreCase = true)) {
                    unique += streamUri
                }
            } else if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
                val streamUris = getParcelableArrayListExtraCompat(intent, Intent.EXTRA_STREAM)
                for (uri in streamUris) {
                    if (uri.scheme.equals("content", ignoreCase = true)) {
                        unique += uri
                    }
                }
            }
        } catch (_: Exception) {
            // Ignore malformed parcelable extras from third-party apps.
        }
        val clip = try {
            intent.clipData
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
                    unique += uri
                }
            }
        }
        return unique.toList()
    }

    private sealed interface CopyResult {
        data class Ok(val file: StagedShareFile) : CopyResult
        data object Empty : CopyResult
        data object TooLarge : CopyResult
    }

    private fun copyContentUri(
        uri: Uri,
        contentResolver: ContentResolver,
        shareDir: File,
        index: Int,
        currentTotalBytes: Long,
    ): CopyResult {
        val mime = try {
            contentResolver.getType(uri)
                ?.substringBefore(';')
                ?.trim()
                ?.lowercase(Locale.ROOT)
                ?.takeIf { it.isNotEmpty() }
        } catch (_: Exception) {
            null
        } ?: "application/octet-stream"

        val displayName = resolveDisplayName(uri, contentResolver) ?: defaultName(mime, index)
        val outFile = File(shareDir, "file-$index.bin")

        val copiedBytes = try {
            contentResolver.openInputStream(uri)?.use { input ->
                FileOutputStream(outFile).use { output ->
                    val buffer = ByteArray(16 * 1024)
                    var written = 0L
                    while (true) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        written += read
                        if (written > MAX_SHARED_FILE_BYTES || currentTotalBytes + written > MAX_TOTAL_SHARED_BYTES) {
                            return CopyResult.TooLarge.also { outFile.delete() }
                        }
                        output.write(buffer, 0, read)
                    }
                    written
                }
            } ?: return CopyResult.Empty
        } catch (_: Exception) {
            outFile.delete()
            return CopyResult.Empty
        }

        if (copiedBytes <= 0L) {
            outFile.delete()
            return CopyResult.Empty
        }

        return CopyResult.Ok(
            StagedShareFile(
                name = sanitizeShareName(displayName, index),
                mimeType = mime,
                file = outFile,
                sizeBytes = copiedBytes,
            ),
        )
    }

    private fun resolveDisplayName(uri: Uri, contentResolver: ContentResolver): String? {
        return try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) cursor.getString(idx)?.trim()?.takeIf { it.isNotEmpty() } else null
                } else {
                    null
                }
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun sanitizeShareName(raw: String, index: Int): String {
        val clean = raw
            .substringAfterLast('/')
            .substringAfterLast('\\')
            .replace(Regex("[\\p{Cntrl}\"]"), "")
            .trim()
            .take(120)
        return clean.ifEmpty { "shared-${index + 1}.bin" }
    }

    private fun defaultName(mime: String, index: Int): String {
        val ext = when (mime) {
            "image/png" -> "png"
            "image/jpeg" -> "jpg"
            "image/webp" -> "webp"
            "image/gif" -> "gif"
            "application/pdf" -> "pdf"
            "text/plain" -> "txt"
            else -> "bin"
        }
        return "shared-${index + 1}.$ext"
    }

    private fun getParcelableExtraCompat(intent: Intent, key: String): Uri? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(key, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(key)
        }
    }

    private fun getParcelableArrayListExtraCompat(intent: Intent, key: String): List<Uri> {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableArrayListExtra(key, Uri::class.java).orEmpty()
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableArrayListExtra<Uri>(key).orEmpty()
        }
    }

    companion object {
        const val MAX_SHARED_FILES = 6
        const val MAX_SHARED_FILE_BYTES = 50L * 1024L * 1024L
        const val MAX_TOTAL_SHARED_BYTES = 100L * 1024L * 1024L
        const val SHARE_TTL_MS = 15L * 60L * 1000L

        private val TOKEN_REGEX = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

        /**
         * Builds a static, injection-safe JS script that fetches a staged share from the origin-pinned
         * native interceptor, writes it into Optimus Desk's IndexedDB `optimus-desk-share`, opens
         * `#chat?share=<token>`, waits until the chat view consumes and deletes the IndexedDB record,
         * and only then acknowledges delivery via `POST /api/_native/share/<token>/ack`.
         *
         * Separates `defer` (authDenied/shell unavailable: keep files until TTL), `fail` (permanent
         * failure: show `#chat?share_error=1`), and `ack` (consumed by chat: safe to delete & advance).
         */
        fun buildDeliveryScript(token: String): String? {
            if (!TOKEN_REGEX.matches(token)) return null
            return """
                (async function() {
                  var token = '$token';
                  var postControl = function(action) {
                    return fetch('/api/_native/share/' + token + '/' + action, {
                      method: 'POST',
                      cache: 'no-store'
                    }).catch(function() {});
                  };
                  var isShellLive = function() {
                    return (
                      window.location.origin === '${OriginPolicy.APP_ORIGIN}' &&
                      document.documentElement.dataset.authDenied !== '1' &&
                      document.getElementById('root') !== null
                    );
                  };
                  if (!isShellLive()) {
                    await postControl('defer');
                    return;
                  }
                  var fail = async function() {
                    await postControl('fail');
                    if (isShellLive()) {
                      window.location.hash = '#chat?share_error=1';
                    }
                  };
                  var fetchWithTimeout = function(url, options, ms) {
                    var opts = Object.assign({}, options || {});
                    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
                    var timer;
                    if (ctrl) {
                      opts.signal = ctrl.signal;
                      timer = setTimeout(function() { ctrl.abort(); }, ms);
                    }
                    return fetch(url, opts).finally(function() { clearTimeout(timer); });
                  };
                  var openDb = function(timeoutMs) {
                    return new Promise(function(resolve, reject) {
                      var settled = false;
                      var timer = setTimeout(function() {
                        if (!settled) {
                          settled = true;
                          reject(new Error('idb open timeout'));
                        }
                      }, timeoutMs || 3000);
                      var req = indexedDB.open('optimus-desk-share', 1);
                      req.onupgradeneeded = function() {
                        var d = req.result;
                        if (!d.objectStoreNames.contains('shares')) {
                          d.createObjectStore('shares', { keyPath: 'token' });
                        }
                      };
                      req.onsuccess = function() {
                        clearTimeout(timer);
                        if (settled) {
                          try { req.result.close(); } catch (_c) {}
                          return;
                        }
                        settled = true;
                        resolve(req.result);
                      };
                      req.onerror = function() {
                        clearTimeout(timer);
                        if (!settled) {
                          settled = true;
                          reject(req.error || new Error('idb open error'));
                        }
                      };
                      req.onblocked = function() {
                        clearTimeout(timer);
                        if (!settled) {
                          settled = true;
                          reject(new Error('idb blocked'));
                        }
                      };
                    });
                  };
                  var isRecordStillPending = async function() {
                    var db = await openDb(2000);
                    try {
                      return await new Promise(function(resolve, reject) {
                        var tx = db.transaction('shares', 'readonly');
                        var req = tx.objectStore('shares').get(token);
                        var exists = false;
                        var timer = setTimeout(function() {
                          try { tx.abort(); } catch (_a) {}
                        }, 2000);
                        req.onsuccess = function() { exists = Boolean(req.result); };
                        tx.oncomplete = function() { clearTimeout(timer); resolve(exists); };
                        tx.onerror = function() { clearTimeout(timer); reject(tx.error || new Error('idb readonly error')); };
                        tx.onabort = function() { clearTimeout(timer); reject(tx.error || new Error('idb readonly abort')); };
                      });
                    } finally {
                      db.close();
                    }
                  };
                  var targetHash = '#chat?share=' + encodeURIComponent(token);
                  var clearStaleTokenHash = function() {
                    try {
                      if (window.location.hash === targetHash) {
                        window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + '#chat');
                      }
                    } catch (_histErr) {}
                  };
                  var tryReclaimUnconsumedRecord = async function() {
                    try {
                      var cleanupDb = await openDb(2000);
                      try {
                        return await new Promise(function(resolve) {
                          var tx = cleanupDb.transaction('shares', 'readwrite');
                          var store = tx.objectStore('shares');
                          var existed = false;
                          var timer = setTimeout(function() {
                            try { tx.abort(); } catch (_a) {}
                          }, 2000);
                          var getReq = store.get(token);
                          getReq.onsuccess = function() {
                            if (getReq.result) {
                              existed = true;
                              store.delete(token);
                            }
                          };
                          tx.oncomplete = function() { clearTimeout(timer); resolve(existed ? 'reclaimed' : 'consumed'); };
                          tx.onerror = function() { clearTimeout(timer); resolve('unknown'); };
                          tx.onabort = function() { clearTimeout(timer); resolve('unknown'); };
                        });
                      } finally {
                        cleanupDb.close();
                      }
                    } catch (_cleanupErr) {
                      return 'unknown';
                    }
                  };
                  var finishOrDefer = async function() {
                    var outcome = 'unknown';
                    for (var attempt = 0; attempt < 4; attempt++) {
                      outcome = await tryReclaimUnconsumedRecord();
                      if (outcome !== 'unknown') break;
                      await new Promise(function(resolve) { setTimeout(resolve, 150); });
                    }
                    if (outcome === 'reclaimed') {
                      clearStaleTokenHash();
                      await postControl('defer');
                    } else {
                      // Either confirmed 'consumed' or 'unknown' after retries: never re-queue a duplicate put.
                      await postControl('ack');
                    }
                  };
                  var didPut = false;
                  try {
                    var metaRes = await fetchWithTimeout('/api/_native/share/' + token, { cache: 'no-store' }, 3000);
                    if (!metaRes.ok) {
                      await fail();
                      return;
                    }
                    var meta = await metaRes.json();
                    var files = [];
                    var metaFiles = Array.isArray(meta.files) ? meta.files : [];
                    var failedFiles = 0;
                    for (var i = 0; i < metaFiles.length; i++) {
                      var f = metaFiles[i];
                      try {
                        var fileRes = await fetchWithTimeout('/api/_native/share/' + token + '/file/' + f.index, { cache: 'no-store' }, 3000);
                        if (!fileRes.ok) {
                          failedFiles += 1;
                          continue;
                        }
                        var blob = await fileRes.blob();
                        if (blob && blob.size > 0) {
                          files.push({ name: f.name, type: f.type, blob: blob });
                        } else {
                          failedFiles += 1;
                        }
                      } catch (_readErr) {
                        failedFiles += 1;
                      }
                    }
                    var hasText = Boolean((meta.title || '').trim() || (meta.text || '').trim() || (meta.url || '').trim());
                    if (!hasText && files.length === 0 && failedFiles > 0) {
                      await fail();
                      return;
                    }
                    if (!isShellLive()) {
                      await postControl('defer');
                      return;
                    }
                    var db = await openDb(2000);
                    try {
                      await new Promise(function(resolve, reject) {
                        var tx = db.transaction('shares', 'readwrite');
                        var timer = setTimeout(function() {
                          try { tx.abort(); } catch (_a) {}
                        }, 4000);
                        tx.objectStore('shares').put({
                          token: meta.token,
                          createdAt: Date.now(),
                          title: meta.title || '',
                          text: meta.text || '',
                          url: meta.url || '',
                          files: files,
                          droppedCount: (meta.droppedCount || 0) + failedFiles,
                          droppedTooLarge: meta.droppedTooLarge || 0,
                          droppedTooMany: meta.droppedTooMany || 0,
                          droppedEmpty: meta.droppedEmpty || 0
                        });
                        tx.oncomplete = function() { clearTimeout(timer); resolve(); };
                        tx.onerror = function() { clearTimeout(timer); reject(tx.error || new Error('idb write error')); };
                        tx.onabort = function() { clearTimeout(timer); reject(tx.error || new Error('idb write abort')); };
                      });
                    } finally {
                      db.close();
                    }
                    didPut = true;
                    if (window.location.hash === targetHash) {
                      clearStaleTokenHash();
                    }
                    window.location.hash = targetHash;
                    var deadline = Date.now() + 15000;
                    while (Date.now() < deadline) {
                      if (!isShellLive()) {
                        await finishOrDefer();
                        return;
                      }
                      var stillThere = await isRecordStillPending();
                      if (!stillThere) {
                        await postControl('ack');
                        return;
                      }
                      await new Promise(function(resolve) { setTimeout(resolve, 100); });
                    }
                    await finishOrDefer();
                  } catch (_err) {
                    if (didPut) {
                      await finishOrDefer();
                    } else if (!isShellLive()) {
                      await postControl('defer');
                    } else {
                      await fail();
                    }
                  }
                })();
            """.trimIndent()
        }
    }
}
