# Single-bus standing remote seat activation

> For assistants and developers. If you own the project, read [Connect a remote helper](REMOTE-HELPER.md) instead.

A project owner can activate a local project bus **once**, authorizing its named registered local seats to use a dedicated remote Duet mailbox under bounded content and work policy. Membership persists until the owner pauses/revokes or changes that activation. There is no mandatory expiry or per-task owner prompt. An optional owner-chosen expiration is supported; a per-task provider wake/time budget is a separate matter. This selector is provider-neutral and uses the existing fixed GitHub App token wrapper and relay. It does not hand the remote service local credentials, source files, unrestricted tools, shell, or other project mail.

## Provision one bus and transport

1. Retain the current project bus root, roster, mail, claims and checkpoints. The owner enrolls the remote seat (e.g. `duet`) in the **existing** roster using the ordinary bus operator enrollment procedure. Do not initialize a live roster with only one new seat: if the operator updates the roster, include every existing seat that must survive. Confirm the authenticated local harness advertises the seat and that the updated serving binary supports `preserveBaton`.
2. Owner provisions dedicated private GitHub conversation transport and distinct operator App/worker account as described in [REMOTE-RELAY.md](REMOTE-RELAY.md) and [REMOTE-RELAY-TOKEN.md](REMOTE-RELAY-TOKEN.md). Use the actual numeric repo and issue resource IDs. PR conversation mode is explicit, and PR Write is separately opted in only where owner has authorized it on the isolated mailbox repository. Do not use one PR as a cross-project inbox.
3. Create one normal relay config per authorized local sender in an owner-controlled private configuration directory **outside the project root**. Each config uses the same pinned repo/issue/remote worker/operator identities and remote seat but different `recipient` matching the originating local sender and a distinct `bridge` ID. Existing config format and validation remain unchanged. Configs have no tokens/keys. The local App private key remains in its owner-only credential directory outside the project. Never give these credentials to the remote service or publish activation metadata to GitHub.
4. The owner explicitly reviews and authorizes a standing activation document for this one bus. A local operator, listener or deterministic scheduler stores the owner-approved exact file SHA-256 and uses it unchanged on each invocation. The digest protects against subsequent edits; it is **not** a cryptographic owner signature. Owner identity/authorization and OS-level protection of the manifest/config/key remain an operational security boundary. A host must not compute a new digest and silently trust an edited manifest or a different root/destination.

Canonical config hashes are `relayConfigDigest(parsedConfig)` exported from `remote-relay.js`; use this helper rather than hash the formatted config file. Activation hash is the exact raw manifest file SHA-256 as approved by the owner. Example local activation format (fake IDs/paths; replace with verified values):

```json
{
  "schemaVersion": 1,
  "activationId": "choose-a-unique-local-activation-id",
  "active": true,
  "approvedAt": "2026-12-24T19:00:00Z",
  "project": {
    "id": "example-project",
    "root": "D:/ApprovedProject",
    "repo": "owner/dedicated-private-relay",
    "repoId": 12345,
    "issue": 2,
    "issueId": 67890,
    "appId": 123,
    "installationId": 456,
    "pemPath": "D:/PrivateCredentials/relay-app.pem",
    "maxTaskBytes": 8192,
    "senders": [
      {
        "sender": "astra",
        "configPath": "D:/PrivateConfig/example-astra.json",
        "configSha256": "<canonical relay config digest>",
        "policy": {
          "contentCategories": ["public-documentation", "public-source-code", "approved-nonsensitive-project"],
          "workKinds": ["task", "handoff"],
          "capabilities": ["research", "analysis", "code-review", "test-planning"]
        }
      }
    ]
  }
}
```

Add a separate sender object (with its own pinned recipient config and intended policy) for every owner-authorized registered local seat. Do not use wildcards. The activation schema allows only one canonical project root and one pinned transport; a new bus requires separate owner activation. Each sender must share the same validated transport and remote seat. Optional `expiresAt` is exact UTC ISO timestamp after `approvedAt`; omit for durable membership. Set `active:false` to pause/revoke. Altering the active state, changing scope or transport changes the raw digest, so existing host invocations with the prior pin refuse. Do not auto-renew or auto-update the digest; only the owner-approved new configuration enables new scope. The selector and actual wrapper/relay recheck activation before minting and sending; a pause cannot guarantee cancellation of a network operation already accepted in-flight. Existing immutable receipts remain intact.

## Deliberate remote-addressed task

The local sender submits ordinary durable mailbox mail to `duet`, kind `task` or `handoff`, from its own authenticated registered identity. The subject should be non-sensitive. Use the exact UTF-8 message body protocol (one marker line and one JSON object), for example:

```
PAB-REMOTE-TASK/1
{"schemaVersion":1,"activationId":"choose-a-unique-local-activation-id","contentCategory":"public-documentation","workKind":"task","capabilities":["research"],"body":"Review the public GitHub documentation on issue comments and provide concise findings."}
```

