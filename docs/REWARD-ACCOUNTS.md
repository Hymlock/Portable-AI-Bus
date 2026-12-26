# Virtual production reward accounts

> **Tell your assistant:** "Show me Echo's credits and demerits and explain why."
>
> **To switch them off:** "Turn off credits and demerits in this project."

Every enrolled named project specialist has its own project-local accounting record, starting at zero. Named specialists use specialist:id. General bus workers, whether local or remote, do not have credit/reputation accounts under the normal policy; their work evidence and coordination remain unchanged. Historic seat:id records are preserved for audit but omitted from the normal account list. A named specialist retains its cumulative account across approved role revisions; the exact current role revision is pinned on each award. These are virtual production points only. They are not money, billable model credits, provider usage limits, employee compensation, access rights, tool grants, publication authority, or authorization to perform additional work.

## Award verified work, not activity volume

A local authorized operator records a scored award only after a different enrolled reviewer recorded current verified bus evidence for an actual current task/handoff. Score independently using four integer categories:

- Outcome 0–40: demonstrated useful outcome against the assignment, including warranted rejection/hold with a clear reason.
- Evidence 0–25: reproducibility, objective corroboration and traceability.
- Quality 0–20: reviewer-assessed fit, precision, usefulness and craft.
- Efficiency 0–15: appropriate use of time/resources without sacrificing accuracy.

Positive outcome and evidence scores are required; message counts, claimed progress, unverified output and mere participation do not earn points. A valid rejection or hold can be valuable when the independent reviewer documents it; it is separately classified, not disguised as acceptance. The quality and efficiency scoring is an operator assessment, not independently measured by the framework.

For deliberately enabled legacy seat-account compatibility only, use the existing authenticated bus evidence recorder and promoter. The record's workId must identify the exact task/handoff, recorder must be the independent reviewer, and the verifier must be current, verified, and not superseded or invalidated. The statement begins reward:accepted:, reward:valid-rejection:, or reward:valid-hold:, with the reviewer rationale thereafter. A lifecycle observation must be tied to a completion event from the actual assigned worker and have the explicit #WORK_ID evidence reference; a generic unrelated transition or model claim is not enough. Existing typed commit/runner verification remains supported. A verified observation is not a guarantee of subjective quality or human identity.

For a specialist, use two distinct evidence IDs. The worker records an artifact claim with subject artifact:PROJECT_RELATIVE_PATH and statement sha256:ARTIFACT_SHA; the independent registered assignment issuer (or exact designated specialist-job reviewer) promotes it via artifact-digest. The reviewer records a separate subjective recommendation using the ProjectSpecialists evidence subject/statement format, which stays untrusted as aesthetic opinion. Both records must be current and bound to the exact same work/reviewer/artifact/revision. The settlement re-observes the artifact bytes and automatically creates the existing exact ProjectSpecialists review entry (or validates and reuses an identical one), without a repeated owner prompt under standing policy. A changed artifact, missing proof, or unrelated review holds the award. The independent reviewer is the enrolled local recorder, not the assigned worker. The recommendation must correspond to the disposition: accept/accepted, reject or revise/valid-rejection, hold/valid-hold. A specialist role without a review evidence binding cannot award itself. Require a substantial evidence rubric score (at least 15 of 25) and a concrete educational lesson for every new specialist reward. The actual independent inspection must describe the observed outcome, method and limitation; a hash only identifies the inspected artifact, not competence. For a demerit the reviewer must identify the violated requirement, concrete observed failure and corrective action. Do not award or debit vague preference, unsupported claims, mere task activity or an unreviewed artifact. A remote participant's reply or AI claim is not inherently a verified fact.

## Local CLI

After building or installing the bus, the authorized local operator may run:

    node bin/reward-accounts.js list --root PROJECT_ROOT
    node bin/reward-accounts.js show --root PROJECT_ROOT --account specialist:critic

The source-checkout equivalent is dist/reward-accounts.js. List/show never initialize an absent ledger or create accounts as files; current named specialists are represented with zero balance automatically. General seat accounts are hidden by default; show with a specific historical seat ID can retrieve preserved records for audit. The output includes credited balance, active award count, accepted count/rate, valid rejection/hold counts, correction count and normalized rubric quality rate (0–100%, null before an award).

