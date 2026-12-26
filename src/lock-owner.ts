import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs, { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

/**
 * A new file that appears whole. Written in place, another program could read half of it, and a
 * power cut could leave that half for good. An existing file is never replaced (EEXIST).
 */
export function writeWhole(file: string, text: string): void {
  const candidate = path.join(path.dirname(file), `candidate-${randomUUID()}.tmp`);
  try {
    const fd = fs.openSync(candidate, 'wx', 0o600);
    try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.linkSync(candidate, file);
  } finally {
    // The record is published or it isn't; a scanner that holds the candidate changes nothing about that.
    // Not rmSync: on Windows, Node 24 silently leaves a file whose path has a letter like "ä".
    for (let attempt = 0; attempt < 4; attempt++) {
      try { fs.unlinkSync(candidate); break; } catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) break;   // gone, or a leftover, no failure
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
  }
}

/** Windows answers EPERM for a moment while the old lock is being removed. */
const LOCK_BUSY = new Set(process.platform === 'win32' ? ['EEXIST', 'EPERM', 'EBUSY'] : ['EEXIST']);

function lockRefusal(lock: string, code: string): Error {
  let owner: LockOwner | undefined;
  try {
    owner = JSON.parse(readFileSync(lock, 'utf8')) as LockOwner;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Error(`${code}: others used it the whole time. Try again.`);
  }
  if (!owner || !Number.isSafeInteger(owner.pid) || (owner.pid as number) < 1) {
    return new Error(`${code}: ${lock} doesn't say which program holds it. Don't remove it while any program of this bus runs.`);
  }
  return new Error(lockOwnerAlive(owner)
    ? `${code}: program ${owner.pid} still holds it. Try again later, and don't remove the lock.`
    : `${code}: the program that held ${lock} has ended. After a crash or a power cut the owner may remove this file.`);
}

/** One try. The answer releases exactly this lock, once, and never one that somebody made later. */
function tryLock(lock: string): (() => void) | undefined {
  const text = `${JSON.stringify(lockOwner({ id: randomUUID() }))}\n`;
  try {
    writeWhole(lock, text);
  } catch (error) {
    if (LOCK_BUSY.has((error as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw error;
  }
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    try {
      if (readFileSync(lock, 'utf8') === text) fs.unlinkSync(lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  };
}

/** Waits for a lock that others hold for a few milliseconds. It never takes one away. */
export async function takeLock(lock: string, code: string, waitMs = 10_000): Promise<() => void> {
  for (const until = Date.now() + waitMs; ;) {
    const release = tryLock(lock);
    if (release) return release;
    if (Date.now() >= until) throw lockRefusal(lock, code);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The same for code that can't wait in another way. One program never holds such a lock twice. */
export function takeLockSync(lock: string, code: string, waitMs = 3_000): () => void {
  for (const until = Date.now() + waitMs; ;) {
    const release = tryLock(lock);
    if (release) return release;
    if (Date.now() >= until) throw lockRefusal(lock, code);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
}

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

/**
 * A lock that a program keeps for as long as it runs, for days perhaps. Many programs are ended by force,
 * and then its number soon belongs to another one. So the start time of the program decides, too.
 * The answer is the way to give it back, or the number of the program that has it.
 */
export function takeLongLock(lock: string): (() => void) | { heldBy?: number; file: string } {
  const guard = `${lock}.takeover`;
  for (const until = Date.now() + 3_000; ;) {
    const release = tryLock(lock);
    if (release) return release;
    const old = readLock(lock);
    if (old === undefined) continue;   // given back just now
    if (!old.gone) return { heldBy: old.pid, file: lock };
    // Two programs can find the same dead lock. Only the one with the guard may remove it, and only
    // if it is still the same: by then the other one may hold a new, living one. Nobody removes a guard
    // of somebody else, so a power cut in this very moment leaves one for the owner to remove.
    const guarded = tryLock(guard);
    if (guarded) {
      try { if (readFileSync(lock, 'utf8') === old.text) fs.unlinkSync(lock); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      } finally { guarded(); }
    } else if (Date.now() >= until) return { file: guard };
    else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
}

function readLock(lock: string): { text: string; pid?: number; gone: boolean } | undefined {
  let text: string;
  try { text = readFileSync(lock, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    return { text: '', gone: false };
  }
  let owner: LockOwner;
  try { owner = JSON.parse(text) as LockOwner; } catch { return { text, gone: false }; }
  const pid = owner?.pid as number;
  if (!Number.isSafeInteger(pid) || pid < 1) return { text, gone: false };
  if (!lockOwnerAlive(owner)) return { text, pid, gone: true };
  // The number lives. It is another program if that one began after the lock was made.
  const made = typeof owner.at === 'string' ? Date.parse(owner.at) : NaN;
  const began = pid === process.pid ? undefined : startedAt(pid);
  births.delete(pid);
  return { text, pid, gone: began !== undefined && Number.isFinite(made) && began > made + 60_000 };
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
