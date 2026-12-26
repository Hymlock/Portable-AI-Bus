/**
 * The wake loop. A long-lived process that owns a seat.
 *
 *   wait for wake  ->  drain mail  ->  brain.takeTurn()  ->  wait for wake  ->  ...
 *
 * It never exits because a brain finished reporting. That single property is what this whole
 * module exists for; everything else here is bookkeeping around it.
 */

import { Brain, BrainMessage, BrainTools, WakeReason, WakeResult } from './contract';
import { RecoveryCheckpoint } from '../mailbox';
import { StallLedger, StallOutcome } from './stall-ledger';
import { ProgressEvent } from './progress';

export type BusClient = {
  /** Blocks until mail arrives or the deadline passes. Resolves 'mail' or 'timeout'. */
  listen(
    seat: string,
    deadlineSeconds: number,
    /** Ignore the batch already presented to an in-flight wake. */
    afterSeq?: number,
    signal?: AbortSignal
  ): Promise<'mail' | 'timeout'>;
  read(seat: string): Promise<BrainMessage[]>;
  /** Peek without acknowledging. Used with acknowledge() for transactional wakes. */
  peek?(seat: string): Promise<BrainMessage[]>;
  /** Commit the unread messages after a usable turn. */
  acknowledge?(seat: string, seqs: number[]): Promise<BrainMessage[]>;
  /** Move one poison message out of delivery while retaining its durable record. */
  park?(seat: string, seq: number, reason: string): Promise<unknown>;
  /** Is the bus paused? Then a worker begins no new turn, because the bus would refuse its results. */
  paused?(): Promise<boolean>;
  loadRecovery?(seat: string): Promise<RecoveryCheckpoint | undefined>;
  /**
   * Item 10. Recall the assignment a checkpoint is FOR, from its source message.
   * Returns undefined when the source is gone or was superseded — a retracted brief must not
   * come back through recovery.
   */
  recallAssignment?(seat: string, workId: number): Promise<string | undefined>;
  /** The seat's standing responsibility from `goal.assignments`, if an operator set one. */
  currentAssignment?(seat: string): Promise<string | undefined>;
  openRecovery?(seat: string, workId: number, note: string): Promise<RecoveryCheckpoint>;
  recordRecoveryAction?(seat: string, workId: number, actionId: string): Promise<RecoveryCheckpoint>;
  closeRecovery?(seat: string, workId: number, reason: string): Promise<unknown>;
  listEvidence?(workIds: number[]): Promise<import('../evidence').EvidenceRecord[]>;
  tools(seat: string): BrainTools;
};

export type RunnerOptions = {
  seat: string;
  brain: Brain;
  bus: BusClient;
  /**
   * Called when the brain reports that every provider in its chain is spent.
   *
   * This is the endgame Hymlock asked about: the orchestrating seat runs out of tokens. The
   * runner cannot fix that - no provider left means no thinking - but it CAN make the failure
   * loud and hand the baton to a seat that still has credit, instead of going quiet and
   * looking like it is working.
   */
  onExhausted?: (info: { seat: string; detail: string }) => Promise<void> | void;
  /** Tool calls allowed per wake. Bounds a runaway brain without ending the process. */
  budgetPerWake?: number;
  /** How long a quiet listen blocks before looping. Not a timeout on the agent. */
  listenSeconds?: number;
  /** Stop after N wakes. For tests only — production runs unbounded. */
  maxWakes?: number;
  /**
   * Turns in a row that a worker may take without new mail to go on with unfinished work. After that it
   * waits for a message. Each turn costs credit, and "I'm waiting for an answer" is unfinished work too.
   */
  maxQuietTurns?: number;
  /** Failed deliveries allowed for one message before it is parked. */
  maxMessageAttempts?: number;
  /** Delay between continuation wakes while an external claim remains blocked. */
  blockedBackoffMs?: number;
  /** Blocked delivery cycles allowed before the message is visibly parked for intervention. */
  maxBlockedAttempts?: number;
  /** Injected by tests so blocked-backoff coverage does not sleep in real time. */
  sleep?: (milliseconds: number) => Promise<void>;
  /** Emit stall-start after an in-flight turn has exceeded this duration. */
  providerStallMs?: number;
  /**
   * Persisted stall pair. Without it, stall-start is only a log line and a restart silently
   * forgets every unresolved stall — the exact ambiguity item 5 is removing.
   */
  stallLedger?: StallLedger;
  /** Advisory runtime receipt, emitted by runner control flow rather than model logs. */
  onProgress?: (event: ProgressEvent) => void;
  /**
   * Message kinds that are pure courtesy: they inform, and they never need an answer.
   *
   * A wake carrying ONLY these does not reach the brain, so it costs no model call. This is not
   * an optimisation, it is a termination condition. Two brains that each acknowledge every
   * message they receive will acknowledge each other's acknowledgements forever, and both are
   * behaving exactly as instructed. Observed live between the codex and grok seats: a relay test
   * completed correctly, then the receipts alone kept both seats calling the model until they
   * were killed.
   *
   * The prompt already says "acknowledge every message". It cannot also say "except this one" and
   * be relied on - a model asked to reply will reply. So the loop is cut where it can be cut
   * deterministically: no model call, therefore no reply, therefore no next wake.
   */
  ackKinds?: string[];
  /**
   * Call the brain on an idle timeout wake — one with no mail at all.
   *
   * Off by default. On, every seat pays a model call per listen window forever whether or not
   * anything is happening, which on Windows also means a console flash per call.
   */
  thinkWhenIdle?: boolean;
  log?: (event: string, data?: unknown) => void;
  /** Resolves when the caller wants a graceful stop. */
  stopSignal?: Promise<void>;
  /** Cooperative operator drain; only at a settled boundary, never abort an active turn. */
  drainRequested?: () => boolean;
  /** The pause before a failed message is tried again. After a computer slept, its network needs a moment. */
  retryBackoffMs?: number;
  /**
   * The pauses while the assistant is out of credit or can't be reached, the last one again and again.
   * No message is at fault then, so none loses a try.
   */
  providerRetryMs?: number[];
};

export type RunnerSummary = {
  wakes: number;
  cappedWakes: number;
  errors: number;
  parkedMessages: number;
  stoppedBy: 'signal' | 'maxWakes' | 'drain';
};

const DEFAULT_BUDGET = 30;
const DEFAULT_LISTEN_SECONDS = 300;
const DEFAULT_ACK_KINDS = ['ack', 'receipt', 'ping'];
/**
 * Sends that inform without completing assigned work. Item 8: a wake whose
 * only mailbox products are these must not close the recovery checkpoint.
 * `note` is included because done-requires-report treats it as a report and
 * that is how "working on it" evaporated live assignments.
 */
