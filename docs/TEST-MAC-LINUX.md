# Test the bus on a Mac or on Linux in 15 minutes

Thank you for helping. You don't need Claude, Codex, Grok or any other paid assistant, and nothing here costs money. The names "claude" and "codex" below are only names. A small test program answers in their place.

Everything happens in one new folder, `bus-test`, in your home folder. At the end you delete it. The bus also makes a folder `.portable-ai-bus` beside it for its keys. If you already use the bus, leave that folder alone.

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
mkdir ~/bus-test && mkdir ~/"bus-test/my project" && cd ~/bus-test
```

Nothing appears. Stay in this folder for all steps. If you see "File exists", you already have a folder with this name. Then stop, because the last step deletes `bus-test`. Give your own folder another name first.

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

**10. Let it crash, and start it again**

```bash
pkill -KILL -f "bus-test/my project"
```

Nothing appears. Then do step 5 once more. You should see the same three lines with `started`, and no line with "FAILED".

**11. End it**

```bash
node bus/scripts/bus-restart.js --root "my project" --stop-only
```

**12. Check that nothing is left**

```bash
ps -ww -eo args= | grep -c "[b]us-test/my project"
```

You should see `0`.

## Report

Please report good results too. Do this before you delete the folder:

```bash
(node -v; uname -srm; sw_vers -productVersion 2>/dev/null || grep PRETTY_NAME </etc/os-release; git -C bus log -1 --format=%h; tail -n 15 "my project/.ai-bus/runtime/"*.log) 2>&1 | sed -e "s#$HOME#HOME#g" -e "s#$(id -un)#USER#g" > report.txt; cat report.txt
```

This shows your version of Node.js and of the system, the version of the bus, and the last lines of its logs. It replaces your user name and your home folder. The logs hold only what happened in this test. **Read it before you send it.** If you see anything private, take it out.

If step 3 or 4 failed, there are no logs yet. Then add the last 20 lines from the terminal, and replace your name in them.

Open a new issue at https://github.com/Hymlock/Portable-AI-Bus/issues, choose "Test on Mac or Linux" and paste the report.

## Clean up

After step 12 shows `0`:

```bash
rm -rf ~/bus-test
```

If it doesn't show `0`, restart the computer first.
