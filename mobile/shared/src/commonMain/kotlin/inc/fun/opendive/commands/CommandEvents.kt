package inc.`fun`.opendive.commands

import inc.`fun`.opendive.model.CommandResult
import inc.`fun`.opendive.model.CommandStatus
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** The result of executing one command on the device. */
data class ExecuteResult(
    val status: CommandStatus,
    val code: String? = null,
)

/**
 * Receives wire batches, validates them, and hands ready commands to the
 * platform executor one at a time.
 *
 * Ported from joyride's commandEvents: batch sequence validation, pending and
 * completed command tracking, begin/delta/ready/cancelled updates, safety
 * holds, and interruption. Dependent batch sequencing is intentionally simple
 * in this first version: batches are delivered in order behind a mutex.
 */
class CommandEvents(
    private val execute: suspend (WireCommand, String, Long) -> ExecuteResult,
    private val stop: suspend (Boolean) -> Unit,
    private val resetCursor: (Boolean) -> Unit,
    private val endVoiceTurn: (() -> Unit)? = null,
) {
    private val lock = Mutex()
    private var lastBatch: Int? = null
    private var check: String? = null
    private var revision = 0
    private val pending = mutableMapOf<String, Pending?>()
    private val completed = mutableSetOf<String>()

    val paused: Boolean get() = check != null
    val currentRevision: Int get() = revision

    private data class Pending(
        val stamp: Long?,
        val type: String?,
        var text: String = "",
        var points: Int = 0,
    )

    private data class Ready(
        val id: String,
        val command: WireCommand?,
        val stamp: Long?,
        val terminal: Boolean,
    )

    fun interrupt(voiceStop: Boolean = false) {
        revision++
        resetCursor(voiceStop && pending.isEmpty())
        for (id in pending.keys) pending[id] = null
    }

    suspend fun receive(event: WireEvent, report: ((CommandResult) -> Unit)?, skip: Boolean = false): List<CommandResult> {
        when (event.type) {
            "computer.safety.started" -> {
                if (check != null) throw IllegalStateException("Overlapping safety checks")
                check = event.checkId ?: throw IllegalStateException("Missing safety check id")
                interrupt()
                return emptyList()
            }
            "computer.safety.finished" -> {
                if (check == null || check != event.checkId || event.outcome != "allowed") {
                    stop(true)
                    throw IllegalStateException("Safety check did not allow execution")
                }
                check = null
                return emptyList()
            }
            "computer.commands" -> {
                if (check != null) throw IllegalStateException("Command delivery paused")
                val batch = event.batchSeq ?: throw IllegalStateException("Missing batch")
                if (lastBatch != null && batch != lastBatch!! + 1) throw IllegalStateException("Invalid command batch")
                lastBatch = batch
                val updates = event.updates ?: throw IllegalStateException("Missing updates")
                if (updates.size > 128) throw IllegalStateException("Too many command updates")
                return lock.withLock {
                    val started = if (skip) -1 else revision
                    deliver(collect(updates, skip), report, started)
                }
            }
            else -> throw IllegalStateException("Unsupported event")
        }
    }

    private fun collect(updates: List<WireUpdate>, skip: Boolean): List<Ready> {
        val ready = mutableListOf<Ready>()
        for (update in updates) {
            val id = update.commandId
            if (id.isEmpty() || id.length > 256) throw IllegalStateException("Invalid event identifier")
            if (completed.contains(id)) throw IllegalStateException("Command already ended")
            if (completed.size >= 65536 || (!pending.containsKey(id) && pending.size >= 128)) {
                throw IllegalStateException("Command session limit reached")
            }
            val terminal = update.command?.type == "computer.stop" || update.command?.type == "computer.hangup"

            if (skip && !(update.op == "ready" && terminal)) {
                when (update.op) {
                    "begin", "delta" -> pending[id] = null
                    else -> {
                        if (update.op == "ready") ready.add(Ready(id, null, update.stamp, false))
                        pending.remove(id)
                        completed.add(id)
                    }
                }
                continue
            }

            val previous = pending[id]
            val isPending = pending.containsKey(id)
            val stamp = update.stamp ?: previous?.stamp

            when (update.op) {
                "cancelled" -> {
                    pending.remove(id)
                    completed.add(id)
                }
                "begin" -> {
                    if (!isPending) pending[id] = Pending(stamp, update.commandType)
                }
                "delta" -> {
                    if (previous != null) {
                        if (update.field == "points" && update.append != null) {
                            previous.points += update.append.size
                            if (previous.points > 4096) throw IllegalStateException("Invalid ink preview")
                        } else if (update.field == "text" && update.append != null) {
                            previous.text += update.append.joinToString("")
                            if (previous.text.length > 8192) throw IllegalStateException("Oversized typing command")
                        }
                    }
                }
                "ready" -> {
                    pending.remove(id)
                    completed.add(id)
                    val command = update.command ?: throw IllegalStateException("Missing command")
                    if (previous?.type != null && previous.type != command.type) {
                        throw IllegalStateException("Conflicting command")
                    }
                    ready.add(Ready(id, command, stamp, terminal))
                    if (terminal) break
                }
                else -> throw IllegalStateException("Invalid command update")
            }
        }
        return ready
    }

    private suspend fun deliver(
        ready: List<Ready>,
        report: ((CommandResult) -> Unit)?,
        started: Int,
    ): List<CommandResult> {
        val results = mutableListOf<CommandResult>()
        for (item in ready) {
            val command = item.command
            if (command == null || (started != revision && !item.terminal)) {
                results.add(CommandResult(item.id, CommandStatus.SKIPPED, code = "stale_context"))
                continue
            }
            if (command.type == "computer.stop" && endVoiceTurn != null) {
                interrupt(voiceStop = true)
                endVoiceTurn.invoke()
                results.add(CommandResult(item.id, CommandStatus.SUCCEEDED))
                continue
            }
            if (item.terminal) {
                interrupt()
                results.add(CommandResult(item.id, CommandStatus.SUCCEEDED, terminal = true))
                stop(true)
                break
            }
            val stamp = item.stamp ?: throw IllegalStateException("Invalid command update")
            val result = execute(command, item.id, stamp)
            val status = when (result.status) {
                CommandStatus.SKIPPED -> CommandStatus.SKIPPED
                CommandStatus.FAILED -> CommandStatus.FAILED
                else -> CommandStatus.SUCCEEDED
            }
            results.add(
                CommandResult(
                    item.id,
                    status,
                    code = result.code ?: when (status) {
                        CommandStatus.SKIPPED -> "stale_context"
                        CommandStatus.FAILED -> "invalid_command"
                        else -> null
                    },
                ),
            )
        }
        report?.let { emit -> results.forEach(emit) }
        return results
    }
}
