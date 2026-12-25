# Packaged Windows setup test bench

This is an **actual packaged-executable** acceptance check; it does not call installer internals or a special success switch. Do not run the guest scripts on an owner's workstation. The Windows Sandbox launch uses only a new staging directory (read-only guest mount) and a separate new results directory (writable). No production repository, account, clipboard, microphone or camera is mapped; networking is enabled so the real setup can inspect its public list. No host Windows settings are changed. The process-only RemoteSigned policy is for the local guest test script; it never alters the host policy. The scripts also recognize an actual GitHub-hosted Windows runner, not a self-hosted runner.

## Run on Windows Sandbox

From this directory, after an exact **release-candidate setup.exe** and its SHA-256 are available:

```powershell
.\stage-sandbox.ps1 -SetupExe 'C:\path\Portable-AI-Bus-Setup-0.12.0.exe' `
  -ExpectedSha256 '<64 hexadecimal characters from the build receipt>' `
  -NodeExe 'C:\Program Files\nodejs\node.exe' `
  -OutputParent 'D:\existing\private\evidence' -Launch
```

Without `-Launch`, only the `.wsb` and staging copies are made. A missing/disabled Windows Sandbox feature is a **blocked test**, not a pass, and must not be enabled by this bench. Node 22+ is required for its built-in WebSocket. The guest uses a portable preexisting Node on its process PATH, so the scope is bus-only setup, not installing Node or other optional tools. The separate engine mocked tests check those installers. For hosted CI, copy the exact same input files and `manifest.json` to scratch, then invoke `guest.ps1` with the input/result directories on a fresh GitHub-hosted Windows runner.

## Evidence and acceptance

The guest uses the real Electron buttons over CDP on loopback port 9333, never the setup's private IPC or implementation internals. It refuses an already occupied endpoint, existing bus state, or a non-disposable guest. It creates an unrelated real shortcut, registry value, adjacent document and project `AGENTS.md`/mailbox sentinel, then runs:

1. Launch and close before Install: no installed program, registered uninstall key, shortcuts or persistent setup files.
2. Launch again; choose a fresh destination containing spaces, an umlaut and `&`; press **Install only the bus** and confirm it. No tools are requested. Verify all listed program bytes against the actual `setup-files.json`, inspect installed-app registration and both real shortcuts, retain an unrelated file inside the bus folder.
3. Close setup. Launch the installed executable identified by the actual uninstall registration, not the original setup. Confirm default data/shared removal choices are unticked, click **Uninstall**, then close the real window and await cleanup.
4. Verify owned program files, registration and shortcuts removed; unrelated user file, adjacent document, project files, own shortcut/registry value, and original registry/environment/shortcut snapshots preserved. Any unexpected state difference remains visible for reconciliation, not automatically allowlisted.

Result directory: `before.json`, `cancelled.json`, `installed.json`, `after.json`, UI captures, guest log, `guest-exit.json` and `receipt.json`. Require actual `receipt.pass=true`, exitCode zero and matching setup SHA. The staging command merely launches; missing receipts or timeout are NOT success. Keep failed receipts, don't retry against a dirty VM or change the owner's computer. Close the sacrificial VM after review. More coverage: real clean Windows with no Node and no winget, interrupted downloads, full storage, parallel setup lock, explicit tool install/uninstall and upgrade. Those cannot be inferred from the bus-only smoke. 