const COURTESY_SEND_KINDS = new Set(['ack', 'receipt', 'ping', 'note']);

/**
 * Whoever gave out a task hears that it was set aside, and why. Until now only a log said so, while the
 * task looked done. A report about a report is never sent, or two workers could go on for ever.
 */
async function reportParked(
  bus: BusClient, seat: string, message: BrainMessage, attempts: number, reason: string,
  log: (event: string, data?: Record<string, unknown>) => void
): Promise<void> {
  const kind = String(message.kind ?? '').toLowerCase();
  if (message.from === seat || kind === 'report' || COURTESY_SEND_KINDS.has(kind)) return;
  try {
    const sent = await bus.tools(seat).send({
      to: message.from,
      kind: 'report',
      subject: `NOT DONE: #${message.seq} ${message.subject}`.slice(0, 200),
      body: `${seat} didn't do message #${message.seq}. After ${attempts} tries it was set aside, and nobody works on it now.\n`
        + `Reason: ${reason.slice(0, 600)}\n`
        + `If ${seat}'s program is missing, not signed in or out of credit, that has to be put right first.\n`
        + `To try again: node .ai-bus/bin/mailbox.js requeue --root . --for ${seat} --seq ${message.seq}`,
      preserveBaton: true
    }) as { refused?: unknown } | undefined;
    // A full inbox is an answer here, not an error. The task itself stays in `mailbox parked`.
    if (sent?.refused) log('parked-report-failed', { seat, seq: message.seq, to: message.from, error: `refused: ${String(sent.refused)}` });
  } catch (error) {
    log('parked-report-failed', { seat, seq: message.seq, error: error instanceof Error ? error.message : String(error) });
  }
}

/** The assistant can't answer at all. The task isn't touched, and whoever gave it out hears that once. */
async function reportProviderDown(
  bus: BusClient, seat: string, work: BrainMessage, note: string | undefined,
  log: (event: string, data?: Record<string, unknown>) => void
): Promise<void> {
  if (work.from === seat || COURTESY_SEND_KINDS.has(String(work.kind ?? '').toLowerCase())) return;
  try {
    const sent = await bus.tools(seat).send({
      to: work.from,
      kind: 'note',
      subject: `WAITING: #${work.seq} ${work.subject}`.slice(0, 200),
      body: `${seat} can't work on message #${work.seq} now, because its assistant is out of credit or can't be reached.\n`
        + `The reason: ${(note ?? 'unknown').slice(0, 600)}\n`
        + `The message stays in ${seat}'s inbox. ${seat} tries again at least every half hour, so there is nothing to send again.`,
      preserveBaton: true
    }) as { refused?: unknown } | undefined;
    if (sent?.refused) log('waiting-report-failed', { seat, seq: work.seq, to: work.from, error: `refused: ${String(sent.refused)}` });
  } catch (error) {
    log('waiting-report-failed', { seat, seq: work.seq, error: error instanceof Error ? error.message : String(error) });
  }
}

/** The worker stops asking its assistant and waits for mail. Whoever gave out the work hears that once. */
async function reportWaiting(
  bus: BusClient, seat: string, work: BrainMessage | undefined, turns: number, note: string | undefined,
  log: (event: string, data?: Record<string, unknown>) => void
): Promise<void> {
  if (!work || work.from === seat || COURTESY_SEND_KINDS.has(String(work.kind ?? '').toLowerCase())) return;
  try {
    const sent = await bus.tools(seat).send({
      to: work.from,
      kind: 'note',
      subject: `WAITING: #${work.seq} ${work.subject}`.slice(0, 200),
      body: `${seat} hasn't finished message #${work.seq}. It took ${turns} more ${turns === 1 ? 'turn' : 'turns'} without new mail and now waits, so that it doesn't use up credit.\n`
        + `Its last note: ${(note ?? 'none').slice(0, 600)}\n`
        + `To let it go on, send ${seat} a message with the answer it needs, or tell it to continue or to stop.`,
      preserveBaton: true
    }) as { refused?: unknown } | undefined;
    if (sent?.refused) log('waiting-report-failed', { seat, seq: work.seq, to: work.from, error: `refused: ${String(sent.refused)}` });
  } catch (error) {
    log('waiting-report-failed', { seat, seq: work.seq, error: error instanceof Error ? error.message : String(error) });
  }
}
const DEFAULT_MAX_QUIET_TURNS = 10;
const DEFAULT_PROVIDER_RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];
/** Two minutes. After that the worker ends, and the supervisor starts it again with a new connection. */
const MAX_LOOKS = 24;
const DEFAULT_MAX_MESSAGE_ATTEMPTS = 3;
const DEFAULT_MAX_BLOCKED_ATTEMPTS = 3;
const DEFAULT_PROVIDER_STALL_MS = 30_000;

