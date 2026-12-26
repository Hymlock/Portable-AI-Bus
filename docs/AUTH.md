# Signing in to Claude, Codex and Grok

> **Tell your assistant:** "Install Codex for me and tell me how to sign in."

You sign in yourself, in your browser. Never type a password into a chat. How an assistant then gets onto the bus is in [Set up your assistants](../README.md#set-up-your-assistants).

The bus has no account of its own. Each background worker starts its company's own program on your computer, and that program uses the sign-in you made there. You sign in once for each assistant, in a normal terminal.

You don't need an API key. If you do have one set, read [API keys can cost extra](#api-keys-can-cost-extra) first.

## Sign in

| Assistant | Sign in | Check | Sign out |
|---|---|---|---|
| Claude | `claude auth login` | `claude auth status --text` | `claude auth logout` |
| Codex | `codex login` | `codex login status` | `codex logout` |
| Grok | `grok login` | send a test message, see below | `grok logout` |

You need this only for assistants that work in the background. The one in your chat window uses that window's own sign-in.

**The real test is a message.** When a worker starts, the bus says whether Claude or Codex is signed in. Grok can't be asked. Whether an answer really comes shows only with the first message. [Testing](../TESTING.md#check-an-installation) has one that you can send.

## What the bus looks for

It takes the first program that it finds, in this order.

**Claude**

1. On Windows: `claude.exe` in npm's own folder, then `claude.exe`, `claude.cmd` or `claude.bat` in npm's program folder and in the folders of `PATH`
2. On Linux and macOS: `claude` in `PATH`

**Codex**

1. The file named in `CODEX_CLI_PATH`
2. `codex.exe` on Windows, otherwise `codex`, in the folders of `PATH`
3. The program inside the Codex extension of VS Code, newest first by name

On Windows, npm may install Codex without a `codex.exe` in `PATH`. If the worker isn't found, set `CODEX_CLI_PATH` to the full path of the program.

**Grok**

1. The file named in `GROK_CLI_PATH`
2. `bin` in the folder named in `GROK_HOME`, or in `.grok` in your home folder
3. `grok.exe` on Windows, otherwise `grok`, in the folders of `PATH`

The programs get the settings of the terminal in which you started the bus. If you change an environment variable, restart the bus from a new terminal.

## Which sign-in is used

**Codex and Grok** have one way only: their own program. If it can't sign in or has no credit left, the worker does no more work until that is solved. It may keep running and waiting.

**Claude** has three, tried in this order. All of them belong to Anthropic.

| | Way | Uses |
|---|---|---|
| 1 | `cli` | The Claude Code program with your sign-in |
| 2 | `oauth` | Anthropic's programming library, if it is installed, with whatever sign-in that library finds by itself. That can be a profile made with `ant auth login`, but also a key that is set |
| 3 | `api` | The same library, with the key in `ANTHROPIC_API_KEY` |

The bus goes to the next one if a way fails, whatever the reason. If it is only asked to slow down, it waits and tries the same way twice more first. You need only the first. Ways 2 and 3 can write messages and use the bus, but they can't open or change your files.

`PORTABLE_AI_BUS_PROVIDER_CHAIN` changes the order or leaves ways out, for example `cli` alone. It applies to **every** worker that you start with it, and a worker refuses to start if the list names another company. So use it only when Claude is your only background worker.

## API keys can cost extra

> **Tell your assistant:** "Check for API keys where you start the bus. Tell me only their names. Never show the keys."

A key is usually paid by use, on top of a subscription. Which sign-in a program prefers is up to its company and can change, so check its own settings if you are unsure.

| If this is set where you start the bus | Then |
|---|---|
| `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` | Claude Code may use it **instead of your subscription** when a program starts it, as the bus does, and that can cost extra. It doesn't ask. |
| `CODEX_API_KEY` | The bus passes it on to Codex, which may use it instead of your saved sign-in |
| `XAI_API_KEY` | Grok uses it only if you aren't signed in |

To use only your subscriptions, start the bus from a terminal in which none of them is set. To look:

```bash
env | cut -d= -f1 | grep -E "ANTHROPIC|CODEX|XAI"
```

In PowerShell: `Get-ChildItem Env: | Where-Object Name -match 'ANTHROPIC|CODEX|XAI' | Select-Object Name`. Both show only the names, not the keys.

## What the bus never does

- **It never asks you for a password or key,** and it never signs you in or out.
- **It doesn't open the files in which Claude Code, Codex and Grok keep their sign-in.** Only those programs do.
- **It doesn't put a sign-in into the project,** a message or an answer.
- **It never lets one assistant use another company's account.** If Grok is out of credit, Grok's work stops, and nobody else speaks in its name. This is a rule of the bus, not a wall: see the next two points.

Three things you should know:

- **Keys in the environment are visible to all workers.** Each program that the bus starts gets all environment variables, also those of the other companies.
- **Workers act as you.** Their programs run with full permissions, so they could read your files, sign-ins included. Use only assistants that you would trust with that.
- **Error messages are saved.** The first part of what a program says when it fails goes into its log in `.ai-bus/runtime`. Look through a log before you share it.

The bus's own tokens are something else. They are made new at every start, are valid only on your computer, and let each worker use only its own seat. A remote helper has its own sign-in at GitHub, see [relay sign-in](REMOTE-RELAY-TOKEN.md).

## When a sign-in stops working

> **Tell your assistant:** "Codex isn't signed in. Check it and tell me what to do."

The status line shows `NOT-SIGNED-IN` with the assistant's name, or `SPENT-SEAT` if it is out of credit. If the reason isn't clear, the log says more, for example `.ai-bus/runtime/brain-codex.log`.

1. Run the check from the first table.
2. Sign in again, or wait until your limit starts anew.
3. Send the worker a message. It uses the new sign-in by itself, and the mark goes away with its first answer. Messages that it couldn't handle meanwhile may have been put aside. Whoever sent such a message gets a report that begins with `NOT DONE`. The [operator guide](../OPERATOR.md#supervisor-and-brains) shows how to put them back.
4. If nothing happens, restart the bus.

A sign-in can also run out by date. Some versions of Claude Code show when, with `claude auth status --text`.
