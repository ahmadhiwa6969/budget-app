package app.budget.capture.core

/** What the settings screen shows about one app: when it was last read and how many messages were not kept, and why. */
data class AppStats(
  val lastAt: Long? = null,
  val code: Int = 0,
  val noAmount: Int = 0,
  /** Too long, or dropped from the queue for age or space. */
  val other: Int = 0,
)

/** Everything capture stores. Each change returns a new state; CaptureStore writes it under one lock. */
data class CaptureState(
  val enabled: Boolean = false,
  val enabledAt: Long = 0,
  val packages: Set<String> = emptySet(),
  val queue: List<QueueEntry> = emptyList(),
  val nextSeq: Long = 1,
  val stats: Map<String, AppStats> = emptyMap(),
  /** A clear has not finished ([ClearMarker]): what is stored may be from an earlier budget. Not stored itself. */
  val clearPending: Boolean = false,
) {
  /** The messages that may be handed over. */
  val readable: List<QueueEntry> get() = if (clearPending) emptyList() else queue

  /** Whether a notification may be read at all. */
  fun wants(pkg: String, postedAt: Long): Boolean =
    !clearPending && enabled && pkg in packages && postedAt >= enabledAt

  /** Turned on for [apps]. Already on: only the apps change, so messages since the start still count. */
  fun enabled(apps: Set<String>, now: Long): CaptureState {
    check(!clearPending) { "Payment capture was not cleared" }
    return copy(
      enabled = true,
      enabledAt = if (enabled) enabledAt else now,
      packages = apps,
      // Starting from the clock, a late acknowledgement from before a turn-off can't match a new message.
      nextSeq = if (enabled) nextSeq else maxOf(nextSeq, now),
      stats = stats.filterKeys { it in apps },
    )
  }

  /**
   * The gate's [result] for one notification. It asks [wants] again: capture may have been turned off, or on again,
   * since the text was read. [catchUp] is the pass over what is still in the shade after a reconnect; there, a
   * message no newer than the last one read was counted before.
   */
  fun received(
    pkg: String,
    key: String,
    whenMs: Long,
    postedAt: Long,
    result: GateResult,
    now: Long,
    catchUp: Boolean,
  ): CaptureState {
    if (!wants(pkg, postedAt)) return this
    val old = stats[pkg] ?: AppStats()
    val counts = !catchUp || old.lastAt == null || postedAt > old.lastAt
    val read = copy(stats = stats + (pkg to old.copy(lastAt = maxOf(old.lastAt ?: 0, minOf(postedAt, now)))))
    return when (result) {
      is GateResult.Drop -> if (counts) read.counted(pkg) { it.with(result) } else read
      is GateResult.Keep -> {
        // An app that sets no time could otherwise have two equal payments taken for one.
        val entry = QueueEntry(nextSeq, pkg, key, if (whenMs > 0) whenMs else postedAt, postedAt, result.text)
        val (after, dropped) = CaptureQueue.add(queue, entry, now)
        val lost = queue.filter { q -> after.none { it.seq == q.seq } }
        val next = read.copy(queue = after, nextSeq = nextSeq + 1).lost(lost)
        if (counts && dropped > lost.size) next.lost(listOf(entry)) else next
      }
    }
  }

  fun acknowledged(seqs: Set<Long>): CaptureState = copy(queue = queue.filter { it.seq !in seqs })

  /** Without messages past their age, which otherwise leave only when a new one arrives. */
  fun expired(now: Long): CaptureState {
    val fresh = CaptureQueue.fresh(queue, now)
    return if (fresh.size == queue.size) this else copy(queue = fresh).lost(queue.filter { it !in fresh })
  }

  private fun AppStats.with(drop: GateResult.Drop) = when (drop.reason) {
    "code" -> copy(code = code + 1)
    "no_amount" -> copy(noAmount = noAmount + 1)
    else -> copy(other = other + 1)
  }

  private fun lost(entries: List<QueueEntry>): CaptureState =
    entries.fold(this) { state, e -> state.counted(e.pkg) { it.copy(other = it.other + 1) } }

  private fun counted(pkg: String, change: (AppStats) -> AppStats): CaptureState =
    if (pkg in packages) copy(stats = stats + (pkg to change(stats[pkg] ?: AppStats()))) else this
}
