# Testing

How to check a build of the bus, and how to check that it is installed and working in a project. For setting it up, see the [README](README.md).

## Which check do I need?

| You want to know | Run | Where |
|---|---|---|
| Did my change break anything? | `npm run check` | copy of this repository |
| Does the extension work in VS Code? | `npm run test:vscode` | copy of this repository |
| May I hand this build to others? | `npm run check:release` | copy of this repository |
| Is the bus in my project healthy? | `mailbox.js doctor` | your project |
| Does an assistant really answer? | a short test message | your project |
| Are the installed files the right ones? | `overlay-verify.js` | copy of this repository |

## Check a build

You need Node.js 22 or newer and Git.

```bash
npm ci
npm run check
```

`npm ci` installs exactly the versions in the lock file. `npm run check` then does three things: it compiles the code, runs all automatic tests and asks npm for known security problems in the libraries.

**Good result:** the test summary says `fail 0`, npm reports no problem rated high or critical, and the command ends with exit code 0. Skipped tests are normal, see [below](#what-is-skipped-where).

The tests use temporary folders and small stand-ins. They start no real assistant, need no sign-in and use no microphone. The security check needs the internet.

| Command | What it covers |
|---|---|
| `npm test` | Compile and automatic tests |
| `npm run check` | The same, plus the security check |
| `npm run test:vscode:source` | A real VS Code with the extension from this folder |
| `npm run test:vscode:vsix` | Builds the `.vsix`, installs it in an empty VS Code profile and tests that |
| `npm run test:vscode` | Both VS Code tests |
| `npm run test:release` | `npm test` and the `.vsix` test |
| `npm run check:release` | `npm run check` and both VS Code tests. The fullest check |

`npm test` alone never opens VS Code, so don't take it as proof that the extension works.

To run one test file, compile first. Otherwise you test the old build:

```bash
npm run compile
node --test tests/mailbox.test.js
```

## Check the extension

```bash
npm run test:vscode
```

This opens a VS Code window and closes it again. It uses the program named in `VSCODE_EXECUTABLE_PATH`, or on Windows your installed VS Code, and otherwise downloads one. Your own profile and extensions are not used.

It sets up two test projects, starts and stops the server, suspends, resumes and removes the bus, and checks that files it doesn't own stay as they are. Everything it made is deleted at the end.

**Good result:** the line `Portable AI Bus VS Code integration smoke passed.` appears once for each of the two tests, and the exit code is 0. Exit code 124 means that the time ran out, 125 that cleaning up failed.

On Linux without a screen, use `xvfb-run -a npm run test:vscode`.

To build a `.vsix` file and check that it has everything it needs to run, and nothing that isn't in Git:

```bash
npm run package
```

**Good result:** `has every part it needs, and no file that isn't in Git`. Otherwise it names each file. `node scripts/check-vsix.js` checks the file of the present version once more.

To try your changes by hand, open this repository in VS Code and press F5. Use an empty test project in the new window.

## How long it takes

`npm run check` has no time limit of its own. Plan for 10 to 15 minutes on a Windows computer. The long queue tests in one file (`queue-transport.test.js`) take about ten minutes of that, so don't stop it because nothing seems to happen. After compiling, the VS Code tests are stopped after 3 minutes for the source and 4 minutes for the `.vsix`. A download of VS Code counts towards that, so run the test again if the first try ran out of time.

## What is skipped where

The test summary counts skipped tests, and each one gives its reason.

| Where | What is skipped |
|---|---|
| Linux and macOS | 21 tests that need Windows: how worker programs are started and ended there, one mailbox test, and two for the Skyrim tools |
| Windows without the right to make links | Some tests that need folder or file links |
| Everywhere | One comparison with old builds, unless `PAB_FROZEN_BINS` names them |

So a good result on Linux says little about background workers on Windows. Run the check on Windows too before you hand out a build.

On GitHub, `npm run check` and the `.vsix` check are set up for Windows, Ubuntu and macOS, for each pull request to `main`, each push to `main` or to a branch of an assistant (`codex/`, `claude/`, `grok/`), once a week and on demand. The VS Code tests are set up for Ubuntu only, once a week, on demand, or for a pull request with the label `vscode-tier`. macOS runs the automatic checks, not the VS Code integration tier; that is not proof of real use on a Mac.

## Check an installation

> **Tell your assistant:** "Check whether the bus in this project is healthy. Change nothing. Explain what you find in plain words."

Run these in your project folder.

**1. Are the stored files in order?** This works with or without a running bus.

```bash
node .ai-bus/bin/mailbox.js doctor
```

Good: `"ok": true` and an empty `problems` list. A warning is not an error. If a lock file is named, make sure that no bus program is running before you remove that one file.

**2. Are server and workers running?**

```bash
node .ai-bus/scripts/bus-tick.js --root . --health-json
```

Good: each worker that you started is listed with a `pid`. That shows only that the program runs. For the server, `node .ai-bus/bin/worker-client.js status --root . --seat claude` must answer. Without VS Code, take the script from the `scripts` folder of your copy of this repository.

**3. Does an assistant answer?** Do this only when nobody has other work on the bus, because the test message passes the turn to that assistant. It uses a little of its account. If you use another chat window than Claude, change the names, and pick a word of your own.

```bash
node .ai-bus/bin/mailbox.js send --from claude --to codex --kind task --subject "Test" --body "Reply with: ready, maple 42. Change nothing."
node .ai-bus/bin/mailbox.js inbox --for claude
```

Good: after a while, the second command shows an answer from `codex` with exactly your word. A receipt or an older reply doesn't count. This shows that the worker can answer now, not which account it uses. If none comes, read `.ai-bus/runtime/brain-codex.log`.

**4. Are the installed files the right ones?** This works after an update with `install-bin.js`. It needs a clean, compiled copy of this repository at the same commit, and runs there:

```bash
node scripts/overlay-verify.js --root path/to/project --commit FULL_SHA --source .
```

Good: `"ok": true`. Otherwise `failures` names each file that differs. It doesn't check `brains`, `providers`, `templates` and `docs`. See [distribution](docs/DISTRIBUTION.md).

**5. In VS Code:** **Portable AI Bus: Show Server and Workers** shows the server and the workers.

## Before you hand out a build

1. `npm run check` is good on Windows, and on Linux if people use it there.
2. `npm run test:vscode:vsix` is good.
3. `node scripts/publication-check.js` finds no private data, also with `--since origin/main` before a push.
4. The new `.vsix` starts the bus in a test project, and an assistant answers there.
