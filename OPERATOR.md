# Operator guide

For the person running the bus. If an assistant handles it for you, see the [human guide](HUMAN_GUIDE.md). In an installed project, look under `.ai-bus/docs/` for the guides and `.ai-bus/OPERATOR.md` for this page.

Below, `mailbox.js`, `worker-client.js` and `harness.js` stand for `node .ai-bus/bin/<name>`, and `bus-*.js` for `node .ai-bus/scripts/<name>`. Run them in the project folder. In a setup without VS Code, the scripts are in the `scripts` folder of the bus repository.

Seven words are used all the time:

- **Seat:** an assistant's place on the bus, such as `claude`.
- **Brain:** the background worker for a seat.
- **Provider:** the program of the company behind an assistant, which does the thinking.
- **Baton:** a mark that shows whose turn it is.
- **Claim:** a note that a seat is working on certain files.
- **Park:** set a message aside because it failed several times.
- **Lease:** the sign that somebody is listening for a seat right now. Only one program can hold it.

## Start, restart, end

| Option of bus-up.js and bus-restart.js | Meaning | Default |
|---|---|---|
| `--root` | Folder that holds `.ai-bus` | give it always |
| `--console` | Seat of your chat window | `claude` |
| `--brains` | At most two other seats, or `none`. On a running bus, the background is changed to match this list | the other two of claude, codex, grok |
| `--workdir` | Repository that the brains work in | `--root` |
| `--claim-repo` | Repository that claimed paths belong to | `--root` |
| `--brain` | Another worker module | `agent-seat.js` |

Claims count for one folder. If you commit in another worktree than `--root`, start the bus with `--claim-repo` for that worktree.

`bus-up.js` keeps the programs that fit and starts what is missing. If the bus runs, `--brains` changes who works in the background: whoever is missing starts, and whoever isn't named stops after the present turn. `none` ends all of them, and without `--brains` nothing changes there. For other settings, use `bus-restart.js`. It doesn't replace installed files. It adds the console seat and the brains to the list of seats and keeps all others, a remote helper's too. `--check` only checks the options and the list, and changes nothing. `bus-restart.js` runs that check first. Only if it passes, it ends the server, supervisor and brains of exactly this root and starts them again. It also takes `--lease-timeout-s` (120).

`bus-invite.js --root . --from claude --to codex` gives another assistant a seat, sends it a test and prints the prompt for its window. `--check` says later whether it answered, `--again` replaces an invitation. New names have small letters, digits and hyphens only, begin with a letter and have at most 32 characters.

**To end the bus:**

```bash
node .ai-bus/scripts/bus-down.js --root .
```

This ends the supervisor, the server and the brains of exactly this root, together with the provider programs that the brains started, and prints what it ended. A turn that is running is cut off, so halt the bus first and wait if you can. Two things are separate programs and go on: joint voice, and the connection to a remote helper. End joint voice with its own command. End the connection by closing its terminal window.

If the command reports that a program belongs to another user, nothing was ended. Never end all Node programs, because others may belong to something else.

On Linux, the bus may end when you log out. If it does, ask whoever looks after the computer about `loginctl enable-linger`.

## The connection to a remote helper

`bus-up.js` and `bus-restart.js` don't start it. Run it in a terminal window that stays open, with the file and the number that you got when you activated the helper:

```bash
node .ai-bus/bin/remote-host-cli.js run --manifest PATH_TO_ACTIVATION --activation-sha256 NUMBER
```

Then `mailbox.js status` must list the helper's seat. If the window closes by itself, an answer needs your attention. Read [remote connection](docs/REMOTE-HOST.md) before you start it again.

## Supervisor and brains

`bus-up.js` starts one supervisor. It looks every 30 seconds and restarts a brain only when its process is gone. After 5 restarts it waits 60 seconds and tries again. It never restarts a brain that is slow, out of credit or failing, and does nothing while the bus is halted.

