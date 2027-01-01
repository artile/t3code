package com.warmdevs.optimusdesk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream

class ScreenshotSelectorTest {

    @Test
    fun `matches screenshots directories across android versions and excludes non-screenshot paths`() {
        assertTrue(ScreenshotSelector.isScreenshotPath("Pictures/Screenshots/", null))
        assertTrue(ScreenshotSelector.isScreenshotPath("DCIM/Screenshots/", null))
        assertTrue(ScreenshotSelector.isScreenshotPath("Screenshots/", null))
        assertTrue(
            ScreenshotSelector.isScreenshotPath(
                null,
                "/storage/emulated/0/Pictures/Screenshots/Screenshot_20270101-120000.png",
            ),
        )

        assertFalse(ScreenshotSelector.isScreenshotPath("Pictures/Camera/", null))
        assertFalse(ScreenshotSelector.isScreenshotPath("Pictures/not-screenshots/", null))
        assertFalse(ScreenshotSelector.isScreenshotPath("Download/my_screenshots_backup/", null))
        assertFalse(ScreenshotSelector.isScreenshotPath(null, null))
    }

    @Test
    fun `selects newest valid screenshot ignoring pending trashed oversized and hidden entries`() {
        val candidates = listOf(
            ScreenshotCandidate(
                id = 10,
                displayName = "Screenshot_old.png",
                mimeType = "image/png",
                sizeBytes = 500_000,
                relativePath = "Pictures/Screenshots/",
                dataPath = null,
                dateAddedSec = 1_700_000_100,
                dateModifiedSec = 1_700_000_100,
                dateTakenMs = 1_700_000_100_000,
            ),
            ScreenshotCandidate(
                id = 11,
                displayName = "Screenshot_pending.png",
                mimeType = "image/png",
                sizeBytes = 400_000,
                relativePath = "Pictures/Screenshots/",
                dataPath = null,
                dateAddedSec = 1_700_000_500,
                dateModifiedSec = 1_700_000_500,
                dateTakenMs = 1_700_000_500_000,
                isPending = true,
            ),
            ScreenshotCandidate(
                id = 12,
                displayName = "Screenshot_trashed.png",
                mimeType = "image/png",
                sizeBytes = 400_000,
                relativePath = "Pictures/Screenshots/",
                dataPath = null,
                dateAddedSec = 1_700_000_600,
                dateModifiedSec = 1_700_000_600,
                dateTakenMs = 1_700_000_600_000,
                isTrashed = true,
            ),
            ScreenshotCandidate(
                id = 13,
                displayName = "Screenshot_too_big.png",
                mimeType = "image/png",
                sizeBytes = ScreenshotSelector.MAX_SCREENSHOT_BYTES + 1,
                relativePath = "Pictures/Screenshots/",
                dataPath = null,
                dateAddedSec = 1_700_000_700,
                dateModifiedSec = 1_700_000_700,
                dateTakenMs = 1_700_000_700_000,
            ),
            ScreenshotCandidate(
                id = 14,
                displayName = ".pending-1700000800-Screenshot.png",
                mimeType = "image/png",
                sizeBytes = 200_000,
                relativePath = "Pictures/Screenshots/",
                dataPath = null,
                dateAddedSec = 1_700_000_800,
                dateModifiedSec = 1_700_000_800,
                dateTakenMs = 1_700_000_800_000,
            ),
            ScreenshotCandidate(
                id = 15,
                displayName = "IMG_camera.jpg",
                mimeType = "image/jpeg",
                sizeBytes = 300_000,
                relativePath = "DCIM/Camera/",
                dataPath = null,
                dateAddedSec = 1_700_000_900,
                dateModifiedSec = 1_700_000_900,
                dateTakenMs = 1_700_000_900_000,
            ),
            ScreenshotCandidate(
                id = 16,
                displayName = "Screenshot_latest.png",
                mimeType = "image/png",
                sizeBytes = 1_200_000,
                relativePath = "Pictures/Screenshots/",
                dataPath = null,
                dateAddedSec = 1_700_000_300,
                dateModifiedSec = 1_700_000_305,
                dateTakenMs = 1_700_000_305_000,
            ),
        )

        val picked = ScreenshotSelector.selectLatestScreenshot(candidates)
        assertNotNull(picked)
        assertEquals(16L, picked?.id)
        assertEquals("media-16-1700000305-1200000", ScreenshotSelector.buildScreenshotId(picked!!))
    }

