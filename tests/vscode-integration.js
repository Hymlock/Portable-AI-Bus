const assert = require('node:assert/strict');
const { createHash, createHmac } = require('node:crypto');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');
const net = require('node:net');
const { promisify } = require('node:util');
/**
 * Item 26, the edge grok recorded in r37 without reopening the item: this file loads `dist/`
 * but is not a `.test.js`, so `node --test tests/*.test.js` never sees it and the item-26
 * sweep does not cover it. Grok called it outside the MEASURED footgun, which is fair - it is
 * launched by the vscode driver, not by hand.
 *
 * Added anyway. "Outside the measured case" is how the next measured case gets made, and this
 * loads dist exactly like the files that misled me. One line, and it cannot make a green
 * weaker - it only speaks when dist is older than src.
 */
require('./helpers/require-fresh-dist')();
const { credentialWorkspaceKey } = require('../dist/workspace-key.js');
const { WorkspaceBus } = require('../dist/bus.js');
const { MailboxStore } = require('../dist/mailbox.js');

const execFileAsync = promisify(execFile);

async function run() {
  const { nodeAdvice } = require('../dist/extension');
  assert.match(nodeAdvice(''), /Install Node/);
  assert.match(nodeAdvice('v20.1.0'), /Update/);
  assert.equal(nodeAdvice('v22.0.0'), '');
  const memory = new Map();
  const stateBus = new WorkspaceBus({ workspaceState: { get: k => memory.get(k), update: (k,v) => memory.set(k,v) } });
  await stateBus.rememberServer('one', true);
  assert.equal(stateBus.serverWanted('one'), true);
  assert.ok(!stateBus.serverWanted('two'));
  await stateBus.rememberServer('one', false);
  assert.equal(stateBus.serverWanted('one'), false);
  const { fromVscodeStream } = require('../dist/vscode-lm-worker');
  const stream = fromVscodeStream((async function* () { yield {}; yield new vscode.LanguageModelTextPart('kept'); })());
  assert.deepEqual((await stream.next()).value, { type: 'text', text: 'kept' });
  const startup = await fs.readFile(path.join(__dirname, '../scripts/bus-up.js'), 'utf8');
  assert.match(startup, /inside VS Code, it ends when you close that window/);
  const contributions = require('../package.json').contributes;
  assert.ok(!contributions.chatParticipants[0].isSticky);
  assert.ok(contributions.commands.some(c => c.command === 'portableAiBus.mailboxStatus'));
  const fixtureRoot = process.env.PAB_VSCODE_FIXTURE_ROOT;
  assert.ok(fixtureRoot, 'PAB_VSCODE_FIXTURE_ROOT is required.');
  const first = path.join(fixtureRoot, 'first');
  const second = path.join(fixtureRoot, 'second');
  const shutdownState = process.env.PAB_VSCODE_SHUTDOWN_STATE;
  assert.ok(shutdownState, 'PAB_VSCODE_SHUTDOWN_STATE is required.');
  await waitFor(() => vscode.extensions.getExtension('local-dev.portable-ai-bus')?.isActive, 'automatic activation');
  if (process.env.PAB_EXPECT_INSTALLED === '1') await assertInstalledExtension();
  await fs.mkdir(path.join(first, 'docs'), { recursive: true });
  await fs.mkdir(path.join(first, '.git', 'info'), { recursive: true });
  await fs.mkdir(path.join(second, '.git', 'info'), { recursive: true });
  await fs.mkdir(path.join(first, '.ai-bus'), { recursive: true });
  await fs.writeFile(path.join(first, 'CLAUDE.md'), 'project-owned claude instructions\n', 'utf8');
  await fs.writeFile(path.join(first, 'docs', 'ai-plan.md'), 'project-owned plan\n', 'utf8');
  await fs.writeFile(path.join(first, '.ai-bus', 'capabilities.json'), JSON.stringify({ version: 1, capabilities: [] }), 'utf8');
  await waitFor(() => vscode.workspace.workspaceFolders?.length === 2, 'two workspace folders');
  const config = vscode.workspace.getConfiguration('portableAiBus');
  await Promise.all([
    config.update('harness.autoStart', false, vscode.ConfigurationTarget.Workspace),
    config.update('reminders.notifyUnread', false, vscode.ConfigurationTarget.Workspace),
    config.update('reminders.notifyStaleWorkers', false, vscode.ConfigurationTarget.Workspace)
  ]);

  async function pickFirst() {
    const choice = vscode.commands.executeCommand('portableAiBus.chooseFolder');
    await new Promise(resolve => setTimeout(resolve, 350));
    await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
    await choice;
  }
  await assert.rejects(new WorkspaceBus({ workspaceState: new Map() }).getWorkspaceRoot(), /Choose a project/);
  await pickFirst();
  // Without a bus, a command says so and leaves nothing behind.
  await assert.rejects(vscode.commands.executeCommand('portableAiBus.pauseBus'), /This project has no bus yet/);
  assert.equal(existsSync(path.join(first, '.ai-bus', 'runtime')), false);
  await vscode.commands.executeCommand('portableAiBus.initializeWorkspace');
  for (const dir of ['.ai-bus', 'tmp/ai-prompts']) {
    assert.equal((await fs.readFile(path.join(first, dir, '.gitignore'), 'utf8')).trim(), '*');
  }
  await vscode.commands.executeCommand('portableAiBus.pauseBus');
  assert.equal((await new MailboxStore(first).status()).halted, true);
  await vscode.commands.executeCommand('portableAiBus.showStatus');
  const page = vscode.window.activeTextEditor.document;
  assert.equal(page.uri.scheme, 'portable-ai-bus');
  assert.equal(page.languageId, 'plaintext');
  assert.equal(page.isUntitled, false);
  assert.match(page.getText(), /Read at/);
  await vscode.commands.executeCommand('portableAiBus.continueBus');
  assert.equal((await new MailboxStore(first).status()).halted, false);
  await new MailboxStore(first).registerAgents(['helper']);
  // A new task keeps a copy of the last one's files, and a bus is only removed when it is one and nothing else runs it.
  const staged = new WorkspaceBus({});
  await fs.access(path.join(first, '.ai-bus/bin/foreign-text.js'));
  const price = '$10, $& and $1,000';
  assert.equal(staged.replaceSection('## Cost\nold', 'Cost', price), '## Cost\n' + price + '\n');
  await fs.writeFile(path.join(first, 'docs', 'ai-review.md'), 'a review by hand\n', 'utf8');
  await staged.initTask(first, { task: 'Next' });
  const copies = path.join(first, '.ai-bus', 'runtime', 'earlier-tasks');
  assert.equal(await fs.readFile(path.join(copies, (await fs.readdir(copies))[0], 'ai-review.md'), 'utf8'), 'a review by hand\n');
  await fs.writeFile(path.join(first, 'docs', 'ai-plan.md'), 'project-owned plan\n', 'utf8');
  await fs.mkdir(path.join(first, '.ai-bus', 'runtime', 'harness'), { recursive: true });
  const lock = path.join(first, '.ai-bus', 'runtime', 'harness', 'server.lock');
  for (const unreadable of ['half a lo', '0', 'null']) {
    await fs.writeFile(lock, unreadable, 'utf8');
    await assert.rejects(staged.remove(first), /still runs in another window/);
  }
  await fs.writeFile(lock, JSON.stringify({ pid: process.ppid }), 'utf8');
  await assert.rejects(staged.remove(first), /still runs in another window/);
  await assert.rejects(vscode.commands.executeCommand('portableAiBus.remove'), /still runs in another window/);
  await fs.rm(lock);
  await fs.mkdir(path.join(second, 'tmp', 'ai-prompts'), { recursive: true });
  await assert.rejects(staged.remove(second), /Nothing was deleted/);
  await fs.access(path.join(second, 'tmp', 'ai-prompts'));
  for (const relative of [
    '.ai-bus/bin/mailbox.js', '.ai-bus/bin/harness.js', '.ai-bus/bin/worker-client.js',
    '.ai-bus/bin/evidence.js', '.ai-bus/bin/claim-walk.js',
    '.ai-bus/bin/workspace-key.js', '.ai-bus/bin/brain/cli.js',
    '.ai-bus/bin/brain/process-host.js', '.ai-bus/brains/agent-seat.js',
    '.ai-bus/scripts/bus-up.js', '.ai-bus/scripts/bus-restart.js', '.ai-bus/scripts/bus-processes.js',
    '.ai-bus/scripts/bus-console.js', '.ai-bus/scripts/bus-tick.js',
    '.ai-bus/node_modules/node-pty/package.json',
    '.ai-bus/node_modules/@anthropic-ai/sdk/package.json',
    '.ai-bus/HUMAN_GUIDE.md', '.ai-bus/OPERATOR.md', '.ai-bus/TESTING.md',
    '.ai-bus/docs/AUTH.md', '.ai-bus/docs/DISTRIBUTION.md'
  ]) {
    await fs.access(path.join(first, relative));
  }
  let manifest = JSON.parse(await fs.readFile(path.join(first, '.ai-bus', 'install-state.json'), 'utf8'));
  assert.equal(manifest.extensionVersion, require('../package.json').version);
  assert.match(await new WorkspaceBus({extension:{packageJSON:{version:'next'}}}).upgradeNotice(first), /Stop its workers/);
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(await fs.readFile(path.join(first, 'CLAUDE.md'), 'utf8'), 'project-owned claude instructions\n');
  assert.equal(await fs.readFile(path.join(first, 'docs', 'ai-plan.md'), 'utf8'), 'project-owned plan\n');
  assert.equal(manifest.installedFiles.includes('CLAUDE.md'), false);
  assert.equal(manifest.installedFiles.includes('docs/ai-plan.md'), false);
  for (const relative of manifest.installedFiles) await fs.access(path.join(first, relative));
  const nodeExecutable = process.env.PAB_NODE_EXECUTABLE;
  assert.ok(nodeExecutable, 'PAB_NODE_EXECUTABLE is required.');
  await execFileAsync(nodeExecutable, [
    '-e', 'for (const file of process.argv.slice(1)) require(file);',
    path.join(first, '.ai-bus', 'bin', 'harness.js'),
    path.join(first, '.ai-bus', 'bin', 'worker-client.js'),
    path.join(first, '.ai-bus', 'bin', 'skse-devkit.js'),
    path.join(first, '.ai-bus', 'bin', 'brain', 'cli.js'),
    path.join(first, '.ai-bus', 'brains', 'agent-seat.js'),
    path.join(first, '.ai-bus', 'node_modules', 'node-pty'),
    path.join(first, '.ai-bus', 'node_modules', '@anthropic-ai', 'sdk')
  ], { windowsHide: true });
  await execFileAsync(nodeExecutable, [path.join(first, '.ai-bus', 'bin', 'ai_bus.js'), 'validate'], { cwd: first, windowsHide: true });
  await execFileAsync(nodeExecutable, [path.join(first, '.ai-bus', 'bin', 'validate_ai_bus.js')], { cwd: first, windowsHide: true });
  await fs.writeFile(path.join(first, 'AGENTS.md'), 'customized bus-created instructions\n', 'utf8');
  await vscode.commands.executeCommand('portableAiBus.initializeWorkspace');
  manifest = JSON.parse(await fs.readFile(path.join(first, '.ai-bus', 'install-state.json'), 'utf8'));
  assert.equal(await fs.readFile(path.join(first, 'AGENTS.md'), 'utf8'), 'customized bus-created instructions\n');
  assert.equal(manifest.installedFiles.includes('AGENTS.md'), true);
  const exclude = await fs.readFile(path.join(first, '.git', 'info', 'exclude'), 'utf8');
  assert.match(exclude, /^\.ai-bus\/$/m);
  assert.match(exclude, /^AGENTS\.md$/m);
  assert.doesNotMatch(exclude, /^CLAUDE\.md$/m);
  assert.doesNotMatch(exclude, /^docs\/ai-plan\.md$/m);
  const forgedHash = createHash('sha256').update('project-owned claude instructions\n').digest('hex');
  await fs.writeFile(path.join(first, '.ai-bus', 'install-state.json'), JSON.stringify({
    ...manifest,
    installedFiles: [...manifest.installedFiles, 'CLAUDE.md', '../outside.txt'],
    managedFiles: { ...manifest.managedFiles, 'CLAUDE.md': forgedHash, '../outside.txt': forgedHash }
  }), 'utf8');
  const ownershipPath = path.join(os.homedir(), '.portable-ai-bus', 'ownership', `${credentialWorkspaceKey(first)}.json`);
  const ownershipKey = (await fs.readFile(path.join(os.homedir(), '.portable-ai-bus', 'ownership', 'ledger.key'), 'utf8')).trim();
  const pendingOwnership = JSON.parse(await fs.readFile(ownershipPath, 'utf8'));
  pendingOwnership.pendingInstall = { relativePath: '.vscode/tasks.json', nextHash: 'a'.repeat(64) };
  delete pendingOwnership.mac;
  pendingOwnership.mac = createHmac('sha256', Buffer.from(ownershipKey, 'hex')).update(stableJson(pendingOwnership)).digest('hex');
  await fs.writeFile(ownershipPath, JSON.stringify(pendingOwnership), 'utf8');
  await vscode.commands.executeCommand('portableAiBus.initializeWorkspace');
  assert.equal(JSON.parse(await fs.readFile(ownershipPath, 'utf8')).pendingInstall, undefined);
  const originalOwnership = await fs.readFile(ownershipPath, 'utf8');
  const forgedOwnership = JSON.parse(originalOwnership);
  forgedOwnership.managedFiles['CLAUDE.md'] = forgedHash;
  await fs.writeFile(ownershipPath, JSON.stringify(forgedOwnership), 'utf8');
  await assert.rejects(
    vscode.commands.executeCommand('portableAiBus.suspend'),
    /failed its integrity check/
  );
  assert.equal(await fs.readFile(path.join(first, 'CLAUDE.md'), 'utf8'), 'project-owned claude instructions\n');
  await fs.writeFile(ownershipPath, originalOwnership, 'utf8');
  await config.update('workflow.implementerSeat', 'builder.bot', vscode.ConfigurationTarget.Workspace);
  await waitFor(async () => {
    const workflow = await fs.readFile(path.join(first, '.ai-bus', 'workflow.json'), 'utf8').then(JSON.parse).catch(() => undefined);
    const state = await fs.readFile(path.join(first, '.ai-bus', 'runtime', 'mailbox', 'state.json'), 'utf8').then(JSON.parse).catch(() => undefined);
    return workflow?.roles?.implementer === 'builder.bot' && state?.agents?.includes('builder.bot');
  }, 'workflow role synchronization');
  const mailboxState = JSON.parse(await fs.readFile(path.join(first, '.ai-bus', 'runtime', 'mailbox', 'state.json'), 'utf8'));
  assert.ok(mailboxState.agents.includes('builder.bot'));
  assert.ok(mailboxState.agents.includes('helper'), 'a seat that was added stays');

  await vscode.commands.executeCommand('portableAiBus.startHarness');
  let endpoint = await readEndpoint(first);
  assert.ok(endpoint.seats.includes('builder.bot'));
  let status = await authenticatedStatus(first, endpoint);
  assert.equal(status.ok, true);
  assert.equal(status.workerLeases.instanceId, endpoint.instanceId);
  let credentialDir = await credentialDirectory(first, endpoint.instanceId);

  await vscode.commands.executeCommand('portableAiBus.stopHarness');
  await assertHarnessStopped(first, endpoint.port, credentialDir, 'explicit stop');

  await vscode.commands.executeCommand('portableAiBus.startHarness');
  endpoint = await readEndpoint(first);
  credentialDir = await credentialDirectory(first, endpoint.instanceId);

  await vscode.commands.executeCommand('portableAiBus.suspend');
  await assertHarnessStopped(first, endpoint.port, credentialDir, 'suspend');
  await fs.access(path.join(first, '.ai-bus', 'runtime', 'suspended.json'));
  await fs.access(path.join(first, 'CLAUDE.md'));
  await fs.access(path.join(first, 'docs', 'ai-plan.md'));
  await waitForMissing(path.join(first, 'AGENTS.md'), 'owned customized overlay after suspend');
  assert.equal(
    await fs.readFile(path.join(first, '.ai-bus', 'runtime', 'suspended-overlay', 'AGENTS.md'), 'utf8'),
    'customized bus-created instructions\n'
  );
  await fs.writeFile(path.join(first, 'AGENTS.md'), 'created while suspended\n', 'utf8');
  await assert.rejects(
    vscode.commands.executeCommand('portableAiBus.resume'),
    /"AGENTS\.md" was created while the files of the bus were put away/
  );
  assert.equal(await fs.readFile(path.join(first, 'AGENTS.md'), 'utf8'), 'created while suspended\n');
  await fs.rm(path.join(first, 'AGENTS.md'));
  await vscode.commands.executeCommand('portableAiBus.resume');
  await waitForMissing(path.join(first, '.ai-bus', 'runtime', 'suspended.json'), 'suspend marker after resume');
  assert.equal(await fs.readFile(path.join(first, 'AGENTS.md'), 'utf8'), 'customized bus-created instructions\n');

  await vscode.commands.executeCommand('portableAiBus.startHarness');
  endpoint = await readEndpoint(first);
  credentialDir = await credentialDirectory(first, endpoint.instanceId);
  await updateWorkspaceFoldersAndWait(0, 1, [], [first], [second]);
  await assertHarnessStopped(first, endpoint.port, credentialDir, 'workspace-folder removal');

  assert.equal(normalizePath(vscode.workspace.workspaceFolders?.[0].uri.fsPath), normalizePath(second));
  const unsafe = path.join(fixtureRoot, 'unsafe');
  const outside = path.join(fixtureRoot, 'outside');
  await Promise.all([fs.mkdir(unsafe), fs.mkdir(outside)]);
  await fs.writeFile(path.join(outside, 'sentinel.txt'), 'outside must remain unchanged\n', 'utf8');
  await fs.mkdir(path.join(unsafe, '.ai-bus'));
  await fs.symlink(outside, path.join(unsafe, '.ai-bus', 'bin'), process.platform === 'win32' ? 'junction' : 'dir');
  await fs.symlink(outside, path.join(unsafe, 'docs'), process.platform === 'win32' ? 'junction' : 'dir');
  await updateWorkspaceFoldersAndWait(0, 0, [unsafe], [], [unsafe, second]);
  await pickFirst();
  await assert.rejects(
    vscode.commands.executeCommand('portableAiBus.initializeWorkspace'),
    /ancestor outside its root/
  );
  assert.equal(await fs.readFile(path.join(outside, 'sentinel.txt'), 'utf8'), 'outside must remain unchanged\n');
  await updateWorkspaceFoldersAndWait(0, 1, [], [unsafe], [second]);
  await vscode.commands.executeCommand('portableAiBus.initializeWorkspace');
  await vscode.commands.executeCommand('portableAiBus.startHarness');
  endpoint = await readEndpoint(second);
  status = await authenticatedStatus(second, endpoint);
  assert.equal(status.ok, true);
  assert.equal(status.workerLeases.instanceId, endpoint.instanceId);
  credentialDir = await credentialDirectory(second, endpoint.instanceId);
  await fs.writeFile(shutdownState, `${JSON.stringify({
    endpointPath: endpointPath(second),
    lockPath: path.join(second, '.ai-bus', 'runtime', 'harness', 'server.lock'),
    credentialDir,
    port: endpoint.port
  }, null, 2)}\n`, 'utf8');

  await vscode.commands.executeCommand('portableAiBus.stopHarness');
  const devKitMarker = path.join(second, '.ai-bus', 'toolchains', 'skse-devkit', 'operator-owned.txt');
  await fs.mkdir(path.dirname(devKitMarker), { recursive: true });
  await fs.writeFile(devKitMarker, 'operator-owned Dev Kit payload\n', 'utf8');
  // Exercise WorkspaceBus.remove directly so the modal command cannot turn a cancelled
  // confirmation into a false-positive test. Removal does not use ExtensionContext.
  await new WorkspaceBus({}).remove(second);
  assert.equal(await fs.readFile(devKitMarker, 'utf8'), 'operator-owned Dev Kit payload\n');
  await assert.rejects(fs.access(path.join(second, '.ai-bus', 'bin')), { code: 'ENOENT' });
  await assert.rejects(fs.access(path.join(second, '.ai-bus', 'install-state.json')), { code: 'ENOENT' });
  const postRemoveExclude = await fs.readFile(path.join(second, '.git', 'info', 'exclude'), 'utf8');
  assert.match(postRemoveExclude, /^\.ai-bus\/toolchains\/$/m);
  assert.doesNotMatch(postRemoveExclude, /^\.ai-bus\/$/m);
  console.log('Portable AI Bus VS Code integration smoke passed.');
}

