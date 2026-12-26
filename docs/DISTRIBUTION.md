# Build, install, update and remove

How to make the extension file, put the bus into a project, bring it up to date, go back, and take it out again. For a first start, the [README](../README.md) is enough.

There are two ways to use the bus, and they are updated differently:

- **With VS Code:** the extension copies the whole bus into `.ai-bus` in your project. It runs from there.
- **Without VS Code**, setup copies the bus into your project's `.ai-bus` folder. It also holds private settings and messages.

**Before an update, going back or removing, end the bus.** A pause isn't enough, because the server and other programs keep running and Windows may not let their files be replaced. The [operator guide](../OPERATOR.md#start-restart-end) shows how. Restarting the computer also ends it.

## Build the extension

You need Node.js 22 or newer.

```bash
npm ci
npm run check:release
npm run package
```

This makes `portable-ai-bus-0.14.1.vsix` in the same folder. The second line is the full test, see [testing](../TESTING.md). The last one also checks the file: it must have everything it needs to run, and nothing that isn't in Git. If it names a file, that file may be private. Move it out of the folder. If the file is in `dist`, delete `dist` first. Then run the command again.

If you hand the file to someone, give them its SHA-256 as well, so that they can check that it arrived unchanged:

```bash
sha256sum portable-ai-bus-0.14.1.vsix
```

In PowerShell: `Get-FileHash portable-ai-bus-0.14.1.vsix`. On a Mac: `shasum -a 256 portable-ai-bus-0.14.1.vsix`.

## Install

