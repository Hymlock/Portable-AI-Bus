# One-time remote project bus activation

> For assistants and developers. If you own the project, read [Connect a remote helper](REMOTE-HELPER.md) instead.

The local operator starts with an existing, authenticated project bus, a registered remote seat (e.g. duet), and an already owner-verified private relay route and GitHub App installation. This command does not create a repo, issue, account, app, credentials, permissions, or new transport. No GitHub call is made by the activation helper. The existing relay still verifies the live GitHub repository/issue/actor/permission pins when exporting/importing; the owner-approved template digest is a local scope pin, not a substitute for that live verification.

Create one private specification outside the project. The following uses illustrative paths and IDs, not live credentials:

    {
      "schemaVersion": 1,
      "projectId": "example",
      "providerId": "claude-duet",
      "root": "/absolute/project/example",
      "rosterSeat": "planner",
      "templatePath": "/private/verified-relay-route.json",
      "outputDirectory": "/private/example-activation",
      "appId": 123456,
      "installationId": 789012,
      "pemPath": "/private/existing-app-private-key.pem",
      "maxTaskBytes": 16384,
      "policy": {
        "contentCategories": ["public-documentation", "public-source-code"],
        "workKinds": ["task", "handoff"],
        "capabilities": ["research", "analysis", "code-review", "documentation"]
      }
    }

Add `approved-nonsensitive-project` only if you want to send parts of your own project. Your assistants then decide which parts, and the bus can't check that. More capabilities are code-suggestions, planning, design, test-planning, audit and project-coordination.

`plan` works out the template's digest and shows it as `templateSha256`. You can add that line to the specification to pin it. App installation template only; an issue/PR is the specifically pinned existing transport. If the template uses a PR, its prior explicit pullRequestWrite:true approval remains required. The PEM path is checked only as existing external file metadata; the activation helper does not read or print key data. Any credentials stay in the existing private credential system.

The existing output parent must be owner-private, and the final output directory must not exist. On Windows the checker reads actual access-control grants (not chmod), accepting only the current owner/user, SYSTEM and local Administrators; inherited broad user, group or app-container grants refuse activation. On POSIX the parent must be owned by the current user and have no group/other access bits (e.g. mode 0700). Use an explicitly owner-secured local folder; the helper never relaxes ACLs or changes existing credentials. The spec, relay template and key file must be outside the project. Paths are normalized against the real physical root.

Optional expiresAt is an explicit future UTC ISO timestamp; omit it for standing activation with no mandatory expiry. Categories, work kinds and capabilities are limited to the existing non-sensitive dispatcher allowlists and grant no execution, repository write or other tool authority.

## Provider readiness at creation, not per ordinary assignment

The operator uses the provider's actual supported standing-rule settings once, for the exact selected project, existing private issue or PR, and ordinary capabilities listed in the plan. Keep the provider rule limited to named categories, approved senders and the pinned transport. The bus does not configure provider settings, add permissions, interact with approval prompts, or control an upstream model's decision to ask. The provider's real mandatory action-specific confirmations must remain in effect. For example, Anthropic describes standing rules in [Claude Duet's help guide](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) under the section about choosing when it asks; higher-risk actions can still require approval. Use Duet's actual Rules settings, not repeated requests to bypass its safeguards. Other providers may have different controls or no standing control.

1. Run `plan` with the intended providerId and exact policy. The plan shows all available ordinary capabilities, exactly those requested and those excluded, the data/work categories, pinned transport, `standingScopeSha256`, sample provider rule, and any missing readiness. It is read-only.
2. Configure **only** the provider-supported standing controls already authorized by the owner. Use the plan's proposed rule as a starting point, confirm the saved scope in the actual provider, and ensure it matches this exact project/transport. Do not choose broad access for convenience. Do not treat a model's response alone as proof that a rule has been saved. No new connector access, credentials, repo permissions or provider settings are changed by the bus.
3. Add a `providerReadiness` object to the private spec. Set `operatorObserved:true` only after a real observation of saved controls or a documented provider limitation. Every requested capability appears exactly once. Use `standing-confirmed` for observed ordinary standing permission; otherwise use `limited` and a reason from `mandatory-action-approval`, `standing-control-unavailable`, or `provider-unsupported`. A limitation is an explicit disclosure that unattended work is not assured; it is not an authorization bypass. Prefer narrowing unsupported scope rather than assuming a provider can execute it. For the sample policy above:

    {
      "schemaVersion": 1,
      "operatorObserved": true,
      "observedAt": "<actual UTC ISO timestamp>",
      "standingScopeSha256": "<exact value returned by plan>",
      "capabilities": [
        {"capability":"research","status":"standing-confirmed"},
        {"capability":"analysis","status":"standing-confirmed"},
        {"capability":"code-review","status":"standing-confirmed"},
        {"capability":"documentation","status":"limited","reason":"mandatory-action-approval"}
      ],
      "branchCode": null
    }

