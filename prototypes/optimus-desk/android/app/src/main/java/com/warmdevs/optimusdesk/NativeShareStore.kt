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
         * Builds a static, injection-safe JS script that delivers a staged share into Optimus Desk's
         * IndexedDB `optimus-desk-share` with strict single-writer / single-consumer invariants:
         * - This script NEVER deletes records from `shares`; in the native APK (where Web Share Target
         *   `POST /share` is unused), Chat (`consumeSharedPayload`) is the sole remover of active tokens,
         *   so record absence after confirmed `written` proves Chat consumption.
         * - `#chat?share=<token>` is navigated ONLY after `POST .../written?attempt=<id>` returns HTTP 204
         *   (atomically verified & persisted before response), so Android always knows `verifyOnly=true`
         *   before Chat can ever consume the token.
         * - Every fetch, body read, IDB open/tx, wait poll, and final control POST fits strictly
         *   within a single 25 s global deadline (well below Android's 40 s watchdog), and every
         *   IDB Promise settles immediately on timeout even if `tx.abort()` throws `InvalidStateError`.
         */
        fun buildDeliveryScript(
            token: String,
            attemptId: Long = 1L,
            verifyOnly: Boolean = false,
        ): String? {
            if (!TOKEN_REGEX.matches(token) || attemptId <= 0L) return null
            val verifyFlag = if (verifyOnly) "true" else "false"
            return """
                (async function() {
                  var token = '$token';
                  var attemptId = $attemptId;
                  var verifyOnly = $verifyFlag;
                  var globalDeadline = Date.now() + 25000;
                  var workDeadline = globalDeadline - 2000;
                  var workRemainingMs = function(capMs) {
                    return Math.max(0, Math.min(capMs, workDeadline - Date.now()));
                  };
                  var totalRemainingMs = function(capMs) {
                    return Math.max(0, Math.min(capMs, globalDeadline - Date.now()));
                  };
                  var fetchBodyWithTimeout = async function(url, options, kind, capMs) {
                    var budget = workRemainingMs(capMs);
                    if (budget < 50) throw new Error('budget exhausted');
                    var opts = Object.assign({}, options || {});
                    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
                    var timer;
                    if (ctrl) {
                      opts.signal = ctrl.signal;
                      timer = setTimeout(function() { ctrl.abort(); }, budget);
                    }
                    try {
                      var res = await fetch(url, opts);
                      if (!res.ok) return { ok: false, status: res.status, body: null };
                      if (kind === 'none') return { ok: true, status: res.status, body: null };
                      var body = kind === 'json' ? await res.json() : await res.blob();
                      return { ok: true, status: res.status, body: body };
                    } finally {
                      clearTimeout(timer);
                    }
                  };
                  var postControl = async function(action) {
                    var budget = totalRemainingMs(2000);
                    if (budget < 50) return false;
                    var opts = { method: 'POST', cache: 'no-store' };
                    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
                    var timer;
                    if (ctrl) {
                      opts.signal = ctrl.signal;
                      timer = setTimeout(function() { ctrl.abort(); }, budget);
                    }
                    try {
                      var res = await fetch('/api/_native/share/' + token + '/' + action + '?attempt=' + attemptId, opts);
                      return Boolean(res && res.status === 204);
                    } catch (_postErr) {
                      return false;
                    } finally {
                      clearTimeout(timer);
                    }
                  };
                  var isShellLive = function() {
                    return (
                      window.location.origin === '${OriginPolicy.APP_ORIGIN}' &&
                      document.documentElement.dataset.authDenied !== '1' &&
                      document.getElementById('root') !== null
                    );
                  };
                  if (!isShellLive() && !verifyOnly) {
                    await postControl('defer');
                    return;
                  }
                  var fail = async function() {
                    await postControl('fail');
                    if (isShellLive()) {
                      window.location.hash = '#chat?share_error=1';
                    }
                  };
                  var openDb = function(capMs) {
                    var budget = workRemainingMs(capMs);
                    if (budget < 50) return Promise.reject(new Error('idb open budget exhausted'));
                    return new Promise(function(resolve, reject) {
                      var settled = false;
                      var timer = setTimeout(function() {
                        if (!settled) {
                          settled = true;
                          reject(new Error('idb open timeout'));
                        }
                      }, budget);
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
                  var checkRecordPendingState = async function() {
                    try {
                      var db = await openDb(1500);
                      try {
                        var budget = workRemainingMs(1500);
                        if (budget < 50) return 'unknown';
                        return await new Promise(function(resolve) {
                          var settled = false;
                          var finish = function(state) {
                            if (settled) return;
                            settled = true;
                            clearTimeout(timer);
                            resolve(state);
                          };
                          var tx = db.transaction('shares', 'readonly');
                          var req = tx.objectStore('shares').get(token);
                          var exists = false;
                          var timer = setTimeout(function() {
                            try { tx.abort(); } catch (_a) {}
                            finish('unknown');
                          }, budget);
                          req.onsuccess = function() { exists = Boolean(req.result); };
                          tx.oncomplete = function() { finish(exists ? 'pending' : 'consumed'); };
                          tx.onerror = function() { finish('unknown'); };
                          tx.onabort = function() { finish('unknown'); };
                        });
                      } finally {
                        db.close();
                      }
                    } catch (_readErr) {
                      return 'unknown';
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
                  var finishAfterWritten = async function() {
                    var state = await checkRecordPendingState();
                    if (state === 'consumed') {
                      await postControl('ack');
                    } else {
                      clearStaleTokenHash();
                      await postControl('recheck');
                    }
                  };
                  var writtenConfirmed = verifyOnly;
                  try {
                    if (verifyOnly) {
                      var initialState = await checkRecordPendingState();
                      if (initialState === 'consumed') {
                        await postControl('ack');
                        return;
                      }
                      if (!isShellLive() || initialState === 'unknown') {
                        clearStaleTokenHash();
                        await postControl('recheck');
                        return;
                      }
                    } else {
                      var metaRes = await fetchBodyWithTimeout('/api/_native/share/' + token, { cache: 'no-store' }, 'json', 2500);
                      if (!metaRes.ok || !metaRes.body) {
                        await fail();
                        return;
                      }
                      var meta = metaRes.body;
                      var files = [];
                      var metaFiles = Array.isArray(meta.files) ? meta.files : [];
                      var failedFiles = 0;
                      for (var i = 0; i < metaFiles.length; i++) {
                        var f = metaFiles[i];
                        try {
                          var fileRes = await fetchBodyWithTimeout('/api/_native/share/' + token + '/file/' + f.index, { cache: 'no-store' }, 'blob', 2500);
                          if (!fileRes.ok || !fileRes.body || fileRes.body.size <= 0) {
                            failedFiles += 1;
                            continue;
                          }
                          files.push({ name: f.name, type: f.type, blob: fileRes.body });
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
                        var putBudget = workRemainingMs(3000);
                        if (putBudget < 50) throw new Error('idb put budget exhausted');
                        await new Promise(function(resolve, reject) {
                          var settled = false;
                          var finish = function(fn, val) {
                            if (settled) return;
                            settled = true;
                            clearTimeout(timer);
                            fn(val);
                          };
                          var tx = db.transaction('shares', 'readwrite');
                          var timer = setTimeout(function() {
                            try { tx.abort(); } catch (_a) {}
                            finish(reject, new Error('idb write timeout'));
                          }, putBudget);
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
                          tx.oncomplete = function() { finish(resolve); };
                          tx.onerror = function() { finish(reject, tx.error || new Error('idb write error')); };
                          tx.onabort = function() { finish(reject, tx.error || new Error('idb write abort')); };
                        });
                      } finally {
                        db.close();
                      }
                      // Require Android confirmation of written state BEFORE navigating hash so Chat
                      // can never consume a token while Android still thinks verifyOnly=false.
                      writtenConfirmed = await postControl('written');
                      if (!writtenConfirmed) {
                        await postControl('defer');
                        return;
                      }
                    }
                    if (!isShellLive()) {
                      await finishAfterWritten();
                      return;
                    }
                    if (window.location.hash === targetHash) {
                      clearStaleTokenHash();
                    }
                    window.location.hash = targetHash;
                    var waitDeadline = Math.min(Date.now() + 12000, workDeadline - 1800);
                    while (Date.now() < waitDeadline) {
                      if (!isShellLive()) {
                        await finishAfterWritten();
                        return;
                      }
                      var state = await checkRecordPendingState();
                      if (state === 'consumed') {
                        await postControl('ack');
                        return;
                      }
                      if (state === 'unknown') {
                        await finishAfterWritten();
                        return;
                      }
                      var step = Math.min(100, Math.max(10, waitDeadline - Date.now()));
                      await new Promise(function(resolve) { setTimeout(resolve, step); });
                    }
                    await finishAfterWritten();
                  } catch (_err) {
                    if (writtenConfirmed) {
                      await finishAfterWritten();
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
