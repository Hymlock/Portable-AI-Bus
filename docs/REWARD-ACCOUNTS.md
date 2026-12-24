# Virtual production reward accounts

Every enrolled named project specialist has its own project-local accounting record, starting at zero. Named specialists use specialist:id. General bus workers, whether local or remote, do not have credit/reputation accounts under the normal policy; their work evidence and coordination remain unchanged. Historic seat:id records are preserved for audit but omitted from the normal account list. A named specialist retains its cumulative account across approved role revisions; the exact current role revision is pinned on each award. These are virtual production points only. They are not money, billable model credits, provider usage limits, employee compensation, access rights, tool grants, publication authority, or authorization to perform additional work.

## Award verified work, not activity volume

A local authorized operator records a scored award only after a different enrolled reviewer recorded current verified bus evidence for an actual current task/handoff. Score independently using four integer categories:

- Outcome 0–40: demonstrated useful outcome against the assignment, including warranted rejection/hold with a clear reason.
- Evidence 0–25: reproducibility, objective corroboration and traceability.
- Quality 0–20: reviewer-assessed fit, precision, usefulness and craft.
- Efficiency 0–15: appropriate use of time/resources without sacrificing accuracy.

Positive outcome and evidence scores are required; message counts, claimed progress, unverified output and mere participation do not earn points. A valid rejection or hold can be valuable when the independent reviewer documents it; it is separately classified, not disguised as acceptance. The quality and efficiency scoring is an operator assessment, not independently measured by the framework.

For deliberately enabled legacy seat-account compatibility only, use the existing authenticated bus evidence recorder and promoter. The record's workId must identify the exact task/handoff, recorder must be the independent reviewer, and the verifier must be current, verified, and not superseded or invalidated. The statement begins reward:accepted:, reward:valid-rejection:, or reward:valid-hold:, with the reviewer rationale thereafter. A lifecycle observation must be tied to a completion event from the actual assigned worker and have the explicit #WORK_ID evidence reference; a generic unrelated transition or model claim is not enough. Existing typed commit/runner verification remains supported. A verified observation is not a guarantee of subjective quality or human identity.

For a specialist, use two distinct evidence IDs. The worker records an artifact claim with subject artifact:PROJECT_RELATIVE_PATH and statement sha256:ARTIFACT_SHA; the independent registered assignment issuer promotes it via artifact-digest. The reviewer records a separate subjective recommendation using the ProjectSpecialists evidence subject/statement format, which stays untrusted as aesthetic opinion. Both records must be current and bound to the exact same work/reviewer/artifact/revision. The settlement re-observes the artifact bytes and automatically creates the existing exact ProjectSpecialists review entry (or validates and reuses an identical one), without a repeated owner prompt under standing policy. A changed artifact, missing proof, or unrelated review holds the award. The independent reviewer is the enrolled local recorder, not the assigned worker. The recommendation must correspond to the disposition: accept/accepted, reject or revise/valid-rejection, hold/valid-hold. A specialist role without a review evidence binding cannot award itself. A remote participant's reply or AI claim is not inherently a verified fact.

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

Automatic rewards are **disabled by default**. Activate the standing project policy once under owner authorization; no per-award owner confirmation is then necessary. Use the operator tool reward_configure with an explicit confirm true, active true, and either a pinned list of registered independent reviewer seats or all-registered. Scoped lists remain fixed until the owner updates them. The existing authenticated harness separates operator credentials from seat credentials.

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
