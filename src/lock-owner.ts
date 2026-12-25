import { readFileSync } from 'node:fs';
import os from 'node:os';

/**
 * A lock names the program that made it by its number. After a power cut the file is still there,
 * and the system may have given the same number to another program. So a lock also says in which
 * run of the computer it was made.
 */
export type LockOwner = { pid?: unknown; at?: unknown; boot?: unknown };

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
  return { ...extra, pid: process.pid, at: new Date().toISOString(), ...(boot ? { boot } : {}) };
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** False only when the program that made the lock is certainly gone. */
export function lockOwnerAlive(owner: LockOwner, now = Date.now(), boot = bootId()): boolean {
  if (!Number.isSafeInteger(owner.pid) || (owner.pid as number) < 1) return true;
  if (!pidAlive(owner.pid as number)) return false;
  const made = typeof owner.at === 'string' ? Date.parse(owner.at) : NaN;
  if (typeof owner.boot === 'string' && boot) {
    if (owner.boot !== boot) return false;
  } else if (made < now - os.uptime() * 1000 - 60_000) return false;
  // In a container the first program always gets the same number, so an old lock can seem to be ours.
  return !(owner.pid === process.pid && made < now - process.uptime() * 1000 - 60_000);
}
