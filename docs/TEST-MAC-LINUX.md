# Test the bus on a Mac or on Linux in 15 minutes

Thank you for helping. You don't need Claude, Codex, Grok or any other paid assistant, and nothing here costs money. The names "claude" and "codex" below are only names. A small test program answers in their place.

Everything happens in a uniquely named disposable folder in your home folder. Keep the same terminal open: its `test_dir` variable identifies this run only. If you already use the bus, leave your shared `.portable-ai-bus` folder alone. Cleanup is optional.

**What you need**

- **Both:** Node.js 22 or newer, from https://nodejs.org, and Git.
- **Mac:** if a window asks to install the "command line developer tools", say yes, wait until it is done, and start again at step 2.
- **Linux:** Git comes from your system's package manager. On Ubuntu and Debian: `sudo apt install git`

Open a terminal. Copy one command at a time. If something else appears than what is described, stop there and go to "Report".

**1. Check Node.js**

```bash
node --version
```

You should see `v22` or a higher number.

**2. Make the test folder and go there**

```bash
test_dir=$(mktemp -d "$HOME/bus-test.XXXXXXXX") && mkdir "$test_dir/my project" && cd "$test_dir" && printf 'Test folder: %s\n' "$test_dir"
```

The command prints the new folder. Stay in that folder and terminal for all steps. If creation fails, stop; do not reuse a folder that already exists. If you close this terminal, do not run the process-check commands until you have identified the exact folder used for this test.

**3. Get the bus**

```bash
git clone --branch v0.12.0 --depth 1 https://github.com/Hymlock/Portable-AI-Bus.git bus
```

You should see "Cloning into 'bus'..." and no line with "fatal".

**4. Install it.** This takes the longest.

```bash
npm --prefix bus ci && npm --prefix bus run compile
```

You should see "added ... packages". Lines with "warn" and "vulnerabilities" are fine. There must be no line with "npm error" or "error TS".

**5. Start the bus**

```bash
node bus/scripts/bus-up.js --root "my project" --console claude --brains codex --brain bus/brains/echo-seat.js
```

You should see these three beginnings of lines: `harness      started`, `brain:codex   started`, `supervisor   started`.

**6. Send a message**

```bash
node "my project/.ai-bus/bin/mailbox.js" send --from claude --to codex --subject "Hello" --body "Are you there?"
```

You should see `sent #` and a number.

**7. Read the answer.** Wait ten seconds first.

```bash
node "my project/.ai-bus/bin/mailbox.js" inbox --for claude
```

You should see a message `codex -> claude [ack]` with the subject `echo #...: Hello`. There may be another message about the "baton". That is fine.

**8. Start it a second time.** Nothing should change.

```bash
node bus/scripts/bus-up.js --root "my project" --console claude --brains codex --brain bus/brains/echo-seat.js
```

You should see `harness      already serving`, `brain:codex   already running` and `supervisor   already running`.

**9. Restart it**

```bash
node bus/scripts/bus-restart.js --root "my project" --console claude --brains codex --brain bus/brains/echo-seat.js
```

You should see a line that begins with `restart      verified`. Then do steps 6 and 7 once more. The old answer is still there, and a new one has come.

**10. End it normally**

```bash
node bus/scripts/bus-restart.js --root "my project" --stop-only
```

**11. Check that nothing is left**

```bash
if [ -n "${test_dir:-}" ] && [ "$PWD" = "$test_dir" ]; then
  ps_snapshot=$(ps -ww -eo pid=,args=)
  printf '%s\n' "$ps_snapshot" | grep -F -- "$test_dir/my project"
else
  printf 'Stop: return to the original test folder and terminal.\n'
fi
```

No matching process line is expected. This check takes a snapshot before filtering so the filter itself is not counted. If anything is listed, examine the exact command lines; do not proceed to cleanup until you know the test's programs have ended.

## Optional: deliberate crash recovery

This is separate from the ordinary start/restart/stop test. Only do it in the disposable test project while no other work is running there. Start the bus again using step 5. Use step 11's process listing to identify the test's supervisor, worker and server by their exact test folder and process IDs. If you are comfortable with process management, stop only those verified test processes (supervisor first) using each exact numeric PID. Never use a broad process-name match. Then do step 5 again and check that it restarts and retains its messages. End it using step 10 and confirm step 11 has no matches. If you're uncertain about any process, skip this optional test.

## Report

Please report good results too. Do this before you delete the folder:

```bash
(node -v; uname -srm; sw_vers -productVersion 2>/dev/null || grep PRETTY_NAME </etc/os-release; git -C bus log -1 --format=%h; tail -n 15 "my project/.ai-bus/runtime/"*.log) 2>&1 | sed -e "s#$HOME#HOME#g" -e "s#$(id -un)#USER#g" > report.txt; cat report.txt
```

This shows your version of Node.js and of the system, the version of the bus, and the last lines of its logs. It replaces your user name and your home folder. The logs hold only what happened in this test. **Read it before you send it.** If you see anything private, take it out.

If step 3 or 4 failed, there are no logs yet. Then add the last 20 lines from the terminal, and replace your name in them.

Open a new issue at https://github.com/Hymlock/Portable-AI-Bus/issues, choose "Test on Mac or Linux" and paste the report.

## Clean up

After step 11 shows no matching process lines, keep the report if you want it. You may leave the test folder in place. To remove it, print its exact path:

```bash
if [ -n "${test_dir:-}" ] && [ "$PWD" = "$test_dir" ]; then
  printf 'Disposable folder for manual removal: %s\n' "$test_dir"
else
  printf 'Stop: identify the exact original test folder first.\n'
fi
```

Leave the folder, then use your file manager to remove only that printed disposable folder after checking its contents. Do not delete another test folder or the shared `.portable-ai-bus` directory. If any test process remains, resolve that first and leave the files in place.
