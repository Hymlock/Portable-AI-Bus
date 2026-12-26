# Resource reservations and durable job evidence

> **Tell your assistant:** "Reserve the graphics card on the bus before using it. Release it when the job finishes."

The job registry coordinates **cooperating** commands across independent bus roots under the same OS user. It is local, does not start jobs, does not poll a GPU, and does not confer permission to run a tool. Existing capability grants still apply. No resource locking is imposed on capabilities without a declared resource list.

Use one canonical lowercase resource name, **gpu**, for the single shared GPU. All GPU-capable Blender/ComfyUI/render/model invocations need to participate; two differently named resources do not conflict. Use other names for genuinely exclusive devices/workspaces, e.g. android-device. CPU-only jobs need no GPU reservation. A capability with an explicitly configured resources list is reserved before spawning, and releases on a clean success or proven pre-spawn launch failure only after the capability receipt is written. A timeout, cancellation, nonzero exit, or signal retains the lock as held: check the actual process tree / Comfy queue / external work before recovery. Merely enqueuing an asynchronous GPU job and exiting successfully is not a complete run: use the manual reservation workflow around the entire remote execution (or a polling capability that waits until terminal and validates the result). Direct nonparticipating hardware commands remain outside the registry's enforcement.

## Configure existing capabilities

Set "resources": ["gpu"] in the appropriate existing capability object in .ai-bus/capabilities.json only if its subprocess spans the full resource-using operation. Leave other existing command/seat/argument restrictions unchanged. Existing non-resource cap definitions remain compatible.

## Manual external job

From the real project root in PowerShell, choose a unique stable job ID and one random token for this acquisition:

    $token = [guid]::NewGuid().ToString()
    node .ai-bus/bin/jobs.js enqueue --root . --id wake03-guide-v1 --resources gpu --kind blender
    node .ai-bus/bin/jobs.js start --root . --id wake03-guide-v1 --token $token --lease-ms 600000

Only launch the operation if start returns acquired: true. Repeating start with the same token during a live lease returns acquired: false; inspect the actual operation, do not launch it a second time. Another job/workspace cannot acquire gpu until the first has a terminal outcome. Use the same token to record meaningful progress and renew:

    node .ai-bus/bin/jobs.js checkpoint --root . --id wake03-guide-v1 --token $token --evidence frame-54-receipt.json
    node .ai-bus/bin/jobs.js heartbeat --root . --id wake03-guide-v1 --token $token --lease-ms 600000

Confirm the actual hardware task has finished or failed, then finish with explicit evidence:

    node .ai-bus/bin/jobs.js finish --root . --id wake03-guide-v1 --token $token --state succeeded --evidence sha256:RESULT_HASH

Valid finish states: succeeded, failed, cancelled, held (uncertain, retains resource). Checkpoint/evidence refers to independently available artifacts; the ledger does not open arbitrary paths or certify the referenced content. Never store credentials or sensitive payloads in the ledger. The token fences accidental stale-client transitions, not a security boundary against the same OS user; keep it scoped to its owner. Status redacts tokens.

    node .ai-bus/bin/jobs.js list --root .
    node .ai-bus/bin/jobs.js list --root . --all true

Dependencies are previously declared job IDs in this workspace and must all succeed before start. Job identity and dependencies cannot be changed after declaration. For an intentional retry, use a new job ID and account for the original in your evidence.

## Recovery

An expired heartbeat **does not release** the resource. Work can survive the caller (including in another process or asynchronous server). The operator must inspect the actual queue / process and outputs. If that check confirms terminal work, use e.g.:

    node .ai-bus/bin/jobs.js recover --root . --id wake03-guide-v1 --state failed --evidence verified-empty-queue-and-process-stopped --confirmed true

If a check ends while something that it started still runs, its device stays held, and the receipt says `leftRunning`. A check that could not start gives its device back at once.

Recovery is accepted only for held or expired running work. It may mark succeeded only when actual completion evidence was verified, not merely because a caller vanished. This operation never restarts or kills anything.

Registry state is shared in the OS user's .portable-ai-bus/jobs-v1, written under a short atomic hard-link lock and atomically replaced. Malformed state is fail-closed. A flushed sibling initialization marker is established before first state publication. Missing established state (including an interrupted first write or relocated registry directory) refuses all reads and reservations until an operator reconciles it; never recreate a blank registry merely because its state file disappeared. An existing state without its marker also fails closed. If the lock is orphaned by a process crash (operation interrupted before unlock), inspect registry.lock's PID and verify there are no active ledger writers before removing that one stale lock; never automatically steal it or delete the state database. Preserve the owner files, state, and execution evidence for diagnosing the interrupted transaction. The hard-link lock requires a filesystem supporting atomic local hard links and rename; unsupported storage refuses actions rather than silently disabling exclusivity. The registry is bounded to 10,000 jobs and 100 unique checkpoints/job; retain evidence and plan an operator-managed archive before hitting those limits. No automatic archive/reset that would erase dependency state is implemented.
