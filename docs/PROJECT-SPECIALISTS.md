# Project-local named specialists

> **Tell your assistant:** "I need a specialist who checks the sounds in my game."\
> **Next time:** "Hire Echo for the sounds in level two."

It asks you a few questions and shows you one proposal. Your one yes creates the specialist and gives it the job. The job needs a second assistant on the bus, and the result is checked by somebody who didn't make it. If nobody is free for that, it waits.

A named specialist is a project-scoped virtual reviewer identity, not a bus seat, human, remote account, tool grant, or release approval. Its role and memory can be rehydrated by an authorized local host or operator without mixing the owner's global/private context into the project.

## Enroll once, update deliberately

In the actual project root create a small UTF-8 JSON profile (example only):

    {"id":"critic","name":"Critic","role":"Review continuity, staging and visual coherence against this project's agreed storyboard. Return concrete findings.","authority":"review-recommendation","restartTemplate":"Read only the current approved project material and report findings with evidence.","memory":{"path":"production/review-memory.md","sha256":"<exact SHA-256 of approved memory file>"}}

Roles can be advisory or review-recommendation. Neither grants new capabilities. Memory and restartTemplate are optional. Memory must be an explicitly selected project-relative UTF-8 text file, at most 32 KiB, with its exact SHA-256. Absolute paths, traversal, symlink escapes, private bus runtime and .git/.env paths are refused. Do not put secrets or unrelated private information into an approved document. Role/restart text is bounded; no external files, global memory or credential stores are read automatically.

Calculate the profile SHA-256 locally, show the owner the role and approved memory scope, and enroll only after explicit approval:

    node bin/project-specialists.js enroll --root PROJECT_ROOT --profile relative/profile.json --profile-sha256 PROFILE_SHA --previous none --confirm

From a source checkout after compiling, use dist/project-specialists.js. The owner-approved local operator supplies --confirm; it is not an authentication mechanism against a malicious local OS user. Store the returned revision SHA in the project handoff. Revision records and memory snapshot are exclusive append-only files under .ai-bus/runtime/project-specialists, keyed to canonical filesystem identity. The record stores the approved profile digest. Updates repeat the same command with the latest revision SHA instead of none. Concurrent writes cannot silently overwrite revisions. A partial/corrupt revision fails closed. Existing historical memory snapshots remain retrievable even when the live document changes; rehydration verifies exact pinned revision and memory content integrity. Never copy this private runtime into a public repo.

    node bin/project-specialists.js list --root PROJECT_ROOT
    node bin/project-specialists.js show --root PROJECT_ROOT --id critic
    node bin/project-specialists.js rehydrate --root PROJECT_ROOT --id critic --revision-sha256 APPROVED_REVISION_SHA

These are read-only. Only rehydrate with an explicit revision pin returns the stored approved memory content; show/list return bounded metadata. A restarted named specialist is a new model instance using that role, not proof of model continuity. No named role overrides current user authority or existing tool permissions. Do not pass retrieved memory to an external provider without the project's separately approved data scope.

## Record recommendations without claiming human verification

Use the existing trusted local bus evidence-record workflow to record an observation with the exact work ID and recorder, subject:

    specialist:critic:artifact:sha256:ARTIFACT_SHA:revision:APPROVED_REVISION_SHA

The evidence statement must be exactly review:relayed-ai:revise (or the corresponding operator-recorded source and accept/revise/reject/hold recommendation). Keep detailed observations in the existing evidence system, not copied into specialist records. Then link that existing evidence ID:

    node bin/project-specialists.js review --root PROJECT_ROOT --id critic --revision-sha256 APPROVED_REVISION_SHA --artifact relative/artifact --artifact-sha256 ARTIFACT_SHA --work-id 12 --evidence-id EXISTING_UUID --recorded-by operator --source relayed-ai --recommendation revise --confirm

The artifact itself is hashed locally with the bus artifact-digest helper (streamed, maximum 2 GiB, regular project file; larger files require a reviewed artifact manifest), the approved role revision must authorize review recommendations, and the existing current evidence record must match work ID, recorder, artifact and role revision, source and recommendation. No evidence receipt can be supplied as an arbitrary JSON object. A duplicate evidence reference is refused; a later revision/recommendation uses its own new evidence record, preserving previous metadata.

    node bin/project-specialists.js reviews --root PROJECT_ROOT --id critic

Returns recorded recommendations and record SHA-256s, not evidence statement content. Even if the evidence store marks a particular observation verified, this does not prove human identity, artistic judgment or owner authorization to publish. Relayed AI and operator-recorded recommendations are distinguishable; neither is represented as verified human review. All output is recommendation-only. An independent production decision remains with the actual authorized owner/operator. No network calls, remote registration, publishing or automatic approval occurs.

## Create and hire with one yes
The assistant in the owner's chat runs these, for any mix of assistants:

    node .ai-bus/bin/specialist-jobs.js guide
    node .ai-bus/bin/specialist-jobs.js propose PROJECT_ROOT -
    node .ai-bus/bin/specialist-jobs.js create PROJECT_ROOT -

`guide` prints the steps to ask and an example input. `-` reads the JSON from
standard input. `propose` is read-only and returns the exact text to show the
owner with its proposalSha256. `create` needs the same input, approved set to
that hash and confirm:true; any difference is refused and nothing changes.
The hash covers the whole text shown, including who may check and the credit
setting, so if one of them changes, propose again. The accepted approval is
written to .ai-bus/runtime/specialist-jobs first; a later try with it continues.
A lock left by a program that was ended is never removed by itself.
Over the server: specialist_propose for any registered seat, specialist_create
for the operator only. The bus cannot prove who typed the yes, because
assistants work in the owner's account.

