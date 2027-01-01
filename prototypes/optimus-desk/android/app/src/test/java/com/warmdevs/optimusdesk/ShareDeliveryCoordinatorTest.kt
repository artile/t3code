package com.warmdevs.optimusdesk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareDeliveryCoordinatorTest {

    @Test
    fun `navigation before written rejects late written with false and requeues with verifyOnly false`() {
        val coordinator = ShareDeliveryCoordinator()
        val token = "123e4567-e89b-12d3-a456-426614174000"
        coordinator.enqueue(token)

        val attempt1 = coordinator.beginNextAttempt { true }
        assertNotNull(attempt1)
        assertEquals(token, attempt1!!.token)
        assertFalse(attempt1.verifyOnly)

        val requeued = coordinator.requeueOnNavigation { true }
        assertNotNull(requeued)
        assertFalse(requeued!!.verifyOnly)

        // Late written from attempt 1 MUST be rejected synchronously (HTTP 409) so JS does not set hash.
        assertFalse(coordinator.markWritten(token, attempt1.attemptId))

        // Retry starts fresh with verifyOnly=false because written was never confirmed.
        val attempt2 = coordinator.beginNextAttempt { true }
        assertNotNull(attempt2)
        assertFalse(attempt2!!.verifyOnly)
        assertTrue(attempt2.attemptId > attempt1.attemptId)
    }

    @Test
    fun `written before navigation preserves verifyOnly true across requeue`() {
        val coordinator = ShareDeliveryCoordinator()
        val token = "123e4567-e89b-12d3-a456-426614174000"
        coordinator.enqueue(token)

        val attempt1 = coordinator.beginNextAttempt { true }!!
        assertTrue(coordinator.markWritten(token, attempt1.attemptId))

        val requeued = coordinator.requeueOnNavigation { true }
        assertNotNull(requeued)
        assertTrue(requeued!!.verifyOnly)

        val attempt2 = coordinator.beginNextAttempt { true }!!
        assertTrue(attempt2.verifyOnly)
        assertFalse(coordinator.complete(token, attempt1.attemptId))
        assertTrue(coordinator.complete(token, attempt2.attemptId))
        assertNull(coordinator.beginNextAttempt { true })
    }

    @Test
    fun `timeout preserves verifyOnly only when written was previously confirmed`() {
        val coordinator = ShareDeliveryCoordinator()
        val tokenA = "123e4567-e89b-12d3-a456-426614174001"
        val tokenB = "123e4567-e89b-12d3-a456-426614174002"
        coordinator.enqueue(tokenA)
        coordinator.enqueue(tokenB)

        val a1 = coordinator.beginNextAttempt { true }!!
        assertTrue(coordinator.deferOnTimeout(tokenA, a1.attemptId) { true })
        val a2 = coordinator.beginNextAttempt { true }!!
        assertEquals(tokenA, a2.token)
        assertFalse(a2.verifyOnly)

        assertTrue(coordinator.markWritten(tokenA, a2.attemptId))
        assertTrue(coordinator.deferOnTimeout(tokenA, a2.attemptId) { true })
        val a3 = coordinator.beginNextAttempt { true }!!
        assertEquals(tokenA, a3.token)
        assertTrue(a3.verifyOnly)
        assertTrue(coordinator.complete(tokenA, a3.attemptId))

        val b1 = coordinator.beginNextAttempt { true }!!
        assertEquals(tokenB, b1.token)
        assertFalse(b1.verifyOnly)
    }

    @Test
    fun `deduplicates enqueued tokens and skips expired entries`() {
        val coordinator = ShareDeliveryCoordinator()
        val expired = "123e4567-e89b-12d3-a456-426614174010"
        val active = "123e4567-e89b-12d3-a456-426614174011"
        coordinator.enqueue(expired)
        coordinator.enqueue(active)
        coordinator.enqueue(active)

        val next = coordinator.beginNextAttempt { it == active }
        assertNotNull(next)
        assertEquals(active, next!!.token)
        assertTrue(coordinator.complete(active, next.attemptId))
        assertFalse(coordinator.hasPending())
    }

    @Test
    fun `delayed cleanup for completed attempt A never cancels watchdog timer of newer attempt B`() {
        val coordinator = ShareDeliveryCoordinator()
        val timers = AttemptTimerRegistry<String>()
        val tokenA = "123e4567-e89b-12d3-a456-426614174021"
        val tokenB = "123e4567-e89b-12d3-a456-426614174022"
        coordinator.enqueue(tokenA)

        val attemptA = coordinator.beginNextAttempt { true }!!
        timers.register(attemptA.attemptId, "timer-A")

        // WebView IO thread completes A before main thread runs A's UI cleanup.
        assertTrue(coordinator.complete(tokenA, attemptA.attemptId))

        // Main thread receives B and starts attempt B with its own timer before A's cleanup runs.
        coordinator.enqueue(tokenB)
        val attemptB = coordinator.beginNextAttempt { true }!!
        timers.register(attemptB.attemptId, "timer-B")

        // Delayed UI cleanup for A cancels ONLY A's timer and leaves B's timer intact.
        assertEquals("timer-A", timers.take(attemptA.attemptId))
        assertTrue(timers.has(attemptB.attemptId))
        assertTrue(coordinator.isInFlight())

        // If B stalls, B's watchdog fires and defers B so the queue is never deadlocked.
        assertEquals("timer-B", timers.take(attemptB.attemptId))
        assertTrue(coordinator.deferOnTimeout(tokenB, attemptB.attemptId) { true })
        assertFalse(coordinator.isInFlight())
        assertTrue(coordinator.hasPending())
    }
}
