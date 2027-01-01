package com.warmdevs.optimusdesk

import android.content.ContentResolver
import android.content.ContentUris
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.provider.MediaStore
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.time.Instant

data class LoadedScreenshot(
    val id: String,
    val name: String,
    val mimeType: String,
    val bytes: ByteArray,
    val capturedAtIso: String,
    val readAtIso: String,
)

class MediaStoreScreenshotRepository(
    private val contentResolver: ContentResolver,
) {
    fun loadLatestScreenshot(): LoadedScreenshot? {
        val byModified = queryScreenshotCandidates(
            "${MediaStore.Images.Media.DATE_MODIFIED} DESC, ${MediaStore.Images.Media.DATE_TAKEN} DESC, ${MediaStore.Images.Media.DATE_ADDED} DESC, ${MediaStore.Images.Media._ID} DESC",
        )
        val byAdded = queryScreenshotCandidates(
            "${MediaStore.Images.Media.DATE_ADDED} DESC, ${MediaStore.Images.Media.DATE_TAKEN} DESC, ${MediaStore.Images.Media.DATE_MODIFIED} DESC, ${MediaStore.Images.Media._ID} DESC",
        )
        val ranked = ScreenshotSelector.mergeAndRankCandidates(byModified, byAdded)
        for (candidate in ranked) {
            val loaded = readCandidate(candidate)
            if (loaded != null) return loaded
        }
        return null
    }

    private fun queryScreenshotCandidates(sortOrder: String): List<ScreenshotCandidate> {
        val uri = MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val projection = buildList {
            add(MediaStore.Images.Media._ID)
            add(MediaStore.Images.Media.DISPLAY_NAME)
            add(MediaStore.Images.Media.MIME_TYPE)
            add(MediaStore.Images.Media.SIZE)
            add(MediaStore.Images.Media.DATE_ADDED)
            add(MediaStore.Images.Media.DATE_MODIFIED)
            add(MediaStore.Images.Media.DATE_TAKEN)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                add(MediaStore.Images.Media.RELATIVE_PATH)
                add(MediaStore.Images.Media.IS_PENDING)
            } else {
                @Suppress("DEPRECATION")
                add(MediaStore.Images.Media.DATA)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                add(MediaStore.Images.Media.IS_TRASHED)
            }
        }.toTypedArray()

        val selectionParts = mutableListOf<String>()
        val selectionArgs = mutableListOf<String>()
        selectionParts += "${MediaStore.Images.Media.SIZE} > 0"
        selectionParts += "${MediaStore.Images.Media.SIZE} <= ?"
        selectionArgs += ScreenshotSelector.MAX_SCREENSHOT_BYTES.toString()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            selectionParts += "${MediaStore.Images.Media.RELATIVE_PATH} LIKE ?"
            selectionArgs += "%Screenshots%"
            selectionParts += "${MediaStore.Images.Media.IS_PENDING} = 0"
        } else {
            @Suppress("DEPRECATION")
            selectionParts += "${MediaStore.Images.Media.DATA} LIKE ?"
            selectionArgs += "%/Screenshots/%"
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            selectionParts += "${MediaStore.Images.Media.IS_TRASHED} = 0"
        }

        val selection = selectionParts.joinToString(" AND ")

        val results = mutableListOf<ScreenshotCandidate>()
        contentResolver.query(uri, projection, selection, selectionArgs.toTypedArray(), sortOrder)?.use { cursor ->
            val idCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media._ID)
            val nameCol = cursor.getColumnIndex(MediaStore.Images.Media.DISPLAY_NAME)
            val mimeCol = cursor.getColumnIndex(MediaStore.Images.Media.MIME_TYPE)
            val sizeCol = cursor.getColumnIndex(MediaStore.Images.Media.SIZE)
            val addedCol = cursor.getColumnIndex(MediaStore.Images.Media.DATE_ADDED)
            val modifiedCol = cursor.getColumnIndex(MediaStore.Images.Media.DATE_MODIFIED)
            val takenCol = cursor.getColumnIndex(MediaStore.Images.Media.DATE_TAKEN)
            val relPathCol = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                cursor.getColumnIndex(MediaStore.Images.Media.RELATIVE_PATH)
            } else {
                -1
            }
            @Suppress("DEPRECATION")
            val dataCol = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                cursor.getColumnIndex(MediaStore.Images.Media.DATA)
            } else {
                -1
            }
            val pendingCol = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                cursor.getColumnIndex(MediaStore.Images.Media.IS_PENDING)
            } else {
                -1
            }
            val trashedCol = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                cursor.getColumnIndex(MediaStore.Images.Media.IS_TRASHED)
            } else {
                -1
            }

            var scanned = 0
            var validMatched = 0
            while (cursor.moveToNext() && scanned < MAX_SCAN_ROWS) {
                scanned += 1
                val candidate = ScreenshotCandidate(
                    id = cursor.getLong(idCol),
                    displayName = if (nameCol >= 0) cursor.getString(nameCol) else null,
                    mimeType = if (mimeCol >= 0) cursor.getString(mimeCol) else null,
                    sizeBytes = if (sizeCol >= 0) cursor.getLong(sizeCol) else 0L,
                    relativePath = if (relPathCol >= 0) cursor.getString(relPathCol) else null,
                    dataPath = if (dataCol >= 0) cursor.getString(dataCol) else null,
                    dateAddedSec = if (addedCol >= 0) cursor.getLong(addedCol) else 0L,
                    dateModifiedSec = if (modifiedCol >= 0) cursor.getLong(modifiedCol) else 0L,
                    dateTakenMs = if (takenCol >= 0 && !cursor.isNull(takenCol)) cursor.getLong(takenCol) else null,
                    isPending = pendingCol >= 0 && cursor.getInt(pendingCol) != 0,
                    isTrashed = trashedCol >= 0 && cursor.getInt(trashedCol) != 0,
                )
                if (ScreenshotSelector.isScreenshotPath(candidate.relativePath, candidate.dataPath) &&
                    !ScreenshotSelector.isHiddenOrPendingName(candidate.displayName)
                ) {
                    results += candidate
                    validMatched += 1
                    if (validMatched >= MAX_VALID_CANDIDATES) {
                        break
                    }
                }
            }
        }
        return results
    }

    private fun readCandidate(candidate: ScreenshotCandidate): LoadedScreenshot? {
        val contentUri = ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, candidate.id)
        val rawBytes = try {
            contentResolver.openInputStream(contentUri)?.use { stream ->
                ScreenshotSelector.readBoundedBytes(stream, ScreenshotSelector.MAX_SCREENSHOT_BYTES)
            }
        } catch (_: Exception) {
            null
        } ?: return null

        val directMime = ScreenshotSelector.detectImageMimeFromMagicBytes(rawBytes)
        val (finalBytes, finalMime) = if (directMime != null) {
            rawBytes to directMime
        } else {
            val transcoded = transcodeToJpeg(rawBytes) ?: return null
            transcoded to "image/jpeg"
        }

        val name = if (directMime != null) {
            ScreenshotSelector.sanitizeFilename(candidate.displayName, finalMime)
        } else {
            val base = ScreenshotSelector.sanitizeFilename(candidate.displayName, finalMime)
            base.substringBeforeLast('.') + ".jpg"
        }

        return LoadedScreenshot(
            id = ScreenshotSelector.buildScreenshotId(candidate),
            name = name,
            mimeType = finalMime,
            bytes = finalBytes,
            capturedAtIso = ScreenshotSelector.capturedAtIso(candidate),
            readAtIso = Instant.now().toString(),
        )
    }

    private fun transcodeToJpeg(rawBytes: ByteArray): ByteArray? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, bounds)
        val srcW = bounds.outWidth
        val srcH = bounds.outHeight
        if (srcW <= 0 || srcH <= 0) return null
        if (srcW > MAX_SOURCE_EDGE || srcH > MAX_SOURCE_EDGE) return null
        if (srcW.toLong() * srcH.toLong() > MAX_SOURCE_PIXELS) return null

        var sampleSize = 1
        while (
            (srcW / sampleSize) > MAX_DECODED_EDGE ||
            (srcH / sampleSize) > MAX_DECODED_EDGE ||
            (srcW.toLong() / sampleSize) * (srcH.toLong() / sampleSize) > MAX_DECODED_PIXELS
        ) {
            sampleSize *= 2
        }

        val decodeOptions = BitmapFactory.Options().apply {
            inSampleSize = sampleSize
            inPreferredConfig = Bitmap.Config.RGB_565
        }
        val bitmap = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, decodeOptions) ?: return null
        return try {
            val out = BoundedByteArrayOutputStream(ScreenshotSelector.MAX_SCREENSHOT_BYTES)
            val ok = try {
                bitmap.compress(Bitmap.CompressFormat.JPEG, 88, out)
            } catch (_: LimitExceededException) {
                false
            }
            if (!ok || out.size() == 0) null else out.toByteArray()
        } finally {
            bitmap.recycle()
        }
    }

    private class LimitExceededException : IOException("Output exceeded byte limit")

    private class BoundedByteArrayOutputStream(
        private val maxBytes: Long,
    ) : OutputStream() {
        private val delegate = ByteArrayOutputStream()
        private var written = 0L

        override fun write(b: Int) {
            if (written + 1 > maxBytes) throw LimitExceededException()
            delegate.write(b)
            written += 1
        }

        override fun write(b: ByteArray, off: Int, len: Int) {
            if (len <= 0) return
            if (written + len > maxBytes) throw LimitExceededException()
            delegate.write(b, off, len)
            written += len
        }

        fun size(): Int = delegate.size()
        fun toByteArray(): ByteArray = delegate.toByteArray()
    }

    companion object {
        private const val MAX_SCAN_ROWS = 200
        private const val MAX_VALID_CANDIDATES = 10
        private const val MAX_SOURCE_EDGE = 8192
        private const val MAX_SOURCE_PIXELS = 36_000_000L
        private const val MAX_DECODED_EDGE = 2048
        private const val MAX_DECODED_PIXELS = 4_200_000L
    }
}