async function assertInstalledExtension() {
  const extension = vscode.extensions.getExtension('local-dev.portable-ai-bus');
  assert.ok(extension, 'installed Portable AI Bus extension must be discoverable');
  const extensionsDir = process.env.PAB_EXPECT_EXTENSIONS_DIR;
  const sourceRoot = process.env.PAB_SOURCE_ROOT;
  assert.ok(extensionsDir && sourceRoot, 'installed smoke requires expected path variables');
  assert.equal(await isPathInside(extensionsDir, extension.extensionPath), true, 'extension must load from isolated extensions directory');
  assert.notEqual(normalizePath(extension.extensionPath), normalizePath(sourceRoot), 'installed smoke must not load the source checkout');
  for (const relative of [
    'dist/extension.js', 'dist/harness.js', 'dist/mailbox.js', 'dist/worker-client.js',
    'dist/evidence.js', 'dist/claim-walk.js',
    'dist/workspace-key.js', 'dist/brain/cli.js', 'dist/brain/process-host.js',
    'brains/agent-seat.js', 'scripts/bus-up.js', 'scripts/bus-restart.js', 'scripts/bus-processes.js',
    'scripts/bus-console.js', 'scripts/bus-tick.js',
    'node_modules/node-pty/package.json', 'node_modules/@anthropic-ai/sdk/package.json',
    'bin/validate_ai_bus.js', 'providers/providers.json',
    'docs/AUTH.md', 'docs/DISTRIBUTION.md',
    'templates/capabilities.json', 'templates/providers/claude/CLAUDE.md',
    'templates/providers/codex/AGENTS.md', 'templates/providers/grok/GROK.md'
  ]) {
    await fs.access(path.join(extension.extensionPath, relative));
  }
  await extension.activate();
}

