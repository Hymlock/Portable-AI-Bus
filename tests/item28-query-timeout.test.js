const assert = require('node:assert/strict');
const test = require('node:test');
const { listNodeProcesses } = require('../scripts/bus-processes');

// The tick, the start and the supervisor all wait for this query. Without a limit, one hanging
// system program silences the bus, and that looks exactly like a quiet bus.
for (const platform of ['win32', 'darwin']) {
  // Linux reads /proc itself, which can't hang, so it has no query there.
  test(`the program query on ${platform} has a limit, and an incomplete answer is an error`, () => {
    const commandLine = 'node dist/harness.js serve --root project';
    const list = platform === 'win32'
      ? JSON.stringify([{ ProcessId: 42, CommandLine: commandLine }])
      : `   42 ${commandLine}\n`;
    const calls = [];
    const query = (answer) => listNodeProcesses({
      platform,
      spawn: (...call) => { calls.push(call); return { stdout: list, stderr: '', ...answer }; }
    });

    assert.deepEqual(query({ status: 0 }).map((item) => [item.type, item.pid]), [['harness', 42]]);
    assert.equal(calls.length, 1);
    const limit = calls[0][2].timeout;
    assert.ok(Number.isInteger(limit) && limit >= 1_000 && limit <= 30_000, `limit is ${limit}`);

    const expired = Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' });
    for (const answer of [
      { status: null, signal: 'SIGTERM', error: expired },
      { status: null, signal: 'SIGTERM' },
      { status: 1 }
    ]) {
      assert.throws(() => query(answer), /Cannot inspect Node processes safely/);
    }
  });
}
