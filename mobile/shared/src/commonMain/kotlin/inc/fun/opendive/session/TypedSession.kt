package inc.`fun`.opendive.session

import inc.`fun`.opendive.commands.CommandEvents
import inc.`fun`.opendive.commands.WireEvent
import inc.`fun`.opendive.model.CommandResult
import kotlin.random.Random

enum class SessionState { IDLE, AWAITING_ANSWER, CREATED, ACTIVE, ENDED }

/**
 * The typed, single-use session state machine.
 *
 * This is the KMP counterpart of joyride's `session.mjs`. Transport and JSON
 * decoding stay in the platform layer; this class owns the wire semantics that
 * must never depend on the device:
 *
 * - a session id binds the answer to exactly one service session;
 * - one outstanding instruction, never replayed after a missing receipt;
 * - `session.created` starts the instruction, `input.accepted` acknowledges it;
 * - `computer.commands` batches flow through [CommandEvents];
 * - a terminal command closes the session and releases input.
 */
class TypedSession(
    private val events: CommandEvents,
    private val send: (String) -> Unit,
    private val ready: () -> Unit,
    private val closed: () -> Unit,
    private val label: (String) -> Unit = {},
) {
    var state = SessionState.IDLE
        private set

    private var id: String? = null
    private var instruction: String? = null
    private var voice = false
    private var receipt: Receipt? = null
    private val results = mutableSetOf<String>()

    private data class Receipt(val eventId: String, val submissionId: String)

    fun answer(sessionId: String) {
        if (state == SessionState.ENDED || id != null) throw IllegalStateException("Invalid answer")
        if (sessionId.isBlank() || sessionId.length > 256) throw IllegalStateException("Invalid session id")
        id = sessionId
        state = SessionState.AWAITING_ANSWER
    }

    /** Voice sessions start with an empty instruction and wait for `session.created`. */
    fun start(instruction: String?, voice: Boolean) {
        if (id == null || state == SessionState.ENDED) throw IllegalStateException("Skydive answer required")
        if (!voice) {
            if (instruction == null || instruction.isBlank() || instruction.length > 8192) {
                throw IllegalStateException("A typed instruction is required")
            }
        } else if (instruction != null) {
            throw IllegalStateException("Voice requires an empty initial instruction")
        }
        this.instruction = instruction
        this.voice = voice
    }

    fun created(sessionId: String) {
        if (state == SessionState.ENDED) return
        if (id == null || sessionId != id) throw IllegalStateException("Session mismatch")
        if (state == SessionState.ACTIVE || receipt != null) throw IllegalStateException("Session already started")
        state = SessionState.CREATED
        if (voice) {
            state = SessionState.ACTIVE
            ready()
            return
        }
        submit(instruction ?: throw IllegalStateException("Missing instruction"))
        instruction = null
    }

    /**
     * @return true when the receipt acknowledged the outstanding instruction.
     */
    fun accepted(clientEventId: String, submissionId: String?, delivery: String): Boolean {
        if (state == SessionState.ENDED) return false
        val pending = receipt
        if (delivery == "inference_transport" && clientEventId != "" && results.remove(clientEventId)) {
            // A command result receipt, not the instruction receipt.
            return false
        }
        if (pending == null) {
            if (voice && state == SessionState.ACTIVE && delivery == "inference_transport") return true
            return false
        }
        if (delivery != "inference_transport" || clientEventId != pending.eventId) return false
        if (submissionId != null && submissionId != pending.submissionId) return false
        receipt = null
        if (state != SessionState.ACTIVE) {
            state = SessionState.ACTIVE
            ready()
        }
        return true
    }

    suspend fun receiveCommands(event: WireEvent, report: (CommandResult) -> Unit): List<CommandResult> {
        if (state == SessionState.ENDED) return emptyList()
        if (state != SessionState.ACTIVE) throw IllegalStateException("Instruction not accepted")
        return events.receive(event, report)
    }

    fun labelUpdated(text: String) {
        if (state != SessionState.ACTIVE || receipt != null) return
        if (text.isBlank() || text.length > 8192) return
        label(text)
    }

    /** Track a command-result receipt so its acknowledgement is never mistaken for text. */
    fun trackResult(eventId: String) {
        if (results.size >= 65536) throw IllegalStateException("Command session limit reached")
        results.add(eventId)
    }

    /** Report one executed command back to the peer with a fresh receipt id. */
    fun sendResult(result: CommandResult) {
        if (state == SessionState.ENDED) return
        val id = eventId()
        trackResult(id)
        val status = when (result.status) {
            inc.`fun`.opendive.model.CommandStatus.SUCCEEDED -> "succeeded"
            inc.`fun`.opendive.model.CommandStatus.SKIPPED -> "skipped"
            inc.`fun`.opendive.model.CommandStatus.FAILED -> "failed"
            inc.`fun`.opendive.model.CommandStatus.INVALID -> "failed"
        }
        val code = result.code?.let { ",\"code\":${json(it)}" }.orEmpty()
        send(
            "{\"type\":\"computer.command.results\",\"results\":[{\"command_id\":${json(result.commandId)}," +
                "\"status\":\"$status\"$code}],\"held_modifiers\":[],\"event_id\":\"$id\"}",
        )
    }

    fun disconnect() {
        val notify = state == SessionState.ACTIVE || receipt != null
        // Notify before the platform tears the channel down.
        if (notify) runCatching { send("{\"type\":\"session.close\",\"event_id\":\"${eventId()}\"}") }
        stop()
    }

    fun stop() {
        state = SessionState.ENDED
        id = null
        instruction = null
        receipt = null
        results.clear()
        closed()
    }

    private fun submit(text: String) {
        if (receipt != null) throw IllegalStateException("Input already pending")
        val event = eventId()
        val submission = eventId()
        receipt = Receipt(event, submission)
        send(
            "{\"type\":\"input.text.append\",\"source\":\"typed\",\"text\":${json(text)}," +
                "\"event_id\":\"$event\",\"submission_id\":\"$submission\"}",
        )
    }

    private fun eventId(): String = buildString {
        repeat(32) { append("0123456789abcdef"[Random.nextInt(16)]) }
    }

    private fun json(value: String): String = buildString {
        append('"')
        for (c in value) {
            when (c) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> if (c < ' ') append("\\u").append(c.code.toString(16).padStart(4, '0')) else append(c)
            }
        }
        append('"')
    }
}
