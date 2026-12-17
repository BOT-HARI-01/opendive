package inc.`fun`.opendive

/**
 * Timing constants from joyride's `timing.json`. Keep them in one place so the
 * foreground service, gesture watchdog and overlays agree.
 */
internal object Timing {
    const val HOLD_MS = 10_000L
    const val DOUBLE_TAP_GAP_MS = 60L
    const val DOUBLE_TAP_LIMIT_MS = 220L
    const val HANDSHAKE_MS = 15_000L
    const val CALL_MS = 600_000L
    const val ANNOUNCEMENT_MS = 6_500L
}
