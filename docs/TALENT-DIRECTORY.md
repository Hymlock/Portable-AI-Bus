# Owner-local reusable talent directory

> **Tell your assistant:** "Do I have a specialist from another project who fits this job?"

A talent is an explicitly enrolled, project-neutral **named role template**, not a human, model account, bus seat, project worker, or entitlement to run tools. The directory lets the owner find reusable specialists across project buses, compare independently earned virtual production points and quality, and select a new profile with clean project-only scope. It never automatically hires, launches, enrolls, sends work, or grants privileges.

The owner-local registry is stored separately from any project under the current OS user's .portable-ai-bus/talent-v1. Newly created Windows catalog directories have inherited grants removed and current-user access set before writing data; the existing private-directory verifier refuses an insecure existing catalog. POSIX requires current-owner-only permissions. Never publish or copy this private catalog or project runtime into source repositories. It is protected against incomplete/lost state and concurrent write conflicts, with explicit operator reconciliation of interrupted locks. An OS user with direct access to the registry and all project evidence remains trusted; this is not a sandbox or remote authentication layer.

## Enroll a safe reusable identity once

Create an owner-approved sanitized template, separate from the original project's full role, profile, memory or provider configuration:

    {"schemaVersion":1,"id":"cinema-critic","name":"Cinematic Critic","role":"cinematic-production","skills":["continuity","visual-review","staging"]}

Use a stable talent ID that identifies the reusable role, not a model/provider/account ID. Role and skills are lowercase short tags; names are short public-ish labels. Do not include private paths, long prompts, work details, secrets, project or provider identifiers. Extra fields such as memory, provider, authority, role instructions, raw scores or authorization are refused.

    node dist/talent-directory.js enroll --template <absolute-approved-template.json> --template-sha256 <exact-file-SHA256> --confirm
    node dist/talent-directory.js export-template --id cinema-critic

Or use .ai-bus/bin/talent-directory.js. import-template is the same explicitly confirmed enrollment command. Export returns only the sanitized reusable template, without reputation, private project references or privileges. The same immutable stable ID+template is idempotent; use a new ID for a genuinely different role rather than silently redefining an existing reputation identity.

## Earned reputation, no configurable score import

Reward points remain governed by each project's existing specialist/reward account ledger. They are earned by verified, independently evaluated work under its rubric. A shared directory cannot award points or accept a supplied score JSON. Explicitly link an actual current project specialist profile ID to the matching talent and retrieve its sanitized, validated reputation:

    node dist/talent-directory.js sync --id cinema-critic --root <absolute-project-root> --profile-id critic --confirm

This invokes the **local verifiedReputation adapter in reward-accounts.js** against that project's actual enrolled specialist account and verified-at-award, hash-chained reward ledger. If the verifier is absent or the ledger/account fails verification, sync refuses. Do not copy or manufacture reward files to make a score appear. Linking is an owner decision about identity: only sync a project role that is genuinely the same reusable talent. A project account may contribute to one talent, never several.

Only aggregate credit/quality counts and opaque hashed provenance are persisted; the registry does not store project paths, provider IDs, source profile IDs, raw review/work/evidence IDs, source role prompts or memories, authorizations, credential information, or artifact content. Each source is keyed by an opaque hash of its physical project identity and stable specialist account ID. The latest validated source snapshot replaces the prior snapshot instead of accumulating repeat imports. A lower sequence, conflicting same-sequence receipt or unexpected ledger generation change refuses, while a first real award may replace a previously empty generation. Genuine verified corrections remove reversed points or debits and update counts rather than being ignored. The directory does not independently read or rerun historical artifacts: the reward verifier governs what previously earned points mean.

Sync again only when the owner wants the verified local reward account reflected in their directory. No background cross-project scanning or communication occurs. Scores are current to the last successful owner-approved sync of each source; they are not automatically recalculated from closed/missing projects.

## Search and rank

    node dist/talent-directory.js search --role cinematic-production --skills continuity,visual-review --rank credits
    node dist/talent-directory.js search --query critic --rank quality

