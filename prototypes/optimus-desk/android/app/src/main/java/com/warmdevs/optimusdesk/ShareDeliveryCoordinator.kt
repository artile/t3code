package com.warmdevs.optimusdesk

import java.util.concurrent.ConcurrentHashMap

data class ShareDeliveryAttempt(
    val token: String,
    val attemptId: Long,
    val verifyOnly: Boolean,
)

/**
 * Tracks one watchdog handle per `attemptId` so delayed UI cleanup for a finished/deferred
 * attempt A can never cancel the watchdog of a newer attempt B.
 */
class AttemptTimerRegistry<T : Any> {
    private val byAttempt = ConcurrentHashMap<Long, T>()

    fun register(attemptId: Long, handle: T) {
        byAttempt[attemptId] = handle
    }

    fun take(attemptId: Long): T? = byAttempt.remove(attemptId)

    fun has(attemptId: Long): Boolean = byAttempt.containsKey(attemptId)

    fun clear(): List<T> {
        val values = byAttempt.values.toList()
        byAttempt.clear()
        return values
    }
}

/**
 * Thread-safe state machine coordinating native Android share delivery attempts between
 * WebView IO threads (`shouldInterceptRequest`) and the Android main thread (`MainActivity`).
 *
 * All transitions are synchronized and attempt-fenced so `POST .../written` atomically records
 * `verifyOnly` BEFORE returning HTTP 204 (or rejects stale attempts with HTTP 409).
 */
class ShareDeliveryCoordinator {
    private val pendingQueue = ArrayDeque<String>()
    private val verifyOnlyTokens = mutableSetOf<String>()
    private var attemptSeq: Long = 0L
    private var inFlightToken: String? = null
    private var inFlightAttemptId: Long = 0L

    @Synchronized
    fun hasPending(): Boolean = pendingQueue.isNotEmpty()

    @Synchronized
    fun isInFlight(): Boolean = inFlightToken != null

    @Synchronized
    fun enqueue(token: String) {
        if (token == inFlightToken || pendingQueue.contains(token)) return
        pendingQueue.addLast(token)
    }

    @Synchronized
    fun beginNextAttempt(isActive: (String) -> Boolean): ShareDeliveryAttempt? {
        if (inFlightToken != null) return null
        while (pendingQueue.isNotEmpty()) {
            val token = pendingQueue.removeFirst()
            if (!isActive(token)) {
                verifyOnlyTokens -= token
                continue
            }
            val attemptId = ++attemptSeq
            inFlightToken = token
            inFlightAttemptId = attemptId
            return ShareDeliveryAttempt(
                token = token,
                attemptId = attemptId,
                verifyOnly = verifyOnlyTokens.contains(token),
            )
        }
        return null
    }

    /**
     * Atomically verifies `(token, attemptId)` and records `verifyOnly` before WebView responds 204.
     * Returns false when the attempt was already cancelled/superseded (caller must return HTTP 409).
     */
    @Synchronized
    fun markWritten(token: String, attemptId: Long?): Boolean {
        if (inFlightToken != token || attemptId == null || inFlightAttemptId != attemptId) {
            return false
        }
        verifyOnlyTokens += token
        return true
    }

    @Synchronized
    fun requeueOnNavigation(isActive: (String) -> Boolean): ShareDeliveryAttempt? {
        val token = inFlightToken ?: return null
        val attempt = ShareDeliveryAttempt(
            token = token,
            attemptId = inFlightAttemptId,
            verifyOnly = verifyOnlyTokens.contains(token),
        )
        inFlightToken = null
        inFlightAttemptId = 0L
        enqueueAtFrontLocked(token, isActive)
        return attempt
    }

    @Synchronized
    fun defer(
        token: String,
        attemptId: Long?,
        markVerifyOnly: Boolean,
        isActive: (String) -> Boolean,
    ): Boolean {
        if (inFlightToken != token || attemptId == null || inFlightAttemptId != attemptId) {
            return false
        }
        inFlightToken = null
        inFlightAttemptId = 0L
        if (markVerifyOnly) {
            verifyOnlyTokens += token
        } else {
            verifyOnlyTokens -= token
        }
        enqueueAtFrontLocked(token, isActive)
        return true
    }

    @Synchronized
    fun deferOnTimeout(
        token: String,
        attemptId: Long,
        isActive: (String) -> Boolean,
    ): Boolean {
        if (inFlightToken != token || inFlightAttemptId != attemptId) {
            return false
        }
        val keepVerifyOnly = verifyOnlyTokens.contains(token)
        return defer(token, attemptId, markVerifyOnly = keepVerifyOnly, isActive = isActive)
    }

    @Synchronized
    fun complete(token: String, attemptId: Long?): Boolean {
        if (inFlightToken != token || attemptId == null || inFlightAttemptId != attemptId) {
            return false
        }
        inFlightToken = null
        inFlightAttemptId = 0L
        verifyOnlyTokens -= token
        return true
    }

    @Synchronized
    fun abortInvalidAttempt(token: String, attemptId: Long) {
        if (inFlightToken == token && inFlightAttemptId == attemptId) {
            inFlightToken = null
            inFlightAttemptId = 0L
            verifyOnlyTokens -= token
        }
    }

    private fun enqueueAtFrontLocked(token: String, isActive: (String) -> Boolean) {
        if (!isActive(token)) {
            verifyOnlyTokens -= token
            return
        }
        if (!pendingQueue.contains(token)) {
            pendingQueue.addFirst(token)
        }
    }
}
