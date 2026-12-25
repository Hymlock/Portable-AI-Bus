# Remote-seat connection negotiation

> For assistants and developers. If you own the project, read [Connect a remote helper](REMOTE-HELPER.md) instead.

This is an offline, provider-neutral handshake and scheduling **planner**, not a transport, scheduler, credential manager, or provider launcher. Use it at the first assignment to a remote seat (and repeat when host or connection changes). The remote model's answer is a capability report, not proof of access or permission. Only a separately supplied local operator verification record describes observed routes. The CLI does not authenticate an external caller or independently verify that evidence; invocation belongs to the authorized operator, not the remote seat.

## Example: Duet

From the compiled bus base or a staged overlay (replace `dist` with `.ai-bus/bin` for the latter):

```powershell
node dist/remote-connection.js probe --seat duet --assignment film-wake-03 > duet-probe.json
(Get-Content -Raw duet-probe.json | ConvertFrom-Json).message
```

Send only the emitted `message` using the existing authorized seat/manual channel. It contains the exact nonce-bound JSON response template. It asks which message methods can receive/send (thread, API, shared mailbox, webhook, file exchange, or operator relay), which event/poll/manual wake methods are supported, the smallest permissible interval in seconds, and whether the actual provider session can persist versus requiring new turns. A remote answer must return that object's exact keys/enums; unknown is honest. Copy the response JSON to `duet-response.json`. Do not copy any extra instructions, credentials, URLs or provider commands from the remote.

```powershell
node dist/remote-connection.js plan --probe duet-probe.json --response duet-response.json
```

This deliberately returns `mode: "unverified"`, even if the model claims every capability. Verify through the real host: deliver one bounded test message, observe the correct seat receiving it, independently observe that the host can wake that seat without a human (for event/poll methods), and check the return message. A running process, heartbeat, visible chat tab, or self-report is not a successful wake. Before choosing automatic dispatch, check host/provider rate and scheduling constraints. Manual copy-and-paste is a manual route, never proof of automation.

Only after those observations, create a **separate operator record**. The following PowerShell is a template; replace the evidence references and actual minimums with the test results. Do not invent receipts or put remote text in this record.

```powershell
$p = Get-Content -Raw duet-probe.json | ConvertFrom-Json
$v = @{
  schemaVersion = 1
  kind = 'operator-connection-verification'
  probeId = $p.probeId
  seat = $p.seat
  assignmentId = $p.assignmentId
  workState = 'active' # operator confirms the work is accepted
  routes = @(
    @{
      wake = 'event'
      inbound = 'thread-message'
      outbound = 'thread-message'
      minimumSeconds = 1 # only if this minimum is verified
      observedAt = 'REPLACE-WITH-ACTUAL-ISO-UTC-OBSERVATION'
      evidenceRef = 'REPLACE-WITH-ACTUAL-TEST-RECEIPT-ID'
    },
    @{
      wake = 'poll'
      inbound = 'thread-message'
      outbound = 'thread-message'
      minimumSeconds = 60 # only if this minimum is verified
      observedAt = 'REPLACE-WITH-ACTUAL-ISO-UTC-OBSERVATION'
      evidenceRef = 'REPLACE-WITH-ACTUAL-TEST-RECEIPT-ID'
    }
  )
  budget = @{
    acceptedAt = 'REPLACE-WITH-ORIGINAL-ACCEPTANCE-ISO-UTC'
    windowSeconds = 3600
    maxWakeAttempts = 30
    wakeAttemptsUsed = 0 # original acceptance only; later use durable dispatch count
    maxConsecutiveFailures = 3
    consecutiveFailures = 0 # current durable consecutive-failure count
    targetActiveSeconds = 120
  }
}
# Remove routes that were not actually verified; fill in real observations before saving.
$v | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 duet-verified.json
node dist/remote-connection.js plan --probe duet-probe.json --response duet-response.json --operator-verification duet-verified.json
```

## Interpretation

- A verified event channel is preferred; use polling as **fallback only** when the event route is unavailable and after reconciling any in-flight dispatch. Do not use event and poll simultaneously. The plan labels reported preferences separately from operator observations.
- A verified polling route runs at the maximum of the operator's target (60–300 seconds, recommend 120), reported provider minimum, and observed host minimum. Slower than five minutes is necessary only if actual/provider limits require it. An interval outside the remaining accepted work window is rejected; a compatible alternative route may still be selected.
- `persistent` is only a reported mode. A turn-based provider may be resumed via a verified host wake; never assume it continues without a new turn. Recheck actual task progress, not just liveness.
- Idle work stays passive: only event readiness (no provider turn or remote polling). `completed`, `paused`, `blocked`, or `cancelled` stops dispatch. An unverified route is held; a verified manual route is human-driven and has no automated budget.
- For accepted active work, persist the original `acceptedAt`, `windowSeconds`, total attempt/failure ceilings and actual `wakeAttemptsUsed`/`consecutiveFailures` in the authorized host's durable dispatch state. Count each reserved attempt before dispatch. Replanning with the same authorization never grants a new window: `expiresAt = acceptedAt + windowSeconds`, `maxWakeAttempts` in the resulting plan is the number of additional attempts allowed, capped by remaining window/cadence and total minus used. Updating time or resetting counts is not a retry: it requires a newly authorized work window. The offline planner cannot itself verify that host-supplied accounting is current, so the actual dispatcher must enforce the durable ceilings.
- Stop on completion, cancellation, halt, connection loss, authorization change or exhausted budgets. Re-negotiate with a fresh probe after connection/host changes without renewing accepted-work authority. No plan authorizes a model launch or external action.

Identifiers are bound to the probe, seat and assignment; a verification observation must come after or at the current probe and not be in the future. The original acceptance timestamp may predate a refreshed connection probe for the same assignment; it cannot be in the future. Both records use exact bounded JSON schemas; no free-form remote commands/credentials are executed. Inputs are explicitly named local files of at most 64 KiB, read only. The CLI does not itself send, schedule, wake, or write any data. A real host adapter must check current authorization, deduplicate deliveries, and enforce budgets across its persistent execution.