After independently checking the evidence and agreeing to the scoring:

    node bin/reward-accounts.js award --root PROJECT_ROOT --account specialist:critic --specialist-revision APPROVED_REVISION_SHA --artifact-proof-id VERIFIED_ARTIFACT_EVIDENCE_UUID --reviewer reviewer --work-id 12 --evidence-id SUBJECTIVE_REVIEW_UUID --disposition accepted --outcome 35 --evidence 25 --quality 18 --efficiency 12 --reason "Specific verified result" --confirm

For named specialist use --account specialist:critic with --specialist-revision APPROVED_REVISION_SHA and --artifact-proof-id VERIFIED_ARTIFACT_EVIDENCE_UUID; --evidence-id is the separate current subjective review evidence ID. The assigned host worker cannot act as independent reviewer. The operator confirmation is a local deliberate acknowledgment, not a cryptographic human identity proof. Do not pass it automatically on untrusted messages.

One evidence ID can credit only one account, and an account can earn at most one award for a given assignment. Awards derive the independent evidence fingerprint from the existing local EvidenceStore, not an arbitrary caller receipt. Superseded or expired work and archived tasks fail closed; reconcile the local bus evidence before crediting old work. Recorded work is evaluated at the time of award, not retrospectively re-verified each time a balance is shown. If new evidence invalidates an earlier award, append a visible correction; never silently edit history:

    node bin/reward-accounts.js correct --root PROJECT_ROOT --award-sha256 AWARD_RECORD_SHA --reviewer independent-seat --reason "Specific correction rationale" --confirm

Corrections fully reverse one award, retain the original and cannot repeat; the same evidence/work cannot be re-awarded as a workaround. Corrected awards are removed from active quality and acceptance metrics.

Ledger records are immutable, exclusive local append files and hash-chain anchors, scoped to the canonical filesystem workspace identity under .ai-bus/runtime/reward-accounts. A separate generation marker, per-entry digest/anchor and exclusive lock fail closed on partial writes, missing records, ordinary tampering or concurrent mutation. A crashed lock requires operator reconciliation, not automatic stealing. This is trusted local OS storage rather than a defense against a malicious OS owner rewriting both records and anchors. Do not publish or copy raw runtime ledger/history to other projects. No network calls, payments, external model usage or tool privilege changes occur.

The exported verifiedReputation(root, specialistId) adapter recomputes and validates the local ledger and current enrolled specialist, returning only aggregate credits, assessed/accepted counts, quality and acceptance percentages, valid rejection/hold counts, corrections and opaque full ledger chain head SHA-256, sequence count and generation SHA-256 (no raw generation). An uninitialized zero ledger uses deterministic empty digests; the first real append initializes a new generation. No private project path, work IDs, evidence IDs, role or memory are exported. A separate owner-local catalog may use this minimal adapter; it is not a remote trust attestation or proof of independent human judgment.

## Automatic settlement in the normal bus lifecycle

Automatic rewards remain **disabled until a recorded owner policy or first operator-approved named specialist hire**. The first hire initializes both specialist credit and demerit policy only when no policy exists; explicit existing settings remain unchanged. No per-award owner confirmation is then necessary. Use the operator tool reward_configure with an explicit confirm true, active true, and either a pinned list of registered independent reviewer seats or all-registered. Scoped lists remain fixed until the owner updates them. The existing authenticated harness separates operator credentials from seat credentials.

For dormant projects, the exact same owner-local policy can be configured safely without starting the harness:

    node bin/reward-accounts.js policy --root PROJECT_ROOT
    node bin/reward-accounts.js configure --root PROJECT_ROOT --active true --reviewers all-registered --previous none --confirm

Or supply a comma-separated approved reviewer list (for example reviewer,auditor). Account scope defaults to specialist only, including previously unscoped policy records. Optional --account-kinds specialist,seat is a separate explicit owner approval for legacy seat compatibility only; do not use it for normal projects. Scope may be reset with --account-kinds specialist; historic seat records are not deleted. If a policy already exists, supply its returned SHA-256 instead of none. To pause, preserve the policy reviewer scope and pin the exact current digest:

    node bin/reward-accounts.js configure --root PROJECT_ROOT --active false --previous CURRENT_POLICY_SHA --confirm