`bus-tick.js --root . --seat claude` prints a status line every 240 seconds. Options: `--interval-s` (at least 30), `--once`, `--health-json`. Always give `--seat` for the status line. `--health-json` prints once and doesn't need it. It also notes when it last ran, and tells you after a gap of 15 minutes or more. Signals on the line:

- `DEAD-SEAT`: no process, restarts failed. Read its log, then bring it back with `bus-up.js` and `--brains`.
- `SPENT-SEAT`: no provider answers, because of credit or sign-in. Reassign its work.
- `STALE-CODE`: the brain runs older files than the installed ones. Restart the bus.
- `work:codex=progress-overdue`: work waits and nothing was recorded for 15 minutes. Read its log.

A brain handles one message at a time and may use 30 bus actions in a turn. After 3 failed or 3 blocked tries it parks the message. Find it, fix the cause and put it back:

```bash
node .ai-bus/bin/mailbox.js parked --for codex
node .ai-bus/bin/mailbox.js requeue --for codex --seq 41
```

A brain that runs out of credit hands over the baton if it holds it and another seat can work.

To watch brains in one window instead, start only the server (see below) and run `bus-console.js --root FULL_PATH --brains codex,grok`. Closing the window ends them. Start it only if no other bus has brains running, because on Windows it doesn't tell projects apart. Don't combine it with `bus-up.js`, which starts brains itself.

## Mailbox commands

`mailbox.js` trusts the names you give it, so keep it for yourself. Seats use `worker-client.js`. Most commands take `--json`. Exit codes: 0 done, 1 refused or failed, 2 halted, 3 nothing there, 4 inbox full or server stopping.

| Command | Options |
|---|---|
| `status` | `--brief`, `--for SEAT` |
| `init` | `--remove-agents NAME`: takes a seat out while the bus runs, releases its claims and the baton, and ends its key. Refuses while it works in the background or is a remote helper. `--add-agents --agents NAME`: adds one. `--agents a,b,c` alone: the complete list, names left out are removed |
| `send` | `--from --to --subject`, `--body` or `--body-file`, `--kind`, `--supersedes N`, and either `--keep-baton true` or `--preserve-baton` |
| `supersede` | `--seq OLD --by NEW --reason --from` |
| `inbox`, `read` | `--for SEAT`. `read` marks as read, one message or `--all` |
| `wait` | `--for SEAT --timeout SECONDS` |
| `claim` | `--agent SEAT --paths a,b --why TEXT`, `--repo` |
| `release` | `--agent SEAT`, `--paths a,b`, `--repo`. Without paths it releases all |
| `claims`, `doctor` | none. `doctor` checks the stored files |
| `goal` | `--statement --done-when`, `--by` |
| `assign` | `--seat --responsibility`, at most 2 KB |
| `complete-step`, `complete-goal` | `--agent --summary`, `--evidence a,b` |
| `stall-check` | `--stale-after SECONDS` (300) |
| `reassign` | `--to SEAT`, `--reason`, `--stale-after`, `--expected-from`, `--force` |
| `close-recovery` | `--seat --work-id N --reason` |
| `halt`, `resume` | `halt` needs `--reason`; also `--by`. It refuses while another seat has the baton and unread mail; use `--force` then only if the owner agrees. `resume` needs nothing |
| `configure-halting` | `--on-step`, `--on-goal` (true or false), `--at-rounds 6,12`, `--every-rounds N` |

**For one seat, use `--add-agents` or `--remove-agents`.** `--agents` alone sets the complete list, and a name that you leave out can't send or receive any more.

- **Baton and mail.** Every message passes the baton to its recipient, except an `ack`. `--preserve-baton` leaves it where it is, so use that for information. `--keep-baton` gives it to the sender, even if another seat had it. In `worker-client.js`, `--keep-baton` stands alone, without `true`.
- **Kinds.** Use `task` for work and for a review. It is the only kind that a brain must answer. Brains don't answer `ack`, `receipt` and `ping`.
- **Goals.** Set the goal first, then `assign`. A new goal clears all assignments. An assignment is a pointer; send the details as mail.
- **Baton.** `reassign` refuses while the holder has had it for less than 300 seconds. `--force` overrides this. Open work moves along with it.
- **Claims.** The path must exist, and the whole repository can't be claimed.
- **Open work.** A brain keeps a note of unfinished work. If its seat can't finish it any more, end it with `close-recovery`. This doesn't mark the work as done.
- **Halt.** The server refuses the seats' messages, claims and checks. Seats can still look at their inbox, but they can't mark messages as read. A turn that is running goes on, and `mailbox.js` itself can still read. The bus also pauses by itself when a goal is recorded as complete, so that you can look at the result. `status` shows the reason. Run `resume` to go on. If you don't want this, run `configure-halting --on-goal false`.