Creating and hiring are two steps with their own result. "Created. No job yet."
means that only the first one worked; the same command again continues and sends
nothing twice. Without job, only the first step runs. Hiring follows the rules
below, so credits and demerits turn on at the first hire and an explicit "off"
stays off.

Origin is required: own (written from the owner's words), online (address,
licence and ideas are needed; write "not stated" if no licence is given) or
import. The bus keeps ideas and, if you give it as sourceSha256, the hash of the
page that was read. It takes no file name, never keeps the text, and
never opens the address. Addresses are https without sign-in, `?` or `#`.
Read it with `talent-directory.js origin --id ID`. See TALENT-DIRECTORY.md.

## One-step named specialist jobs
Owner operator: specialist-jobs hire PROJECT_ROOT JSON, with id, talentId,
profileId, issuer, host, role and confirm:true (or authenticated operator
specialist_job_hire). The selected owner-local talent supplies its skills and
matching approved transferable playbook; only project-local memoryless
review-recommendation profile and credit link are provisioned. Host is the
maker. The first hire with no recorded reward policy automatically creates
specialist-only credits and demerits, all registered independent reviewers;
the immutable policy records the job and talent IDs. Explicit existing
settings remain untouched, including disabled credits or demerits.
Neither hire nor handoff starts a model or paid service.
An authenticated registered seat can use specialist_job_book (id, talentId, profileId, host, role) for an already owner-approved active specialist on its existing approved host; the mailbox and receipt show who booked it, neither that seat nor the host can review, and no profile or credit policy changes.

The authenticated host calls specialist_job_handoff with id, artifactPath,
artifactSha256. Exact bytes are checked, and an eligible independent registered
seat receives a review request. If no reviewer is eligible, handoff remains
pending and can be replayed. The reviewer calls specialist_job_review with id,
disposition, rubric (outcome, evidence, quality, efficiency), reason and lesson.
The exact delegated work and artifact claim, fresh hash verification and
separate recommendation must satisfy existing settlement. To identify an
avoidable failure explicitly, use needs-improvement and demeritPoints (1–25);
justified rejection and hold do not become penalties. If a policy is off,
the review remains recorded with no points. No additional tools or authority.
Ambiguous mailbox send reservations hold for reconciliation, not blind retries.

For repeat hires, each job pins the exact approved role revision. A changed
role for the same previously hired specialist creates a new revision of the
same linked virtual account; older jobs retain their own review proof/revision.
A revoked talent link stays revoked and is reported, while project work can
continue. Hire and review-request mail preserve the existing baton.

Private artifact reviews are limited to the owner-approved localReviewers
list pinned on hire. If no list is supplied, registered built-in local seat
names are the compatibility default; custom names require explicit operator
approval as local. Durable relay remote identities and known remote names
are excluded even if listed. Unknown seats that have a live lease are not
automatically local. A live eligible local seat is preferred, then the
eligible issuer; reviewerKnownAwake=false means wake status not demonstrated.
No local candidate leaves the job pending with a diagnosis.

Operator may use specialist_job_reassign with id, reviewer, confirm:true, or
specialist-jobs reassign ROOT JSON, to replace an unanswered review with an
eligible local reviewer. This appends a new delegation and refuses the old
reviewer. If an evidence proof is already promoted or a review is recorded,
the reassignment is held rather than rewriting the proof. If a job lock
remains after a process stops, verify process death and review current
reservation, mailbox messages, proof and settlement receipts manually;
do not auto-remove locks or replay ambiguous sends. A missing send receipt
requires operator reconciliation rather than duplicate dispatch.

Existing hand-enrolled profiles may be hired and revised only if
their exact project account is already linked to the same owner-local talent
(active or revoked) or a prior job pins the existing revision and talent.
Existing credit balance and revoked link state remain intact. An unlinked existing profile is not silently adopted unless its entire
profile exactly matches the intended memoryless hire, allowing retry of an
interrupted first hire without a new revision. Any extra memory or restart
context makes that exact-match exception inapplicable. Only role text changes. The existing verified memory snapshot (path, hash,
and stored content) and restart template are copied exactly, without re-reading
the live memory file or placing either in job mail. Existing authority remains
unchanged; advisory-only profiles cannot become reviewers through a job hire. Job IDs work-<number> are reserved for work index receipts.


Once an explicit owner-approved hire has been dispatched, the same
authenticated host can book further work for that specialist with the
harness tool `specialist_job_continue` and just `id` (a new job ID),
`talentId`, `profileId`, and `role` (task text, up to 2,000 characters).
The latest dispatched explicit hire supplies the issuer and pinned local
reviewers, never the host itself; a continuation never grants new rights.
A new explicit owner hire for a different host takes over the binding;
the former host needs fresh owner approval to book new work, but may still
hand off a job honestly assigned before the takeover. An incomplete explicit
hire must be reconciled before any continuation; the earlier binding is not
revived while the dispatch is unresolved.
The existing linked profile must still have review-recommendation authority,
its exact talent link must be active, and specialist credit booking must be
on. If not, the response tells the host what the owner must enable or approve.
An explicit demerits-off policy stays off. The profile's verified memory,
account, and authority stay intact; the task role gets its own revision.
The same ID and exact task safely replay without another message or award;
changed input is refused. No new profile, link, policy or worker starts, and
the baton is unchanged. Hand off and review exactly as before.
