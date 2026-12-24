# Shared remote results (local project board)

This is an optional part of the **same explicit project-bus activation** used for the remote Duet relay. It is not a second remote service, a broadcast mailbox, a worker launch, or a permission grant. The originating requester still receives the single authenticated note through the existing relay with preserveBaton. A locally approved shared result is visible only under the current activation and current registered project-seat credentials.

## One owner activation, no per-result relay-sharing confirmation

When the owner authorizes the project bus and its standing audience of all current registered seats, the local operator installs the board policy as part of that activation:

    node .ai-bus/bin/shared-relay-results.js activate --root . --manifest <approved-private-activation-manifest-path> --activation-sha256 <pinned-raw-SHA256> --seat duet --audience current-registered --confirm

Use the exact same private owner-approved activation manifest as the dispatcher (outside the project), not a regenerated approximation. The board stores the local path and hash, validates the activation ID, active status, time window, physical project root, transport repository/issue IDs and authorized requesters' config hashes. It does not open the app private key or config paths. Owner approval of current-registered means future legitimately registered seats have read access while the activation is valid. A recipient gaining a bus credential must therefore be subject to the operator's normal roster authorization. This is not a way to grant an outsider access.

A missing, changed, paused, expired, or mismatched manifest blocks new shared publication and existing shared reads; retiring a seat blocks its access on every request, even a repeated request ID. An absent board policy does not implicitly share anything. The current board policy is immutable; for a genuinely new owner activation, preserve the old board for local audit and explicitly replace it through an operator-managed migration, rather than editing the existing pin or silently widening its audience.

After the existing relay has successfully imported an exact result or blocked response, the local host can call (under the standing activation):

    node .ai-bus/bin/shared-relay-results.js share --root . --repo-id 123 --comment-id 61

Or import shareImportedResult(root,repoId,commentId) in the local dispatcher/host. A successful share or already-shared is idempotent; no network call, extra mailbox row, acknowledgment or baton change occurs. An inactive board does not prevent the original result note being delivered; errors mean local board publication is pending and must be reconciled, not that a remote task should be re-exported or the result re-imported.

The board references the exact immutable imported receipt and deterministic completed harness request. It rechecks the request fingerprint, the original requester, authenticated seat, original message sequence and assignment digest, typed task activation scope, result note sequence/body, transport scope, and preserveBaton. It checks the original note and task in the real local mailbox (including archives) rather than accepting arbitrary supplied text or a different request receipt. A report which is merely ack/progress is not a shared board result. No arbitrary paths, other projects, other mailbox text or network content are returned.

## Any current registered seat reads through its own authenticated harness

    node .ai-bus/bin/worker-client.js tool --root . --seat dot --name relay_results_list --input-json '{}'
    node .ai-bus/bin/worker-client.js tool --root . --seat dot --name relay_result_get --input-json '{"commentId":61}'

List returns metadata only, pages at most ten records, accepts afterCommentId and limit. Get returns an exact share and its report text. Both revalidate the policy and receipt, return externalUnverified:true and originCurrent, and do not cache private report text in harness request receipts. They neither wake seats nor authorize any action. The report is externally supplied and **unverified** even though its import receipts are verified; inspect evidence independently and obtain real authorization for any consequential or external action. Treat originCurrent:false as historical rather than current work. Missing or altered evidence fails closed.

Board references live in .ai-bus/runtime/shared-relay-results under this exact root, not in a global repository, shared cloud board, public source repo or another project's mailbox. No result text is duplicated into board index files. The OS user/operator remains trusted to maintain the private local activation and bus state; this feature does not constrain someone with direct unrestricted local filesystem access.