The message `workKind` must equal its actual bus mail kind. Supported content categories: `public-documentation`, `public-source-code`, and `approved-nonsensitive-project` (only project material the owner explicitly permits sending to this remote provider; do not interpret this as all project files). Capability labels are bounded work intent: research, analysis, code-review, code-suggestions, planning, documentation, design, test-planning, audit, project-coordination. Owner selects a subset for each sender. They are not remote tool permission, access to source code or local drive, approval for new recipients/systems, or authority for consequential external actions. A source repository or private project not independently authorized for the provider remains off limits. Use non-sensitive references, not attachment data, local paths, personal information, credentials or secrets. Typed payload allows no attachment or arbitrary control fields; the selector rejects obvious local path, email, embedded file and credential shapes as defense in depth, but heuristic refusal is not proof all prose is safe. Authorized senders/host remain responsible for sharing only approved content.

Normal local mail (notes, unrelated tasks, previous activation IDs, misaddressed mail, superseded/read/expired/parked tasks) is not exported. The selector authenticates via the local remote seat, peeks at the requested sequence only (the older bounded inbox API may return one next message if the desired sequence is absent, which is ignored), verifies sender/recipient/policy, then pins the current assignment digest to the actual relay child before export/import. No blanket mail forwarding or scan-to-export behavior. No local task is marked read until normal owner/project workflow does so.

## Selector and deterministic host contract

Read-only approved-policy plan:

```powershell
node dist/relay-dispatch.js plan --manifest "D:/PrivateConfig/activation.json" --activation-sha256 <owner-approved-raw-sha256>
```

Outputs only activation/project IDs, allowed sender/remote seat/policy metadata and optional expiration. Does not query inboxes or mint tokens.

Exactly one eligible task export, once identified by the authorized local sender/host:

```powershell
node dist/relay-dispatch.js export --manifest "D:/PrivateConfig/activation.json" --activation-sha256 <owner-approved-raw-sha256> --project example-project --from astra --seq 123 --assignment-sha256 <optional-prevalidated-current-task-digest> --confirm
```

For importing a verified worker reply invoke `import` with the same sender and sequence and the exact `--comment-id` from the pinned issue/PR. The existing explicit `adopt-export` and `adopt-import` operations retain no-blind-retry semantics. Use the staged `.ai-bus/bin/relay-dispatch.js` when installed. The `--confirm` is the local authenticated operator's internal execution marker under the existing owner standing activation, not a repeated owner/UI prompt or a new authorization. The owner approved this one bus/policy; new eligible tasks from its registered authorized senders may run without reapproval.

For an event-first operator host:

- `readActivationRouting(manifestPath, pinnedActivationSHA, now?)` obtains trusted local root/remote seat and exact authorized sender list without credentials.
- Watch the existing authenticated local remote-seat mailbox. On a deliberately typed task event, `validateDispatchTask(manifestPath, pinnedSHA, project, from, message, now?)` validates the message against active standing policy and returns only exact sequence and digest metadata; this helper alone does not authenticate a supplied object. Call `dispatchRelay({manifestPath,activationSha256,project,sender,seq,expectedAssignmentSha256,operation:'export',confirm:true})`. Dispatcher independently rereads that exact authenticated message and checks the same digest before invoking the fixed scoped token wrapper. Never pass a wildcard or arbitrary body, and never treat a keyword as authorization.
- Provider-supported GitHub PR conversation notifications or authenticated incoming event/comment IDs can wake a remote worker or the local host. The local host imports only a specific comment ID for the outstanding assignment; the relay re-verifies immutable comment actor/type and assignment. If periodic fallback is needed, poll only active outstanding approved deliveries on the pinned transport, not every repo or every mailbox. Do not promise instantaneous provider wake or ignore provider usage limits. This selector does not itself launch a scheduler.
- Results from Duet are labeled external/unverified local notes addressed to the exact originating sender in this bus, preserving the existing decision baton. Other authorized project seats can inspect shared project evidence or receive an explicit normal local note; never broadcast private content to arbitrary seats/other buses. A separately owner-approved same-activation shared results board may publish to its verified approved audience only. No cross-project forwarding or implicit external reply.

The fixed child receives the exact pinned config digest, computed task digest and activation guard, retains all established private-transport/identity/idempotency safeguards and revokes its short-lived token where supported. The selector never constructs an arbitrary command, uploads content by itself or provisions a new account.

## Testing

```powershell
npm run compile
node --test tests/relay-dispatch.test.js tests/remote-relay.test.js tests/remote-relay-token.test.js
```

Fixtures test two allowlisted senders with dynamic tasks over a persistent single-bus activation, pause/revocation and optional expiry, incorrect project/config/recipient, policy/typed message limits, forbidden local/private indicators, expected assignment mismatch, and the revocation race before actual relay POST. All endpoint testing is synthetic or isolated local harness only; real activation/remote identity/transport setup is a separate authorized deployment.

The standing activation also permits read-only discovery of responses to an
exact current exported task: switch the dispatcher operation to discover,
without a comment ID, and optionally pass --page (1 through 1000). The same
manifest hash, authenticated sender/task and assignment digest remain required.
The result contains only numeric candidate IDs, verified kinds, held IDs, and
bounded continuation metadata. Controller events should be preferred; poll only
outstanding approved work, then use exact import for individual candidates.
An import returns its actual verified reply kind, not the earlier polling guess.
