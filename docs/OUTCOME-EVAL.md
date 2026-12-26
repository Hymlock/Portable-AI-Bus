# Deterministic bus outcome evaluation (read only)

> **Tell your assistant:** "Find stalled work or tasks marked complete without proof. Change nothing."

The existing harness authenticates calls, fences leases, stores decisions and request receipts, and logs events; these are separately observable from whether the intended deliverable actually works. The outcome evaluator provides a cheap repeatable diagnostic before a handoff, after a suspected stall, or before release. It does not evaluate artistic quality, execute any worker, claim paths, acknowledge messages, restart a process, or send data anywhere.

From a compiled base repository:

```powershell
node dist/outcome-eval.js --root "D:\Projects\Example" --age-minutes 15 --window-hours 24
```

From a project that has the staged evaluator:

```powershell
node .ai-bus/bin/outcome-eval.js --root . --check
```

JSON stdout includes `checkedAt`, coverage status and limitations, aggregate artifact counts, and findings with stable diagnostic code, severity, affected seat / mail sequence / hashed identity where available, plus a concrete operator next step. Default report mode exits zero for a successfully evaluated report. `--check` is a conservative regression/CI gate: 0 = neither findings nor known coverage defect, 1 = findings (including warnings), 2 = incomplete without findings or invalid invocation. `--now ISO` freezes time for synthetic tests. Thresholds default to 15 minutes and 24 hours; customize to align with real long-running workloads.

The checker reads the existing files below without using the mailbox mutation API. It checks real path containment and bounds input size/record count, reports parse errors and truncation, and rechecks mailbox state for concurrent changes. No credentials, message bodies/subjects, summaries, arbitrary exception text, raw request IDs, prompts, or evidence content are copied to the JSON report. It writes nothing, persists no report, uses no API or model calls. Seat names and mail sequence IDs are included deliberately so the operator can act locally; treat the report as an internal engineering diagnostic.

| Evidence source | Diagnostic | Interpretation / corrective feedback |
|---|---|---|
| Mailbox state + hot inbox | `CURRENT_ASSIGNMENT_BACKLOG`, `STALE_DECISION_BATON` | Old actionable unread mail for a currently assigned seat, or aged decision baton; excludes courtesy, already-read, superseded, expired and parked messages. Older-than-goal mail excluded. Check the actual process/task, then recover via the existing authorized path. A stale baton alone is not proof of a dead seat. |
| Recovery checkpoints | `STALE_RECOVERY_CHECKPOINT` | Open current-goal checkpoint whose update time exceeds threshold. Inspect receipts and resume only remaining work. |
| Structured completions | `COMPLETION_WITHOUT_EVIDENCE` | Empty evidence references are not verification, even if the bus is halted. Goal-level claims are errors and step-level claims warnings. A nonempty reference is likewise not proof of truth: validate the referenced artifact independently. |
| Harness audit + request receipts | `REPEATED_REQUEST_START`, `REPEATED_REQUEST_COMPLETION`, `AGED_IN_PROGRESS_REQUEST`, `REQUEST_RECEIPT_MISMATCH` | Identity is principal+request ID. Repeated execution without an explicit retriable queue-full refusal or duplicate completion is suspect; in-progress old requests are a warning; conflicting completion trace and durable record are an error. Inspect receipt before retrying; identical request IDs may legitimately be reused under different principals and queue-full retry is permitted. |
| Provider stall ledger | `UNRESOLVED_PROVIDER_STALL`, `RECURRING_PROVIDER_STALL` | Age or three adverse stall resolutions in the window; slow does not imply exhausted quota. Check provider health and actionable progress. |

## Trace-to-regression practice

1. Run the evaluator against the correct workspace and time window. If a report is incomplete, do not call it clear. Check underlying bus or runtime; stop on ambiguous or potentially duplicated side effects.
2. Open the affected local receipt or mail sequence, and reproduce an observed failure using a **new synthetic temporary workspace**, fake credentials if necessary, and generic artifact IDs. Never commit a real user's trace, message body, file path, or secret.
3. Add a deterministic assertion in `tests/outcome-eval.test.js` or the affected subsystem test (whichever owns the invariant). Exercise the red path by injecting the failure and the healthy path when it is corrected. Example fixtures: same identity starts twice vs queue-full retry; completion with no receipt vs evidence reference; stale work vs courtesy or normal idle; unresolved stall vs successful recovery; damaged/truncated input warning.
4. Compile the actual source, run the regression and relevant existing subsystem tests; an independent seat reviews the exact diff and receipt. Re-run the evaluator at the handoff; do not equate the disappearance of a warning with actual product/film quality.

```powershell
npm run compile
node --test tests/outcome-eval.test.js
```

## Limits

Work that is still open is reported however long ago it began. Failed requests are counted for each seat. While the bus is paused or has no goal, the assignment checks don't run, and the report says that it is incomplete.

This is an offline snapshot, not an atomic live transaction or a claim of complete provenance. The hot inbox is bounded; archived history, external Codex chat state, OS process health, provider credit, real build/audio/video quality, and job scheduler state are deliberately not inferred. Historical audit rows are bounded by both tail bytes and time; completion and stall histories reflect what the existing bus retains. Request receipts may be removed by normal retention. Missing or malformed expected files and changing mailbox state reduce coverage. A stable state recheck is only a race detector, not a lock. The evaluator never creates a recovery authorization, assumes user approval, selects a provider, or launches a process. A zero-findings report certifies only that the implemented checks found no issues in the readable snapshot, not that the harness or application is production-certified.
