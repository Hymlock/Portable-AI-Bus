# Portable AI Bus

Portable AI Bus lets different AI assistants work together on one project on your computer. Any assistant that can run commands on your computer can take part, and you can add more later.
They leave each other saved messages, reserve the files they are editing and keep proof of what was really done.
You talk to one of them in its own chat window. The bus can also run Claude, Codex and Grok in the background, where they wake up when a message arrives. You can also use the bus with only one assistant. Then it keeps the goals, the notes and the proof between your chats, but nobody else shares or checks the work.
You set the goal, you can pause the work at any time, and each assistant uses only its own company's account.
It is open source (MIT) and runs on Node.js. VS Code is optional. This page describes version 0.12.0.

**Ready to install?** On Windows, download the setup program from [Releases](https://github.com/Hymlock/Portable-AI-Bus/releases/latest) and see [how it works](#with-the-setup-program-windows). On a Mac or Linux, or to do it yourself, install it [with VS Code](#with-vs-code) or [without](#without-vs-code).

## Try it in a few minutes, without an assistant

You need only Git and Node.js 22 or newer. You play both assistants yourself, in a new folder, `bus-demo`, beside the bus. If you already have a folder with that name there, use another name in every line. Nothing is sent to an AI company.

```bash
git clone --branch v0.12.0 --depth 1 https://github.com/Hymlock/Portable-AI-Bus.git
cd Portable-AI-Bus
npm ci
npm run compile
mkdir ../bus-demo
node dist/mailbox.js init --root ../bus-demo --agents claude,codex
node dist/mailbox.js send --root ../bus-demo --from claude --to codex --kind task --subject "Login page" --body "Please check login.txt."
node dist/mailbox.js inbox --root ../bus-demo --for codex
```

The last command shows the message that Claude left for Codex. Now let both ask for the same file:

```bash
echo hello > ../bus-demo/login.txt
node dist/mailbox.js claim --root ../bus-demo --agent codex --paths login.txt --why "checking it"
node dist/mailbox.js claim --root ../bus-demo --agent claude --paths login.txt --why "editing it"
```

The bus refuses the second request with an error, because "codex already holds login.txt". This is what should happen, and it is how two assistants keep out of each other's files. Delete the folder `bus-demo` when you are done.

## What has been tried

| System | Automatic tests | Real use with assistants |
|---|---|---|
| Windows | Yes | Yes, the bus is made and used on it |
| Linux (Ubuntu) | Set up, but many worker tests run only on Windows | Nobody has told us yet |
| Mac | The same | Nobody has told us yet |

**Do you have a Mac or Linux?** [This test](docs/TEST-MAC-LINUX.md) takes about 15 minutes, costs nothing and needs no assistant. "Everything worked" helps as much as a fault.

## What you need

- **Node.js 22 or newer**, also for workers started from VS Code. The automatic tests use version 24.
- **At least one signed-in assistant.** With two or three, they can share the work and check each other. With one, see [only one assistant](#only-one-assistant). Sign in to every assistant that you start: the bus doesn't look for the ones that are signed in.
- **VS Code 1.101 or newer**, only if you want the extension.
- **A chat window that can run commands on your computer**, such as Claude Code, Codex or Grok's own program. An assistant's website alone can't take part directly. The separate way for an assistant on another computer is a [remote helper](docs/REMOTE-HELPER.md).

| Assistant | Install | Sign in | Check |
|---|---|---|---|
| Claude | `npm install -g @anthropic-ai/claude-code` | `claude auth login` | `claude auth status --text` |
| Codex | The Codex extension for VS Code, or `npm install -g @openai/codex` | `codex login` | `codex login status` |
| Grok | `npm install -g @xai-official/grok` | `grok login` | `grok --version` (this shows only that it is installed) |

The bus finds Codex in both places, if npm uses its normal folder. After installing only the extension, sign in inside the extension, because `codex login` works only with the npm version. If a program is somewhere else, set the environment variable `CODEX_CLI_PATH` or `GROK_CLI_PATH` to its full path.

On Windows, type these commands in Command Prompt: press the Windows key, type `cmd` and press Enter. PowerShell may refuse the npm command shims when script execution is disabled.

If you use npm 12 or newer (`npm -v` shows it), install Claude with `npm install -g @anthropic-ai/claude-code --allow-scripts=@anthropic-ai/claude-code`. Otherwise its program isn't complete, and it says "claude native binary not installed".

You don't need an API key. Claude can also use one from Anthropic. Codex and Grok work only through their own command-line programs. See [provider sign-in](docs/AUTH.md).

## Install

Know this before you start:

- **Workers in the background change files and run programs without asking you.** They have the same rights as your account. Commit your project to Git first, or try the bus in a copy. The [guide for people](HUMAN_GUIDE.md) says more about that.
- **They use your own accounts** with Claude, Codex or Grok, so they count against the limits of your plan or your bill.
- **Messages are kept on your computer,** in the folder `.ai-bus`. Before updates, setup copies them into your Documents folder, in `Portable AI Bus backups`. Uninstalling the bus does not remove those backups. If OneDrive copies Documents, it copies these backups too. Each assistant sends what it reads to its own company. A remote helper, if you turn one on, gets its messages through GitHub.
- **You can take it out again.** [Remove](docs/DISTRIBUTION.md#remove) lists what is deleted and what stays.

On Windows, the setup program is the easiest way. On a Mac or Linux, or if you like to do it yourself, take one of the two ways below it. If you have VS Code, take the one with VS Code, even if you chat in another window. It also gives your assistants their instructions.

### With the setup program (Windows)

1. On this project's GitHub page, open [Releases](https://github.com/Hymlock/Portable-AI-Bus/releases/latest) and download `Portable-AI-Bus-Setup-0.12.0.exe`. To check that the file is complete and unchanged, open PowerShell in your download folder, type `Get-FileHash -Algorithm SHA256 .\Portable-AI-Bus-Setup-0.12.0.exe`, and compare the result with the one on the release page. Go on only if the two are the same. Windows may say that it doesn't know this program: choose "More info", then "Run anyway". If Smart App Control is on in Windows 11, it can block the file without that choice. Then use one of the other ways below.
2. Open the file. It checks your computer, then shows one list of everything you can add: the assistants, Git, VS Code, joint voice, kits for building your own programs, ComfyUI with example models for pictures, video and sound, and more. The C++ development kit can take an hour or more to install. What you already have is marked. Nothing is installed until you press Install.
3. The last page shows how to start the bus. The easiest way is to copy the short text there and paste it to your assistant.

You can let setup install what you ticked, or get a text for an assistant that you already use, so that it fits the install to your computer.

Setup puts the bus in a folder that you choose, for example `C:\Portable AI Bus`. Open it again from the Start menu to start or pause the bus, to add tools, to update, or to uninstall. Uninstalling asks what to remove. Your projects and their Git history always stay.

### With VS Code

Look on this project's GitHub page under "Releases" for a file whose name ends in `.vsix`. That file is the extension. Its name holds its version. If it is the version on this page, download it, open the Extensions view in VS Code, choose "Install from VSIX" in the menu with the three dots, and pick the file.

If there is no such file, or only an older one, make it yourself: press the green "Code" button on the same page, choose "Download ZIP" and unpack it. Open a terminal in the unpacked folder and type these two lines:

```bash
npm ci
npm run package
```

This makes the `.vsix` file in the same folder. Install it in VS Code as described above.

Open your project in VS Code, trust the folder, and run **Portable AI Bus: Initialize Workspace** from the Command Palette. This creates a `.ai-bus` folder and instruction files for the assistants. Instruction files that you wrote yourself are kept. Files that the bus made, and that nobody changed, can be updated.

Your project is now ready, but no assistant is working yet. The section "Start, restart and pause" below starts them with one command.

### Without VS Code

First add `.ai-bus/` to your project's `.gitignore`, because that folder holds private messages. Then get a copy of this repository: press the green "Code" button on its GitHub page, choose "Download ZIP" and unpack it. Open a terminal in the unpacked folder and type:

```bash
npm ci
npm run compile
node scripts/bus-up.js --root "path/to/your/project" --console claude --brains codex
```

`--console` is the assistant that you chat with. `--brains` names the others that you have signed in to: one or two, separated by a comma. If you have no other, write `none`.

This prepares the project and starts the bus in one step. It doesn't create the instruction files, so tell the assistant in your chat window to use the bus in this project.

If you installed without VS Code, type the later commands in the folder where you unpacked the bus, and change two things: leave out `.ai-bus/` in front of `scripts`, and write your project's folder instead of the dot after `--root`. For example, `node .ai-bus/scripts/bus-restart.js --root . --console claude` becomes `node scripts/bus-restart.js --root "path/to/your/project" --console claude`. Commands that contain `.ai-bus/bin` stay as they are, and you type those in your project's folder.

## Start, restart and pause

Run these in your project folder. `--console` names the assistant whose chat window you are using: `claude`, `codex` or `grok`.

```bash
node .ai-bus/scripts/bus-up.js --root . --console claude --brains codex
```

`--brains` names your other assistants, the ones that work in the background: one or two, separated by a comma, for example `codex,grok`. Name only those that you have signed in to. If you leave it out, the bus starts both of the others. Don't list the assistant you are chatting with, because the bus refuses that.

This starts the local server, a background worker for each assistant that you named, and a supervisor that starts a worker again if it stops unexpectedly. Running it again keeps the programs that already run, and it adds the assistants that you name to the list on the bus. All others stay on it, a remote helper too.

**Did it work?** Wait half a minute and type:

```bash
node .ai-bus/scripts/bus-tick.js --root . --seat claude --once
```

If the line contains `brains:codex`, the worker is running. Whether Codex is signed in shows with its first answer.

Restarting doesn't install anything. To update, first end the running parts of the bus, because they still use the old files. Then install the new version, as [distribution](docs/DISTRIBUTION.md) describes, and start the bus with the same options as before.

If nothing was updated and you only want to restart it:

```bash
node .ai-bus/scripts/bus-restart.js --root . --console claude --brains codex
```

To pause the work and continue later:

```bash
node .ai-bus/bin/mailbox.js halt --reason "Pause for review"
node .ai-bus/bin/mailbox.js resume
```

While the bus is paused, it refuses the assistants' messages, reservations and checks. It doesn't interrupt a running task. A worker with nothing to do may end the next time it waits. The supervisor doesn't start it again during the pause. It doesn't block the owner's own commands on this computer. If the assistant whose turn it is still has unread mail, the pause is refused. Add `--force` to pause anyway.

## Give it a first task

This example needs a second assistant. If you have only one, go to the next section.

Write this to the assistant in your chat window. Here it is Claude, and Codex works in the background:

> Use Portable AI Bus in this project. Ask Codex to reply with the words: ready, maple 42. Codex should change nothing. Wait for the answer and show it to me.

Codex needs a minute or more. If Claude stops before the answer is there, write: "Please check the bus." A chat window can't wake up by itself. If you installed without VS Code, add to the first message: "Your seat is claude. The commands are in `node .ai-bus/bin/worker-client.js`."

When you see `ready, maple 42`, the two can work together. Then give real work in the same way. These are the commands behind it, if you want to type them yourself:

```bash
node .ai-bus/bin/mailbox.js goal --statement "Add a dark mode" --done-when "Tests pass and the settings page has a switch"
node .ai-bus/bin/mailbox.js send --from claude --to codex --kind task --subject "Add the switch" --body "Reserve the settings page first. Report what you changed and tested."
node .ai-bus/bin/mailbox.js inbox --for claude
```

Run the last command again until it shows a message marked `codex -> claude` that answers you. A message marked `[ack]` is only a receipt.

A worker's log is in `.ai-bus/runtime`, for example `brain-codex.log`.

## Only one assistant

Start the bus without workers:

```bash
node .ai-bus/scripts/bus-up.js --root . --console claude --brains none
```

Then tell your assistant what you want, and add: "You may run the goal command of the bus for me. Write down there what you finish, with proof, and leave a note about what is still open." In a new chat, say: "Read the bus and go on."

Nobody works in the background, and nobody else checks the result. So look at it yourself before you call a goal done. A job for a specialist waits until you have a second assistant, because nobody can review their own work.

When you add a second assistant, sign in to it and start the bus with its name after `--brains`. Everything that was saved stays.

## What it can do

**On** means that it works once the bus is running. **Optional** means that you start it when you want it. **Off until you turn it on** means that it is included but does nothing until you, the owner of the project, set it up. The guide linked beside it shows how.

### Work together

- **Mail (on).** Messages are numbered and saved, so they survive a restart. Each assistant can hold 200 unread messages unless you change that number, and old mail that has been handled can be archived. See the [operator guide](OPERATOR.md).
- **Claims (on).** An assistant reserves files before it edits them, and an overlapping reservation is refused. A claim is an agreement, not a lock on the file. See the [operator guide](OPERATOR.md).
- **Baton (on).** The baton shows whose turn it is. It usually moves with each message, and you can hand it to someone else if work gets stuck. See the [operator guide](OPERATOR.md).
- **Goals (on).** A goal says what you want and how to tell that it is done. When the owner records it as complete, the bus pauses so that you can look, unless you have turned that off. See the [plain-English guide](HUMAN_GUIDE.md).

### Prove what was done

- **Evidence (on).** A recorded statement counts as unconfirmed until a commit, a test run, a recorded event or a file's fingerprint has been checked against it. A fingerprint proves that a file is the same one, not that it is good. See [file evidence](docs/ARTIFACT-EVIDENCE.md).
- **Checks (on).** Assistants can run only the commands you list in `.ai-bus/capabilities.json`, each with a time limit and a saved receipt. This covers commands run through the bus, not everything an assistant's own program may do. See the [operator guide](OPERATOR.md).
- **Outcome check (optional).** A read-only report shows work that is stalled or not proven. See [outcome check](docs/OUTCOME-EVAL.md).

### Keep work moving in the background

- **Background workers (on).** They wake up on mail, do the work and report back, without a chat window. See [how the parts fit together](docs/PRODUCTION-HARNESS.md).
- **Supervisor (on).** It starts a worker again that has stopped unexpectedly. It leaves a worker alone that is only idle or has used up its allowance. If a worker stops again and again, it waits longer between tries and reports it. See [how the parts fit together](docs/PRODUCTION-HARNESS.md).
- **Reminder for your chat window (optional).** Your own chat stops after each answer. `node .ai-bus/scripts/bus-tick.js --root . --seat claude` (or `codex`, `grok`) prints a status line every four minutes, and a chat program that can watch such output can use it to continue. A screen reader may read each line aloud, so let it run in a window that you don't have open. See the [plain-English guide](HUMAN_GUIDE.md).

### Get help from elsewhere

- **Remote helpers (off until you turn it on).** An assistant that runs in the cloud can take part through one private GitHub issue or pull request. Its answers come back as ordinary mail. Start with [remote connection](docs/REMOTE-CONNECTION.md) and [one-time activation](docs/RELAY-ACTIVATE.md).
- **Shared results (off until you turn it on).** The other assistants in the project can read an answer that a remote helper sent. See [shared results](docs/SHARED-RELAY-RESULTS.md).

### Specialists, talents, credits and demerits

- **Create a specialist.** Say "I need a specialist for this job". Your assistant asks a few questions, recommends searching online for a ready-made role, and shows you one proposal. After your one yes the specialist is created and hired, and the bus notes where the role came from. See [the walkthrough](HUMAN_GUIDE.md#create-and-hire-a-specialist).
- **Specialists (off until you add or hire one).** A specialist is a named reviewer role with its own approved memory for one project. It gives advice and gets no extra permissions. See [specialists](docs/PROJECT-SPECIALISTS.md).
- **Talents (off until you add one).** The talent directory lets you use a good specialist again in another project, and playbooks carry over approved lessons without the first project's private notes. See the [talent directory](docs/TALENT-DIRECTORY.md) and [playbooks](docs/TALENT-PLAYBOOKS.md).
- **Credits and demerits (off until your first hire).** Specialists earn virtual points for proven work. They can get demerits for poor work that they could have avoided, and a demerit always comes with a lesson. Hiring your first specialist turns both on. If you have already made a choice, including "off", it stays as it is, and you can also turn them on or off yourself. The points are not money and give no rights. See [credits and demerits](docs/REWARD-ACCOUNTS.md).

### Hire a specialist for a job

New in version 0.8.0. Ask your assistant to hire a specialist from your talent directory, and one confirmed command sets everything up: the role in this project, the lessons you have approved for it, its account for credits and demerits, and the job itself. A new specialist starts without any private notes from other projects. The first hire also turns on credits and demerits, unless you have already made a choice about them. A choice you made, including "off", stays as it is.

When the work is ready, the assistant that made it hands over the exact file. The bus then asks another assistant to review it. Nobody can review their own work. The reviewer gives a judgement and one lesson for next time. If credits and demerits are on, the work can also earn points or a demerit. If nobody suitable is available, the job waits.

Hiring starts no model and costs nothing by itself. See [specialists](docs/PROJECT-SPECIALISTS.md).

### Use the tools you already have

- **Shared devices (optional).** Projects can take turns with one device, such as a graphics card, if all of them reserve it. See the [device registry](docs/JOB-REGISTRY.md).
- **Tools catalog (on).** `node .ai-bus/bin/tool-catalog.js --root .` lists the programs it finds on your computer. It installs and starts nothing.
- **Skyrim plugin tools (optional).** The bus can build and test SKSE plugins with a development kit that you supply. See [distribution](docs/DISTRIBUTION.md).

## Joint voice

**Joint voice works only on Windows and only in English.** On a Mac or on Linux you can still talk with one voice assistant at a time: mute or end the other calls yourself. The rest of the bus doesn't need joint voice.

Joint voice lets you talk with several voice assistants at the same time and hear one answer at a time. Each assistant keeps its own call, its own voice and its own program, and the bus decides which of them you hear. Name an assistant to hear only that one. If you name nobody, the ones chosen in the settings answer in turn. Say "stop" and all of them are silent until you speak again.

It is off until the owner writes its settings and names the one assistant that may start it. Then say "Activate joint voice" to that assistant, and "End joint voice" to finish. It stays on for as long as you use it, and ends by itself after an hour in which you haven't named an assistant and none has answered.

When it starts, the bus sends the rules of the call to each assistant that the settings name for this, and `status` shows whether that assistant has confirmed them. It can't wake an assistant that isn't reading its mail, so you may have to tell that one to check.

It needs Python with `faster-whisper` and a speech model already on the computer. Headphones are strongly recommended: through speakers, the microphone can pick up the assistants' voices and take them for yours, which can wake the wrong assistant or keep joint voice from ever going quiet. We haven't tested it with speakers. Two assistants that share one program can't be silenced separately. The bus turns your speech into text on your computer and doesn't save it. If you let the bus send the assistants their call rules, it asks them to post their spoken answers as bus messages; this depends on each assistant following the rules. Every assistant with an open call still hears you and handles your speech by its own company's rules, and an answer that you don't hear still uses up its allowance. See [joint voice](docs/JOINT-VOICE.md).

## Settings in VS Code

All names start with `portableAiBus.`

| Setting | Default | What it does |
|---|---|---|
| `providers` | empty | Which assistants get instruction files. Empty means detect them. |
| `workflow.plannerSeat` | `claude` | Who plans |
| `workflow.implementerSeat` | `codex` | Who does the work |
| `workflow.reviewerSeat` | `claude` | Who reviews |
| `instructionsFile` | `.ai-bus/HUMAN_GUIDE.md` | Which file Open Human Instructions opens |
| `showStatusBar` | on | Show the phase and unread mail in the status bar |
| `autoInitializeOnOpen` | off | Ask whether to set up a project when you open it |
| `stageTasksJson` | off | Add VS Code tasks if the project has none |
| `stageCompatibilityWrappers` | off | Add old Windows helper files. Leave this off. |
| `harness.port` | `0` | Port of the local server. 0 picks a free one. |
| `harness.autoStart` | off | Start the local server with VS Code |
| `reminders.intervalSeconds` | `15` | How often to look for new mail |
| `reminders.notifyUnread` | on | Tell you about new mail |
| `reminders.notifyStaleWorkers` | on | Tell you when a worker goes quiet |
| `languageModelWorker.enabled` | off | Allow a short worker that uses a VS Code model |
| `languageModelWorker.vendor`, `.modelId` | empty | Which model it uses. Empty means ask. |
| `languageModelWorker.maxTurns` | `8` | How long it may run, in turns |
| `languageModelWorker.allowedTools` | 8 bus tools | What it may use |

## Limits

- **Assistants.** Any assistant can have a seat, which is its own place on the bus with its own mailbox. You can add seats. An assistant takes part in one of two ways:
  - **In its own window.** You open the assistant's app yourself, and it reads its mail when you ask it to. This is the way for every other assistant, as long as it can run the bus's commands on your computer. The bus sets no fixed number of them.
  - **In the background, without a window.** The bus can run the command line versions of Claude, Codex and Grok by itself, with no app open, if they are installed and signed in. They then answer their mail on their own. At most two of them run at the same time.
- **Systems.** Windows is the main system. See [what has been tried](#what-has-been-tried).
- **Permissions.** Background workers have the same rights as your account on the computer, and they don't ask before they change files or run programs. Keep your work in Git.
- **A pause doesn't stop running work.** To end the bus, use `bus-down.js`, see the [operator guide](OPERATOR.md). `halt` refuses the assistants' new messages, claims and checks. It doesn't stop running tasks: a worker in the middle of one finishes that step, and begins nothing new before you continue. A worker with nothing to do may end the next time it waits. The supervisor doesn't start it again during the pause, but may do so after `resume`, when messages are waiting for it. The server and the supervisor keep running.
- **Your chat window.** The bus can't wake another company's chat window by itself.
- **Remote wake-ups.** A direct link that lets a provider wake a remote helper is not included. The computer that hosts the bus must supply it, or someone checks by hand.
- **Trust.** The bus coordinates assistants that cooperate. It doesn't protect them from each other.

## All pages

| Page | For |
|---|---|
| [HUMAN_GUIDE.md](HUMAN_GUIDE.md) | Using the bus, in plain English |
| [OPERATOR.md](OPERATOR.md) | All commands, and what to do when something is stuck |
| [TESTING.md](TESTING.md) | Checking a build or an installation |
| [Provider sign-in](docs/AUTH.md) | Signing in to Claude, Codex and Grok |
| [Distribution](docs/DISTRIBUTION.md) | Building, updating and removing |
| [How the parts work together](docs/PRODUCTION-HARNESS.md) | Server, workers, supervisor and checks together |
| [Background workers](docs/LOOP_ARCHITECTURE.md) | Why background workers exist |
| [File evidence](docs/ARTIFACT-EVIDENCE.md) | Proof for files |
| [Outcome check](docs/OUTCOME-EVAL.md) | Finding stalled or unproven work |
| [Device registry](docs/JOB-REGISTRY.md) | Sharing a device between projects |
| [Specialists](docs/PROJECT-SPECIALISTS.md) | Named reviewer roles |
| [Talent directory](docs/TALENT-DIRECTORY.md) | Using a specialist in several projects |
| [Playbooks](docs/TALENT-PLAYBOOKS.md) | Lessons that carry over |
| [Credits and demerits](docs/REWARD-ACCOUNTS.md) | Virtual points for specialists |
| [Joint voice](docs/JOINT-VOICE.md) | Several voice assistants on one call |
| [Connect a remote helper](docs/REMOTE-HELPER.md) | Connecting, trying and ending a remote helper, for the owner |
| [Remote connection](docs/REMOTE-CONNECTION.md) | Planning a remote helper |
| [One-time activation](docs/RELAY-ACTIVATE.md) | Activating a remote helper once |
| [Sending work](docs/RELAY-DISPATCH.md) | Who may send it work |
| [Remote relay](docs/REMOTE-RELAY.md) | How the private GitHub mailbox works |
| [Relay sign-in](docs/REMOTE-RELAY-TOKEN.md) | Its GitHub App sign-in |
| [Remote host](docs/REMOTE-HOST.md) | Keeping a remote helper connected |
| [Shared results](docs/SHARED-RELAY-RESULTS.md) | Sharing its answers in the project |
| [Provenance](docs/PROVENANCE.md) | Where the design comes from, and licenses |

## Work on the bus itself

```bash
npm ci
npm test
```

Please report problems on this repository's Issues page. The license is [MIT](LICENSE).