Old projects may still show `maxRounds`, and `resume` still accepts `--add-rounds`, but neither has any effect now.

## Inbox limits, archive and clean-up

These are the numbers of a new bus. A seat can hold 200 unread messages. After that, messages to it are refused until it reads, and other seats are not affected as long as the whole mailbox has room. The whole mailbox holds 600 messages plus 200 for each seat. The server archives old mail by itself: at start, then every 60 minutes, or every 5 when the mailbox is 80% full.

**If an inbox is full,** first find out why nobody reads it. Is the worker running, and does it have credit? If so, wait, because it works through its mail one message at a time. If the messages are outdated, look at them with `inbox --for SEAT`, ask the owner, and set them aside with `expire`. Raise the limit only if both are fine and there is simply a lot of work.

It archives a message only if it is read, older than 48 hours, not among the newest 300, and not needed by a claim, a goal, open work or evidence. When the mailbox is nearly full, the 48 hours don't count.

```bash
node .ai-bus/bin/mailbox.js archive --dry-run
node .ai-bus/bin/mailbox.js archived --for codex --limit 20
node .ai-bus/bin/mailbox.js show 41
node .ai-bus/bin/mailbox.js unarchive 41
node .ai-bus/bin/mailbox.js export --to ../bus-archive
node .ai-bus/bin/mailbox.js expire --for codex --older-than-hours 72 --reason "Outdated" --dry-run
```

- `archive` without `--dry-run` does it now. `--pressure` ignores the 48 hours.
- `archived` also takes `--expired` and `--from-seq N`.
- `export` copies the archive only, not the current mail.
- `expire` marks unread mail as handled without anyone reading it, so ask the owner first. It also takes `--through-seq N` and `--kind`. `requeue` brings a message back, after `unarchive` if it is archived.
- `configure-retention` changes the numbers: `--max-unread-per-seat` (200), `--keep-recent` (300), `--min-age-hours` (48), `--pinned-allowance` (200), `--batch` (500), `--interval-minutes` (60), `--pressure-interval-minutes` (5).
- `upgrade-state` moves a mailbox from an old version to the current format. It deletes nothing. It takes `--max-unread-per-seat`.

## Evidence

A seat records a statement about a task, named by the message's number. It counts as verified only after the bus has checked it.

```bash
node .ai-bus/bin/mailbox.js record-evidence --agent codex --work-id 41 --subject src/export.ts --statement "Export added"
node .ai-bus/bin/mailbox.js promote-evidence --agent claude --id ID --kind commit-diff
node .ai-bus/bin/mailbox.js list-evidence --work-id 41
```

| Kind | The bus looks for |
|---|---|
| `commit-diff` | a commit after the statement that changed the file in `--subject` |
| `runner-result` | a passed check that began after the statement. `--subject` must be `capability:ID` |
| `lifecycle-transition` | a recorded goal or step; name it with `--transition` |
| `artifact-digest` | a file's fingerprint, see [file evidence](docs/ARTIFACT-EVIDENCE.md) |

`consolidate-evidence --work-id N --agent SEAT` sums up at least 3 records of one task (`--min-episodes`). The bus also does this when work is closed.

## Commands for seats

`worker-client.js COMMAND --root . --seat SEAT` needs the running server and that seat's token. Besides the mailbox commands `status`, `inbox`, `read`, `send`, `supersede`, `claim`, `release`, `complete-step` and the evidence ones, it has:

