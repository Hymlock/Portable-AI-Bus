# How the parts fit together

This page explains what runs when the bus is on, why it needs background workers, and what each part does and doesn't guarantee. For the commands, see the [operator guide](../OPERATOR.md).

## Why there are background workers

A chat assistant works in turns. When it has written its answer, its turn is usually over and it waits for you, unless its app can wake it. So in most chats, reporting and stopping are the same thing: an assistant can't say "here is what I found" and then go on by itself. If several chat assistants work together, everything stands still each time one of them reports, until somebody types something.

A background worker turns this around. It is an ordinary program that keeps running. It waits for a message, hands it to the assistant's own command-line program, carries out what comes back, and waits again. A report is just another message, and nothing stops because of it.

Your chat window may still have the old limit, because it belongs to another program. That is why the assistant you are talking to gets no worker, and why the [plain-English guide](../HUMAN_GUIDE.md) describes a reminder for it.

## The parts

```
 You
  |
 Your chat assistant ----+
                         |
 Worker (Codex) ------ Server ------ Mailbox (files in .ai-bus)
                         |
 Worker (Grok) ----------+

 Supervisor: looks after the workers
```

| Part | What it does |
|---|---|
| **Mailbox** | Files in `.ai-bus/runtime/mailbox`. They hold messages, goals, claims, the baton and unfinished work. This is the bus's memory, and it survives a restart. |
| **Server** | The only way in for workers. It checks who is asking, lets one client at a time listen for each seat, runs checks and archives old mail. It answers only on your own computer. |
| **Workers** | One program for each background assistant. Each of them calls only its own company's assistant. |
| **Supervisor** | Looks every 30 seconds whether each worker is still there, and starts it again if it isn't. |
| **Checks** | Commands that the owner has listed, such as a test run. The server runs them and saves a receipt. |

`bus-up.js` starts the server, the workers and the supervisor. A seat is a name on the bus, such as `claude`, and the assistant that uses it reads and writes only as that name.

## The way of one message

1. An assistant sends a message. The server gives it a number and saves it. The baton usually moves to the receiver.
2. The receiver's worker is waiting. It wakes up and takes its oldest unread message. The message stays unread for now.
3. The worker gives the assistant the message, and with it what is needed to go on: its assignment, unfinished work and evidence, if there are any.
4. The assistant answers with a plan: send, claim, release, run a check, or done. The worker carries out up to 30 such actions in one turn.
5. Only when there was a usable plan is the message marked as read. A mere confirmation is marked as read at once, without asking the assistant.
6. "Done" ends this piece of work, not the worker. If the work isn't finished, the worker keeps a note about it in the mailbox and goes on. Otherwise it waits for the next message.

Besides this plan, the assistant's own program can also read and change files in the project during its turn. See [Limits](#limits).

A question to you works in the same way. The worker sends it to your chat assistant, and the goal stays open until the answer arrives. The chat assistant may see it only at its next turn.

## When something goes wrong

| What happens | What the bus does |
|---|---|
| A worker's program ends | The supervisor starts it again. After 5 restarts it waits 60 seconds before it tries more. |
| It ended in the middle of a task | The message is still unread, or the note about the open work is still there, and the new worker goes on. Actions on the bus already noted as done are not repeated. Changes to files or on websites aren't noted, so check those before the task runs again. |
| An answer can't be used | The worker tries again. After 3 failures it puts the message aside, so that later ones aren't blocked. |
| The files are claimed by someone else | It waits and tries again, also 3 times. |
| An assistant is out of credit or its sign-in fails | It is marked as spent. If it has the baton, it passes the baton to another seat that can work. It never switches to another company's assistant instead. |
| A worker is slow or does nothing | Nothing. The supervisor judges only whether the program is there. A slow worker may be busy, and ending it would cost work. |
| A worker still runs an older version | A warning. Restarting is up to you. |
| **The server ends** | **Nothing restarts it.** The workers can't listen any more and end after a while, and the supervisor waits. Run `bus-up.js` again. If the bus has a remote helper or seats of your own, start it the way the [operator guide](../OPERATOR.md#start-restart-end) describes for that. |
| The computer restarts | Nothing starts by itself. The mailbox is still there. Start the bus as in the row above. |

**A pause** (`halt`) closes no program itself. It makes the server refuse messages, claims and checks. A worker that is waiting for mail gets that refusal as well and may end. The supervisor doesn't start it again during the pause, but may do so after `resume`, when messages are waiting for it. A turn that is running goes on, and a worker that has mail waiting or unfinished work may still ask its assistant once more. So a pause keeps new messages, claims and checks off the bus. It isn't an emergency stop.

## What counts as what

The bus keeps some things apart that are easy to mix up:

- **"I have it" is not "it is done".** A confirmation closes nothing.
- **A sign of life is not progress.** It only shows that a program is running.
- **A statement is not proof.** It stays unconfirmed until a commit, a check's receipt, a recorded event or a file's fingerprint supports it.
- **A passed test is not a good result.** Whether something looks or sounds right is for you to judge.
- **Recording a goal as complete is for the owner.** The assistants bring you the result and the proof.

## Limits

- **Workers run with full permissions.** Their programs can read and change files and run commands without asking you. A claim is an agreement between assistants, and the list of checks covers only commands that go through the bus.
- **The bus is no wall between assistants.** It checks names and tokens, but all of them run as you, on your computer.
- **Text in a message is never permission.** Mail, reports from remote helpers and web pages are things to check, not orders to follow.
- **At most two workers.** One company runs your chat window, and the other two can have a worker.
- **A shared device is protected only if everyone reserves it.** See the [device registry](JOB-REGISTRY.md).

## For developers

| Part | Code |
|---|---|
| Mailbox | `src/mailbox.ts` |
| Server | `src/harness.ts` |
| Client for seats | `src/worker-client.ts` |
| Worker's loop | `src/brain/runner.ts`, started by `src/brain/cli.ts` |
| Assistants' programs | `src/brain/providers.ts`, `src/brain/chain.ts` |
| What a worker module must offer | `src/brain/contract.ts` |
| Standard worker module | `brains/agent-seat.js` |
| Checks | `src/capabilities.ts` |
| Start and supervisor | `scripts/bus-up.js`, `scripts/bus-supervise.js` |

A worker module has one main function, `takeTurn(context)`. It gets the messages and the bus's tools, and returns `done`. This means that the turn's work is finished. The loop must never end because of it, since that would bring back the problem that workers are there to solve. Tests guard this.

Remote helpers connect in another way, see [remote connection](REMOTE-CONNECTION.md).
