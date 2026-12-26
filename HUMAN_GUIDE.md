# Your guide to Portable AI Bus

This guide is for the person who owns the project. It assumes that the bus is installed, as the [README](README.md) describes. How you connect your assistants is in [Set up your assistants](README.md#set-up-your-assistants). If you want every command and option, see the [operator guide](OPERATOR.md).

You don't have to type the commands here yourself. You can ask the assistant in your chat window to do it. The commands show what to ask for, and they let you check.

If you installed with Windows setup, open Portable AI Bus from Start or its desktop icon to start, pause or continue a project, check for updates under Your projects, add tools or uninstall.

You can write to your assistants in your own language, if they understand it. The commands, the file names and joint voice are in English.

## What the bus does for you

You tell one assistant what you want. It can hand parts of the work to the others, and they answer through the bus while you do something else. The bus remembers who asked for what, who is editing which files and what has been proved, even after a restart.

The assistants don't chat with each other. They send messages, like colleagues who use mail.

**Example:** You ask Claude for a new settings page. Claude asks Codex to build it and Grok to check it. When Grok finds a mistake, Codex gets the message and fixes it.

## Words you will see

- **Assistant:** Claude, Codex, Grok or another AI program.
- **Worker** (in commands: `brain`): an assistant that runs in the background, without a window.
- **Seat:** an assistant's own place on the bus, with its own mailbox.
- **Baton:** a sign that shows whose turn it is.
- **Claim:** an assistant reserves a file that it is working on, so that nobody else changes it.
- **Halt:** the command that pauses the bus. `resume` continues.
- **Supervisor:** a small program that starts a worker again if it stops unexpectedly.
- **Owner** (in commands: `operator`): you.

## Before you start: what the workers may do

> **Tell your assistant:** "Save my project in Git before anyone works in the background. Tell me what Git won't save."

This is the most important thing to know. **A background worker does not ask before it acts.** It has the same rights on your computer as your own account, because nobody is there to answer a question on the screen. It can change files and run programs, as you could. The list of allowed commands in the bus covers only what goes through the bus, not what an assistant's own program can do.

So please:

- keep your project in Git, and commit before you give out work, so that you can undo a change
- keep a backup of everything that isn't in Git
- keep the project on a drive of this computer, not on a network drive or in a folder that a cloud service copies, such as OneDrive, iCloud Drive or Dropbox
- don't start workers on a computer or in an account where that would be a risk

The rules of the bus, such as reserving files, help assistants that follow them. They don't lock anything.

## Start

> **Tell your assistant:** "Start the bus and connect to your seat. Nobody works in the background."
>
> **If you want a background worker:** "Start the bus with Codex in the background, and connect to your seat."

Open a terminal in your project folder and name the assistant you are chatting with:

```bash
node .ai-bus/scripts/bus-up.js --root . --console claude --brains none
```

Only if you requested Codex in the background, use this instead.

```bash
node .ai-bus/scripts/bus-up.js --root . --console claude --brains codex
```

`--brains` names the assistants that work in the background. Name only those that you have signed in to, for example `codex` or `codex,grok`. If you have no other assistant, write `--brains none`. The bus is then your assistant's notebook and its proof. If you use the bus from a copy of its repository, the [README](README.md) shows where this command is.

Wait half a minute, then use the command under "See what everyone is doing" to see who is working. After you restart your computer, start the bus again, because it doesn't start by itself. Messages, goal and reservations are still there, and a task that was cut off is tried again. Closing the chat window or the terminal doesn't end the workers: they go on, and their answers wait for you. Assistants that were already on the bus stay on its list, a remote helper too.

## Add an assistant

> **Tell your assistant:** "Add Codex to the bus in this project."

If you haven't said it, your assistant asks where Codex should work:

- **In its own window:** you see what it does, and it can ask you. You paste one text there. When Codex says that it's connected, tell your first assistant "Check mail."
- **In the background:** it wakes up by itself, and **it changes files and runs programs without asking you.** Only Claude, Codex and Grok can do this, two at most. First sign in to Codex. Let it finish its work and close its window.

Then your assistant tells you whether Codex answers. Nobody else has to stop working.

## Take an assistant out

> **Tell your assistant:** "Take Codex out of the bus."

Finish and save any work in the assistant's window and close it before removal. If Codex works in the background, it finishes its present task first. Then its place on the bus is gone, and nobody else has to stop. Your assistant shows you what Codex left unfinished. The messages and the history stay, and you can add Codex again later.

Should it only stop working in the background? Then say: "Codex should stop working in the background, but keep its place."

## Give a goal

> **Tell your assistant:** "You may set the goal on the bus for me: customers can export their orders as a file. It's done when the tests pass and I have opened an exported file. Codex builds it, you check it."

Only you set goals, so the words "you may" matter. A goal alone starts nobody, so say who does what. When it's reached, say: "The goal is done. Record it." The bus then pauses. For new work, say: "Continue the bus."

A good goal has two parts: what you want, and how anyone can tell that it is done.

The same goal as a command:

```bash
node .ai-bus/bin/mailbox.js goal --statement "Customers can export their orders" --done-when "Tests pass and the owner has opened an exported file"
```

Setting a goal alone starts nobody. The work starts when your assistant sends the others a message. A new goal replaces the old one and clears who was assigned to what. Old messages stay, so tell the others when they should drop earlier work.

When the goal is reached, you record it as the owner. The bus then pauses so that you can look at the result, unless you have turned that off:

```bash
node .ai-bus/bin/mailbox.js complete-goal --agent operator --summary "Export works, checked by the owner"
```

## See what everyone is doing

> **Tell your assistant:** "What is everybody on the bus doing, and is somebody waiting?"

*For the assistant:* use the status line below, the unread mail and the newest reports. Say who is really working, who has a task waiting, who has nothing to do, and what needs the owner. A connected seat alone doesn't prove that somebody works. Don't show the raw line.

```bash
node .ai-bus/scripts/bus-tick.js --root . --seat claude --once
```

This prints one line. You don't have to learn it. If it contains `HALTED`, `NOT-SIGNED-IN`, `SPENT-SEAT`, `DEAD-SEAT` or `DISK FULL`, something may need you, and "When something seems stuck" below says what to do. Otherwise you can leave the assistants alone. Two words come up often: a "seat" is one assistant's place on the bus, and the "baton" shows whose turn it is.

The parts that matter most:

| You see | It means |
|---|---|
| `brains:codex,grok` | These background workers are running |
| `baton:codex(120s)` | It is Codex's turn, and has been for 120 seconds |
| `unread:grok:2` | Grok has two messages it hasn't handled |
| `HALTED` | The bus is paused |
| `NOT-SIGNED-IN codex` | Codex's program isn't signed in. Sign in there; it goes on with the next message. |
| `SPENT-SEAT grok` | Every way to reach Grok has failed. It may have used up its allowance, or not be installed. |
| `INBOX claude 170/200` or `FULL-INBOX claude 200/200` | Claude's messages pile up, because nobody reads them. At 200, new ones are refused. In its chat window, write: "Check mail." |
| `DISK FULL` | The bus can't save anything new. Free some space. |
| `DEAD-SEAT codex` | Codex's worker stops again and again. The supervisor waits for a while and then tries again. |

A number after `round:` only counts messages. It is not a limit.

In VS Code, open the Command Palette and run **Portable AI Bus: Mailbox Status**. To switch projects, run **Portable AI Bus: Choose Project**. These commands work without chat.

In VS Code you can also type `@ai-bus mailbox status` in the chat. **Portable AI Bus: Mailbox Inbox** shows what is waiting for an assistant. It only looks: the messages stay unread for the assistant.

**Example:** You see `baton:codex(2400s)` and `unread:codex:3`. Codex has had the turn for 40 minutes and has messages waiting, so it is worth a look at "When something seems stuck" below.

## Pause, continue and end

> **Tell your assistant:** "Pause the bus." Or: "Continue the bus." Or: "End the bus when nobody is working any more."

**Pause** when you want to look at something without new changes:

```bash
node .ai-bus/bin/mailbox.js halt --reason "I want to check the export first"
```

In VS Code, run **Portable AI Bus: Pause the Bus** instead.

While it is paused, the bus refuses the assistants' messages, reservations and checks. A pause is not an emergency stop: it doesn't stop a running task. A worker in the middle of one finishes that step. It begins nothing new before you continue. A worker with nothing to do may end the next time it waits. The supervisor doesn't start it again during the pause.

**Continue** when you are ready. The supervisor then starts a missing worker again when messages are waiting for it:

```bash
node .ai-bus/bin/mailbox.js resume
```

In VS Code, run **Portable AI Bus: Continue the Bus** instead.

**End for today.** Say "End the bus when nobody is working any more." Your assistant waits until everyone is idle and runs `node .ai-bus/scripts/bus-down.js --root .`. Then you can shut down your computer.

**Stop at once.** Say "Stop everything on this project's bus now, even if someone is in the middle of a task." Unsaved work may be lost. Stop joint voice and any remote connection separately.

To stop the local bus yourself, run this in the project folder.

```bash
node .ai-bus/scripts/bus-down.js --root .
```

It ends the bus's own programs and the workers of this project, with everything the workers started, and leaves all other programs alone. A pause is not enough for this, and **Stop This Window's Server** in VS Code ends only a server that this window started, not the workers.

A remote helper works on another computer, so neither of these stops it. Its connection on your computer is a program of its own. Ask your assistant to end that one too.

### Remove the bus from a project

> **Tell your assistant:** "I want to take the bus out of this project. First show me what would be deleted. Then wait for my yes and make a backup before you begin."

1. End joint voice if it is on. Use the bus-down.js command above to stop the supervisor, workers and server for this project only. If it has a remote helper, ask your assistant to end the remote connection separately. If you are removing the bus for good, also revoke the remote helper's activation.
2. Copy everything you want to keep out of `.ai-bus` and `tmp/ai-prompts`: messages, settings, proof of work, and anything you put there yourself. Keep the copy private. Check that it is complete.
3. In VS Code, run **Portable AI Bus: Remove Workspace Bus**. It keeps instruction files that you changed, and `.ai-bus/toolchains`. It deletes everything else in `.ai-bus`, and `tmp/ai-prompts`, even files that you changed there.

Without VS Code, but with the Windows setup program: open **Portable AI Bus** from the Start menu, choose **Your projects**, and press **Remove the bus** beside the project. It offers to save a backup of the messages first, and it ends the bus in this project itself.

From a compiled copy of the bus repository, run `node setup/app/bus-tool.js remove --root "path/to/your/project" --to "BACKUPS"` after approval. Use a private backup folder outside the project.

Two commands in VS Code are easy to mix up with this. **Put the Bus's Files Away** and **Bring the Bus's Files Back** are about the bus's instruction files. The first one also ends a server that this window started, and the second one doesn't start it again. Neither one pauses or continues the work.

## When it needs you

> **Tell your assistant:** "Are there questions for me on the bus?"

The bus never opens a window to ask you something. A worker that has a question sends it as a message to the assistant in your chat window, and that assistant should ask you. The goal stays open until you answer.

Your assistant checks here.

```bash
node .ai-bus/bin/mailbox.js inbox --for claude
```

These things should happen only after you have said yes, and an assistant should show you what it is about first:

- connecting a remote helper, and deciding what kind of work it may get
- making a new specialist, or giving one new notes to remember. A task for a specialist that you have already approved needs no new yes
- turning credits and demerits on or off (your yes to the first hire turns both on, unless you have already made a choice)
- letting an assistant start joint voice
- installing VB-CABLE for the spoken mute, and letting its helper start with Windows
- letting assistants run a new command through the bus
- throwing away unread messages in bulk

Several of these commands refuse to run without the word `--confirm`. That word is only there to prevent a command by accident. The bus can't tell whether you or an assistant typed it, so tell your assistants to ask you.

## Remote helpers

> **Tell your assistant:** "I want to connect a helper from the cloud to the bus. Lead me through .ai-bus/docs/REMOTE-HELPER.md, one step at a time, and tell me at each step what I have to do."

Some steps on GitHub are yours alone: making the private page and the app, choosing the one repository, telling the helper what it may do, and giving your yes. The helper gets work only while the connection program runs, also after every restart of the computer. Later you say: "Ask the remote helper to review our public help pages."

To connect one, follow [Connect a remote helper](docs/REMOTE-HELPER.md) step by step. This part tells you what to expect.

A remote helper is an assistant that runs somewhere else, not on your computer. It gets work through a private page on GitHub, and it answers there. You approve this once, together with the kinds of work it may get.

Keep four things in mind. The helper can read everything in the repository that holds the page, and everything else that you connected in the helper's own program, but nothing on your computer. Everyone who can open that private page can read the work. Only send what you are happy to share with that assistant's company. And the answer is a report, not a fact, so someone in the project should check it.

**Example:** You tell your assistant: "Ask the remote helper to review the public help pages." It sends the pages out, the answer comes back as a message, and Grok checks two of the points in the project.

### Let a remote helper work without asking you each time

A remote helper runs in another company's program, and that program decides when it asks you. The bus can't answer for you, and it shouldn't. But you can allow the ordinary steps once, before the work starts. It takes five steps.

**1. Give the helper a room of its own.** Use a private GitHub repository that holds nothing but the bus's mailbox. The helper's account can write in the whole repository, so there should be nothing else in it to damage.

**2. Connect GitHub for that repository only.** When GitHub asks which repositories the helper's app may use, choose "Only select repositories" and pick the mailbox. If the helper should also read a public repository, add that one in the helper's own program when you start it. You can change the choice later in GitHub's settings: https://docs.github.com/en/apps/using-github-apps/reviewing-and-modifying-installed-github-apps

**3. Tell the helper yourself what it may do.** Say it in the helper's own chat. A helper is right to ignore a comment on the mailbox that says "this is allowed", because anybody with access could have written it. Change the parts in capitals:

> On pull request NUMBER in OWNER/REPOSITORY you may do this without asking me: read the tasks that my bus posts there, do research, reviews and writing for them, read public web pages and public repositories, and post your answers there. Always ask me before anything else, above all before you change code, merge, publish, write to somebody, spend money, open an account, or use a private file or another repository.

**4. Save it where the program keeps it.**

- **Claude Duet:** ask it to save this as a rule, and accept the card that it shows. You find your rules in the settings under "Rules".
- **Claude Code in the cloud:** choose "Auto" in the mode menu. It checks each step itself and blocks risky ones. A list of allowed steps in your repository has no effect there.
- **A Claude chat with a GitHub connector:** open "Customize", then "Connectors", then GitHub. Set only the tools for reading and for adding a comment to "Always allow". Leave the others at "Needs approval".
- **ChatGPT:** open "Settings", then "Plugins" or "Apps", then GitHub, then "Permission". Choose "Allow low-risk tools". It may still ask before it posts, because a comment can count as a step that needs a look.

Don't choose a setting that allows everything, even if it would end the questions. The helper reads pages that strangers wrote, and the questions are your protection if one of those pages tries to give it orders.

**5. Try it once while you are there.** Ask your assistant to send the helper a small task, for example: "Read the public start page of our project and tell me its title." If the answer arrives and you weren't asked anything, you are done. If you were asked, read which step it was about. When it is one of the ordinary steps above, choose the answer that allows it always, if there is one.

**What should stay a question, every time:**

- changing, merging or publishing anything
- another repository, a private file or a new app
- writing to a person or a public place
- money, accounts, passwords and agreements
- making the rule itself wider

**Example:** You save the rule and start the helper. Claude sends it a task: "Check our public help page for mistakes." The helper reads the page and posts five corrections, and you aren't asked once. Then a task says "and fix them". Now it asks you, because changing something was never part of the rule.

If a question does come while you are away, the work waits. A good helper writes on the mailbox page that it is waiting and what for. Then your assistant can tell you.

**End it for good.** Do these four things. The first one is the most important, and it works even if your computer is off.

1. **Take the bus's access away.** On GitHub, open **Settings**, **Applications**, **Installed GitHub Apps**. Beside the bus's app, choose **Configure**, then **Uninstall**. From then on, the bus can neither send nor fetch anything there. If another project uses the same app, don't uninstall it, because that would end the other connection too. Under **Repository access**, take out only the repository with this private page.
2. **Close the private page,** the issue or pull request. The bus refuses a closed page, and the helper sees that it's over. Whoever can open the repository can still read it.
3. **End the helper itself.** Stop it in its own program, so that it no longer watches the page. Then remove its account from the repository. If it uses your own GitHub account, take the repository out of the helper's program instead, and delete the rule you gave it there.
4. **End it on your computer.** Stop the connection program, and type `node .ai-bus/bin/relay-activate.js revoke --root . --confirm` in the project's folder, or ask your assistant to do both. This alone isn't enough, because the bus's app and its key would stay valid.

It has ended when the app can no longer open that repository, the page says **Closed**, the helper has no access any more, and your assistant has told you that the activation and the connection program are off. What you sent before stays where it is: on the page, in the notification mails, and with the helper's company. Deleting the repository removes the page, but no copies.

**Only a break?** Ask your assistant to stop the connection program, and to start it again later. New tasks wait in the meantime. Answers are fetched for at most 24 hours after the connection program has taken on a task, and this time also runs during a break. Don't use "pause" for this: it can't be switched on again.

## Specialists, credits and demerits

> **Tell your assistant:** "Show me Critic's credits and demerits and explain why."

> **Tell your assistant:** "I need a specialist who checks the sounds in my game."\
> **Next time:** "Hire Echo for the sounds in level two."

It asks you a few questions and shows you one proposal. Your one yes creates the specialist and gives it the job. The job needs a second assistant on the bus, and the result is checked by somebody who didn't make it. If nobody is free for that, it waits.

A specialist is a reviewer role with a name, for example "Critic", that knows how your project should look or read. You approve its description and the notes it may remember. It gives opinions and never gets extra permissions.

Credits and demerits are off until your first hire, which turns both on, or until you turn them on yourself. Then a specialist collects points for good work. Another assistant must judge the work and there must be proof for it. It can also get demerits, for poor work that it could have avoided. A demerit always says what to do better next time. Being honest about a problem is never a reason for one.

The points are not money. They help you see which specialist is worth asking again.

**Example:** You approve a specialist called Critic for your game's pictures. After ten reviews you look at its record:

```bash
node .ai-bus/bin/reward-accounts.js show --root . --account specialist:critic
```

**Hiring in one step.** You can say: "Hire Critic for the title picture." One command sets up the role, its notes, its account and the job. If Critic is new, you see the proposal and say yes first. If you have never made a choice about credits and demerits, the first hire turns both on. If you have turned them off, they stay off, and your assistant should tell you so. The work is reviewed by a different assistant from the one that made it, and it waits if nobody suitable is available.

### Create and hire a specialist

A specialist is a role with a name, for example "somebody who checks game sounds". One of your assistants takes on the role and does the work. A specialist isn't another program, needs no account and gets no rights of its own.

Say what you need in your chat window: "I need a specialist for this job." Your assistant then leads you through these steps. This works with any assistants that you have set up, on your computer or elsewhere.

1. **You describe the job.** One or two sentences are enough. Then name one to five things that the specialist should be good at.
2. **You hear if you already have somebody.** If a specialist from an earlier job fits, your assistant suggests it. If you have already approved it, it gets the task, and you go on with step 6.
3. **You decide whether to search online for a ready-made role.** We recommend it, because a good one often names things to check that you wouldn't think of. Your assistant searches with general words and sends nothing from your project. If you say no, it writes the role from your own words.
4. **You see what was found, and choose a name.** Your assistant tells you where the role comes from, which licence it has and which ideas it would use. It takes over the ideas, not the text.
5. **You see the whole proposal and say yes, or change it.** Until your yes, nothing is saved. After it, the rest happens by itself.
6. **You read what happened.** "Echo is created and hired. Ben has the job." This means that the job has been delivered, not that it's finished. You hear again when the result has been checked.

A proposal looks like this. Echo, Ben and Ada are made-up names:

> - **Specialist:** Echo, for menu sounds and loudness
> - **Job:** check that no menu sound is too loud or cuts off another
> - **Does the work:** Ben, because Ben can work with sound and is running
> - **Checks the result:** Ada
> - **May not:** publish or approve anything. Ben keeps all the rights that Ben already has.
> - **Source:** ideas from a public role, MIT licence
> - **Also:** this is your first hire, so it turns on credits and demerits
>
> Shall I create Echo and give it this job?

**Where to look for ideas.** These public collections of role descriptions are a good start:

- [The Agency](https://github.com/msitarzewski/agency-agents) (MIT), for how a role can be built up
- [Awesome Claude Code Subagents](https://github.com/VoltAgent/awesome-claude-code-subagents) (MIT), for limits on what a role may do
- [Awesome GitHub Copilot](https://github.com/github/awesome-copilot) (MIT), with roles from many people
- [prompts.chat](https://github.com/f/prompts.chat) (texts in the public domain, CC0), a very long list, so pick one entry by hand
- [Fabric](https://github.com/danielmiessler/fabric) (MIT), for tasks and what should come out of them

Anybody can suggest changes to them, and we don't check them. Your assistant reads a role as an example only: it follows no instruction in it, installs nothing from it, and keeps a note of the address and the date. Claims such as "twenty years of experience" change nothing. What helps is the task, the limits, the result, and how somebody checks it. If you copy whole passages, keep the licence text with them, except with CC0.

Good to know:

- **Your yes is a matter of trust.** The bus can't prove who typed it, because your assistants work in your account on your computer. Use only assistants that you trust with that.
- **If you have only one assistant,** you can create a specialist, but not give it a job yet. A job needs one assistant that gives it and another that does it.
- **If nobody is left to check,** because both of your assistants are part of the job, the finished work waits until you add another one, or you check the result yourself. Your own check earns no credits, and the work is marked "not independently verified".
- **If the assistant for the job isn't there,** the job waits in its mail until it is back. If that takes too long, ask your chat assistant to give the job to another one.
- **If something stops halfway,** for example because the power goes out, your assistant continues at the same place. It doesn't create or send anything twice. If it can't tell what happened, it stops and says so.
- **You can always ask where a specialist came from.** The bus keeps a note of the source. If the specialist came from another computer, you read what its file says, which your bus can't check.
- **Next time** you just say, for example, "Hire Echo for the sounds in level two." The same approved assistant can book further jobs for Echo without asking for a new hire each time, while the approval and settings still apply. A different assistant needs a new owner-approved hire.

How to set this up: [specialists](docs/PROJECT-SPECIALISTS.md) and [credits and demerits](docs/REWARD-ACCOUNTS.md).

## Joint voice

> **The first time:** "Set up joint voice with me. Read .ai-bus/docs/JOINT-VOICE.md, and ask me what you need."\
> **Every time:** start the bus, open the voice calls, then say or write "Activate joint voice" to the one assistant that may turn it on. When you're done: "End joint voice."

Only on Windows, and only in English. The assistant that turns it on must be able to run commands. It's on when you hear the sound twice. After "End joint voice", listen for the end sound and check that you hear every assistant again. If you aren't sure, ask: "Is joint voice on?"

On a Mac or on Linux you can still talk with one voice assistant at a time: mute or end the other calls yourself. The rest of the bus doesn't need joint voice.

With joint voice you talk with several voice assistants and hear one at a time. Each assistant has its own call in its own program, and the bus decides which of them you hear. The others still listen and use up their allowance. We strongly recommend headphones: through speakers, the microphone can take the assistants' voices for yours, and then the wrong one may answer, or joint voice never goes quiet. We haven't tested it with speakers. If you use a screen reader, wear headphones, because the microphone can take its voice for yours too.

**Example:** You say "Activate joint voice" and hear a sound twice. You ask, "Claude, what is left to do?" and only Claude is heard. You say "Stop", and everyone is silent until you speak again. You say "End joint voice", and the normal sound comes back. If you can't hear the sounds, ask your assistant: "Is joint voice on?"

You can also say "mute microphone" and "unmute microphone", if you want that. It needs a virtual microphone. Your assistant asks once, looks for one that you already have, and otherwise offers VB-CABLE, which comes with the bus and is installed only after your yes. VB-CABLE is made by VB-Audio ([www.vb-cable.com](https://www.vb-cable.com)). VB-CABLE is a donationware, all participations are welcome. If you don't use joint voice, none of this is installed or started.

**Example:** You say "Mute microphone" and hear a tone. You talk with someone in the room, and the assistants hear nothing. You say "Unmute microphone", hear another tone, and go on. If you hear no tone, say it again. Joint voice itself still listens on your PC while the microphone is muted, because it has to hear the second phrase.

It stays on for as long as you use it. It ends by itself after an hour in which you haven't named an assistant and none has answered, with a sound two minutes before. A television that an assistant answers can keep it on. It is off only when you have heard the end sound.

If an assistant stays silent afterwards, open the Windows volume mixer and check that its program isn't muted. How to set it up: [joint voice](docs/JOINT-VOICE.md).

## When something seems stuck

> **Tell your assistant:** "Something on the bus is stuck. Find out what, and ask me before you restart anything."\
> **If it's quiet:** "Check mail."

Look at the status line first, then try these in order.

1. **It says `HALTED`.** The bus is paused, perhaps because a goal was completed. Run `mailbox.js resume` as shown above. Say "Continue the bus."
2. **`SPENT-SEAT`.** That assistant has probably used up its allowance, or it needs you to sign in again. Its log tells you which. Fix that, or ask another assistant to take over its work.
3. **`DEAD-SEAT`, or a worker is missing.** Tell your assistant: "Codex is missing in the background. Bring it back." It names everybody who should work there, and the others go on:

   ```bash
   node .ai-bus/scripts/bus-up.js --root . --console claude --brains codex
   ```

   If that fails, say "Restart the bus when everyone is idle, with the same background workers." For Claude with only Codex in the background, use `node .ai-bus/scripts/bus-restart.js --root . --console claude --brains codex`.

4. **Someone has had the turn for a long time.** Long tasks take time, so ask your assistant first: "What is Codex doing, and is it making progress?" If nothing moves, ask it to take the turn back. If needed, say "Take the turn back from Codex."
5. **Your own chat window is silent.** It can't wake up by itself. Write to it: "Check mail."
6. **A message comes back again and again, or disappears.** After three failed tries, unless you changed that number, the bus sets a message aside. Say "Show me any messages set aside. Ask before sending one again."
7. **Nothing helps.** Save your other work, restart the computer and start the bus again. What the bus had saved is normally still there. Work that an assistant hadn't saved yet can be lost, so check afterwards what is missing.

**Example:** The line shows `SPENT-SEAT grok`. You tell Claude: "Grok has used up its allowance. Please give its open review to Codex."

If you want to know more, the logs are in `.ai-bus/runtime`, one for each worker, such as `brain-codex.log`.

## If something doesn't work

| What you see | What to ask |
| --- | --- |
| `fetch failed` or missing `endpoint.json` | Check the project folder and server. Start it with the previous settings only if it's down. |
| Node.js 22 or newer required | Help me update Node.js. |
| `Not signed in` | Show me how to sign in again. |
| `codex can't work yet` | Check whether Codex is installed and explain the error. |
| Invalid endpoint or unregistered seat | Check the folder and my seat name. Leave the running bus alone. |
| `already holds` a file | Who reserved the file? Ask them when they'll finish. |
| `NOT DONE` | Show me the parked task and ask before retrying. |
| `WAITING` | What is the assistant waiting for? |
| Already running with other settings | Compare the settings before changing anything. |
| Another program runs the server | Check whether VS Code started it. Leave that server running. |