Policy updates are anchored append-only revisions under the existing reward ledger lock. Paused, missing or tampered policy stops further automatic settlement. No real payment, new permissions or provider quota is granted.

After the normal worker completes its assigned work, a **different registered reviewer** checks the actual outcome, records exact work evidence through mailbox_record_evidence and mailbox_promote_evidence (or the existing specialist review workflow), and submits the four bounded scores using the authenticated reward_assess harness tool. The reviewer principal is taken from the authenticated seat token, not a reviewer name supplied in the request. The tool validates the active policy, exact work, independent recorder, current verified evidence, disposition, and rubric before automatically appending a payout, with the policy SHA recorded on that payout. No artificial score is created merely because a task completed; subjective quality and efficiency still need an independent assessment. No operator needs to approve each legitimate assessment again.

Example seat tool through the generic worker-client CLI:

    node bin/worker-client.js tool --root PROJECT_ROOT --seat reviewer --name reward_assess --request-id ASSESSMENT_ID --input-json '{"account":"specialist:critic","specialistRevision":"APPROVED_REVISION_SHA","artifactProofId":"VERIFIED_ARTIFACT_EVIDENCE_UUID","workId":12,"evidenceId":"SUBJECTIVE_REVIEW_UUID","disposition":"accepted","rubric":{"outcome":35,"evidence":25,"quality":18,"efficiency":12},"reason":"Independent verified outcome"}'

For a specialist account use account specialist:critic, specialistRevision APPROVED_REVISION_SHA and artifactProofId VERIFIED_ARTIFACT_EVIDENCE_UUID; evidenceId is the separate subjective recommendation evidence (untrusted opinion). The exact local artifact proof is re-observed, and matching specialist review metadata is automatically recorded or reused before settlement. A factual digest is not aesthetic or human judgment. The same authenticated request ID is replay-safe through the harness request journal; a different request ID cannot duplicate the work/evidence payout. reward_status returns bounded standing policy and balance/quality summary to enrolled seats. Existing manual award/correction commands remain explicit operator actions, separate from automatic settlement. When a bus is halted, ordinary reward assessment is held with other guarded work mutations; an operator may still pause the standing policy.

## Automatic private talent reputation refresh

After a specialist award or correction is committed and its reward-ledger lock is released, the bus checks for that exact project's standing local talent link. If present, the existing owner-private TalentDirectory synchronization validates the link and current reward summary and updates the linked profile's aggregate ranking. No local link, no catalog read/write; ordinary seats are never synchronized. The result reports talentSync: synced, skipped, or pending-sync. A catalog problem cannot roll back the committed award or permit a second payout; repair the link or use the existing sync-linked command to retry the aggregate only. Revoked or mismatched links do not share data. Source project work, personal context, private memory, and raw evidence do not transfer.

## Constructive specialist demerits and feedback

Named specialists can receive explicit negative feedback only for an independently assessed **avoidable poor performance outcome**, not for candidly reporting a problem, warning of risk, honestly rejecting an artifact, withholding approval, justified HOLD, failed external provider or mere lack of activity. A well-supported rejection or HOLD may earn positive credit. Do not convert a low-quality artifact into a specialist demerit when the specialist correctly identified the problem. There is no automatic punishment based on the underlying artifact hash, lifecycle event, or subjective recommendation alone.

Enable negative assessment once under explicit owner approval in the existing local standing policy. Prior rewards-only policies do not silently enable demerits:

    node bin/reward-accounts.js configure --root PROJECT_ROOT --active true --reviewers all-registered --demerits true --previous CURRENT_POLICY_SHA --confirm

Use none for a first policy, the exact policy SHA for an update. Set --demerits false to suspend negative assessment without removing positive reward settlement. A global pause still stops both. This is named-specialist-only; even an explicitly enabled legacy seat account cannot receive demerits. No real penalty, payment or tool privilege change is involved.

The independent authenticated reviewer uses the same verified artifact proof and current subjective specialist review required by positive settlement. For a demerit, the subjective recommendation must be revise or reject; hold is not sufficient. In addition, the reviewer explicitly records an untrusted negative-assessment evidence statement for the exact same work ID, revision and artifact, with subject:

    specialist:critic:negative:artifact:sha256:ARTIFACT_SHA:revision:APPROVED_REVISION_SHA

