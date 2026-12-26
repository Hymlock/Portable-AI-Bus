const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawn } = require('node:child_process');
const { argvFromPs, identifyNodeProcess, listNodeProcesses, processesForRoot, stopExactProcesses } = require('../scripts/bus-processes.js');

const posixOnly = process.platform === 'win32' ? 'macOS and Linux only' : false;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const fromPs = (pid, line) => { const argv = argvFromPs(line, (file) => !file.startsWith('/work/')); return argv && identifyNodeProcess({ pid, argv }); };

test('a project folder with a space is read whole, from ps and from the argument list', () => {
  const ps = fromPs(1, '/usr/bin/node /kit two/dist/harness.js serve --root /work/Game Two --workdir /work/Game Two --port 0');
  const proc = identifyNodeProcess({ pid: 2, argv: ['node', '/kit two/dist/harness.js', 'serve', '--root=/work/Game Two', '--workdir', '/work/Game Two', '--port', '0'] });
  for (const item of [ps, proc]) {
    assert.equal(item.type, 'harness');
    assert.equal(item.root, '/work/Game Two');
    assert.equal(item.workdir, '/work/Game Two');
  }
  assert.deepEqual(processesForRoot([ps, proc], '/work/Game'), [], 'the bus of /work/Game must not claim them');
  assert.equal(identifyNodeProcess({ pid: 3, argv: ['node', '/kit/harness.js', 'serve', '--root', '/work/Game" Two'] }).root, '/work/Game" Two');
  const last = fromPs(4, 'node /kit/scripts/bus-supervise.js --seats codex,grok --root /work/Game Two');
  assert.equal(last.root, '/work/Game Two');
  assert.deepEqual(last.seats, ['codex', 'grok']);
});

test('the supervisor that bus-up starts is recognized from ps, with its --managed at the end', () => {
  const line = 'node /kit/scripts/bus-supervise.js --root /work/Game Two --workdir /work/Game Two --brain /work/none.js --seats codex,grok --managed';
  const item = fromPs(5, line);
  assert.equal(item?.type, 'supervisor');
  assert.equal(item.root, '/work/Game Two');
  assert.deepEqual(item.seats, ['codex', 'grok']);
  assert.match(item.commandLine, / --managed$/);
  // Without a value it counts only there, and never when it is part of a folder name that exists.
  assert.equal(fromPs(5, 'node /kit/dist/harness.js serve --root /work/Game --managed'), undefined);
  assert.equal(fromPs(5, 'node /kit/scripts/bus-supervise.js --managed --root /work/Game --seats codex'), undefined);
  // Only the script itself counts, not a value that mentions the supervisor.
  assert.equal(fromPs(5, 'node /kit/dist/brain/cli.js --root /work/Game --seat codex --brain /work/bus-supervise.js --managed'), undefined);
  assert.equal(fromPs(5, 'node /kit/dist/harness.js serve --root /work/bus-supervise.js x --port 0 --managed'), undefined);
  assert.equal(fromPs(5, 'node /kit/my-bus-supervise.js --root /work/Game --seats codex --managed'), undefined);
  const last = 'node /kit/scripts/bus-supervise.js --seats codex --root /work/Game --managed';
  assert.equal(argvFromPs(last, (file) => ['/kit/scripts/bus-supervise.js', '/work/Game --managed'].includes(file)), undefined);
});

test('a program that only mentions the bus is not a bus program', () => {
  const tail = ['/kit/dist/harness.js', 'serve', '--root', '/work/Game'];
  assert.equal(identifyNodeProcess({ pid: 123, argv: ['node', '/work/other.js', ...tail] }), undefined);
  assert.equal(identifyNodeProcess({ pid: 123, commandLine: 'node.exe C:/work/other.js C:/kit/dist/harness.js serve --root C:/work/Game' }), undefined);
  assert.equal(identifyNodeProcess({ pid: 123, commandLine: '"C:/Program Files/node.exe" "C:/work/note.js" "C:/kit/dist/harness.js serve --root C:/work/Game"' }), undefined);
  assert.equal(identifyNodeProcess({ pid: 123, argv: ['node', '-e', 'x', ...tail] }), undefined);
  assert.equal(fromPs(123, `node /work/other.js ${tail.join(' ')}`), undefined);
  assert.equal(identifyNodeProcess({ pid: 123, argv: ['node', '--eval=setInterval(()=>{},1000)', ...tail] }), undefined);
  assert.equal(identifyNodeProcess({ pid: 123, argv: ['node', '--require', ...tail] }), undefined, 'here the script is "serve"');
  assert.equal(fromPs(123, `node /work/other ${tail.join(' ')}`), undefined);
  assert.equal(fromPs(123, `node ${tail.join(' ')} --foo bar`), undefined);
  // Two readings of one line: refused when the longer name really exists.
  const two = 'node /kit/dist/harness.js serve --root /work/Game --workdir /work/Other';
  assert.ok(argvFromPs(two, (file) => file === '/kit/dist/harness.js'));
  assert.equal(argvFromPs(two, (file) => ['/kit/dist/harness.js', '/work/Game --workdir /work/Other'].includes(file)), undefined);
  assert.equal(identifyNodeProcess({ pid: 1, argv: ['node', '--eval=run();// /kit/dist/harness.js', 'serve', '--root', '/work/Game'] }), undefined);
  assert.equal(argvFromPs(`sh -c node ${tail.join(' ')}`), undefined);
  assert.equal(argvFromPs('node /kit/dist/harness.js serve --root /work/a --root /work/b', () => true), undefined);
});

test('a server started with --root . belongs only to the project whose endpoint names it', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-dot-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.ai-bus', 'runtime', 'harness'), { recursive: true });
  fs.writeFileSync(path.join(root, '.ai-bus', 'runtime', 'harness', 'endpoint.json'), '{"pid":31}');
  const list = [31, 32].map((pid) => ({ type: 'harness', pid, root: '.', workdir: '.' }));
  assert.deepEqual(processesForRoot(list, root).map((item) => item.pid), [31]);
  assert.deepEqual(processesForRoot(list, process.cwd()), []);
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

test('a running program of a folder with a space and letters of other languages is found', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pab Café Ж '));
  const script = path.join(root, 'harness.js');
  fs.writeFileSync(script, "process.stdout.write('up'); setTimeout(() => {}, 30000)");
  const child = spawn(process.execPath, [script, 'serve', '--root', root], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const gone = new Promise((resolve) => child.once('exit', resolve));
  t.after(async () => { child.kill(); await gone; fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }); });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  assert.deepEqual(processesForRoot(listNodeProcesses(), root).map((item) => item.pid), [child.pid]);
});
