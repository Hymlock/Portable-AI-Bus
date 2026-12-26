#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { workerSeats, listNodeProcesses, processesForRoot, samePath, stopExactProcesses } = require('./bus-processes');
const { staleCodeWarning } = require('./bus-supervise');

const REPO = path.resolve(__dirname, '..');
const DIST = fs.existsSync(path.join(REPO, 'dist', 'brain', 'cli.js'))
  ? path.join(REPO, 'dist')
  : path.join(REPO, 'bin');

function option(name, fallback) {
  return uniqueOption(name) ?? fallback;
}

function uniqueOption(name) {
  const indexes = process.argv.flatMap((value, index) => value === name ? [index] : []);
  if (indexes.length > 1) throw new Error(`Duplicate option: ${name}`);
  if (indexes.length === 0) return undefined;
  const value = process.argv[indexes[0] + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${name}.`);
  return value;
}

function checkOptionSyntax(){
  const allowed=new Set(['--root','--workdir','--claim-repo','--console','--brains','--brain','--lease-timeout-s']);
  const seen=new Set();
  for(let i=2;i<process.argv.length;i++){
    const key=process.argv[i];
    if(key==='--stop-only'&&!seen.has(key)){seen.add(key);continue;}
    if(!allowed.has(key))throw new Error('Unknown restart option: '+key);
    if(seen.has(key))throw new Error('Duplicate option: '+key);
    seen.add(key);
    if(process.argv[i+1]===undefined||process.argv[i+1].startsWith('--'))throw new Error('Missing value for '+key+'.');
    i++;
  }
}

/**
 * A lease proves that a seat is currently between receiving and completing a wake, not that its
 * brain is alive. Verify the long-lived process and the code marker it writes after loading
 * instead, so a busy seat and a genuinely dead seat cannot be confused.
 */
function unreadyBrainCodeMarkers({ root, brains, processes, distRoot = DIST }) {
  return brains.filter((seat) => {
    const running = processes.find((item) => item.seat === seat);
    return !running || Boolean(staleCodeWarning({
      coordinationRoot: root,
      seat,
      pid: running.pid,
      distRoot
    }));
  });
}

async function main(stopOnly = false) {
  if (process.env.PORTABLE_AI_BUS_WORKER) throw new Error("A background worker cannot end or restart its own bus. Ask the assistant in the owner's chat window.");
  checkOptionSyntax();
  const repo = REPO;
  const root = path.resolve(option('--root', process.cwd()));
  const workdir = path.resolve(option('--workdir', root));
  const claimRepo = path.resolve(uniqueOption('--claim-repo') ?? root);
  // Same rule as bus-up: any funded vendor can pilot the chat interface, and the OTHER TWO spin
  // up as brains. Derived, not hardcoded - a fixed pair would only be right while one particular
  // seat happens to be piloting. bus-up enforces the ceiling; this must not disagree with it.
  const consoleSeat = option('--console', 'claude');
  const brains = workerSeats(consoleSeat, uniqueOption('--brains'));
  const brainFile = path.resolve(option('--brain', path.join(repo, 'brains', 'agent-seat.js')));
  const timeoutSeconds=Number(option('--lease-timeout-s','120'));
  if(!Number.isFinite(timeoutSeconds)||timeoutSeconds<=0)throw new Error('Invalid --lease-timeout-s.');
  const leaseTimeoutMs=Math.max(1,timeoutSeconds)*1000;
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`--root is not a directory: ${root}`);
  if (!fs.statSync(workdir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`--workdir is not a directory: ${workdir}`);
  if (!fs.statSync(claimRepo, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`--claim-repo is not a directory: ${claimRepo}`);

  if (stopOnly || process.argv.includes('--stop-only')) {
    const running = processesForRoot(listNodeProcesses(), root);
    await stopExactProcesses(running);
    process.stdout.write(`stopped      ${running.map((item) => `${item.type}${item.seat ? ':' + item.seat : ''} ${item.pid}`).join(', ') || 'nothing was running'}\n`);
    process.stdout.write('note         joint voice and the connection to a remote helper are separate programs; they were not ended\n');
    return;
  }

  // The exact argument vector is used for both preflight and actual startup.
  // Validate before enumerating or stopping any running process.
  const startupArgs=[
    path.join(repo, 'scripts', 'bus-up.js'),'--root',root,'--workdir',workdir,'--claim-repo',claimRepo,
    '--console',consoleSeat,'--brains',brains.join(',')||'none','--brain',brainFile
  ];
  const checked=spawnSync(process.execPath,[...startupArgs,'--check'],{cwd:repo,encoding:'utf8',windowsHide:true});
  process.stdout.write(checked.stdout||'');process.stderr.write(checked.stderr||'');
  if(checked.error||checked.status!==0)throw new Error('Startup preflight refused; no processes stopped.');
  // A process or permission may change after preflight; runtime verification
  // below remains authoritative, and this check makes no health guarantee.
  const exact = processesForRoot(listNodeProcesses(), root);
  const owned = exact.filter((item) =>
    item.type === 'harness' || item.type === 'brain' || item.type === 'supervisor');
  process.stdout.write(`stopping     ${owned.length} exact-root process(es): ${owned.map((item) => item.pid).join(', ') || 'none'}\n`);
  await stopExactProcesses(owned);

  const result=spawnSync(process.execPath,startupArgs,{cwd:repo,encoding:'utf8',windowsHide:true});
  process.stdout.write(result.stdout || '');
  process.stderr.write(result.stderr || '');
  if (result.status !== 0) throw new Error(`bus-up failed with exit ${result.status}`);

  const after = processesForRoot(listNodeProcesses(), root);
  const harnesses = after.filter((item) => item.type === 'harness' && samePath(item.workdir, workdir));
  const supervisors = after.filter((item) => item.type === 'supervisor'
    && samePath(item.workdir, workdir)
    && samePath(item.brain, brainFile)
    && [...item.seats].sort().join(',') === [...brains].sort().join(','));
  const missing = brains.filter((seat) => !after.some(
    (item) => item.type === 'brain' && item.seat === seat && samePath(item.workdir, workdir) && samePath(item.brain, brainFile)
  ));
  // Without workers there is nothing to supervise.
  if (harnesses.length !== 1 || supervisors.length !== (brains.length ? 1 : 0) || missing.length) {
    throw new Error(
      `Restart verification failed: harnesses=${harnesses.length}; supervisors=${supervisors.length}; `
      + `missing brains=${missing.join(',') || 'none'}`
    );
  }
  process.stdout.write(
    `restart      verified exact root/workdir; harness ${harnesses[0].pid}; `
    + `supervisor ${supervisors[0]?.pid ?? 'none'}; brains ${brains.join(',') || 'none'}\n`
  );

  if (!brains.length) return;
  const deadline = Date.now() + leaseTimeoutMs;
  let unreadyBrains = [...brains];
  while (Date.now() < deadline) {
    const current = processesForRoot(listNodeProcesses(), root)
      .filter((item) => item.type === 'brain'
        && samePath(item.workdir, workdir)
        && samePath(item.brain, brainFile));
    unreadyBrains = unreadyBrainCodeMarkers({ root, brains, processes: current });
    if (unreadyBrains.length === 0) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
  if (unreadyBrains.length) {
    throw new Error(`Brain/code verification timed out for: ${unreadyBrains.join(', ')}`);
  }
  process.stdout.write(`brains       live with matching loaded-code markers: ${brains.join(',')}\n`);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`bus-restart FAILED: ${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { unreadyBrainCodeMarkers, stopOnly: () => main(true) };
