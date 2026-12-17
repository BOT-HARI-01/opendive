package inc.`fun`.opendive.model

/** A point in picture pixels. */
data class Point(val x: Int, val y: Int)

/** The dimensions of the picture commands are expressed in. */
data class FrameSize(val width: Int, val height: Int)

/** One observed frame and the input window it belongs to. */
data class Frame(
    val frameId: Long,
    val deviceFrame: Long,
    val width: Int,
    val height: Int,
    val inputWindow: Long,
    val ntpMs: Long,
)

/** The outcome of one command, as reported back to the peer. */
enum class CommandStatus { SUCCEEDED, SKIPPED, FAILED, INVALID }

data class CommandResult(
    val commandId: String,
    val status: CommandStatus,
    val code: String? = null,
    val terminal: Boolean = false,
)

/** A resolved accessibility target in the active window. */
data class Target(
    val id: Int,
    val app: String,
    val keyboard: Int?,
    val editable: Boolean,
    val sensitive: Boolean,
)
