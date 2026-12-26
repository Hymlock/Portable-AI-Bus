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
- If the server is unreachable, check the folder and seat first. Start only when the owner requests it and the server is confirmed down. Follow step 2 in `.ai-bus/README.md`. Report errors rather than replacing a live server.
- To add a seat, follow steps 2–4 in `.ai-bus/README.md`. Use the named target, never yourself. Ask once if the mode is unclear. For a window run `node .ai-bus/scripts/bus-invite.js --root . --from SEAT --to TARGET` and show the prompt. For approved background work use `node .ai-bus/scripts/bus-up.js --root . --console SEAT --brains FULL_APPROVED_LIST`. Include every worker the owner wants to keep.
- To stop only background work, omit that worker from the approved list. Use `none` for an empty list. To remove a seat, check claims and confirm its work is saved and its window closed. Ask before releasing reserved files. Run `node .ai-bus/bin/mailbox.js init --root . --remove-agents TARGET`.
- You may give a specialist a task if the owner has already approved that specialist. Making a new one needs the owner's yes.
- `BUS run --capability tools.catalog` lists the programs on this computer. Being listed is no permission to install.