export async function runBrain(options: RunnerOptions): Promise<RunnerSummary> {
  const {
    seat,
    brain,
    bus,
    budgetPerWake = DEFAULT_BUDGET,
    listenSeconds = DEFAULT_LISTEN_SECONDS,
    maxWakes,
    maxQuietTurns = DEFAULT_MAX_QUIET_TURNS,
    maxMessageAttempts = DEFAULT_MAX_MESSAGE_ATTEMPTS,
    maxBlockedAttempts = DEFAULT_MAX_BLOCKED_ATTEMPTS,
    blockedBackoffMs = 30_000,
    retryBackoffMs = 0,
    providerRetryMs = DEFAULT_PROVIDER_RETRY_MS,
    providerStallMs = DEFAULT_PROVIDER_STALL_MS,
    stallLedger,
    onProgress,
    sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)),
    ackKinds = DEFAULT_ACK_KINDS,
    thinkWhenIdle = false,
    log = () => {},
    stopSignal, drainRequested
  } = options;
  if (!Number.isSafeInteger(maxQuietTurns) || maxQuietTurns < 1) {
    throw new Error('maxQuietTurns must be a positive integer');
  }
  if (!Number.isSafeInteger(maxMessageAttempts) || maxMessageAttempts < 1) {
    throw new Error('maxMessageAttempts must be a positive integer');
  }
  if (!Number.isSafeInteger(blockedBackoffMs) || blockedBackoffMs < 0) {
    throw new Error('blockedBackoffMs must be a non-negative integer');
  }
  if (!Number.isSafeInteger(maxBlockedAttempts) || maxBlockedAttempts < 1) {
    throw new Error('maxBlockedAttempts must be a positive integer');
  }
  if (!Number.isSafeInteger(providerStallMs) || providerStallMs < 0) {
    throw new Error('providerStallMs must be a non-negative integer');
  }
  const isAck = (message: BrainMessage) =>
    ackKinds.includes(String((message as { kind?: unknown }).kind ?? '').trim().toLowerCase());
  const transactional = typeof bus.peek === 'function' && typeof bus.acknowledge === 'function';
  const receive = async (target: string) => {
    if (!transactional) return bus.read(target);
    for (let attempt = 1; ; attempt += 1) try {
      return await bus.peek!(target);
    } catch (error) {
      if (stopped || attempt >= MAX_LOOKS) throw error;
      log('inbox-look-failed', { seat: target, attempt, error: (error as Error)?.message ?? String(error) });
      await sleep(5_000);
    }
  };
  /** Tasks that were taken back or corrected while this worker was busy with them. */
  const withdrawn = new Set<number>();
  const commit = async (target: string, seqs: number[]) => {
    if (!transactional) return [];
    for (let attempt = 1; ; attempt += 1) try {
      return await bus.acknowledge!(target, seqs);
    } catch (error) {
      const { code, status } = (error ?? {}) as { code?: unknown; status?: unknown };
      // It isn't unread mail any more, so nothing would do it again. The correction waits in the inbox,
      // and ending here would keep the worker from it.
      if (seqs.length === 1 && code === 'mail_withdrawn') {
        withdrawn.add(seqs[0]);
        log('wake-mail-withdrawn', { seat: target, seqs });
        return [];
      }
      // The work is done. A short break in the connection must not make a restarted worker do it again.
      if (code !== 'already_read' && !(typeof status === 'number' && status >= 400 && status < 500) && attempt < 3 && !stopped) {
        log('acknowledge-retry', { seat: target, seqs, attempt, error: (error as Error)?.message ?? String(error) });
        await sleep(2_000);
        continue;
      }
      // The assistant's own program may have read its inbox during the work. The work is done, so the
      // worker goes on. Ending here would do the same task again after the restart. Only for one
      // message.
      if (seqs.length !== 1 || (error as { code?: unknown })?.code !== 'already_read') throw error;
      log('wake-mail-already-read', { seat: target, seqs });
      return [];
    }
  };

  let stopped = false;
  const stopping = new AbortController();
  void stopSignal?.then(() => {
    stopped = true;
    stopping.abort();
    log('stop-requested', { seat });
  });

  const progress = (event: ProgressEvent) => {
    try { onProgress?.(event); } catch (error) { log('progress-receipt-failed', { seat, error: (error as Error)?.message }); }
  };
  progress({ phase: 'started' });
  await brain.start?.();

  // Process death is not a still-open stall. Item 5 persists the pair so a
  // restart can *see* the missing resolve; it does not say the next process
  // should keep lying that the previous runner is still thinking.
  // Measured 2026-08-15: c1086c19 / e8ebb830 / d09e448d stayed open after
  // listen-failed + restart because finally never ran. source=process-host
  // may still have a live sibling watchdog — leave those alone.
  if (stallLedger) {
    for (const open of stallLedger.snapshot().open) {
      if (open.source !== 'runner') continue;
      try {
        stallLedger.resolve(open.id, 'abandoned');
        log('stall-orphaned', {
          seat,
          stallId: open.id,
          source: open.source,
          startedAt: open.startedAt,
          thresholdMs: open.thresholdMs,
          wakeReason: open.wakeReason
        });
      } catch (error) {
        log('stall-ledger-failed', {
          seat,
          phase: 'orphan-reap',
          stallId: open.id,
          error: (error as Error)?.message ?? String(error)
        });
      }
    }
  }

  const summary: RunnerSummary = { wakes: 0, cappedWakes: 0, errors: 0, parkedMessages: 0, stoppedBy: 'signal' };
  // Process-scoped on purpose. A runner restart gives retained mail a fresh budget; persistent
  // counters would let an old provider outage consume a message's future attempts forever.
  const failedAttempts = new Map<number, number>();
  const blockedAttempts = new Map<number, number>();
  let reason: WakeReason = 'startup';
  /**
   * Did the last turn end with work still to do?
   *
   * Carried across iterations so a seat can finish something that does not fit in one wake.
   * Without it, a long task can only ever advance when someone happens to send mail.
   */
  let hasOpenWork = false;
  let quietTurns = 0;
  let quietFailures = 0;
  /** The task that the open work belongs to, and whether its sender knows that this worker waits. */
  let work: BrainMessage | undefined;
  const knownWork = new Map<number, BrainMessage>();
  const toldWaiting = new Set<number>();
  /** Turns in a row in which the assistant couldn't answer at all. */
  let providerDownTurns = 0;
  const toldProviderDown = new Set<number>();
  /** The last unfinished wake's own description of what the next wake must continue. */
  let openWork: string | undefined;
  let recovery = await bus.loadRecovery?.(seat);
  let recoveryData: string | undefined;
  /** Item 10: the assignment the open checkpoint is FOR, recalled from its source message. */
  let assignmentRecall: string | undefined;
  /** The work whose text `assignmentRecall` holds. */
  let recalledFor: number | undefined;
  /** Work that was reported on, so its sender isn't owed an answer any more. */
  const reportedWork = new Set<number>();
  let standingAssignment: string | undefined;
  if (recovery) {
    // These are two presentations of the SAME checkpoint.note, not competing sources. The first
    // restarted wake uses recoveryData so the prompt can label and tightly cap untrusted durable
    // bytes; openWork keeps the identical note alive for later in-process continuations. Emitting
    // both on this wake would duplicate content and spend the aggregate argv budget for no gain.
    hasOpenWork = true;
    openWork = recovery.note;
    recoveryData = recovery.note;

    // Item 10: a checkpoint carries STATUS, not CONTENT. Measured 2026-08-15 - a seat woke with
    // open work and could not state its own assignment: "retained only the note that work
    // remains open; the concrete goal, paths, and completion gates are missing". It asked five
    // times for the brief to be resent.
    //
    // Nothing needed to be stored to fix that. workId IS the source message's sequence, so the
    // brief is already on disk, unchanged, with every path and gate in it. The checkpoint held a
    // pointer and only the subject line was ever presented.
    //
    // Deliberately RECALL rather than COPY: no duplicated state to drift from the source, and a
    // brief that was later retracted must not come back - so a superseded source is refused.
    if (bus.recallAssignment) {
      try {
        assignmentRecall = await bus.recallAssignment(seat, recovery.workId);
        recalledFor = recovery.workId;
      } catch {
        // Recall is a convenience over durable state that already exists. If it fails, the wake
        // proceeds with the note alone - the pre-item-10 behaviour - rather than not waking.
        assignmentRecall = undefined;
      }
    }
  }

  // Item 10, second half. The block above only runs when there IS open work, so a seat that was
  // ASSIGNED but has nothing in flight woke with an empty context. Measured 2026-08-20: codex was
  // assigned via `mailbox assign`, woke, and asked for "the open verification requirements and
  // relevant paths/commit" - the same sentence Item 10 was written about - then woke again on a
  // timeout with messages:0 and stalled. grok hit it the same day. `goal.assignments[seat]` was
  // written by the operator and read by nothing in this directory.
  //
  // Recovery recall WINS when both exist: it names the specific work in flight, while this is the
  // standing responsibility. Never let the general shadow the particular.
  //
  // The "recall, never copy" rule above does not govern here, and the difference is real rather
  // than convenient. That rule protects against a RETRACTED message returning, so it recalls a
  // pointer and refuses a superseded source. `goal.assignments[seat]` is not a message and not a
  // snapshot: `assign` overwrites it in place, so reading it yields the current assignment by
  // construction and there is no earlier version for it to resurrect.
  if (bus.currentAssignment) {
    try {
      const standing = await bus.currentAssignment(seat);
      if (!assignmentRecall) {
        // No brief in flight: the standing assignment IS the assignment.
        assignmentRecall = standing;
      } else if (standing && standing !== assignmentRecall) {
        // Both exist and differ. Present both rather than choosing.
        //
        // Recovery recall winning is right - the brief for work in flight beats the general
        // responsibility. But ANY message can become the anchor, including one whose entire
        // content is "read your assignment", and then the pointer SHADOWS what it points at.
        // Observed 2026-08-21: an 830-byte pointer hid a complete 1241-byte assignment, and the
        // seat reported an incomplete brief every wake while the task sat one field away.
        //
        // They answer different questions - "what work is in flight" and "what am I responsible
        // for". Choosing between them was the bug.
        standingAssignment = standing;
      }
    } catch {
      // Same posture as recall: a wake with less context beats no wake at all.
    }
  }

  const drain = () => !hasOpenWork && !recovery && Boolean(drainRequested?.());
  const drained = () => { summary.stoppedBy = 'drain'; log('drain-reached', { seat }); };
  try {
    while (!stopped) {
      if (drain()) { drained(); break; }
      if (maxWakes !== undefined && summary.wakes >= maxWakes) {
        summary.stoppedBy = 'maxWakes';
        break;
      }

      // A turn during a pause costs credit, and the bus refuses everything that comes out of it.
      if (await bus.paused?.()) {
        log('bus-paused-waiting', { seat });
        while (!stopped && !drain() && await bus.paused!()) await sleep(2_000);
        if (drain()) { drained(); break; }
        if (stopped) break;
        log('bus-running-again', { seat });
      }

      // Drain BEFORE deciding to wait. `listen` returns instantly while mail is unread and only
      // holds a lease while genuinely blocked, so a loop that listens without draining spins and
      // leaves the seat unattended while reporting success. That is a real failure this project
      // hit twice; draining first makes it structurally impossible here.
      let messages = await receive(seat);
      // Transactional clients can preserve FIFO while presenting one message at a time. That is
      // what makes the retry budget genuinely per-message: a poison task cannot spend a later
      // task's attempts merely because both happened to be unread in the same snapshot.
      if (transactional && messages.length > 1) messages = messages.slice(0, 1);

      if (messages.length === 0 && reason !== 'startup' && !hasOpenWork) {
        let outcome: 'mail' | 'timeout';
        const idleDrain = new AbortController();
        const timer = drainRequested ? setInterval(() => { if (drain()) idleDrain.abort(); }, 250) : undefined;
        try {
          outcome = await bus.listen(seat, listenSeconds, 0, AbortSignal.any([stopping.signal, idleDrain.signal]));
        } catch (error) {
          if (idleDrain.signal.aborted || drain()) { drained(); break; }
          if (stopped || !await bus.paused?.()) throw error;
          continue;   // The pause ended the waiting, not a fault.
        } finally { if (timer) clearInterval(timer); }
        if (idleDrain.signal.aborted || drain()) { drained(); break; }
        if (stopped) break;
        reason = outcome === 'mail' ? 'mail' : 'timeout';
        if (outcome === 'mail') {
          messages = await receive(seat);
          if (transactional && messages.length > 1) messages = messages.slice(0, 1);
        }
      } else if (messages.length > 0) {
        reason = 'mail';
      } else if (hasOpenWork) {
        // Do not spend a listen window on a seat that already knows what it is doing. Blocking
        // here for `listenSeconds` is what turned "I have more to do" into a five-minute pause
        // per step, which is indistinguishable from a stall to anyone watching.
        reason = 'timeout';
      }

      // Asked to stop while the mail was looked at: begin no new work. It stays unread. A client
      // that reads and marks in one step has already taken the mail, so that one is still handled.
      if (transactional && drain()) { drained(); break; }
      if (stopped && transactional) break;

      summary.wakes += 1;

      // Cut the ack loop here, BEFORE any model call. The messages are still drained and still
      // counted, so nothing is lost and the log records that they arrived - they simply do not
      // earn a reply, which is the only property that ends the exchange.
      if (messages.length > 0 && messages.every(isAck)) {
        await commit(seat, messages.map((message) => message.seq));
        log('wake-acks-only', {
          seat,
          messages: messages.length,
          kinds: [...new Set(messages.map((m) => (m as { kind?: unknown }).kind))]
        });
        reason = 'timeout';
        continue;
      }

      // An IDLE timeout wake carries no mail and no startup work. Thinking about nothing costs a
      // full model call - and on Windows each of those spawns the agent CLI, which spawns `git`,
      // which flashes a console window. Three seats at a 300s listen is a model call every 100
      // seconds forever, on a bus where nothing is happening.
      //
      // `thinkWhenIdle` restores the old behaviour for anyone who wants a seat that acts
      // unprompted. It is off by default because "no mail" is the overwhelmingly common case and
      // the cost is paid on every seat, forever.
      // ...unless the seat left work UNFINISHED. `done: false` means "I have more to do", and a
      // seat that says so must get another turn without waiting for someone to write to it.
      //
      // This is the regression that made the idle-skip dangerous. Two seats were given
      // multi-step audits, acknowledged them, and stopped - grok logged `messages:1, calls:0`
      // and worker's own note read "Audit remains open". Nothing was broken and nothing was
      // working: no mail meant no wake, no wake meant no thinking, and open work could never
      // resume. Silence again looked exactly like progress.
      // A start with an empty inbox is no reason either, unless the owner gave this seat a standing
      // assignment. A worker that ends and starts again would cost a turn each time.
      const nothingToStart = reason === 'startup' && !assignmentRecall && !standingAssignment;
      if ((reason === 'timeout' || nothingToStart) && messages.length === 0 && !thinkWhenIdle && !hasOpenWork) {
        reason = 'timeout';
        progress({ phase: 'idle', pending: Boolean(recovery), workId: recovery?.workId, actionReceiptCount: recovery?.actionReceipts.length });
        log('wake-idle-skipped', { seat });
        continue;
      }

      let calls = 0;
      let sentAnything = false;
      let sentCompleting = false;
      const counted: BrainTools = wrapWithBudget(bus.tools(seat), () => {
        calls += 1;
        if (calls > budgetPerWake) {
          throw new BudgetExceededError(seat, budgetPerWake);
        }
      });
      const observed: BrainTools = {
        ...counted,
        send: (input) => {
          sentAnything = true;
          const kind = String(input.kind ?? 'note').trim().toLowerCase();
          if (!COURTESY_SEND_KINDS.has(kind)) sentCompleting = true;
          return counted.send(input);
        }
      };

      let result: WakeResult = { done: true };
      // A courtesy handoff is not new work. Binding recovery or workId to that message
      // was how a successor lost the previous holder's open checkpoint (workId, note,
      // receipts) the moment credit-loss moved the baton.
      const incoming = messages[0];
      if (incoming?.kind === 'handoff' && !recovery) {
        recovery = await bus.loadRecovery?.(seat);
        openWork ??= recovery?.note;
      }
      const handoffLeavesInheritedWork = Boolean(
        recovery &&
        incoming &&
        incoming.kind === 'handoff' &&
        incoming.seq !== recovery.workId
      );
      const workId = handoffLeavesInheritedWork ? recovery!.workId : (incoming?.seq ?? recovery?.workId);
      if (incoming && !handoffLeavesInheritedWork) {
        if (incoming.kind === 'task' && recovery && incoming.seq !== recovery.workId) { openWork = undefined; recoveryData = undefined; }
        work = incoming;
        if (incoming.kind === 'task') knownWork.set(incoming.seq, incoming);
      }
      if (incoming && bus.openRecovery && !handoffLeavesInheritedWork) {
        recovery = await openRecoverySurvivably(bus, seat, incoming.seq, openWork ?? incoming.subject, recovery, log);
      }
      // The text of open work goes with each of its turns, and never with another task: the prompt says "this is FOR it".
      const continues = recovery && !messages.some((message) => message.seq === recovery!.workId) ? recovery.workId : undefined;
      if (bus.recallAssignment && continues !== recalledFor) {
        if (recalledFor === undefined) standingAssignment ??= assignmentRecall;
        try {
          assignmentRecall = continues === undefined ? undefined : await bus.recallAssignment(seat, continues);
        } catch { assignmentRecall = undefined; }
        recalledFor = continues;
      }
      const answerOwed = messages.length === 0 && continues !== undefined && work?.seq === continues
        && String(work.kind ?? '').toLowerCase() === 'task' && !reportedWork.has(continues);
      const evidenceWorkIds = [...new Set([
        ...messages.map((message) => message.seq),
        ...(recovery?.workId ? [recovery.workId] : []),
        ...(workId ? [workId] : [])
      ].filter((item): item is number => Number.isSafeInteger(item) && item > 0))];
      const evidence = bus.listEvidence && evidenceWorkIds.length > 0
        ? await bus.listEvidence(evidenceWorkIds)
        : undefined;
      const presentedThrough = messages.reduce((highest, message) => Math.max(highest, message.seq), 0);
      const receiveController = new AbortController();
      let listeningThrough = presentedThrough;
      const receiveWhileThinking = (transactional ? (async () => {
        while (!receiveController.signal.aborted) {
          log('seat-listening', { seat, afterSeq: listeningThrough, providerInFlight: true });
          const outcome = await bus.listen(seat, listenSeconds, listeningThrough, receiveController.signal);
          if (receiveController.signal.aborted) break;
          if (outcome !== 'mail') {
            // A production long poll already yields for seconds. Test clients and degraded
            // adapters may answer timeout immediately; yield a macrotask so their receive loop
            // cannot starve the provider promise or its stall timer.
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            continue;
          }
          // Peek is non-destructive. It only advances the listener cursor; the original
          // presented sequence numbers remain the sole input to acknowledge() below.
          const queued = await receive(seat);
          const next = queued.reduce((highest, message) => Math.max(highest, message.seq), listeningThrough);
          log('mail-queued-during-provider', {
            seat,
            messages: queued.filter((message) => message.seq > listeningThrough).length,
            afterSeq: listeningThrough,
            throughSeq: next
          });
          listeningThrough = next;
        }
      })() : Promise.resolve()).catch((error) => {
        if (!receiveController.signal.aborted) {
          log('seat-listen-failed', { seat, error: (error as Error)?.message ?? String(error) });
        }
      });
      const providerStartedAt = Date.now();
      let providerOutcome: StallOutcome = 'returned';
      let stallId: string | undefined;
      let stallStarted = false;
      progress({ phase: 'thinking', pending: Boolean(workId || messages.length), workId, actionReceiptCount: recovery?.actionReceipts.length });
      log('provider-thinking', { seat, reason, messages: messages.length });
      const reportStall = () => {
        if (stallStarted) return;
        stallStarted = true;
        try {
          stallId = stallLedger?.start({
            seat,
            source: 'runner',
            thresholdMs: providerStallMs,
            wakeReason: reason,
            messages: messages.length
          }).id;
        } catch (error) {
          log('stall-ledger-failed', { seat, phase: 'start', error: (error as Error)?.message ?? String(error) });
        }
        const payload = {
          seat,
          stallId,
          source: 'runner' as const,
          milliseconds: providerStallMs,
          reason,
          messages: messages.length
        };
        // Pair edge. `provider-stalled` stays so existing log greps and the 2026-08-14 count
        // still match; it is the start, not a verdict.
        log('stall-start', payload);
        log('provider-stalled', { seat, milliseconds: providerStallMs, reason, messages: messages.length });
      };
      const stallTimer = providerStallMs === 0 ? undefined : setTimeout(reportStall, providerStallMs);
      if (providerStallMs === 0) reportStall();
      try {
        const wakeContext = {
          seat,
          reason,
          messages,
          openWork,
          recoveryData,
          assignmentRecall,
          standingAssignment,
          answerOwed,
          evidence,
          recoveryActionIds: recovery?.actionReceipts,
          recordRecoveryAction: workId && bus.recordRecoveryAction
            ? async (actionId: string) => {
              const before = recovery?.actionReceipts.includes(actionId) ?? false;
              recovery = await bus.recordRecoveryAction!(seat, workId, actionId);
              if (!before && recovery.actionReceipts.includes(actionId)) {
                progress({ phase: 'thinking', pending: true, workId, actionReceiptCount: recovery.actionReceipts.length, newActionReceipt: true });
              }
            }
            : undefined,
          tools: observed,
          budget: budgetPerWake,
          log
        };
        result = await brain.takeTurn(wakeContext);
        recoveryData = undefined;
      } catch (error) {
        providerOutcome = 'threw';
        if (error instanceof BudgetExceededError) {
          summary.cappedWakes += 1;
          // A task without a report isn't finished because the limit of one turn is reached; the limit on turns without mail still holds.
          const task = transactional && Boolean(bus.openRecovery) && String(work?.kind ?? '').toLowerCase() === 'task' && workId !== undefined && work?.seq === workId;
          result = { done: !task || sentCompleting || reportedWork.has(workId!), capped: true, note: error.message };
          log('wake-capped', { seat, budget: budgetPerWake });
        } else {
          // A brain that throws must not take the process with it. The seat stays attended and
          // the next wake gets a fresh chance - an agent that dies on one bad message is the
          // stall we are removing, not a stall we should reintroduce here.
          //
          // BUT a retry is only safe when the turn had NO OBSERVABLE EFFECT. A turn that already
          // sent mail and *then* threw has answered its message; retaining it makes the next wake
          // answer again. Measured 2026-08-20: one seat answered a single question five times
          // (rounds 2052-2056) and reported one audit four times (2081-2087) - each a paid
          // provider call, all from this line. The replies were real work; we bought them
          // repeatedly. On a seat that is out of providers, this is the difference between
          // degraded and dead.
          //
          // `sentAnything` is already tracked for the courtesy-send check below, so the runner
          // has always had this fact - it simply was not consulted here.
          //
          // "Sent something" alone is NOT enough to refuse the retry, and the durable-recovery
          // crash boundary is why. A brain that performs an effect, records a durable receipt,
          // and *then* crashes must come back: its checkpoint suppresses the replay of that
          // effect, so the retry resumes work instead of repeating it. Dropping the message
          // there would strand the task. (Caught by `tests/durable-recovery.test.js` when the
          // first version of this fix used `!sentAnything` alone - the full suite earned its
          // keep.)
          //
          // So the duplicating case is narrower than "sent": it is **sent with no checkpoint**.
          // With a checkpoint, replay is guarded; without one, nothing stops the next wake from
          // saying the same thing again.
          const guardedByCheckpoint = Boolean(recovery);
          const retryIsSafe = !sentAnything || guardedByCheckpoint;
          summary.errors += 1;
          result = { done: true, retainMessages: retryIsSafe };
          log('wake-error', {
            seat,
            error: (error as Error)?.message ?? String(error),
            sentBeforeThrow: sentAnything,
            guardedByCheckpoint,
            retained: retryIsSafe,
            note: retryIsSafe
              ? (sentAnything
                ? 'effect sent but a recovery checkpoint guards replay; retained to resume'
                : 'no outbound effect; retained for the next wake')
              : 'mail already sent and no checkpoint guards replay; committing so the reply is not duplicated'
          });
        }
      } finally {
        if (stallTimer !== undefined) clearTimeout(stallTimer);
        receiveController.abort();
        await receiveWhileThinking;
        const durationMs = Date.now() - providerStartedAt;
        if (stallStarted) {
          try {
            if (stallId) stallLedger?.resolve(stallId, providerOutcome, durationMs);
          } catch (error) {
            log('stall-ledger-failed', { seat, phase: 'resolve', error: (error as Error)?.message ?? String(error) });
          }
          log('stall-resolution', {
            seat,
            stallId,
            source: 'runner',
            durationMs,
            thresholdMs: providerStallMs,
            outcome: providerOutcome
          });
        }
        log('provider-exited', {
          seat,
          outcome: providerOutcome,
          milliseconds: durationMs
        });
      }

      // A brain signals a spent chain by returning `exhausted`. Distinct from an error on
      // purpose: an error is a bad wake, exhaustion is a seat that cannot have a good one.
      // A resolved stall is not this signal. Slow and spent are different measurements;
      // logging one must not suppress or replace the other.
      // BROKEN is a third state: transport/dependency failure. Do not announce SPENT or
      // reassign as "out of providers" — the error must be visible on the event itself.
      if (result.broken) {
        log('chain-broken', { seat, error: result.note ?? 'provider transport failed' });
        // BROKEN is a machine failure, not a task outcome. Closing discarded live
        // assignments (1740, 1722) when node-pty vanished. Retain and resume.
        if (workId) {
          log('recovery-kept-open', { seat, workId, reason: 'broken', note: result.note });
        }
      } else if (result.exhausted) {
        log('chain-exhausted', { seat, note: result.note });
        try {
          await options.onExhausted?.({ seat, detail: result.note ?? 'all providers spent' });
        } catch (error) {
          log('exhausted-handler-failed', { seat, error: (error as Error)?.message });
        }
        // Inherit (item 4) already closes the source as "reassigned to X" when a
        // successor exists. A second close is only live when inherit does not run
        // — no successor, handler missing, handler throws — which is exactly the
        // resume-when-credits-return case. Close is not the loop brake:
        // hasOpenWork already excludes exhausted.
        if (workId) {
          log('recovery-kept-open', { seat, workId, reason: 'exhausted', note: result.note });
        }
      }

      // Inbox delivery is transactional. A malformed provider response is not work: the task
      // that paid for that wake stays unread and the next wake sees it again. Commit only after
      // the brain says it obtained a usable plan. Legacy BusClient implementations without the
      // peek/acknowledge pair retain their historical destructive-read behaviour.
      const providerDown = Boolean(result.exhausted || result.broken || result.unavailable);
      let blockedEscalated = false;
      /** Set aside means that nobody works on it now, so there is nothing to go on with either. */
      let setAside = false;
      let settledCount = 0;
      if (messages.length > 0 && result.retainMessages !== true) {
        await commit(seat, messages.map((message) => message.seq));
        await brain.settleMessages?.(messages.map((message) => message.seq), 'committed');
        settledCount = messages.length;
        for (const message of messages) {
          blockedAttempts.delete(message.seq);
          const attempts = failedAttempts.get(message.seq);
          if (attempts !== undefined) {
            failedAttempts.delete(message.seq);
            log('message-retry-cleared', { seat, seq: message.seq, attempts });
          }
        }
      } else if (messages.length > 0 && transactional && result.blocked === true) {
        for (const message of messages) {
          const attempts = (blockedAttempts.get(message.seq) ?? 0) + 1;
          blockedAttempts.set(message.seq, attempts);
          log('message-blocked', { seat, seq: message.seq, attempts, maxAttempts: maxBlockedAttempts, note: result.note });
          if (attempts >= maxBlockedAttempts) {
            const detail = result.note?.trim() || 'external condition remained blocked';
            const parkReason = `blocked after ${attempts} cycles: ${detail}`;
            const parked = await bus.park?.(seat, message.seq, parkReason) as { alreadyParked?: boolean } | undefined;
            if (!bus.park) await commit(seat, [message.seq]);
            blockedAttempts.delete(message.seq);
            failedAttempts.delete(message.seq);
            await brain.settleMessages?.([message.seq], 'parked');
            summary.parkedMessages += 1;
            // A second delivery of the same message must not send the same report again.
            if (!parked?.alreadyParked) await reportParked(bus, seat, message, attempts, parkReason, log);
            blockedEscalated = true;
            if (workId === message.seq) recovery = undefined;
            log('message-blocked-escalated', {
              seat, seq: message.seq, from: message.from, kind: message.kind,
              subject: message.subject, attempts, reason: parkReason,
              recovery: `original mailbox record retained; run mailbox requeue --for ${seat} --seq ${message.seq} to retry`
            });
          }
        }
      } else if (messages.length > 0 && transactional && !providerDown) {
        for (const message of messages) {
          blockedAttempts.delete(message.seq);
          const attempts = (failedAttempts.get(message.seq) ?? 0) + 1;
          failedAttempts.set(message.seq, attempts);
          log('message-retry', { seat, seq: message.seq, attempts, maxAttempts: maxMessageAttempts });
          if (attempts >= maxMessageAttempts) {
            const parkReason = result.note?.trim() || 'brain did not produce a usable plan';
            // New clients mark the mailbox record explicitly. The acknowledge fallback keeps
            // older transactional clients bounded; either way the original record is retained.
            const parked = await bus.park?.(seat, message.seq, parkReason) as { alreadyParked?: boolean } | undefined;
            if (!bus.park) await commit(seat, [message.seq]);
            failedAttempts.delete(message.seq);
            await brain.settleMessages?.([message.seq], 'parked');
            summary.parkedMessages += 1;
            // A second delivery of the same message must not send the same report again.
            if (!parked?.alreadyParked) await reportParked(bus, seat, message, attempts, parkReason, log);
            setAside = true;
            if (workId === message.seq) recovery = undefined;
            log('message-parked', {
              seat,
              seq: message.seq,
              from: message.from,
              kind: message.kind,
              subject: message.subject,
              attempts,
              reason: parkReason,
              recovery: `original mailbox record retained; run mailbox requeue --for ${seat} --seq ${message.seq} to retry`
            });
          }
        }
      }

      // Carry "unfinished" into the next iteration, but never past an exhausted chain: a seat
      // with no provider left cannot continue by trying harder, and would spin at full speed on
      // a problem no number of turns can solve.
      //
      // `capped` is deliberately NOT a blocker here, and the distinction cost an audit. There
      // are two different caps. A brain that runs out of its own ROUNDS reports
      // `done: false, capped: true` - honest unfinished work, and refusing to continue it
      // stranded a seat whose own note read "Audit is open". The runner's own budget breach is
      // the dangerous one, and it is already excluded because that path sets `done: true`.
      const takenBack = messages.some((message) => withdrawn.delete(message.seq));
      if (takenBack) {
        if (workId) await bus.closeRecovery?.(seat, workId, 'the task was taken back or corrected');
        recovery = undefined;
      }
      // While the assistant can't answer, the open work stays as it is and goes on after the pause.
      hasOpenWork = providerDown
        ? !takenBack && messages.length === 0 && (Boolean(recovery) || result.done === false)
        : result.done === false && !blockedEscalated && !setAside && !takenBack;
      if (providerDown) {
        // Not a turn that led to nothing.
      } else if (messages.length > 0) {
        quietTurns = 0;
        quietFailures = 0;
      } else {
        quietTurns += 1;
        quietFailures = result.retainMessages || result.blocked ? quietFailures + 1 : 0;
      }
      // Unfinished work gets more turns, but not without an end: only a message can help a worker that
      // waits for an answer, for a file or for the bus. The checkpoint stays open.
      const waitsForMail = hasOpenWork && (quietTurns >= maxQuietTurns || quietFailures >= maxMessageAttempts);
      if (waitsForMail) hasOpenWork = false;
      // Item 8: `done` used to close recovery. Seats emit done:true after an
      // acknowledgement because the prompt taught "done ends this wake". The
      // checkpoint then vanished and the next idle-skip dropped the assignment.
      // A courtesy-only wake ends (do not spin) but the task stays open.
      if (sentCompleting && workId !== undefined) reportedWork.add(workId);
      const courtesyOnly = sentAnything && !sentCompleting;
      const keepUnfinished =
        (waitsForMail || courtesyOnly) &&
        !result.exhausted &&
        !result.broken &&
        !blockedEscalated &&
        !setAside &&
        !takenBack;
      if (providerDown) {
        // The note tells about the provider, not about the work, so it must not replace the last one.
      } else if (hasOpenWork || keepUnfinished) {
        const nextOpenWork = result.note?.trim();
        // A later partial step may omit its note. Retain the last useful summary rather than
        // erasing the only durable context the next model session has.
        openWork = nextOpenWork || openWork;
        if (workId && bus.openRecovery) {
          recovery = await openRecoverySurvivably(bus, seat, workId, openWork ?? 'unfinished', recovery, log);
        }
        if (keepUnfinished && !hasOpenWork) {
          log('recovery-kept-open', { seat, workId, reason: waitsForMail ? 'waits-for-mail' : 'courtesy-only-send', note: openWork });
        }
        if (waitsForMail) {
          log('quiet-turn-limit', { seat, workId, turns: quietTurns, failures: quietFailures, note: openWork });
          if (work && !toldWaiting.has(work.seq)) {
            toldWaiting.add(work.seq);
            await reportWaiting(bus, seat, work, quietTurns, openWork, log);
          }
        }
      } else {
        // Completion closes the continuation. Exhaustion and broken retain the durable
        // row; they only clear the in-process summary so this seat does not spin.
        openWork = undefined;
        if (
          workId &&
          result.retainMessages !== true &&
          !result.exhausted &&
          !result.broken &&
          !blockedEscalated &&
          !takenBack
        ) {
          await bus.closeRecovery?.(seat, workId, result.done ? 'done' : 'settled');
          recovery = undefined;
          knownWork.delete(workId);
        }
      }

      // Resume an independently retained assignment after completing this one.
      if (!recovery && !hasOpenWork && !providerDown && workId) {
        const left = await bus.loadRecovery?.(seat);
        if (left && left.workId !== workId && !toldWaiting.has(left.workId)) {
          recovery = left; openWork = left.note; hasOpenWork = true;
          work = knownWork.get(left.workId); quietTurns = 0; quietFailures = 0;
          try { assignmentRecall = await bus.recallAssignment?.(seat, left.workId); } catch { assignmentRecall = undefined; }
          log('unfinished-work-resumed', { seat, workId: left.workId });
        }
      }
      progress({
        phase: result.broken ? 'broken' : result.exhausted ? 'spent' : result.blocked ? 'blocked'
          : (result.retainMessages || hasOpenWork || keepUnfinished) ? 'retained' : 'settled',
        pending: Boolean(recovery || hasOpenWork || (messages.length && result.retainMessages && !blockedEscalated)),
        workId, actionReceiptCount: recovery?.actionReceipts.length, settledCount,
        providerResponded: providerOutcome === 'returned' && !result.broken && !result.exhausted
          && !result.retainMessages && !result.capped && !result.blocked
      });
      log('wake-complete', {
        seat,
        reason,
        messages: messages.length,
        calls,
        done: result.done,
        capped: result.capped ?? false,
        continuing: hasOpenWork,
        note: result.note
      });

      // Retained mail makes listen return immediately, so a blocked claim needs its own wake
      // boundary delay. Without it, each continuation asks the provider again at full speed
      // while another seat legitimately holds the path.
      if (result.blocked && !blockedEscalated && !waitsForMail && blockedBackoffMs > 0 && !stopped) {
        log('wake-blocked-backoff', { seat, milliseconds: blockedBackoffMs, note: result.note });
        await sleep(blockedBackoffMs);
      }
      if (providerDown && !stopped) {
        const pause = providerRetryMs[Math.min(providerDownTurns, providerRetryMs.length - 1)] ?? 0;
        providerDownTurns += 1;
        // A short fault isn't worth a message.
        if (providerDownTurns === 2 && work && !takenBack && !toldProviderDown.has(work.seq)) {
          toldProviderDown.add(work.seq);
          await reportProviderDown(bus, seat, work, result.note, log);
        }
        log('provider-down-backoff', { seat, workId, milliseconds: pause, turns: providerDownTurns });
        for (let left = pause; left > 0 && !stopped; left -= 1_000) await sleep(Math.min(left, 1_000));
      } else if (!providerDown) {
        providerDownTurns = 0;
      }
      if (!result.blocked && retryBackoffMs > 0 && messages.some((message) => failedAttempts.has(message.seq))) {
        log('wake-retry-backoff', { seat, milliseconds: retryBackoffMs });
        // In short steps, so that a stop isn't held up.
        for (let left = retryBackoffMs; left > 0 && !stopped; left -= 1_000) await sleep(Math.min(left, 1_000));
      }

      // NOTE: `result.done` is deliberately NOT a reason to leave this loop. It means this
      // wake's work finished. The agent is still alive and still owns the seat.
      reason = 'timeout';
    }
  } finally {
    progress({ phase: 'stopped', pending: Boolean(recovery || hasOpenWork), workId: recovery?.workId, actionReceiptCount: recovery?.actionReceipts.length });
    await brain.stop?.().catch(() => {});
  }

  log('runner-stopped', summary);
  return summary;
}

