const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const test = require('node:test');
require('./helpers/require-fresh-dist')();
const scriptStage = require('./helpers/script-stage');

const RUNTIME = '.ai-bus/runtime';

function supervised(t) {
  const stage = scriptStage(t, ['bus-supervise.js']);
  const brain = path.join(stage.root, 'brain.js');
  // A real program stands in for the worker. A sweep that ends workers may only hit this one.
  const worker = spawn(process.execPath, ['-e', "process.on('message', () => process.send('here'))"],
    { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
  worker.on('error', () => { /* a closed channel shows as "gone" */ });
  t.after(() => worker.kill());
  return {
    ...stage, worker,
    row: { type: 'brain', seat: 'managed', pid: worker.pid, root: stage.root, workdir: stage.root, brain },
    sweep: () => stage.run('bus-supervise.js', ['--workdir', stage.root, '--seats', 'managed', '--brain', brain, '--once']).stdout,
    // startBrain opens this file before it starts anything, so nobody has to wait for a launch.
    launched: () => fs.existsSync(stage.file(`${RUNTIME}/brain-managed.log`)),
    alarm: () => stage.json(`${RUNTIME}/dead-seats.json`,
      { version: 1, seats: [{ seat: 'managed', reason: 'no brain process', at: '2026-01-01T00:00:00.000Z' }] }),
    alarmed: () => fs.existsSync(stage.file(`${RUNTIME}/dead-seats.json`))
  };
}

test('a worker with older code is reported, and it goes on working', async (t) => {
  const bus = supervised(t);
  bus.programs([bus.row]);
  bus.json(`${RUNTIME}/brain-managed.code.json`,
    { pid: bus.worker.pid, distRoot: bus.file('stage/bin'), loadedDistMtimeMs: 1 });

  const output = bus.sweep();
  assert.match(output, /managed stale-code: dist changed.*NOT restarting/);
  assert.match(fs.readFileSync(bus.file(`${RUNTIME}/stale-code.json`), 'utf8'), /"managed"/);
  assert.equal(bus.launched(), false, 'no second worker may be started');
  const answer = await new Promise((resolve) => {
    bus.worker.once('message', resolve);
    bus.worker.once('exit', () => resolve('gone'));
    setTimeout(resolve, 2_000, 'silent').unref();
    bus.worker.send('still there?', () => {});
  });
  assert.equal(answer, 'here', 'the worker was ended in the middle of its work');
});

test('a sweep that cannot see the programs keeps the alarm and starts nothing', (t) => {
  const bus = supervised(t);
  bus.alarm();
  bus.programs(null);
  assert.match(bus.sweep(), /process list unreadable/, 'the sweep must have been blind, or this shows nothing');
  assert.equal(bus.alarmed(), true, 'not seeing a worker is no proof that it came back');
  assert.equal(bus.launched(), false);
});

test('a sweep that sees the worker alive clears the alarm', (t) => {
  const bus = supervised(t);
  bus.alarm();
  bus.programs([bus.row]);
  assert.doesNotMatch(bus.sweep(), /unreadable/);
  assert.equal(bus.alarmed(), false);
});
