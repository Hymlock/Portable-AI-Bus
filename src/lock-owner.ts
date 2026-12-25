import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';

/**
 * A lock names the program that made it by its number. After a power cut the file is still there,
 * and the system may have given the same number to another program. So a lock also says in which
 * run of the computer it was made.
 */
export type LockOwner = { pid?: unknown; at?: unknown; boot?: unknown; mark?: unknown };

/** Every lock that this very program made, shared by all copies of this file in it. */
const MARKS = Symbol.for('portable-ai-bus.lock-marks');
const shared = globalThis as unknown as Record<symbol, string | undefined>;
const ownMark = shared[MARKS] ??= randomUUID();

/** Linux names each run of the computer. Elsewhere only the time can tell. */
export function bootId(): string | undefined {
  if (process.platform !== 'linux') return undefined;
  try {
    return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

export function lockOwner(extra: Record<string, unknown>): Record<string, unknown> {
  const boot = bootId();
  return { ...extra, pid: process.pid, at: new Date().toISOString(), mark: ownMark, ...(boot ? { boot } : {}) };
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const births = new Map<number, number | undefined>();
/** When a running program was started, or undefined if the system doesn't say. Asked once for each number. */
function startedAt(pid: number): number | undefined {
  if (!births.has(pid)) {
    const asked = process.platform === 'win32'
      ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`], { encoding: 'utf8', windowsHide: true, timeout: 5_000 })
      : spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000, env: { ...process.env, LC_ALL: 'C' } });
    const time = asked.status === 0 ? Date.parse(asked.stdout.trim()) : NaN;
    births.set(pid, Number.isFinite(time) ? time : undefined);
  }
  return births.get(pid);
}

/** False only when the program that made the lock is certainly gone. */
export function lockOwnerAlive(owner: LockOwner, now = Date.now(), boot = bootId(), started = startedAt): boolean {
  if (!Number.isSafeInteger(owner.pid) || (owner.pid as number) < 1) return true;
  if (!pidAlive(owner.pid as number)) return false;
  // Our own number, but not our mark: in a container the first program always gets the same number.
  if (owner.pid === process.pid && typeof owner.mark === 'string') return owner.mark === ownMark;
  // Linux names each run of the computer.
  if (typeof owner.boot === 'string' && boot) return owner.boot === boot;
  // Elsewhere the time alone proves nothing, because somebody may have set the clock. So two things must
  // hold: the lock is older than this run of the computer, and the program with its number began after it.
  const made = typeof owner.at === 'string' ? Date.parse(owner.at) : NaN;
  if (!(made < now - os.uptime() * 1000 - 60_000)) return true;
  const began = started(owner.pid as number);
  return began === undefined || began <= made + 60_000;
}