/**
 * ITEM 21: A REFUSAL MUST BE SURVIVABLE.
 *
 * `openRecovery` refuses when another seat holds the checkpoint - one assignment, one holder.
 * That refusal is CORRECT and item 10 is not weakened by anything here; the store still throws
 * and the predecessor is still denied.
 *
 * The defect was where the throw LANDED. These calls sit outside the `takeTurn` try/catch that
 * exists precisely so a throw cannot take the process, so the refusal escaped to cli.ts as
 * `{"event":"fatal"}` and the seat exited. Measured cost: grok's brain died on EVERY wake for
 * hours while its provider was healthy the entire time, and a seat told "not yours" became
 * indistinguishable from one with no credits and one with no process. Both misdiagnoses were
 * made before the real cause was found.
 *
 * Two properties, and it is only half a fix with either one missing:
 *
 *   1. SURVIVE. Declining work is a normal outcome. The wake continues with whatever
 *      checkpoint the seat legitimately had, which is usually none.
 *   2. SAY SO. A seat that silently declines is as opaque as one that dies - the same
 *      "silence means three different things" failure, arriving from the other direction. The
 *      refusal is logged with the holder named, because "held by claude" is actionable and
 *      "recovery unavailable" sends someone hunting.
 *
 * Only a REFUSAL is survivable. A genuine fault - the store unreachable, the file corrupt -
 * still propagates, because swallowing that would hide a broken mailbox behind a routine
 * message.
 */
