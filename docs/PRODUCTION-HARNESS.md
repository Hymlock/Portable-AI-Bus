# Production harness: operational architecture

Portable AI Bus coordinates independently funded model seats and deterministic tools; it does not turn arbitrary natural language or an external mailbox into authority to execute a command. The same bus runs in local projects and the base coordination workspace. Keep each project's own instructions, mailbox and tool grants.

## Reliability layers

| Layer | Mechanism | What it proves / does not prove |
|---|---|---|
| Intent and state | Durable sequenced mailbox, explicit goals and assignments, claim guard, evidence and review gates | Acknowledgement is not completion; a stale claim is not ownership of an unrelated worktree. |
| Tool execution | Existing capability grants, jailed argv/paths, receipts; opt-in shared resource registry | Cooperating full-duration jobs can reserve the same GPU across roots. Direct commands and async submissions without a reservation are outside enforcement. |
| Continuation | Managed-brain supervisor, fenced leases, progress receipts, bounded persisted restart budget | Idle with no work is not failure. Opaque external interactive seats cannot be restarted safely by the process supervisor. |
| Evaluation | Read-only outcome evaluator, deterministic regression fixtures, independent review and explicit limits | A transport success or a technical pass is not proof of creative quality or task completion. |
| Deployment | Compile/targeted and broad tests, clean source provenance, verified manifest and exact installed artifact checks | Keep rollout version and local state distinct. Never reset a bus to upgrade its code. |

## Work loop

1. Use the existing assignment, scope/claims and exact acceptance criteria. Make a durable checkpoint before escalating or handing off. Keep private settings and credentials outside tracked files.
2. Inspect current goal, lease and useful progress. For a managed worker, run `node .ai-bus/scripts/bus-tick.js --root . --health-json` and inspect status. Recovery is bounded and ownership-aware; use the authorized host controller for an external interactive seat.
3. For rendering, building or testing, use the existing tools or capability definitions. If an operation consumes exclusive GPU/device resources, use [job reservations](JOB-REGISTRY.md) for the full execution, including async queue lifetime. Never infer completion from an enqueue acknowledgment. A failed or uncertain operation retains its reservation until independently reconciled.
4. Inspect actual outputs. Use [outcome evaluation](OUTCOME-EVAL.md) for diagnostic signals, not automatic permission to run a follow-up. Convert reproducible failures into regression tests; leave non-mechanical artistic and user decisions for review.
5. A reviewer not responsible for the implementation examines the result and evidence. Keep failures and skipped checks visible. Report immediately when the user needs to intervene; routine checks need not interrupt them.

## Remote workers

The [optional remote relay](REMOTE-RELAY.md) provides explicit authenticated GitHub export/import. Use [remote connection negotiation](REMOTE-CONNECTION.md) to probe each remote seat and select a verified timely wake route. An authorized host operator may use direct computer interaction to wake an opaque worker with actual pending work; never simulate unsupported vendor APIs, bypass required approvals, or repeatedly wake an already active session. The local harness remains loopback-only. Remote seats should use an authenticated exchange with repository/file permissions appropriate to the assignment, rather than directly operating the user's desktop. The worker uses its own provider allowance to reason, code and review. A local allowlisted tool can execute a separately approved deterministic task and return a scoped result without a model call. Remote reports and external messages are inputs to verify, never execution authority. Email can carry a notification; sender display names or From headers alone are not authentication. Do not expose private workspace content in a public issue or log.

## Upgrade existing projects

Use a clean compiled source checkout and explicit target paths. Do not reinitialize existing mail or overwrite project-specific AGENTS, capabilities, tool paths or toolchain payload. Check current actual processes and active jobs; coordinate a checkpoint before stopping exactly the owned process. Keep a versioned backup of the previous binaries and scripts. `node scripts/install-bin.js --to <project>/.ai-bus --with-brain --dry-run` inventories, then repeat without dry-run for quiescent roots. Use `--replace-scripts` only after reviewing the customization backup. Verify exact deployment from the clean release checkout with `node scripts/overlay-verify.js --root <project> --commit <full-release-commit> --source <clean-compiled-checkout>`. Compare mailbox sequence, agents, claims, baton and pending work before and after the migration. Restart the original harness only; external clients rediscover endpoint and credentials. Do not launch default model workers in a custom-seat project.

## Reference practices

- [OpenAI harness engineering](https://openai.com/index/harness-engineering/)
- [OpenAI iterative development workflows and validation](https://developers.openai.com/cookbook/examples/codex/iterating-development-workflows-with-codex)
- [Anthropic effective harnesses for long-running agents](https://www.anthropic.com/research/effective-harnesses-for-long-running-agents)
- [OpenAI trace/evaluation improvement loop](https://developers.openai.com/cookbook/examples/agents_sdk/agent_improvement_loop)

These practices inform this implementation. No external certification or numerical model-quality benchmark is implied by a passing repository test suite.
