const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawn } = require('node:child_process');
const { commandLineFromArguments, commandLineFromPs, identifyNodeProcess, listNodeProcesses, processesForRoot, stopExactProcesses } = require('../scripts/bus-processes.js');

const posixOnly = process.platform === 'win32' ? 'macOS and Linux only' : false;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('a project folder with a space is read whole, from ps and from the argument list', () => {
  const fromPs = identifyNodeProcess({ pid: 1, commandLine: commandLineFromPs('/usr/bin/node /kit/dist/harness.js serve --root /work/Game Two --workdir /work/Game Two --port 0') });
  const fromProc = identifyNodeProcess({ pid: 2, commandLine: commandLineFromArguments(['node', '/kit/dist/harness.js', 'serve', '--root', '/work/Game Two', '--workdir', '/work/Game Two', '--port', '0']) });
  for (const item of [fromPs, fromProc]) {
    assert.equal(item.type, 'harness');
    assert.equal(item.root, '/work/Game Two');
    assert.equal(item.workdir, '/work/Game Two');
  }
  assert.deepEqual(processesForRoot([fromPs, fromProc], '/work/Game'), [], 'the bus of /work/Game must not claim them');
  const last = identifyNodeProcess({ pid: 3, commandLine: commandLineFromPs('node /kit/scripts/bus-supervise.js --seats codex,grok --root /work/Game Two') });
  assert.equal(last.root, '/work/Game Two');
  assert.deepEqual(last.seats, ['codex', 'grok']);
});

test('a shell or an editor that only mentions the bus is not a bus program', () => {
  assert.equal(commandLineFromPs('sh -c node /kit/dist/harness.js serve --root /work/a'), undefined);
  assert.equal(commandLineFromArguments(['vim', '/kit/dist/harness.js', 'serve']), undefined);
});

test('nothing is stopped if one of the programs belongs to another user', async () => {
  const sent = [];
  const kill = (pid, name) => {
    if (name === 0) { if (pid === 12) throw Object.assign(new Error('no'), { code: 'EPERM' }); return; }
    sent.push([pid, name]);
  };
  await assert.rejects(stopExactProcesses([{ pid: 11 }, { pid: 12 }], 300, { platform: 'linux', kill }), /Nothing was stopped: 12/);
  assert.deepEqual(sent, []);
});

test('the supervisor goes first; a program without its own group is reached; a deaf one is ended by force', async () => {
  const live = new Set([21, 22]), sent = [];
  const kill = (pid, name) => {
    const target = Math.abs(pid);
    if (!live.has(target) || pid === -21) throw Object.assign(new Error('gone'), { code: 'ESRCH' });   // 21 has no group of its own
    if (name === 0) return;
    sent.push([pid, name]);
    if (target === 21 || name === 'SIGKILL') live.delete(target);
  };
  await stopExactProcesses([{ pid: 21, type: 'harness' }, { pid: 22, type: 'supervisor' }], 900, { platform: 'linux', kill });
  assert.deepEqual(sent, [[-22, 'SIGTERM'], [21, 'SIGTERM'], [-22, 'SIGKILL']]);
});

test('real programs: found by their whole folder name, and ended even if they ignore the request', { skip: posixOnly }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-posix-'));
  const root = path.join(folder, 'Gäme Two');
  fs.mkdirSync(root);
  const file = path.join(folder, 'harness.js');
  fs.writeFileSync(file, "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);");
  const child = spawn(process.execPath, [file, 'serve', '--root', root], { detached: true, stdio: 'ignore' });
  t.after(() => { try { process.kill(child.pid, 'SIGKILL'); } catch { /* ended */ } fs.rmSync(folder, { recursive: true, force: true }); });
  await wait(700);
  const mine = processesForRoot(listNodeProcesses(), root);
  assert.deepEqual(mine.map((item) => item.pid), [child.pid]);
  assert.deepEqual(processesForRoot(listNodeProcesses(), path.join(folder, 'Gäme')), []);
  await stopExactProcesses(mine, 3000);
  assert.equal(alive(child.pid), false);
});