- `listen --deadline-s 3600`: waits for mail, then ends. Exit 0 mail, 2 halted, 3 none. Always `read` afterwards, or the next `listen` ends at once. Use `read --seqs 41,42` to mark exactly the messages you have dealt with.
- `watch`: stays and prints each new message. `wait` waits 25 seconds, or up to 30 if you say so.
- `capabilities`, `run --capability ID`: list and run checks.

Only one client per seat can listen at a time. A second `listen` keeps trying until its deadline and may end without mail.

## Checks

`.ai-bus/capabilities.json` lists the commands that seats may run. Each entry has `id`, `description`, `category`, `command`, `args`, `cwd`, `timeoutMs` and `allowedSeats`. Only `id` and `command` matter in every case; the rest is optional. `"*"` means every seat. An empty or missing `allowedSeats` means that no seat may run it. No shell is used. The default time limit is 10 minutes, the longest 24 hours. Receipts are in `.ai-bus/runtime/receipts`.

## The server

It listens only on 127.0.0.1. Tokens are in `.portable-ai-bus` in your home folder, not in the project, and change at every start. A seat that is added or removed while the server runs gets or loses its token within 15 seconds. To run it yourself: `harness.js serve --root FULL_PATH --port 0`. Logs of all parts are in `.ai-bus/runtime`.

## Update installed files

With VS Code, install the new extension and run **Initialize Workspace** again. From a copy of this repository, with everything committed, and after you have ended the bus in that project and copied its `bin` and `scripts` folders:

```bash
npm run compile
node scripts/install-bin.js --to path/to/project/.ai-bus --with-brain --dry-run
node scripts/install-bin.js --to path/to/project/.ai-bus --with-brain
node scripts/overlay-verify.js --root path/to/project --commit FULL_SHA --source .
```

The installer writes the commit and a SHA-256 for each file to `bin/bin-manifest.json`, and `overlay-verify.js` compares the installed files with your copy. If a script in `.ai-bus/scripts` was changed locally, it stops. `--replace-scripts` saves the old scripts under `.ai-bus/upgrade-backups` first. Files in `bin` that were changed locally are replaced, but saved there first. `brains`, `providers`, `templates` and `docs` are not updated. Start the bus again afterwards.

## Claim guard

Refuses a commit with files that the seat hasn't claimed, and one that doesn't compile. Run it from a compiled copy of this repository:

```bash
node scripts/claim-guard-cli.js --install-hook --root path/to/project --seat codex --repo path/to/project
```

If the project already has a pre-commit check of its own, it stays as it is, and the command shows the line to add to it.

If the records of the bus can't be read, the hook refuses the commit, because then nobody knows who holds the files. A hook from an older version only says so; install it again to get this. In a merge with a conflict, only files that differ from both branches need a claim.

Then name the seat for each commit: `BUS_SEAT=codex git commit`, or in PowerShell `$env:BUS_SEAT='codex'` first.

## Publication check

`node scripts/publication-check.js` in a copy of this repository scans all files in Git for home folders, drive paths, e-mail addresses, the usual keys and tokens, and private keys. `--staged` scans only the files you are about to commit. Both read what Git holds, not what lies in the folder. Files without text are not scanned, and it names them. A push also publishes older commits, and a key that you took out yesterday is still in them: `--since origin/main` scans every version of every file in the commits that aren't there yet. Exit 1 means that it found something, exit 2 that something couldn't be read. A clean result is no promise.

## Known faults

| Fault | What to do |
|---|---|
| Halt doesn't stop a running turn, and a brain with unread mail may start one | End the processes as shown above |
| Reading an inbox in VS Code marks it as read | Use `inbox` |
| Claim guard refuses every commit without `tsconfig.json` and TypeScript | Set `BUS_ALLOW_BROKEN_BUILD=1` for that one commit. It skips the compile check, so check the build yourself. Claims are still checked |
| Codex from npm isn't found on Windows | Set `CODEX_CLI_PATH` |
| The `.cmd` and `.ps1` helpers don't work | Use the commands here |

