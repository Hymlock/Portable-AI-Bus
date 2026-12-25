# Optional remote seat relay (private GitHub issue transport)

> For assistants and developers. If you own the project, read [Connect a remote helper](REMOTE-HELPER.md) instead.

The core bus and this relay ship in the **same Portable AI Bus source repository**. A remote agent such as a non-local Duet can participate as a deliberately provisioned local seat through an operator-controlled, outbound-only mailbox bridge. It is not a remote shell service. The local harness remains bound to loopback, no public endpoint or local-seat secret is exposed, and no new GitHub project, application, account, workflow or email channel is automatically created.

An existing **private** GitHub repository and one dedicated, open issue or explicitly configured pull request are the transport. Make a new private repository only for this, and never use the project's own: whoever can use the repository can see everything in it, and in a personal repository every collaborator can also change it. Do not post private assignments to the public Portable AI Bus source repository, even though the relay code lives there. Everybody who can access the transport repository can read its issues. Confirm its membership, applicable data-sharing rules and notifications first. A later GitHub visibility change can expose content; do not use this transport for credentials, secrets or highly sensitive artifacts.

## One-time operator setup (explicit, not automated)

1. Register a dedicated remote seat (e.g. `duet`) through the existing bus roster/credential mechanism, preserving the other seats. Run the usual local harness. Do not copy the seat token, host credentials or local endpoint to the remote service.
2. The remote worker needs an authenticated GitHub identity able to read and comment on the designated private issue from its environment. The issue/PR conversation transport does not provide the worker with local device access or a model-specific account. Obtain the exact repository's immutable numerical ID, issue number and immutable issue ID and both actor IDs/logins through authenticated GitHub API responses. Give the worker read access to that repository, unless its service needs more: reading and commenting is all that the relay uses, and with write access a misled worker could also change code or other people's comments. The relay requires a collaborator with the same numeric ID. An integration/bot that cannot establish this permission through the GitHub endpoint is unsupported and will fail closed. If a remote AI uses someone's authorized GitHub account, the relay can authenticate that account, **not** the identity or quality of the model: everything that may write as that account counts as the worker.
3. Create a small nonsecret JSON configuration locally; never commit it, put it in the issue, or include credentials. For example (illustrative IDs only):

```json
{
  "schemaVersion": 1,
  "bridge": "choose-a-unique-random-bridge-id",
  "repo": "owner/helper-mailbox",
  "repoId": 123456,
  "issue": 42,
  "issueId": 987654,
  "workerId": 1234,
  "workerLogin": "remote-worker",
  "operatorId": 5678,
  "operatorLogin": "local-operator",
  "tokenKind": "user",
  "seat": "duet",
  "recipient": "planner"
}
```

4. Provide a repository-scoped, least-privilege GitHub token to the process in the local environment variable `PAB_GITHUB_TOKEN` through an approved credential manager or private environment setup. Never paste it into a chat, command line, config, script, or issue. For GitHub App installation tokens use `tokenKind: "installation"` and pin the expected bot numeric ID/login. The user-token mode validates the token's current actor through `GET /user` before posting; installation mode can validate only the configured public bot identity before posting and must verify the actual comment's actor in the POST result (or adoption GET). Do not use installation mode unless the operator has independently confirmed the token belongs to that app installation. The token must permit metadata reads and issue-comment reads/writes for the pinned repository. Delete the process environment value when finished.