Filter by matching role, required skills and/or short case-insensitive query. Default sort is cumulative net verified virtual credits (gross awards minus active demerits, floor zero), then quality rate, then assessed sample count and stable ID; quality-first is available explicitly. Quality rate is the sample-weighted percent of active assessments across projects (demerits count as zero quality) (based on each source's rounded rate). Accepted rate is based on the active accepted/assessed counts. Valid rejection and valid hold are reported separately; critical reviewers can earn legitimate points without artificially approving poor work. Unassessed roles have null quality and zero earned credits. Evaluate quality alongside sample count and role match: cumulative points reflect completed evaluated volume as well as quality, and are not a guarantee of future performance. Points have no monetary value, quota compensation or authority.

## Select/hire without importing private memory or permissions

    node dist/talent-directory.js select --id cinema-critic --root <absolute-new-project-root> --profile-id new-critic

The selection returns a fresh ProjectSpecialists-compatible profile JSON in the profile field, scoped to the exact target workspace identity. It contains only a generic description generated from the sanitized role/skills, name and new local ID; authority is always advisory and there is no memory, restart prompt, provider, tool grant or copied credential. Existing target profile IDs are refused. No target file or profile is written. The operator reviews/stages the profile and uses the existing explicit project-specialists enrollment with its exact approved digest, and separately approves any project-local source memory and request permissions appropriate to the new role. The original project memory and permissions never travel with the talent.

## Standing project link and automatic reputation refresh

An owner can explicitly approve one existing project specialist account once, after the reusable template is enrolled and the project-local specialist profile is enrolled:

```text
node dist/talent-directory.js link --id cinema-critic --root "D:\Project" --profile-id critic --confirm
node dist/talent-directory.js sync-linked --root "D:\Project"
node dist/talent-directory.js revoke-link --root "D:\Project" --profile-id critic --confirm
```

The link authorizes only verified aggregate reputation from that exact profile and workspace, not private content or project privileges. The local policy is in ignored runtime `.ai-bus/runtime/talent-links/<profile>.json`; the owner-local directory pins its digest against an opaque account key. Changing the file does not grant new scope. Missing or revoked links are skipped; changed policy or an invalid ledger refuses synchronization. Revocation retains previously earned aggregate history; explicitly linking the same unchanged policy again reactivates it. To repair an unpinned/interrupted activation, reconcile with the owner rather than automatically importing it.

The host can call the exported async `syncLinkedProject(root, profileId?)` after a verified independent reward/demerit/correction, and during a normal local project check. It requires no repeated owner confirmation; this is standing approval for a bounded source. Supply the profile ID for payout/correction hooks, or omit it to check only existing link files in this root. It never scans unrelated project directories. Verify the reward ledger first and preserve its committed award independently of refresh failures; report a refresh failure and retry the exact same linked project later. Ranking reflects these refreshed, evidence-backed snapshots, not self-reported numbers. Manual explicitly confirmed sync remains available.

### Verified demerits and ranking

A linked project may report independently verified specialist demerits only through its reward ledger under that project's explicit demerit policy. There is no import path for caller-supplied ratings, negative claims, feedback reasons or coaching text. Gross awards and active demerits are cumulative across approved source accounts. Directory credits and netScore both equal max(0, sum(grossCredits) minus sum(demerits)); this means a demerit in a project with zero earnings still affects cross-project standing. Each individual project reports its own net floor separately. Demerit count and rate (count divided by active assessments, as a percentage) are shown; qualityRate includes each active demerit as zero quality. Corrected/reversed demerits are excluded when the validated ledger snapshot is refreshed, and the correction count remains. A source snapshot prior to this version is normalized to zero demerits and its original credits as gross and net; exact ledger-generation/head checks continue to apply. Old catalogs remain usable without resetting reputation. Existing positive playbook fingerprints keep their historical identity when there are no demerits, while current negative metrics invalidate a stale match.

## Where a talent came from

`origins.json` beside the registry holds one entry for each talent that was created with `specialist-jobs create`: kind, title, address, author, licence, the ideas used, the hash of the page that was read, and the date. Each entry carries the hash of the one before it. That finds accidents, not somebody who can rewrite the whole file. Talents added earlier with `enroll` show `unknown` until the same talent is created again with an origin.

    node .ai-bus/bin/talent-directory.js origin --id ID
    node .ai-bus/bin/talent-directory.js export-card --id ID
    node .ai-bus/bin/talent-directory.js import-card --card FILE --card-sha256 SHA256 --confirm

A card holds the role and its origin for another computer. There the origin is shown as what the file says, never as checked.
