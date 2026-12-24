import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/** Runtime facts, not an assertion about the quality or completion of assigned work. */
export type ProgressEvent = {
  phase: 'started' | 'idle' | 'thinking' | 'settled' | 'retained' | 'blocked' | 'spent' | 'broken' | 'stopped';
  workId?: number;
  pending?: boolean;
  actionReceiptCount?: number;
  settledCount?: number;
  newActionReceipt?: boolean;
  /** Parsed, non-exhausted, non-blocked provider outcome; not a completion assertion. */
  providerResponded?: boolean;
};

export type ProgressSnapshot = ProgressEvent & {
  schemaVersion: 1;
  seat: string;
  pid: number;
  sessionId: string;
  startedAt: string;
  updatedAt: string;
  lastActionReceiptAt?: string;
  lastActionReceiptWorkId?: number;
  lastSettledAt?: string;
};

/**
 * The runner alone calls this after observed transitions. A heartbeat, courtesy ACK,
 * arbitrary model log, tool invocation or 'done' claim is not an evidence receipt.
 * Checkpoint action receipts are durable protocol facts, not proof of artistic quality.
 */
export function createProgressRecorder(root: string, seat: string, now: () => string = () => new Date().toISOString()): (event: ProgressEvent) => void {
  if (!/^[a-zA-Z0-9_.-]+$/.test(seat)) throw new Error('invalid progress seat');
  const directory = path.join(root, '.ai-bus', 'runtime');
  const target = path.join(directory, `brain-${seat}.progress.json`);
  const sessionId = randomUUID();
  const startedAt = now();
  let snapshot: ProgressSnapshot = { schemaVersion: 1, seat, pid: process.pid, sessionId, startedAt, updatedAt: startedAt, phase: 'started' };
  return (event) => {
    const at = now();
    snapshot = {
      schemaVersion: 1, seat, pid: process.pid, sessionId, startedAt, updatedAt: at,
      ...event,
      lastActionReceiptAt: event.newActionReceipt ? at : snapshot.lastActionReceiptAt,
      lastActionReceiptWorkId: event.newActionReceipt ? event.workId : snapshot.lastActionReceiptWorkId,
      lastSettledAt: event.settledCount ? at : snapshot.lastSettledAt
    };
    fs.mkdirSync(directory, { recursive: true });
    const temp = `${target}.${sessionId}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(snapshot), { encoding: 'utf8', flag: 'wx' });
      fs.renameSync(temp, target);
    } finally {
      try { fs.unlinkSync(temp); } catch { /* absent after rename */ }
    }
  };
}
