package inc.`fun`.opendive.commands

/** A wire axis. Exactly one of absolute or relative is present. */
data class Axis(val absolute: Int? = null, val relative: Int? = null)

/** A ready command from the wire. Fields are optional by command type. */
data class WireCommand(
    val type: String,
    val x: Axis? = null,
    val y: Axis? = null,
    val button: String? = null,
    val dx: Int? = null,
    val dy: Int? = null,
    val key: String? = null,
    val character: String? = null,
    val name: String? = null,
    val text: String? = null,
    val points: List<String>? = null,
    val tool: String? = null,
    val color: String? = null,
    val size: Float? = null,
    val phase: String? = null,
    val gestureId: Long? = null,
    val toX: Int? = null,
    val toY: Int? = null,
    val requireSelection: Boolean = false,
    val afterDelete: Boolean = false,
    val ms: Long? = null,
)

/** One command update inside a batch. */
data class WireUpdate(
    val op: String,
    val commandId: String,
    val command: WireCommand? = null,
    val commandType: String? = null,
    val stamp: Long? = null,
    val field: String? = null,
    val append: List<String>? = null,
)

/** A top-level wire event. */
data class WireEvent(
    val type: String,
    val batchSeq: Int? = null,
    val updates: List<WireUpdate>? = null,
    val checkId: String? = null,
    val outcome: String? = null,
)
