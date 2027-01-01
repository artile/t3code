package com.warmdevs.optimusdesk

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.time.Instant
import java.util.Locale

data class ScreenshotCandidate(
    val id: Long,
    val displayName: String?,
    val mimeType: String?,
    val sizeBytes: Long,
    val relativePath: String?,
    val dataPath: String?,
    val dateAddedSec: Long,
    val dateModifiedSec: Long,
    val dateTakenMs: Long?,
    val isPending: Boolean = false,
    val isTrashed: Boolean = false,
)

/**
 * Pure Kotlin logic for filtering, ranking, validating, and naming Android MediaStore screenshots.
 */
object ScreenshotSelector {
    const val MAX_SCREENSHOT_BYTES: Long = 15L * 1024L * 1024L
    private const val MAX_FILENAME_LENGTH = 120
    private const val MIN_VALID_EPOCH_MS = 946_684_800_000L // 2000-01-01T00:00:00Z

    private val EXT_BY_MIME = mapOf(
        "image/png" to "png",
        "image/jpeg" to "jpg",
        "image/gif" to "gif",
        "image/webp" to "webp",
    )

    fun isScreenshotPath(relativePath: String?, dataPath: String?): Boolean {
        return hasScreenshotSegment(relativePath) || hasScreenshotSegment(dataPath)
    }

    private fun hasScreenshotSegment(path: String?): Boolean {
        if (path.isNullOrBlank()) return false
        val normalized = path.replace('\\', '/')
        return normalized.split('/').any { segment ->
            segment.equals("screenshots", ignoreCase = true)
        }
    }

    fun isHiddenOrPendingName(displayName: String?): Boolean {
        if (displayName.isNullOrBlank()) return true
        val trimmed = displayName.trim()
        return trimmed.startsWith(".") ||
            trimmed.startsWith(".pending-", ignoreCase = true) ||
            trimmed.startsWith(".trashed-", ignoreCase = true)
    }

    fun effectiveSortTimestampMs(candidate: ScreenshotCandidate): Long {
        val modifiedMs = if (candidate.dateModifiedSec > 0) candidate.dateModifiedSec * 1000L else 0L
        val addedMs = if (candidate.dateAddedSec > 0) candidate.dateAddedSec * 1000L else 0L
        return maxOf(modifiedMs, addedMs)
    }

    fun rankCandidates(candidates: List<ScreenshotCandidate>): List<ScreenshotCandidate> {
        return candidates
            .asSequence()
            .filter { candidate ->
                !candidate.isPending &&
                    !candidate.isTrashed &&
                    candidate.sizeBytes in 1L..MAX_SCREENSHOT_BYTES &&
                    !isHiddenOrPendingName(candidate.displayName) &&
                    isScreenshotPath(candidate.relativePath, candidate.dataPath)
            }
            .sortedWith(
                compareByDescending<ScreenshotCandidate> { effectiveSortTimestampMs(it) }
                    .thenByDescending { it.dateTakenMs ?: 0L }
                    .thenByDescending { it.id },
            )
            .toList()
    }

    fun mergeAndRankCandidates(vararg batches: List<ScreenshotCandidate>): List<ScreenshotCandidate> {
        val byId = LinkedHashMap<Long, ScreenshotCandidate>()
        for (batch in batches) {
            for (candidate in batch) {
                byId.putIfAbsent(candidate.id, candidate)
            }
        }
        return rankCandidates(byId.values.toList())
    }

    fun selectLatestScreenshot(candidates: List<ScreenshotCandidate>): ScreenshotCandidate? {
        return rankCandidates(candidates).firstOrNull()
    }

    fun buildScreenshotId(candidate: ScreenshotCandidate): String {
        return "media-${candidate.id}-${candidate.dateModifiedSec}-${candidate.sizeBytes}"
    }

    fun capturedAtIso(candidate: ScreenshotCandidate): String {
        val taken = candidate.dateTakenMs
        val millis = when {
            taken != null && taken >= MIN_VALID_EPOCH_MS -> taken
            else -> effectiveSortTimestampMs(candidate).takeIf { it >= MIN_VALID_EPOCH_MS } ?: 0L
        }
        return if (millis > 0L) Instant.ofEpochMilli(millis).toString() else Instant.EPOCH.toString()
    }

    /** Detects PNG, JPEG, GIF, or WebP from actual file magic bytes rather than declared MIME. */
    fun detectImageMimeFromMagicBytes(bytes: ByteArray): String? {
        if (bytes.size >= 8 &&
            bytes[0] == 0x89.toByte() &&
            bytes[1] == 0x50.toByte() &&
            bytes[2] == 0x4E.toByte() &&
            bytes[3] == 0x47.toByte() &&
            bytes[4] == 0x0D.toByte() &&
            bytes[5] == 0x0A.toByte() &&
            bytes[6] == 0x1A.toByte() &&
            bytes[7] == 0x0A.toByte()
        ) {
            return "image/png"
        }
        if (bytes.size >= 3 &&
            bytes[0] == 0xFF.toByte() &&
            bytes[1] == 0xD8.toByte() &&
            bytes[2] == 0xFF.toByte()
        ) {
            return "image/jpeg"
        }
        if (bytes.size >= 6 &&
            bytes[0] == 'G'.code.toByte() &&
            bytes[1] == 'I'.code.toByte() &&
            bytes[2] == 'F'.code.toByte() &&
            bytes[3] == '8'.code.toByte() &&
            (bytes[4] == '7'.code.toByte() || bytes[4] == '9'.code.toByte()) &&
            bytes[5] == 'a'.code.toByte()
        ) {
            return "image/gif"
        }
        if (bytes.size >= 12 &&
            bytes[0] == 'R'.code.toByte() &&
            bytes[1] == 'I'.code.toByte() &&
            bytes[2] == 'F'.code.toByte() &&
            bytes[3] == 'F'.code.toByte() &&
            bytes[8] == 'W'.code.toByte() &&
            bytes[9] == 'E'.code.toByte() &&
            bytes[10] == 'B'.code.toByte() &&
            bytes[11] == 'P'.code.toByte()
        ) {
            return "image/webp"
        }
        return null
    }

    fun sanitizeFilename(rawName: String?, mimeType: String): String {
        val ext = EXT_BY_MIME[mimeType.lowercase(Locale.ROOT)] ?: "png"
        val fallback = "screenshot.$ext"
        if (rawName.isNullOrBlank()) return fallback
        val base = rawName
            .substringAfterLast('/')
            .substringAfterLast('\\')
            .replace(Regex("[\\p{Cntrl}\"]"), "")
            .trim()
        if (base.isEmpty() || base == "." || base == ".." || base.startsWith(".")) {
            return fallback
        }
        val capped = if (base.length <= MAX_FILENAME_LENGTH) base else base.take(MAX_FILENAME_LENGTH)
        return if (capped.contains('.')) capped else "$capped.$ext"
    }

    /** Reads at most [maxBytes] from [input]; returns null when empty or exceeding [maxBytes]. */
    fun readBoundedBytes(input: InputStream, maxBytes: Long = MAX_SCREENSHOT_BYTES): ByteArray? {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(16 * 1024)
        var total = 0L
        while (true) {
            val read = input.read(buf)
            if (read <= 0) break
            total += read
            if (total > maxBytes) return null
            out.write(buf, 0, read)
        }
        return if (total == 0L) null else out.toByteArray()
    }
}