    @Test
    fun `breaks same-second ties using dateTakenMs then media id`() {
        val olderSameSec = ScreenshotCandidate(
            id = 20,
            displayName = "Screenshot_a.png",
            mimeType = "image/png",
            sizeBytes = 100_000,
            relativePath = "Pictures/Screenshots/",
            dataPath = null,
            dateAddedSec = 1_700_000_400,
            dateModifiedSec = 1_700_000_400,
            dateTakenMs = 1_700_000_400_100,
        )
        val newerSameSec = olderSameSec.copy(
            id = 21,
            displayName = "Screenshot_b.png",
            dateTakenMs = 1_700_000_400_800,
        )
        assertEquals(21L, ScreenshotSelector.selectLatestScreenshot(listOf(olderSameSec, newerSameSec))?.id)

        val zeroTaken = olderSameSec.copy(id = 10, dateTakenMs = 0L)
        val nullTakenHigherId = olderSameSec.copy(id = 11, dateTakenMs = null)
        assertEquals(10L, ScreenshotSelector.selectLatestScreenshot(listOf(nullTakenHigherId, zeroTaken))?.id)
    }

    @Test
    fun `mergeAndRankCandidates finds newest dateAdded screenshot even when absent from dateModified top batch`() {
        val modifiedTop = (1L..50L).map { id ->
            ScreenshotCandidate(
                id = id,
                displayName = "Screenshot_$id.png",
                mimeType = "image/png",
                sizeBytes = 100_000,
                relativePath = "Pictures/Screenshots/",
                dataPath = null,
                dateAddedSec = 1_700_000_000 + id,
                dateModifiedSec = 1_700_000_100 + id,
                dateTakenMs = (1_700_000_100 + id) * 1000L,
            )
        }
        val newlyAddedWithOldModified = ScreenshotCandidate(
            id = 51L,
            displayName = "Screenshot_synced.png",
            mimeType = "image/png",
            sizeBytes = 120_000,
            relativePath = "Pictures/Screenshots/",
            dataPath = null,
            dateAddedSec = 1_700_000_999,
            dateModifiedSec = 1_700_000_010,
            dateTakenMs = 1_700_000_010_000L,
        )
        val addedTop = listOf(newlyAddedWithOldModified) + modifiedTop.take(9)

        val ranked = ScreenshotSelector.mergeAndRankCandidates(modifiedTop, addedTop)
        assertEquals(51L, ranked.first().id)
        assertEquals(51, ranked.size)
    }

    @Test
    fun `detects png jpeg gif and webp magic bytes and rejects arbitrary text`() {
        assertEquals(
            "image/png",
            ScreenshotSelector.detectImageMimeFromMagicBytes(
                byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00),
            ),
        )
        assertEquals(
            "image/jpeg",
            ScreenshotSelector.detectImageMimeFromMagicBytes(
                byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte()),
            ),
        )
        assertEquals(
            "image/gif",
            ScreenshotSelector.detectImageMimeFromMagicBytes("GIF89a123".toByteArray()),
        )
        assertEquals(
            "image/webp",
            ScreenshotSelector.detectImageMimeFromMagicBytes("RIFF1234WEBP".toByteArray()),
        )
        assertNull(ScreenshotSelector.detectImageMimeFromMagicBytes("<html>not image</html>".toByteArray()))
        assertNull(ScreenshotSelector.detectImageMimeFromMagicBytes(ByteArray(0)))
    }

    @Test
    fun `sanitizes filenames against traversal and control chars`() {
        assertEquals("Screenshot_1.png", ScreenshotSelector.sanitizeFilename("Screenshot_1.png", "image/png"))
        assertEquals("evil.png", ScreenshotSelector.sanitizeFilename("../../evil.png", "image/png"))
        assertEquals("screenshot.jpg", ScreenshotSelector.sanitizeFilename(".hidden", "image/jpeg"))
        assertEquals("screenshot.webp", ScreenshotSelector.sanitizeFilename("", "image/webp"))
        assertEquals("shot.png", ScreenshotSelector.sanitizeFilename("shot", "image/png"))
    }

    @Test
    fun `readBoundedBytes enforces size limit and rejects empty stream`() {
        assertNull(ScreenshotSelector.readBoundedBytes(ByteArrayInputStream(ByteArray(0)), 10))
        assertEquals(
            5,
            ScreenshotSelector.readBoundedBytes(ByteArrayInputStream(ByteArray(5)), 5)?.size,
        )
        assertNull(ScreenshotSelector.readBoundedBytes(ByteArrayInputStream(ByteArray(6)), 5))
    }
}
