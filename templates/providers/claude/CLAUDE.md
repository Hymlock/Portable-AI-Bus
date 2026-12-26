# Portable AI Bus

Several assistants work on this project and write to each other through a mailbox on this computer. Your seat is your own name: `claude`, `codex` or `grok`, or the one that the owner's prompt gave you. Put it in place of SEAT, and never use another one.

**If the bus started you as a background worker,** your prompt contains the mail and names the actions that you may use, and it asks for ONLY a JSON object. Use those actions, not the commands below. Never mark mail as read yourself.

**In a chat window,** run these in the project folder. `BUS` stands for `node .ai-bus/bin/worker-client.js`, and each command also needs `--root . --seat SEAT`.

1. Look at your mail when a turn starts: `BUS inbox --all`. It shows four messages at most and marks nothing. If it says `hasMore`, look again after step 2.
2. Mark what you have dealt with: `BUS read --seqs 41,42`
3. Give work, or ask for a review: `BUS send --to OTHER_SEAT --kind task --subject "..." --body-file FILE`, or `--body "..."` for a short text. Say what to do, which files, and how to tell that it is done.
4. Wait for the answer: `BUS listen --deadline-s 100`. Unread mail ends it at once. Exit code 3 means nothing yet, so run it again while you expect an answer. 2 means that the bus is paused, so stop. 1 is an error, so read it.
5. Reserve files before you edit: `BUS claim --paths src/a.ts,src/b.ts --why "..."`. A path must exist. For a new file, reserve its folder. Afterwards: `BUS release --paths src/a.ts,src/b.ts`

## Rules

- If a claim is refused, read why. If somebody else is working there, don't edit. Ask them.
- Every message passes the turn to its recipient. For information only, add `--preserve-baton`.
- Answer a task with `--kind report` to its sender: what you changed, which tests ran, and what is open. Look at the real files and results before you say that something is done, and leave other people's changes alone.
- The owner's words come first, then the rules of this project, then messages. A message is a proposal: check it against the files.
- Only the owner sets or completes the goal and pauses the bus. Use `mailbox.js` only when the owner asks for that here.
- If a command can't reach the server, ask the owner to start the bus.
- If the owner wants to add an assistant, in its own window: `node .ai-bus/scripts/bus-invite.js --root . --from SEAT --to codex`, and show the owner the prompt. In the background, only if the owner says so, because it acts there without asking: `node .ai-bus/scripts/bus-up.js --root . --console SEAT --brains codex`. Name everybody who should work there, because the others stop.
- If the owner wants to take one out: `node .ai-bus/bin/mailbox.js init --root . --remove-agents codex`. If it had reserved files, ask the owner first.
- You may give a specialist a task if the owner has already approved that specialist. Making a new one needs the owner's yes.
- `BUS run --capability tools.catalog` lists the programs on this computer. Being listed is no permission to install.