function isHeldByAnotherSeat(error: unknown): boolean {
  return error instanceof Error && /is held by \S+, not /.test(error.message);
}

async function openRecoverySurvivably(
  bus: BusClient,
  seat: string,
  workId: number,
  note: string,
  current: RecoveryCheckpoint | undefined,
  log: (event: string, data?: unknown) => void
): Promise<RecoveryCheckpoint | undefined> {
  try {
    return await bus.openRecovery!(seat, workId, note);
  } catch (error) {
    if (!isHeldByAnotherSeat(error)) throw error;
    log('recovery-refused', {
      seat,
      workId,
      reason: (error as Error).message,
      outcome: 'declined the work and continued; the seat is not dead'
    });
    return current;
  }
}

export class BudgetExceededError extends Error {
  constructor(seat: string, budget: number) {
    super(`seat ${seat} used its ${budget}-call budget for this wake`);
    this.name = 'BudgetExceededError';
  }
}

function wrapWithBudget(tools: BrainTools, onCall: () => void): BrainTools {
  return {
    send: (input) => { onCall(); return tools.send(input); },
    supersede: (input) => { onCall(); return tools.supersede(input); },
    status: () => { onCall(); return tools.status(); },
    claim: (paths, why) => { onCall(); return tools.claim(paths, why); },
    release: (paths) => { onCall(); return tools.release(paths); },
    runCapability: (id, timeoutMs) => { onCall(); return tools.runCapability(id, timeoutMs); },
    // Deliberately NOT counted against the wake budget. It is an inventory lookup the brain
    // makes once to avoid guessing, and charging for it would push a seat toward guessing
    // again - which is the behaviour that cost whole wakes to `shell`, `workspace_runner` and
    // `read_write_test`, none of which exist.
    listCapabilities: () => tools.listCapabilities(),
    ...(tools.recordEvidence
      ? { recordEvidence: (input) => { onCall(); return tools.recordEvidence!(input); } }
      : {}),
    ...(tools.promoteEvidence
      ? { promoteEvidence: (input) => { onCall(); return tools.promoteEvidence!(input); } }
      : {})
  };
}