async function isPathInside(parent, child) {
  const canonicalParent = normalizePath(await fs.realpath(parent));
  const canonicalChild = normalizePath(await fs.realpath(child));
  return canonicalChild.startsWith(`${canonicalParent}${path.sep}`);
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function endpointPath(root) {
  return path.join(root, '.ai-bus', 'runtime', 'harness', 'endpoint.json');
}

async function readEndpoint(root) {
  let endpoint;
  await waitFor(async () => {
    endpoint = await fs.readFile(endpointPath(root), 'utf8').then(JSON.parse).catch(() => undefined);
    return Boolean(endpoint);
  }, `harness endpoint under ${root}`);
  return endpoint;
}

async function authenticatedStatus(root, endpoint) {
  const credentialDir = await credentialDirectory(root, endpoint.instanceId);
  const tokenPath = path.join(credentialDir, 'operator.token');
  const token = (await fs.readFile(tokenPath, 'utf8')).trim();
  const response = await fetch(`http://127.0.0.1:${endpoint.port}/v1/status`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  return response.json();
}

async function credentialDirectory(root, instanceId) {
  const canonical = await fs.realpath(root);
  const identity = await fs.stat(canonical, { bigint: true });
  assert.notEqual(identity.ino, 0n, 'workspace filesystem must expose a stable directory identity');
  const material = `filesystem-v1:${identity.dev}:${identity.ino}`;
  const workspaceKey = createHash('sha256').update(material).digest('hex').slice(0, 24);
  const directory = path.join(os.homedir(), '.portable-ai-bus', 'credentials', workspaceKey, instanceId);
  const ledger = process.env.PAB_VSCODE_CREDENTIAL_LEDGER;
  if (ledger) await fs.appendFile(ledger, `${JSON.stringify({ directory })}\n`, 'utf8');
  return directory;
}

async function assertHarnessStopped(root, port, credentialDir, label) {
  await Promise.all([
    waitForMissing(endpointPath(root), `endpoint after ${label}`),
    waitForMissing(path.join(root, '.ai-bus', 'runtime', 'harness', 'server.lock'), `lock after ${label}`),
    waitForMissing(credentialDir, `credentials after ${label}`),
    waitFor(async () => !(await canConnect(port)), `connection refusal after ${label}`)
  ]);
}

// VS Code may update workspaceFolders before the change event; another mutation is
// invalid until the event has fired. Subscribe first so even a fast event is seen.
async function updateWorkspaceFoldersAndWait(start, deleteCount, added, removed, expected) {
  const paths = (folders) => folders.map((folder) => normalizePath(folder.uri.fsPath));
  const matches = (actual, wanted) => actual.length === wanted.length &&
    actual.slice().sort().every((entry, index) => entry === wanted[index]);
  const addedPaths = added.map(normalizePath).sort();
  const removedPaths = removed.map(normalizePath).sort();
  let listener;
  let timer;
  const changed = new Promise((resolve) => {
    listener = vscode.workspace.onDidChangeWorkspaceFolders((event) => {
      if (matches(paths(event.added), addedPaths) && matches(paths(event.removed), removedPaths)) resolve(true);
    });
    timer = setTimeout(() => resolve(false), 10_000);
  });
  try {
    assert.equal(vscode.workspace.updateWorkspaceFolders(start, deleteCount,
      ...added.map((folder) => ({ uri: vscode.Uri.file(folder) }))), true);
    assert.equal(await changed, true, 'Timed out waiting for matching workspace-folder change event.');
    assert.deepEqual(paths(vscode.workspace.workspaceFolders || []), expected.map(normalizePath));
  } finally {
    clearTimeout(timer);
    listener?.dispose();
  }
}

async function waitForMissing(candidate, label) {
  await waitFor(() => fs.access(candidate).then(() => false, () => true), label);
}

async function waitFor(predicate, label, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

function canConnect(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const finish = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(300, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

module.exports = { run };

function normalizePath(value) {
  const resolved = path.resolve(value || '');
  return process.platform === 'win32' ? resolved.toLocaleLowerCase('en-US') : resolved;
}