**With the setup program (Windows):** see the [README](../README.md#with-the-setup-program-windows). It needs no other program first.

**With VS Code:** in VS Code, run **Extensions: Install from VSIX...**, or use the command below. Then open your project, trust it, and run **Portable AI Bus: Initialize Workspace**.

```bash
code --install-extension portable-ai-bus-0.14.1.vsix
```

If a Mac doesn't know `code`, first run **Shell Command: Install 'code' command in PATH** in VS Code.

**Without VS Code:** run `npm ci` and `npm run compile` in a copy of this repository. Then `setup/app/bus-tool.js start` prepares the project and starts the bus, see the [README](../README.md#without-vs-code).

> **Tell your assistant:** "Get Portable AI Bus from github.com/Hymlock/Portable-AI-Bus. Read its README and set it up here. Nobody works in the background."

## Back up first

> **Tell your assistant:** "When everyone is idle, stop the bus and copy its folder to a private place outside the project."

After ending the bus, copy its folder to a place outside the project. Use a new name each time.

```bash
cp -R .ai-bus ../ai-bus-backup-1
```

In PowerShell: `Copy-Item .ai-bus ..\ai-bus-backup-1 -Recurse`.

The copy holds private messages, so don't publish it. A development kit in `.ai-bus/toolchains` can be several gigabytes. You may leave it out.

## Update

> **Tell your assistant:** "Is there a newer version of the Portable AI Bus? If so, end the bus when nobody is working, make a backup, and update it as .ai-bus/docs/DISTRIBUTION.md says."

If you installed it with the setup program, do it there instead: Start menu, Portable AI Bus, "Your projects", "Check for updates". With VS Code, your part is to reload the window and run **Portable AI Bus: Initialize Workspace** again. It worked when the bus runs the new version, the assistants can read their mail, and the old messages are still there.

## Update with the setup program

1. Open Portable AI Bus in the Start menu, choose "Your projects" and press "Check for updates".
2. If there is a new version, press "Update the bus and all projects". Setup downloads the new file from this project's GitHub page and checks it, ends the bus, makes a backup of each project's bus and updates it.
3. Start the bus again as usual.

"All projects" means the ones on that page. Add a project there if it is missing.

Files in the bus's folder that you changed are moved to "Kept files" in that folder, not overwritten.

## Update with VS Code

1. End the bus and make the backup.
2. Install the new file: `code --install-extension portable-ai-bus-0.14.1.vsix --force`
3. Reload VS Code and run **Portable AI Bus: Initialize Workspace** again.
4. Start the bus as usual.

| Replaced | Kept |
|---|---|
| The programs, guides and templates: `bin`, `brains`, `docs`, `providers`, `templates`, and the bus's own scripts and libraries. Files that differ from the new version, your own ones too, are first copied to `.ai-bus/upgrade-backups` (only the libraries in `node_modules` aren't). | Messages, goals, claims, evidence and receipts |
| Instruction files that the bus made and nobody has changed since | Instruction files that you changed |
| | `capabilities.json`, `joint-voice.json` and `toolchains` |

If the bus is suspended, resume it before you begin. Otherwise step 3 stops partway.

## Update without VS Code

1. Get the new version into a new folder, as the [README](../README.md#without-vs-code) describes, and run `npm ci` and `npm run compile` there.
2. Wait until nobody is working. Then type this in the new folder. `BACKUPS` is a folder outside your project:

   ```bash
   node setup/app/bus-tool.js update --root "path/to/your/project" --to "BACKUPS"
   ```

3. Start the bus again as usual.

The second step ends the bus, backs up `.ai-bus` and the bus prompts (without the large `.ai-bus/toolchains` folder), and brings everything up to date. Messages, goals and settings stay. Files that you changed are kept in `.ai-bus/upgrade-backups`.

### For developers: only the programs

This way needs a copy made with Git. It isn't for a project that was set up with `bus-tool.js`.

1. End the bus and make the backup.
2. In your copy of this repository, get the new version, then run `npm ci` and `npm run compile`.
3. There, look at what would change, then do it:

```bash
node scripts/install-bin.js --to path/to/project/.ai-bus --with-brain --dry-run
node scripts/install-bin.js --to path/to/project/.ai-bus --with-brain
```

4. Compare the installed files with your copy. `FULL_SHA` is the output of `git rev-parse HEAD`:

```bash
node scripts/overlay-verify.js --root path/to/project --commit FULL_SHA --source .
```

`"ok": true` means that all of them are the same. Then start the bus from the repository as usual.

- **Your copy must be clean.** The installer stops if you have changes that aren't committed.
- **Changed scripts.** It also stops if a script in `.ai-bus/scripts` isn't one that it installed. `--replace-scripts` saves the old ones in `.ai-bus/upgrade-backups` and goes on.
- **Changed files in `bin`** are saved in the same folder before they are replaced.
- **A running bus.** The installer tells you if the bus is running with the older programs. Restart it then.
- **What it leaves alone.** Messages, settings, and the folders `brains`, `providers`, `templates` and `docs`. For a project that was set up with VS Code, use the VS Code way, so that these are updated too.

## Go back to the version before

> **Tell your assistant:** "Back up the bus and tell me what I would lose by going back one version."

End the bus first, and close the connection to a remote helper if there is one. Make a backup of how it is now, even if it doesn't work well.

The safe way is to put back the older version together with the backup that you made while it was in use. An older version may also read the newer messages, but that isn't tested, so try it on a copy first. Versions before 0.3.1 refuse a newer mailbox.

**With VS Code:** install the older `.vsix` with `--force`, reload, and run **Initialize Workspace**. If you no longer have the file, check out the older commit in a copy of this repository and build it.

**Without VS Code:** get the older version into a folder of its own, then repeat the update from there.

**To get everything back as it was,** messages too, rename `.ai-bus` and put the backup in its place under that name. All messages since the backup are then missing. What was done in the meantime, such as changed files or comments on GitHub, stays done, although the older messages don't know about it. Compare the two before you connect a remote helper again, so that nothing is done twice. Delete the renamed folder only when you are sure.

## Remove

> **Tell your assistant:** "I want to take the bus out of this project. First show me what would be deleted. Then wait for my yes and make a backup before you begin."

Show what removal deletes. Wait for approval, stop the bus and back it up before removal.

This deletes saved work and can't be undone. If you may need the messages or the proof of what was done, make the backup first.

**With the setup program:** in "Your projects", take the bus out of each project first, if you want that. It makes a backup if you leave that ticked. Then choose Uninstall. It removes only what you tick, and only tools that setup installed itself. Files that you changed or added stay, except in its own `Setup` folder, which only holds the setup window. The bus's own keys in `.portable-ai-bus` in your user folder stay too.

**With VS Code:** end the bus, then run **Portable AI Bus: Remove Workspace Bus** and confirm.

| Deleted | Kept |
|---|---|
| **Everything in `.ai-bus` except `toolchains`:** messages and their archive, goals, claims, evidence, receipts, logs, your list of checks, specialists and their notes, remote helper and joint voice settings, and older backups in `upgrade-backups` | `.ai-bus/toolchains`, which stays hidden from Git |
| **`tmp/ai-prompts`**, with everything in it | The rest of `tmp` |
| Instruction and `docs/ai-*.md` files that the bus made and nobody has changed since | Those that you changed, and all files that were there before |
| The bus's own lines in `.git/info/exclude`, except the one for a kit that stays | Your project's files and Git history |

If you installed VB-CABLE for the spoken mute, it stays too. Remove it in Windows under Settings, Apps, "VBCABLE, The Virtual Audio Cable", then restart. The entry that starts the microphone helper with Windows is removed with the bus.

If you used joint voice, its small log stays in the folder `.portable-ai-bus/joint-voice` in your user folder. You can delete that folder.

The command stops only a server that this VS Code window started. It doesn't end background workers, so do that first.

The command and `/remove` in the chat ask before they delete anything.

From a compiled copy of the bus repository, run `node setup/app/bus-tool.js remove --root "path/to/your/project" --to "BACKUPS"` after approval. Use a private backup folder outside the project.

**What may be left:**

- **The extension:** `code --uninstall-extension local-dev.portable-ai-bus`. This alone removes nothing from your projects.
- **`.portable-ai-bus` in your home folder:** shared by all projects. It holds the talent directory and the device registry, so delete it only when no project uses the bus any more.
- **The claim guard:** if you installed it, delete `.git/hooks/pre-commit`, because it would refuse your commits. If you have added checks of your own to that file, take out only the call to the bus.
- **A remote helper:** close its GitHub issue or pull request, and take back the access that you gave it.

## Build the setup program

You need Windows, an unpacked copy of [Electron](https://github.com/electron/electron/releases) and [NSIS](https://nsis.sourceforge.io). After `npm run package`:

```bash
node setup/build.cjs --electron path/to/electron --makensis path/to/makensis.exe --out path/to/an/empty/folder
```

It makes `Portable-AI-Bus-Setup-0.14.1.exe` and `receipt.json` with its size, its SHA-256 and the commit it was made from. [The test bench](../setup/test-bench/README.md) tries that file in Windows Sandbox.

## Release folder with the Skyrim kit

Only for people who build SKSE plugins. This puts the extension and a development kit that you supply into one folder:

```bash
npm run distribution -- --devkit-root path/to/SKSEDevKit --out path/to/new-folder --dry-run
npm run distribution -- --devkit-root path/to/SKSEDevKit --out path/to/new-folder
```

The first line only counts files and bytes. The second copies the kit to `devkit`, builds the `.vsix` and writes `manifest.json` with the size and SHA-256 of every file. The new folder must be empty or not exist yet. `--vsix PATH` copies a finished file instead and doesn't test it, so use exactly the one that you tested. Links that lead out of the kit are refused.

The tool doesn't check licenses, and it doesn't add missing tools. Pass on only what you are allowed to. The bus also carries VB-CABLE. If you pass it on, keep the package unchanged and keep the credit, see [provenance](PROVENANCE.md#vb-cable).

## Build Skyrim plugins

If the setup program installed the "C++ development kit" and the "Skyrim plugin add-on", the bus finds both by itself. A kit of your own goes into `.ai-bus/toolchains/skse-devkit`, or `SKSE_DEVKIT_ROOT` names its folder. This check shows what is found and what is missing:

```bash
node .ai-bus/bin/skse-devkit.js doctor --workspace .
```

With a kit of your own, you also need Microsoft's C++ Build Tools and a Windows SDK. If a project needs a certain Visual Studio, set `SKSE_VCVARS64` to the full path of its `vcvars64.bat` before you configure and build.
