/**
 * Refuse to commit files a seat has not claimed.
 *
 * The failure this exists to stop, from this project's own history:
 *
 *   - claude's commit `5af3b1c` swept in `src/brain/brains/agent.ts`, `index.ts` and
 *     `tests/agent-brain.test.js` - GROK's files - under a message about baton handoff.
 *   - codex reported "the entire untracked claimed directory disappeared" while it was mid-write
 *     on `src/brain/auth/`.
 *
 * One cause: `git add -A` in a worktree three agents share. It stages everyone's work, and the
 * agent running it cannot tell, because staged files look identical whoever wrote them.
 *
 * Claims already record who owns what. This makes them enforceable instead of advisory - the
 * same move as every other guard here: a rule nobody can break beats a rule everyone agrees to.
 */

import { realpathSync, statSync, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { filesystemIdentityMaterial } from './workspace-key';

export type Claim = { path: string; why?: string; root?: string; identity?: string };

export type GuardResult = {
  ok: boolean;
  violations: { path: string; reason: string }[];
  checked: number;
};

function normalise(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

/** True when `file` is the claim itself or sits beneath it. */
export function coveredBy(file: string, claim: string): boolean {
  const f = normalise(file);
  const c = normalise(claim);
  return f === c || f.startsWith(`${c}/`);
}

export type GuardOptions = {
  /** Resolve workspace-relative durable claims against their recorded root. */
  repoRoot?: string;
  /**
   * Paths every seat may commit without claiming - lockfiles, build output, the claim registry
   * itself. Without this a strict guard blocks routine work and gets switched off, which is
   * worse than no guard.
   */
  shared?: string[];
};

/** The real place of a path. A deleted file has none, so its nearest folder that exists is asked. */
function realPlace(target: string): { path: string; exists: boolean } {
  try {
    return { path: realpathSync.native(target), exists: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const parent = path.dirname(target);
    if (parent === target) throw error;
    return { path: path.join(realPlace(parent).path, path.basename(target)), exists: false };
  }
}

function claimCovers(file: string, claim: Claim, repoRoot?: string): boolean {
  if (!repoRoot || !claim.root) return coveredBy(file, claim.path);
  try {
    const target = path.resolve(claim.root, claim.path);
    const claimed = realPlace(target);
    const staged = realPlace(path.resolve(repoRoot, file));
    let observed: BigIntStats | undefined;
    if (claimed.exists) {
      observed = statSync(target, { bigint: true });
      if (claim.identity?.startsWith('filesystem-v1:') &&
          claim.identity !== filesystemIdentityMaterial(observed.dev, observed.ino)) return false;
    } else if (staged.exists) return false;   // what was claimed is gone, and this is something else
    const relative = path.relative(claimed.path, staged.path);
    // A claimed folder that is gone covers the deleted files that were in it.
    return relative === '' || ((observed?.isDirectory() ?? true) && !path.isAbsolute(relative) &&
      relative !== '..' && !relative.startsWith(`..${path.sep}`));
  } catch {
    // A missing/replaced target is not permission to fall back to a matching spelling.
    return false;
  }
}

const DEFAULT_SHARED = [
  'package-lock.json',
  'dist',
  '.gitignore'
];

/**
 * @param seat        the committing seat
 * @param staged      output of `git diff --cached --name-only`
 * @param claimsBySeat the mailbox's claim registry
 */
export function guardStagedPaths(
  seat: string,
  staged: string[],
  claimsBySeat: Record<string, Claim[]>,
  options: GuardOptions = {}
): GuardResult {
  const shared = (options.shared ?? DEFAULT_SHARED).map(normalise);
  const mine = claimsBySeat[seat] ?? [];
  const violations: { path: string; reason: string }[] = [];

  for (const file of staged) {
    if (mine.some((claim) => claimCovers(file, claim, options.repoRoot))) continue;

    // Naming the OTHER owner matters more than refusing. "You staged grok's file" is
    // actionable; "unclaimed path" sends someone hunting.
    const owner = Object.entries(claimsBySeat).find(
      ([other, claims]) => other !== seat && claims.some((c) => claimCovers(file, c, options.repoRoot))
    )?.[0];

    // Files that everybody touches need no claim, unless somebody has claimed exactly them.
    if (!owner && shared.some((s) => coveredBy(file, s))) continue;

    const replaced = options.repoRoot && mine.some((claim) => {
      if (!claim.root || !claim.identity?.startsWith('filesystem-v1:')) return false;
      const target = path.resolve(claim.root, claim.path);
      try {
        // Compare the canonical repository roots, but keep the direct filename:
        // a symlink to a replaced file isn't itself a direct re-claim.
        const staged = path.resolve(realPlace(options.repoRoot!).path, file);
        if (path.relative(path.resolve(realPlace(claim.root).path, claim.path), staged) !== '') return false;
        const observed = statSync(target, { bigint: true });
        return claim.identity !== filesystemIdentityMaterial(observed.dev, observed.ino);
      } catch {
        return false;
      }
    });
    violations.push({
      path: file,
      reason: owner
        ? `claimed by ${owner} - you are about to commit another agent's work`
        : replaced
          ? 'this file was replaced since you claimed it - inspect it, then explicitly claim it again'
          : 'not covered by any claim of yours - claim it first, or stage explicitly rather than with `git add -A`'
    });
  }

  return { ok: violations.length === 0, violations, checked: staged.length };
}

export function formatGuardResult(seat: string, result: GuardResult): string {
  if (result.ok) {
    return `claim-guard: ${result.checked} staged path(s), all covered by ${seat}'s claims`;
  }
  const lines = [
    `claim-guard: REFUSING - ${result.violations.length} of ${result.checked} staged path(s) are not yours`,
    ''
  ];
  for (const violation of result.violations) {
    lines.push(`  ${violation.path}`);
    lines.push(`      ${violation.reason}`);
  }
  lines.push('');
  lines.push('Three agents share this worktree. `git add -A` stages their work too, and a');
  lines.push('staged file looks the same whoever wrote it. Stage your own paths by name.');
  return lines.join('\n');
}