These statuses are illustrative, **not verified permissions for a particular provider**. Fill in the actual observation. A false, missing, partial, wildcard, or scope-mismatched attestation refuses creation. No raw provider messages, passwords, rule IDs, access tokens, or screenshots belong in the spec.

4. Direct code editing is separate from ordinary review, suggestions and test planning. If desired and authorized by the owner, add top-level `"branchCodeRequest":{"repo":"owner/actual-code-repo","repoId":987654,"branch":"feature/review-only"}` before running plan. It pins the actual code repository by both owner/name and immutable numeric repository ID, separate from the dedicated relay mailbox repository, plus that exact non-default branch. The bus refuses the relay repository by either name or ID and common protected/default/release branch names. It does not query branch protection; the operator must separately observe and confirm the branch is not protected or the default branch. The readiness object's `branchCode` must then explicitly be `{"status":"standing-confirmed","operatorObservedNonProtected":true}` only after observing both provider-supported branch-specific permission and non-protected branch status, or `{"status":"limited","reason":"standing-control-unavailable","operatorObservedNonProtected":true}` (or another allowed reason). The plan includes a separate branch-rule example. The bus still cannot grant repository write, merge, release, publish, or execution permissions; this is a record of separately observed provider scope, not a new dispatcher capability. Omit the branch request and use `branchCode:null` when only advice is wanted.
5. Run plan again. Only `ready-standing-observed` or `ready-with-provider-limitations` permits a new activation, and the final preview digest must match. The operator must understand and accept any explicit limitations; a provider may still require a consequential or mandatory confirmation. A changed roster, policy, provider, branch intent or route invalidates the readiness scope digest; do not copy an old attestation into a new scope.

No change is required to an existing active manifest; this gate applies only when generating a **new** activation. Its local readiness record is stored privately beside the compatible manifest with its activation and preview digests. It does not modify the manifest schema, provider permissions, or existing live activation policy.

## Preview and activate

    node dist/relay-activate.js plan --spec "/private/example-spec.json"
    node dist/relay-activate.js activate --spec "/private/example-spec.json" --preview-sha256 <returned-preview-SHA> --confirm

Or use the staged .ai-bus/bin/relay-activate.js. The plan reads the authenticated mailbox_status roster using rosterSeat; it does not create activation or board files, acknowledge mail, change the roster or call an external service. Normal local harness read-request audit receipts may exist. The preview reports exact transport identity, authorized project root, all registered local senders except the remote seat, policy, expiry and a preview digest, without printing key or credential paths/contents.

One confirmed activation creates distinct bridge identities/configs for all currently registered local sender seats, pins the exact template's transport identities, writes one active manifest and activates the local shared-results board under that **same manifest SHA**. The required final preview SHA fences roster/spec/readiness changes between preview and confirmation; omission is refused. A halted, incomplete, unauthorized or ambiguous roster refuses rather than creating seats. No per-sender config editing or mandatory expiry is required.

The exact manifest path and raw activationSha256 are returned for the existing dispatcher/host. Keep these private and point the host at this one activation. Newly registered seats receive local shared-board read access while legitimately authorized in the current roster; remote submission routes are the approved activation snapshot, not silently widened after the fact. An explicit new owner activation may be necessary to add additional senders. This helper does not start the remote relay, host, models or new process. Use the approved dispatcher/host and existing bus lifecycle.

Existing output directories or existing project board policy are never overwritten. If activation fails after writing the active manifest, the helper attempts to disable that exact generated manifest, retaining route files and receipts. An interrupted or indeterminate initialization must be reconciled by the local operator, not reset or blindly repeated. Partially generated directories without an active manifest are not usable activations. To create a genuinely new owner-approved activation, preserve old private board/output evidence and archive/migrate the prior policy explicitly; don't simply delete or loosen it.

## Pause/revoke

**Both end the activation, and neither can be switched on again.** For a break, stop the connection program and start it again later. New tasks wait. The host fetches answers for at most 24 hours after it has accepted a task, even while it is stopped. It also stops after 288 looks, and it can hold a task earlier. Neither one takes back the App's access: see "End it for good" in the [guide](../HUMAN_GUIDE.md).

    node dist/relay-activate.js pause --manifest "/private/example-activation/activation.json" --activation-sha256 <current-raw-SHA> --confirm
    node dist/relay-activate.js revoke --manifest "/private/example-activation/activation.json" --activation-sha256 <current-raw-SHA> --confirm

Shorter, and without a path or a number: `status --root .` shows the state, and `revoke --root . --confirm` ends it. Both find the activation through the project's own shared-results board.

Both commands above require the exact pinned generated manifest and explicit local confirmation. They set active:false, atomically replace the exact manifest, preserve the sender configurations/import receipts/board files, and write a local receipt containing old/new digests (not a replayable active copy). The existing host/relay and board reject the changed or disabled manifest. No pending remote work, comments or local mailbox records are deleted. Pausing does not retract a previously transmitted remote assignment or stop a remote operation outside local control. Resume is not automatic; a new owner-authorized activation/explicit migration is required. Never copy an old active manifest to work around pause/revoke.