Choose an integer 1–25 demerit points after considering the observed avoidable specialist performance failure, write a specific reason and concrete corrective lesson, and bind both verbatim in this existing evidence statement:

    demerit:avoidable:10:HASH_OF_JSON_ARRAY_REASON_AND_LESSON

The final value is the lowercase SHA-256 of the UTF-8 bytes produced by JSON.stringify([reason, lesson]) using the exact two strings submitted for settlement. The negative assessment remains subjective reviewer judgment and must be current, independent, unsuperseded, and unverified (the artifact digest alone verifies factual bytes, not avoidability or artistic competence). The existing subjective specialist review and artifact proof are separate records. Under active standing policy, submit through the authenticated reviewer seat:

    node bin/worker-client.js tool --root PROJECT_ROOT --seat reviewer --name reward_demerit --request-id NEGATIVE_ASSESSMENT_ID --input-json '{"account":"specialist:critic","workId":12,"evidenceId":"SUBJECTIVE_REVIEW_UUID","specialistRevision":"APPROVED_REVISION_SHA","artifactProofId":"VERIFIED_ARTIFACT_UUID","negativeEvidenceId":"AVOIDABLE_FAILURE_EVIDENCE_UUID","demeritPoints":10,"reason":"Specific avoidable performance problem","lesson":"Specific corrective next action"}'

The reward ledger creates one negative event, never a duplicate reward/debit for the same assessment evidence or work/account. Replayed request IDs and separate attempts using the same evidence cannot debit twice. Only the operator's explicit existing correct command may reverse a prior demerit, using its record SHA with --award-sha256 (historical CLI argument name). This is a positive reversal of the exact negative entry, retains history, and cannot be repeated.

Local list/show now expose gross active awarded credits, active demerit points/count, raw balance, netScore floored at zero, and assessedCount. Quality and accepted rates include avoidable performance demerits as zero-quality, nonaccepted assessments. This makes poor performance visible without hiding successful prior work; a reversed assessment does not count toward current metrics. Linked talent rankings use aggregate net score and demerit metrics only, never the review's private content, reason, or lesson.

After either positive or negative settlement, the actual named specialist host or authorized liaison should read the bounded local feedback and relay it to that **specific specialist instance**. A specialist is not a bus seat; never infer its host from the assigned implementation worker. No automatic mailbox message is sent to an unrelated worker. For new named-specialist assessments, both positive reward_assess and negative reward_demerit require a concrete lesson. The reason must explain the actual inspected work, what was right or wrong, and the proof; the lesson must explain what to repeat or how to correct the problem. Old positive records without a separate lesson remain readable; their original reason is preserved. The existing local history remains available after correction and labels reversed assessments.

    node bin/reward-accounts.js feedback --root PROJECT_ROOT --account specialist:critic --limit 20

Or use authenticated reward_feedback with account and optional limit 1–50. The current project operator or authorized registered reviewer may read this local scoped history. Return the pertinent feedback to the named specialist host after settlement and at rehydration; do not copy sensitive content into a global directory or cross-project playbook. Any sanitized reusable lesson requires its own approved separate playbook workflow.

An operator-approved named specialist hire (specialist_job_hire or the
specialist-jobs hire command) initializes both specialist-only credit and
educational demerit policy only if no reward policy has ever been recorded.
This is a deliberate operator hire action, not permission for a seat to alter
policy. The first policy records its hire origin job and talent. Any pre-existing
credit or demerit setting is preserved unchanged, including explicit off.
The host's exact artifact handoff pins one independent registered reviewer;
the reviewer provides an actual scored recommendation and constructive lesson,
and the existing evidence/settlement gates remain authoritative. An avoidable
negative result is an explicit separate demerit assessment, not a penalty
inferred from rejection or absence of review.

Specialist jobs pin the profile revision, not merely the currently latest
profile. A later authorized hire can update the same specialist's role
without replacing its account; settlement of the earlier job still requires
its exact immutable delegation, current artifact proof, and selected reviewer.
Direct reviews outside named jobs continue to require the current profile.
Revoked cross-project talent synchronization stays revoked.