Official endpoints and permissions:
- [GitHub REST issue comments](https://docs.github.com/en/rest/issues/comments)
- [Get a repository and visibility](https://docs.github.com/en/rest/repos/repos#get-a-repository)
- [Get repository permissions for a user](https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user)
- [GitHub App installation tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)

## Operator workflow

Create a normal local bus message of kind `task` or `handoff` addressed from the configured local recipient to the remote seat. Keep the subject/body focused, nonsecret, and within the 16 KiB encoded assignment envelope limit. Inspect the exact text locally before authorizing publication. The relay peeks at exactly that sequence; it will not export unrelated inbox mail, archived or already-read/superseded/parked/expired mail.

From compiled source:

```powershell
node dist/remote-relay.js export --root "D:\Projects\Example" --config "D:\Private\duet-relay.json" --seq 123 --confirm
```

Or use the staged `.ai-bus/bin/remote-relay.js` copy. This verifies the private destination, repository and issue IDs, operator identity and configured worker permission, then publishes one typed assignment comment and returns its numeric comment ID and assignment digest. No local inbox acknowledgement is implicit.

The designated remote worker reads the assignment comment through its provisioned GitHub access and comments on that same issue using **exactly** the protocol marker and JSON document below, substituting the assignment value from the exported document. Reply kinds are `ack`, `progress`, `result`, or `blocked` only. The payload is text, never a local command or approval.

```
PAB-RELAY/1
{"schemaVersion":1,"type":"response","assignment":"<64-character assignment digest>","kind":"result","body":"Suggested finding and evidence reference; review independently."}
```

In the saved note, every line of the foreign text begins with `| `. Review that note and not the page on GitHub, because GitHub hides some parts of a comment. After twenty saved answers to one task, only `result` and `blocked` are taken. Everybody who watches the repository gets tasks and answers by email, and deleting a comment doesn't take those back.

The local operator reviews the response and explicitly imports one numeric comment ID:

```powershell
node .ai-bus/bin/remote-relay.js import --root "D:\Projects\Example" --config "D:\Private\duet-relay.json" --seq 123 --comment-id 98765 --confirm
```

The response must be on the exact issue/PR conversation, by the configured actor ID/login with current read permission or more, unedited, not older than the exported comment, contain only allowed fields/type, and bind to the correct unmodified assignment and verified export receipt. An accepted response becomes a **plain local note** from the configured seat to the configured recipient, flagged as an externally supplied unverified report and retaining the exact existing decision baton through the serving harness's authenticated preserveBaton feature. Legacy serving harnesses that do not advertise the feature refuse before import reservation or mailbox send; update/restart the serving harness before retrying. It neither updates source nor marks task completion, executes a command, approves a release, or reads other mail. Independently check the evidence and acknowledge the original local work assignment through normal bus procedures only when appropriate. The original local task must remain current and unread for imports/reservations to reconcile.

## Failure recovery and replay guarantees

- The local journal under `.ai-bus/runtime/remote-relay/` writes immutable nonsecret reservation/receipt metadata (hashes, sequence/actor binding through config digest, comment/receipt IDs), never the GitHub or seat token, a raw message body, or an API error. Protect this runtime folder from deletion, edits and publication.
- The per-origin assignment reservation prevents reposting the same pending assignment under another bridge configuration. A successful repeated export returns the recorded comment; ambiguous POST is **never blindly retried**, even if the HTTP request timed out. Inspect the exact private issue. If the correct comment exists, explicitly adopt it: `adopt-export --root ... --config ... --seq 123 --comment-id 98765 --confirm`. If no comment or receipt exists, leave the reservation in place and reconcile through the operator; do not remove it to force a replay. A new explicitly superseded assignment sequence can be issued after resolving the uncertain old operation.
- Import reservation binds repository ID and immutable comment ID. The request uses the existing seat-authenticated harness idempotency path and a deterministic request ID, plus a durable metadata receipt. A repeated import does not produce another local note. Edited comments or changed config are rejected. If the reply is saved locally but the process is interrupted, `adopt-import --root ... --config ... --seq 123 --comment-id 98765 --confirm` checks the exact retained harness request receipt without resending. An absent/pruned/failed or incomplete receipt is a hard hold for operator reconciliation. A refusal, quota restriction or completed prior task does not authorize another submission.
- No automatic listeners, API polling, account/token provisioning, issue creation or remote command execution. No arbitrary URL redirects. GitHub API calls are bounded in elapsed time and response bytes. Secret-pattern filtering is only a defense-in-depth heuristic; the operator owns actual content disclosure. A private-repository visibility preflight is not an atomic lock against subsequent visibility/membership changes.

Email can eventually be an optional notification or reply transport if the owner authorizes and provisions an authenticated provider with a verified sender + immutable provider message-ID and local assignment binding. A bare "From" address, reply subject, display name or unauthenticated inbound message is never proof of sender identity or approval. This version sends no email, connects no email account, and trusts no third-party instructions to mutate the local bus.

## Validation

```powershell
npm run compile
node --test tests/remote-relay.test.js
```

Fixtures inject a fake GitHub REST API including wrong/public repo, revoked access, permission/actor mismatch, edited or cross-issue comments, oversized/obvious credential content, invalid response types, cross-bridge replay, uncertain POST and local-send receipts. A real **isolated loopback harness** fixture verifies authenticated local seat import and retention of original mail. No actual GitHub posting, service provisioning, remote AI agent activation, or email is performed by the tests; real deployment requires the user's authorized private transport and actor/token setup.

### Journal recovery guard

The relay records a durable sibling generation marker `.ai-bus/runtime/remote-relay.initialized.json` and a matching marker inside the journal directory. Missing/recreated/mismatched directories and orphan posted/done receipts without their reservations hold before any side effect. Do not initialize over a previous unguarded journal, modify markers, or delete journal content to unblock a task: preserve and reconcile existing state with the operator. This protects against common interrupted or accidental journal loss, **not arbitrary selective destruction of both an individual reservation and its corresponding receipt or tampering with all guard records**. Keep the guard and journal together, back them up and audit them; after destructive loss never replay a prior task until external effects are reconciled.

For a distinct local GitHub App bot and short-lived repository-scoped token, use [REMOTE-RELAY-TOKEN.md](REMOTE-RELAY-TOKEN.md).

Claude Code may automatically append the exact attribution footer `\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_` to its response comment. The relay accepts this one fixed suffix after an otherwise valid typed response, never as part of the local note or as authorization. Modified footers, duplicated footers, arbitrary surrounding text and trailing commands are rejected. The full original comment remains bound by the immutable response receipt digest; the exported assignment must still match its exact raw comment.

### Remote worker notification

New authorized assignment exports to a verified human GitHub worker append only the deterministic standalone `@workerLogin` mention after the typed assignment JSON. This is part of the **same** private issue comment, not a separate post or email. All literal `@` characters supplied in the assignment JSON are escaped as `\u0040` (valid JSON, so decoding preserves the text), leaving the configured worker as the only literal mention target. The worker should read the JSON after `PAB-RELAY/1` and before the standalone mention footer. GitHub App bot worker logins ending `[bot]` retain the existing transport but omit the mention to avoid targeting the wrong base login. A prior pre-notification reservation or posted comment remains byte-exact and recoverable; the relay will not edit or re-post it just to notify someone.

GitHub mention notifications depend on the worker's notification preferences, account access and repository settings. A Duet that periodically checks connected email/accounts can receive this signal when its configuration permits, but this is **not** an instant Duet wake API or a guaranteed activation. A notification or attribution footer does not authorize any further action. Confirm the worker's real response using the same explicit import and verification steps.

### Pull request conversation mailbox (opt-in)

A remote worker whose provider can subscribe to PR conversation activity may use an existing **dedicated, private, open, unlocked pull request** as its mailbox instead of an issue. The relay continues to use GitHub's [Issue comment API](https://docs.github.com/en/rest/issues/comments) for conversation comments, not PR code-line reviews, commits, merges, branch mutation, checks or review approvals. Configure the same exact numeric issue resource ID (returned by `GET /repos/OWNER/REPO/issues/NUMBER`, **not** the separate pull-request-object ID), issue/PR number and private repo binding as above, plus:

```json
"mailboxKind": "pull_request"
```

The explicit kind requires the issue resource's `pull_request.url` to be the matching numbered PR API URL in the same repository. An omitted kind retains the exact previous issue config and digest (legacy exports and imports continue to work); `"mailboxKind": "issue"` explicitly requires a regular issue. Wrong type, crossed PR URL/number/IDs, closed/locked conversations, private-visibility failures and unverified actor permissions fail closed. Do not modify an existing bridge config/transport while assignments are outstanding; create a distinct explicitly approved task and bridge for the PR transport. The local app token is scoped to Issues write/Metadata read, plus Pull requests read only for an explicit PR mailbox: GitHub may deny access to the PR issue resource without PR read. The default adds no Pull requests write or Contents permission. If PR comment creation fails with an authenticated HTTP 403 despite Issues write and PR read, the owner may separately authorize the narrowly repository-scoped opt-in `"pullRequestWrite": true` on a new PR config as documented in [REMOTE-RELAY-TOKEN.md](REMOTE-RELAY-TOKEN.md). The code still has no merge, branch, review-submission or source-writing route. This additional GitHub permission applies to the dedicated transport repository, not the source repository.

Claude Duet may be configured to subscribe to pull-request comments/updates through its connected GitHub account, subject to the provider's capabilities and permissions; it does not necessarily wake from ordinary issue comments. This transport sets the eligible PR-conversation notification and an exact worker mention; it does **not** call an instant-wake API or guarantee response time. Subscription behavior must be separately verified by the operator. No new PR creation, branch manipulation, code changes, review submission, merging, or schedule changes are performed by the relay.

### Read-only outstanding response discovery
An authorized local controller can call discover with the exact already-exported
sequence, using the existing pinned private transport and current assignment.
This operation validates the export reservation, posted receipt, live outbound
comment, and current sender/worker membership before reading any response page.
It scans at most five pages of ten comments, within a 45-second discovery budget,
and reports at most eight fresh candidates. Each candidate is re-fetched and
checked for exact author, issue, unedited content and assignment digest; only
numeric comment IDs and verified reply kinds are returned. Completed exact
imports are omitted; uncertain/import-recovery reservations become held IDs.
No comment is posted and no mailbox or relay journal is mutated by discovery.
The serving harness may record normal authenticated read audit evidence.
Use --page with nextPage when truncated; a partial page repeats intentionally
after candidate imports so unprocessed entries are not skipped. A new polling
pass starts at page 1. This is a bounded fallback, not proof of no replies.
Provider events are preferable where supported. Import revalidates a candidate
and returns its freshly verified kind, including on idempotent replay.
