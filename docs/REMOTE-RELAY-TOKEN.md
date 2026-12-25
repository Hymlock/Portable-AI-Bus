# Optional local GitHub App token wrapper

> For assistants and developers. If you own the project, read [Connect a remote helper](REMOTE-HELPER.md) instead.

The relay can use a separate GitHub App bot as the local operator, while a cloud worker acts through its own verified GitHub user identity. This prevents treating the same account's operator comment as a remote worker reply. The optional wrapper is shipped in the same Portable AI Bus source and does not provision a GitHub App, account, installation, repo or issue.

## One-time authorized operator provisioning

Use an already authorized GitHub App and grant only Metadata read and Issues read/write on the one existing private transport repository. Explicit PR conversation mailbox configs additionally require Pull requests read so GitHub can resolve the pinned PR issue resource; do not grant this for issue-only configs. A real GitHub installation with Issues write and PR read may refuse creation of a PR conversation comment with HTTP 403. Only if the owner separately authorizes Pull requests write on the dedicated private relay repository, a new PR config may explicitly opt in using `"pullRequestWrite": true`. Do not add this to an issue mailbox or an already active bridge with held reservations. Pin the numeric App ID, numeric installation ID, and numeric bot user ID and login (the app slug plus `[bot]`) in the existing remote relay configuration. Set its `tokenKind` to `installation`. The worker account must be a different numeric user ID and hold the documented collaborator permission. The wrapper verifies the App and repository installation, narrows each token to the pinned repository ID, checks the returned permissions and expiry, independently checks the token can access only the pinned private repository, and verifies the expected bot account before launching the relay.

Generate/download the GitHub App PEM key through the authorized GitHub App operator setup. Put that private key in an owner-only local credential directory **outside all project/worktrees**, never in a repo, shared folder, cloud-synced directory, Dropbox/Drive, issue, log, chat, clipboard or command argument value. Example path: a dedicated private credential folder in the user's local profile; the file itself is read directly, never copied. On Windows inspect the file's security properties/ACL and ensure only the required owner account and system administrators can read it; the wrapper does not attempt to change ACLs or claim it can verify every Windows ACL. On POSIX it refuses a key readable by group/others (mode must be owner-only, e.g. 0600). Protect the App private key as a long-lived highly privileged credential; rotate/revoke if exposed.

The wrapper does not accept credentials inline, query a password manager, write a token, or install a service. It refuses keys physically inside the selected workspace and symlink/nonregular key files, and bounds file size. It signs RS256 in memory, backdates `iat` 60 seconds and limits JWT lifetime to ten minutes. The installation access token is created for exactly one repository and only Metadata read/Issues write (plus Pull requests read for an explicitly configured PR mailbox, or Pull requests write only when that PR config explicitly opts in). Returned permission keys and values must exactly match the requested minimal scope. It is injected into the fixed child relay's private environment, never set globally, passed in argv, printed, or written to a file. The child config digest is pinned to the validated snapshot and rechecked before using its credentials. The process attempts to revoke the installation token on completion or error; an unconfirmed revoke means the token expires automatically (the wrapper accepts only a short validity window). No child output is forwarded except validated success metadata; failure is deliberately reported generically to prevent accidental credential logging.

**Who can read the key.** Every program under your account can, and that includes background workers. So install the App only on the one private repository that carries the messages, and give it only the rights named above. If you can, run the connection and keep the key under a second account of the computer.

The wrapper and the relay refuse to start when `NODE_TLS_REJECT_UNAUTHORIZED=0` is set, because then nobody checks who is on the other side.

## Run one explicitly approved operation

From compiled base source:

```powershell
node dist/remote-relay-token.js export --root "D:\Projects\Example" --config "D:\Private\duet-relay.json" --app-id 123456 --installation-id 345678 --pem "D:\PrivateCredentials\relay-app.pem" --seq 123 --confirm
```

With the staged overlay use `.ai-bus/bin/remote-relay-token.js` instead. For `import`, `adopt-export` or `adopt-import`, also provide the exact `--comment-id` as documented in [REMOTE-RELAY.md](REMOTE-RELAY.md). This wrapper permits those four operations only; no arbitrary program or shell. Continue to use explicit per-task review/authorization, current private destination, immutable IDs, and recovery receipts. Do not retry a possibly completed export/import after connection or output failure. The installation token is not shared with the remote worker, and the local seat credential remains local.

GitHub introduced the new stateless installation access token format on April 27, 2026. The wrapper accepts legacy safe opaque IATs and the documented `ghs_APPID_JWT` compact three-segment format, checking its app-ID prefix against the pinned app. It does not trust decoded JWT claims for authorization; the authenticated mint, exact scope response and repository checks remain required. A rejected but header-safe minted IAT is eligible only for revocation, never passed into the relay child. See [GitHub authentication token formats](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github).

GitHub references: [App JWT authentication](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app), [Installation token scope](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app), [Installation API](https://docs.github.com/en/rest/apps/installations).

## Validation

```powershell
npm run compile
node --test tests/remote-relay.test.js tests/remote-relay-token.test.js
```

Tests use a generated synthetic key, fake GitHub App API and injected child process result. They verify JWT signature and clock binding, exact scope request and returned scope checks, private repository and bot identity, refusal/red paths, credential containment and revocation. No actual GitHub credentials, external API traffic or posting is required by tests. Actual activation needs the independently authorized GitHub App installation and remote worker setup.

When the fixed child relay reports an exact recognized HTTP refusal, the wrapper exposes only its static operation category (such as `export_comment` or `mailbox`) and three-digit HTTP status, plus token revocation state. Other child output, exception text, unknown stages, URLs, remote API messages and credentials remain suppressed. This diagnostic does not weaken immutable reservations or authorize retries; reconcile a held record through the existing adoption/explicit superseding-task path.

The explicit `pullRequestWrite` option is intentionally not a default. It is valid only as boolean true with `mailboxKind: "pull_request"` and changes the pinned config digest. An earlier read-only PR bridge with pending or indeterminate reservations must not be silently promoted, edited, or replayed; reconcile it and explicitly authorize a superseding task/new bridge. The token request and returned scopes must match exactly. GitHub's permission is repository-level (not constrained by GitHub to just one PR); granting it can enable broader PR mutation operations within that one repository if the credential is misused. Therefore install only on an isolated private mailbox repository and scope each token to that repo's numerical ID, never the source repository. The wrapper still forbids Contents or other extra permissions, runs only the fixed relay child, and the relay code has no merge, branch, PR review/submission or source-write route. Separate operator approval is required to change the GitHub App's actual permissions and installation; adding a local config option does not modify those settings.

The wrapper also accepts discover with an exact sequence and optional --page.
It mints the same strictly scoped, short-lived token, runs the fixed relay
child, permits only bounded discovery metadata (numeric IDs, reply kinds,
assignment hash and pagination state), and revokes the token. It never returns
raw GitHub comments. Discovery does not POST or mutate the relay journal;
the token grant itself is the usual ephemeral scoped credential.
