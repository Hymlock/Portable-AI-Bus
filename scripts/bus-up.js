#!/usr/bin/env node
/**
 * `bus-up` — one command that brings the whole bus into a working state.
 *
 *   node scripts/bus-up.js --root "<bus root>" [--workdir "<repo>"] [--claim-repo "<repo>"] [--console <seat>] [--brains a,b,c]
 *
 * What it does, in order, and each step is idempotent so it is safe to re-run:
 *
 *   1. start the harness if it is not already serving
 *   2. register every seat that does not exist yet
 *   3. give the baton to the console seat ONLY IF nobody is holding it, or the holder has
 *      gone stale - never take it from an agent that is actively working
 *   4. start a detached brain for each working seat, skipping any that already has one
 *   5. start one detached supervisor for those brains, skipping it if already running
 *   6. print the truth: who is attended, who holds the baton, what the goal is
 *
 * Written because "initiate the bus" was five commands nobody could remember in order, and a
 * half-initiated bus looks identical to a working one until something needs to move.
 */

// Whoever starts the bus for the first time needs the reason, not the lines of our program.
process.on('uncaughtException', (error) => {
  console.error(`bus-up FAILED: ${error?.message ?? error}`);
  process.exit(1);
});
if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error(`The bus needs Node.js 22 or newer. This computer has ${process.versions.node}.\nInstall the current version from nodejs.org, then run the command again.`);
  process.exit(1);
}

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID}=require('node:crypto');
const {
  signInHint, workerSummary,
  FUNDED_SEATS,
  workerSeats,
  bootstrapCoordinationRoot,
  listNodeProcesses,
  processesForRoot,
  onSyncedDrive,
  samePath
} = require('./bus-processes');

const REPO = path.resolve(__dirname, '..');
const DIST = fs.existsSync(path.join(REPO, 'dist', 'harness.js'))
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

function checkOptionSyntax() {
  const values=new Set(['--root','--workdir','--claim-repo','--console','--brains','--brain']);
  const seen=new Set();
  for(let i=2;i<process.argv.length;i++){
    const key=process.argv[i];
    if(seen.has(key))throw new Error('Duplicate option: '+key);
    seen.add(key);
    if(key==='--check')continue;
    if(!values.has(key))throw new Error('Unknown startup option: '+key);
    if(process.argv[i+1]===undefined||process.argv[i+1].startsWith('--'))throw new Error('Missing value for '+key+'.');
    i++;
  }
}
checkOptionSyntax();
const checkOnly=process.argv.includes('--check');

const defaultRoot = path.basename(REPO) === '.ai-bus' ? path.dirname(REPO) : process.cwd();
const root = path.resolve(option('--root', defaultRoot));
const {readManagedWorkers,writeManagedWorkers,managedWorkersAckPath}=require('./bus-supervise');
const previousWorkers=readManagedWorkers(root);
const workdir = path.resolve(option('--workdir', previousWorkers?.workdir??root));
const claimRepo = path.resolve(uniqueOption('--claim-repo') ?? root);
if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
  throw new Error(`--root is not a directory: ${root}\nIf the name of your folder has a space in it, put it in quotation marks: --root "My Project"`);
}
if (!fs.statSync(claimRepo, { throwIfNoEntry: false })?.isDirectory()) {
  throw new Error(`--claim-repo is not a directory: ${claimRepo}`);
}
// The three funded vendors. ANY of them can be the pilot - whichever one is holding the chat
// interface - and the other two spin up as brains. So the brain list is DERIVED from who is
// piloting rather than hardcoded, and there are never more than two brains.
//
// The old defaults were `--console codex --brains claude,codex,grok`: a redundant brain beside
// the chat interface, plus codex as both console and brain. Hardcoding `codex,grok` instead
// would only have been right while claude happens to be the pilot.
const consoleSeat = option('--console', previousWorkers?.console??'claude');
const explicitBrains=uniqueOption('--brains');
const brainSeats = explicitBrains===undefined && previousWorkers?.console===consoleSeat ? previousWorkers.seats.slice() : workerSeats(consoleSeat, explicitBrains);
const brainFile = path.resolve(option('--brain', previousWorkers?.brain??path.join(REPO, 'brains', 'agent-seat.js')));
const allSeats = [...new Set([consoleSeat, ...brainSeats])];

// A brain exists to give a seat a wake loop when nothing live is driving it. The console seat is
// ALREADY driven - by the chat interface holding it - so giving it a brain too starts a second
// driver on the same vendor wallet, doubling that vendor's concurrency for no gain. That is how a
// `claude` brain ended up running beside the claude chat interface, contending for the same link
// (repeated link-failed) and producing the only console-window flash measured on 2026-08-11.
if (brainSeats.includes(consoleSeat)) {
  console.error(
    `Refusing to start: --console ${consoleSeat} is also in --brains. The console seat is driven by`
    + ` its live interface and must not also get a brain.\n`
    + `  try: --console ${consoleSeat} --brains ${brainSeats.filter((s) => s !== consoleSeat).join(',') || '<other seats>'}`
  );
  process.exit(2);
}

// Three funded vendors, one of them piloting, so at most two brains. A third brain can only mean
// one wallet is driving two seats at once - which is what the retired `worker` seat did on codex's
// wallet, silently doubling that vendor's concurrency.
const MAX_BRAINS = FUNDED_SEATS.length - 1;
if (brainSeats.length > MAX_BRAINS) {
  console.error(
    `Refusing to start: ${brainSeats.length} brains requested (${brainSeats.join(', ')}), but at most`
    + ` ${MAX_BRAINS} can be active - one vendor pilots the chat interface and the other two get brains.`
  );
  process.exit(2);
}

if(new Set(brainSeats).size!==brainSeats.length)throw new Error('Duplicate brain seat.');
const {isSeatName,uniqueSeatNames}=require(path.join(DIST,'seat-name.js'));
if(!isSeatName(consoleSeat)||brainSeats.some(s=>!isSeatName(s)))throw new Error('Invalid console or brain seat name.');
uniqueSeatNames([consoleSeat,...brainSeats]);
for(const [label,dir] of [['--root',root],['--workdir',workdir],['--claim-repo',claimRepo]]){
  if(!fs.statSync(dir,{throwIfNoEntry:false})?.isDirectory())throw new Error(label+' is not a directory: '+dir);
}
// Without workers their program isn't needed. An installation without VS Code doesn't have it.
for(const file of [...(brainSeats.length?[brainFile]:[]),...['mailbox.js','harness.js','worker-client.js','brain/cli.js','seat-name.js','lock-owner.js'].map(name=>path.join(DIST,name))]){
  if(!fs.statSync(file,{throwIfNoEntry:false})?.isFile())throw new Error('Required startup file is missing: '+file+(file===brainFile?'. Start the bus with the scripts in your copy of the repository, or use --brains none.':''));
}
if(samePath(brainFile,path.join(REPO,'brains','agent-seat.js'))&&brainSeats.some(s=>!FUNDED_SEATS.includes(s))){
  throw new Error('Default agent-seat brain requires a funded seat; custom seats need their own brain.');
}
const log = (line) => console.log(line);

/**
 * Start a long-lived background process with no visible window, which outlives this script.
 *
 * `detached: true` + `windowsHide: true` + stdio to a file is the combination that satisfies
 * both halves, and it is measured rather than assumed — a probe launched sleepers under each
 * variant, then checked from a SEPARATE shell:
 *
 *   detached + windowsHide   no window, survived the launching shell   <- this
 *   windowsHide alone        no window, DIED with the launching shell (job object)
 *   Start-Process -Hidden    SURVIVED, but opened a Windows Terminal window every time
 *
 * The middle row is why detaching is not optional: the shell that runs this script belongs to
 * a job object that kills its tree on exit, so a merely-hidden child dies seconds after start
 * while the log still reads "started".
 *
 * The last row is a real dead end, not a tuning problem. A console application started by
 * `Start-Process -WindowStyle Hidden` still gets a console, and under Windows 11 that console
 * is handed to Windows Terminal — a separate process whose window the flag cannot reach.
 * Terminal then keeps the window after the shell exits, so they accumulate.
 */
function launchHidden(exe, args, logFile) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const out = fs.openSync(logFile, 'a');
  const child = spawn(exe, args, { detached: true, windowsHide: true, stdio: ['ignore', out, out] });
  child.unref();
  return child.pid ?? null;
}

function mailbox(args) {
  const result = spawnSync(process.execPath, [path.join(DIST, 'mailbox.js'), ...args, '--root', root], {
    encoding: 'utf8', windowsHide: true
  });
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || `mailbox exited ${result.status}`).trim());
  return (result.stdout || '') + (result.stderr || '');
}

// Read-only preflight uses the same mailbox binary and additive roster rule
// as startup. No initialization, bootstrap, start, or stop is performed here.
const existingStatus=JSON.parse(mailbox(['status','--json']).trim());
const checkedRoster=uniqueSeatNames([...existingStatus.agents,...allSeats]);
const kept=checkedRoster.filter(seat=>!allSeats.includes(seat));
if(checkOnly){
  log('preflight    configuration valid (read-only; startup health not tested)');
  log('seats        '+checkedRoster.join(', '));
  log('kept         '+(kept.join(', ')||'none'));
  process.exit(0);
}
// Before anything starts: with other settings the bus would only get half of what was asked for.
const running = processesForRoot(listNodeProcesses(), root);
const supervisors = running.filter((item) => item.type === 'supervisor');
const sameWorker = (item) => samePath(item.workdir, workdir) && samePath(item.brain, brainFile);
// A worker that wasn't asked for now, but was started by hand, goes on: a second start only adds.
const managedSupervisor=item=>item.type==='supervisor'&&/(?:^|\s)--managed(?:\s|$)/.test(item.commandLine??'');
const differentList=previousWorkers&&[...previousWorkers.seats].sort().join(',')!==[...brainSeats].sort().join(',');
const changeLive=Boolean(differentList&&explicitBrains!==undefined&&running.some(x=>x.type==='harness')&&previousWorkers.console===consoleSeat&&samePath(previousWorkers.workdir,workdir)&&samePath(previousWorkers.brain,brainFile));
const fits = {
  harness: (item) => samePath(item.workdir, workdir),
  supervisor: (item) => supervisors.length === 1 && sameWorker(item)
    && [...(managedSupervisor(item)?(previousWorkers?.seats??[]):item.seats)].sort().join(',') === [...brainSeats].sort().join(','),
  brain: (item) => item.seat !== consoleSeat && (!brainSeats.includes(item.seat)
    || (sameWorker(item) && running.filter((other) => other.type === 'brain' && other.seat === item.seat).length === 1))
};
if (!changeLive && running.some((item) => fits[item.type] && !fits[item.type](item))) throw otherSettings();
if(previousWorkers&&running.some(x=>x.type==='harness')&&(previousWorkers.console!==consoleSeat||!samePath(previousWorkers.workdir,workdir)||!samePath(previousWorkers.brain,brainFile)))throw otherSettings();
const runtime=path.join(root,'.ai-bus','runtime');
fs.mkdirSync(runtime,{recursive:true});
const commandLock=require(path.join(DIST,'lock-owner.js')).takeLongLock(path.join(runtime,'worker-settings.lock'));
if(typeof commandLock!=='function')throw new Error('Another bus startup or worker change is in progress. Retry after it ends.');
process.once('exit',commandLock);
if(readManagedWorkers(root)?.revision!==previousWorkers?.revision)throw new Error('Worker settings changed during preflight; retry.');
if(changeLive){reconcileManagedWorkers().catch(error=>{console.error('bus-up FAILED: '+error.message);process.exitCode=1});return;}
if(processesForRoot(listNodeProcesses(),root).some(item=>fits[item.type]&&!fits[item.type](item)))throw otherSettings();

function otherSettings() {
  const given = process.argv.slice(2);
  if (!given.includes('--root')) given.unshift('--root', root);
  const words = [path.join(REPO, 'scripts', 'bus-restart.js'), ...given].map((word) => /^[\w./:-]+$/.test(word) ? word : `"${word}"`);
  return new Error('The bus is already running in this project with other settings.\n'
    + `To use the new settings, run: node ${words.join(' ')}\n`
    + 'This ends the running workers. Let them finish first.');
}

if (!fs.existsSync(path.join(root, '.ai-bus', 'runtime', 'harness-serve.log')) && onSyncedDrive(root)) {
  log('This project is in a folder that is copied to the cloud (OneDrive, Dropbox, iCloud or Google Drive).\n'
    + "The copying can disturb the bus, and it copies your assistants' messages too.\n"
    + "Better: move the project to a normal folder on this computer's own disk.\n"
    + 'Never run the bus on two computers in the same synced folder. The bus starts now.\n');
}

// --- 1. runtime kit and seats ----------------------------------------------------

const stagedRepo = path.basename(REPO).toLowerCase() === '.ai-bus';
const outdated = [];
const created = stagedRepo ? [] : bootstrapCoordinationRoot(REPO, root, outdated);
if (outdated.length) log(`note         ${outdated.length} command(s) in .ai-bus/bin are from another version. Run scripts/install-bin.js to update them.`);
if (created.length) log(`bootstrap    installed ${created.length} missing coordination asset(s)`);
// A busy three-seat engagement crossed 535 rounds in one evening. 550 looked generous when it
// was chosen, but in practice it was a silent shutdown scheduled fifteen messages later.
mailbox(['init', '--add-agents', '--agents', allSeats.join(','), '--max-rounds', '6000']);
log(`seats ensured ${allSeats.join(', ')}`);
log(`workdir      ${workdir}`);

// --- 2. harness -----------------------------------------------------------------

function harnessAlive() {
  const endpoint = path.join(root, '.ai-bus', 'runtime', 'harness', 'endpoint.json');
  if (!fs.existsSync(endpoint)) return false;
  let pid;
  try {
    ({ pid } = JSON.parse(fs.readFileSync(endpoint, 'utf8')));
    // The endpoint file OUTLIVES the process - a power cut leaves it pointing at a dead port,
    // and trusting it cost this project a stall. Check the pid, not the file.
    process.kill(pid, 0);
  } catch (error) {
    if (error.code === 'EPERM') throw new Error('This bus is run by another user of this computer.');
    return false;
  }
  // Process enumeration failure is not evidence that the endpoint owner is dead. Fail closed;
  // otherwise an access-denied query makes ensure-up launch a competing harness.
  const processInfo = processesForRoot(listNodeProcesses(), root)
    .find((item) => item.type === 'harness' && item.pid === pid);
  if (!processInfo) return false;
  if (!samePath(processInfo.workdir, workdir)) {
    throw otherSettings();
  }
  return true;
}

/** Who holds the lock of this project's server. `own`: one of the bus's own programs, perhaps still starting. Otherwise it is VS Code. */
function serverOwner() {
  let owner;
  try {
    owner = JSON.parse(fs.readFileSync(path.join(root, '.ai-bus', 'runtime', 'harness', 'server.lock'), 'utf8'));
  } catch { return undefined; }
  if (!Number.isSafeInteger(owner?.pid) || !require(path.join(DIST, 'lock-owner.js')).lockOwnerAlive(owner)) return undefined;
  return { pid: owner.pid, own: listNodeProcesses().some((item) => item.type === 'harness' && item.pid === owner.pid) };
}

const serverLock = serverOwner();
if (harnessAlive()) {
  log('harness      already serving');
} else if (serverLock && !serverLock.own) {
  throw new Error(`Another program (process ${serverLock.pid}) already runs the server of this project. If the server runs inside VS Code, it ends when you close that window.\n`
    + 'In VS Code, open the Command Palette and choose "Portable AI Bus: Stop This Window\'s Server". Then run this command again.\n'
    + "If VS Code isn't open, restart the computer and try again.");
} else {
  // Another start may have begun a moment ago: then its server only needs time, not a second one.
  if (!serverLock) launchHidden(
    process.execPath,
    [path.join(DIST, 'harness.js'), 'serve', '--root', root, '--workdir', workdir, '--claim-repo', claimRepo, '--port', '0'],
    path.join(root, '.ai-bus', 'runtime', 'harness-serve.log')
  );
  const deadline = Date.now() + 15000;
  while (!harnessAlive() && Date.now() < deadline) {
    // This is synchronous startup code, but sleeping must not mean spawning up to fifty Node
    // console processes. Those short-lived children were a separate source of Windows flashes.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  }
  log(harnessAlive() ? 'harness      started' : 'harness      FAILED to start');
}

const harnessStatus = spawnSync(process.execPath, [
  path.join(DIST, 'worker-client.js'), 'status', '--root', root, '--seat', consoleSeat
], { encoding: 'utf8', windowsHide: true });
if (harnessStatus.status !== 0) {
  throw new Error(`Harness is not healthy: ${(harnessStatus.stderr || harnessStatus.stdout || 'status failed').trim()}`);
}

// --- 3. baton -------------------------------------------------------------------

const statusRaw = mailbox(['status', '--json']);
let state = {};
try {
  state = JSON.parse(statusRaw.slice(statusRaw.indexOf('{')));
} catch {
  // status printing changes shape between versions; the baton step degrades rather than dies
}

const holder = state?.baton?.holder ?? null;
const heldSeconds = state?.baton?.since ? (Date.now() - Date.parse(state.baton.since)) / 1000 : Infinity;

if (!holder) {
  const own = Number(/sent #(\d+)/.exec(mailbox(['send', '--from', consoleSeat, '--to', consoleSeat, '--kind', 'note',
    '--subject', 'bus-up: taking the baton', '--body', 'no holder', '--keep-baton']))?.[1]);
  // Nobody has to read this. As unread mail, a new user takes it for the first answer.
  if (own) new (require(path.join(DIST, 'mailbox.js')).MailboxStore)(root).acknowledge(consoleSeat, [own])
    .catch((error) => log(`note         message #${own} from the bus to itself stays unread: ${error.message}`));
  log(`baton        taken by ${consoleSeat} (was unheld)`);
} else if (holder === consoleSeat) {
  log(`baton        already ${consoleSeat}`);
} else if (heldSeconds > 900) {
  // Usual after a night: the computer was off. The start goes on, because the unread mail wakes the holder.
  const minutes = Math.round(heldSeconds / 60);
  log(`baton        it has been ${holder}'s turn for ${minutes < 120 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`}. ${brainSeats.includes(holder) ? `${holder} is started now and looks at its mail` : `${holder} is not started by this command`}.`);
  log(`             If nothing happens within a few minutes, take the turn back: node "${path.join(DIST, 'mailbox.js')}" reassign --to ${consoleSeat} --force --root "${root}"`);
} else {
  // The rule Hymlock asked for: do not take it if someone else is genuinely using it.
  log(`baton        held by ${holder} (${Math.round(heldSeconds)}s) - LEAVING IT. Another agent is working.`);
}

// --- 4. brains ------------------------------------------------------------------

/**
 * Is a brain for this seat already running?
 *
 * Matched with a regex that accepts EITHER path separator. The first version tested
 * `-like '*brain/cli*'` against a Windows command line that reads `dist\brain\cli.js`, so it
 * never matched — every run of this script started ANOTHER brain for a seat that already had
 * one, silently.
 *
 * That single wrong slash produced most of one evening's damage. Duplicate brains fight over
 * the seat lease: one wins, the loser gets 409 lease_held on every listen, and a failing listen
 * churns. It is invisible in the log, because each brain's own log looks like a healthy seat.
 *
 * Fails CLOSED on any error: an unreadable process list returns "already running", so the
 * failure mode is a brain that does not start rather than an unbounded pile of them.
 */
function brainRunning(seat) {
  /**
   * grok r43, recorded as a finding rather than an item-28 fail: "brainRunning's comment
   * claims a catch the body does not implement. A COMMENT IS NOT A CATCH. Same lesson as a
   * comment is not a timeout."
   *
   * The comment above has always promised fail-closed on an unreadable process list. There was
   * no try/catch, so the promise was decoration - and item 28 made it matter, because
   * listNodeProcesses now THROWS on a timed-out query instead of hanging. Without this, a slow
   * process list turns "do not start a second brain" into a crash on startup.
   *
   * Only the READ fails closed. The explicit throw below is a deliberate signal about an
   * ambiguous process tree and must still reach the operator.
   */
  let listed;
  try {
    listed = listNodeProcesses();
  } catch (error) {
    console.log(`brain:${seat} process list unreadable (${error.message.split('\n')[0]}); assuming already running`);
    return true;
  }
  const matches = processesForRoot(listed, root)
    .filter((item) => item.type === 'brain' && item.seat === seat);
  if (matches.length === 0) return false;
  const exact = matches.filter((item) => samePath(item.workdir, workdir) && samePath(item.brain, brainFile));
  if (exact.length === 1 && matches.length === 1) return true;
  throw otherSettings();
}

for (const seat of brainSeats) {
  if (brainRunning(seat)) {
    log(`brain:${seat.padEnd(7)} already running`);
    continue;
  }
  const logFile = path.join(root, '.ai-bus', 'runtime', `brain-${seat}.log`);
  const pid = launchHidden(process.execPath, [
    path.join(DIST, 'brain', 'cli.js'),
    '--root', root, '--workdir', workdir, '--seat', seat,
    '--brain', brainFile
  ], logFile);
  log(`brain:${seat.padEnd(7)} started pid ${pid ?? '?'} -> ${logFile}`);
}

// A supervisor left as an operator-only command was no supervisor at all: the normal startup
// path brought up brains and then left their deaths invisible. bus-up owns the exact root,
// workdir, brain module and detached-seat set, so it is also the one place that can launch the
// correct monitor without asking the operator to repeat configuration by hand.
if (!supervisors.length) writeManagedWorkers(root,{version:1,revision:randomUUID(),root,workdir,brain:brainFile,console:consoleSeat,seats:brainSeats.slice()});
if (!brainSeats.length && !supervisors.length) {
  log('supervisor   not needed: no assistant works in the background');
} else if (supervisors.length > 0) {
  log('supervisor   already running');
} else {
  const supervisorLog = path.join(root, '.ai-bus', 'runtime', 'bus-supervise.log');
  const supervisorPid = launchHidden(process.execPath, [
    path.join(REPO, 'scripts', 'bus-supervise.js'),
    '--root', root, '--workdir', workdir, '--brain', brainFile,
    '--seats', brainSeats.join(','), '--managed'
  ], supervisorLog);
  log(`supervisor   started pid ${supervisorPid ?? '?'} -> ${supervisorLog}`);
}

log('policy       brains remain active after each wake; clarification keeps the goal open');

// --- 5. the truth ---------------------------------------------------------------

// Before starting an explicitly named new worker, discover the program and sign-in status; never a model turn.
async function probeWorker(seat,required) {
  if(!samePath(brainFile,path.join(REPO,'brains','agent-seat.js'))){log(`${seat}: custom brain; provider readiness not verified`);return;}
  let health;
  try{
    const {providerConfigs}=require(brainFile),{resolveChain}=require(path.join(DIST,'brain','providers.js'));
    health=await resolveChain(providerConfigs(process.env,seat,workdir),{}).probe();
  }catch{health={ok:false,detail:'local program could not be verified'};}
  const sign=health.ok?await checkSignIn(seat):'not checked';
  log(`${seat}: ${health.ok?'program available':health.detail}; sign-in ${sign||'unknown'}`);
  if(required&&(!health.ok||sign==='not signed in'))throw new Error(`${seat} is not ready. Install its program and sign in before adding it.`);
}
async function reconcileManagedWorkers(){
  const before=previousWorkers.seats.slice();
  for(const seat of brainSeats.filter(x=>!before.includes(x)))await probeWorker(seat,true);
  // Stop the omitted workers cooperatively before adding replacements, so the cap is never exceeded.
  const onlyRemoving=brainSeats.every(x=>before.includes(x));
  for(const seat of before.filter(x=>!brainSeats.includes(x)))await changeManagedWorker(seat,false,onlyRemoving);
  for(const seat of brainSeats.filter(x=>!before.includes(x)))await changeManagedWorker(seat,true);
  for(const seat of brainSeats.filter(x=>before.includes(x))){
    const found=processesForRoot(listNodeProcesses(),root).filter(x=>x.type==='brain'&&x.seat===seat);
    if(found.length===1&&sameWorker(found[0]))log(`${seat} already running; unchanged`);
    else if(!found.length)await changeManagedWorker(seat,true);
    else throw new Error('Ambiguous retained worker: '+seat);
  }
}
async function changeManagedWorker(target,adding,mayDefer=false){
  const cfg=readManagedWorkers(root);
  if(!cfg||cfg.console!==consoleSeat||!samePath(cfg.workdir,workdir)||!samePath(cfg.brain,brainFile))throw new Error('Start the bus with the current version and matching console/workdir/brain settings before changing background workers.');
  if(!harnessAlive())throw new Error('The bus must be running before adding or removing a background worker.');
  const epFile=path.join(runtime,'harness','endpoint.json');
  const instance=JSON.parse(fs.readFileSync(epFile,'utf8')).instanceId;
  const current=()=>{if(!harnessAlive()||JSON.parse(fs.readFileSync(epFile,'utf8')).instanceId!==instance)throw new Error('The harness changed while modifying workers. Retry after checking status.');return processesForRoot(listNodeProcesses(),root);};
  const matching=()=>{const rows=current(),sup=rows.filter(x=>x.type==='supervisor');
    if(sup.length>1||sup.some(x=>!sameWorker(x)||!managedSupervisor(x)))throw new Error('This supervisor cannot change its workers live; update/restart the bus first.');
    if(rows.some(x=>x.type==='brain'&&(!sameWorker(x)||!cfg.seats.includes(x.seat)&&x.seat!==target)))throw new Error('A background worker has other settings or is not managed; nothing changed.');
    return {rows,sup:sup[0]};};
  let before=matching(),worker=before.rows.filter(x=>x.type==='brain'&&x.seat===target);
  if(worker.length>1)throw new Error('Duplicate workers found; resolve them before changing seats.');
  if(adding&&cfg.seats.includes(target)&&worker.length===1){log(`${target} already runs; no change`);return;}
  if(!adding&&!cfg.seats.includes(target)){if(worker.length)throw new Error('This worker is not managed; no change.');log(`${target} is not a background worker; no change`);return;}
  if(adding&&cfg.seats.length>=MAX_BRAINS&&!cfg.seats.includes(target))throw new Error('At most two background workers can run; remove one first.');
  if(!adding&&!before.sup&&cfg.seats.length)throw new Error('Managed supervisor missing; restore it with bus-up before removing a worker.');
  const next={...cfg,revision:randomUUID(),seats:adding?[...new Set([...cfg.seats,target])]:cfg.seats.filter(x=>x!==target)};
  const readAck=()=>{try{return JSON.parse(fs.readFileSync(managedWorkersAckPath(root),'utf8'))}catch{return undefined}};
  const waitFor=async (predicate,ms,msg)=>{const end=Date.now()+ms;do{const result=predicate();if(result)return result;await new Promise(r=>setTimeout(r,500));}while(Date.now()<end);throw new Error(msg);};
  const requestFile=path.join(runtime,`brain-${target}.drain.json`),receiptFile=path.join(runtime,`brain-${target}.drained.json`);
  let request,published=false,leaveDrain=false;
  try{
    if(adding){
      // A worker previously told to drain must finish before it may be added again.
      if(fs.existsSync(requestFile)){
        const pending=JSON.parse(fs.readFileSync(requestFile,'utf8'));
        if(current().some(x=>x.type==='brain'&&x.seat===target&&x.pid===pending.pid))throw new Error(target+' is still finishing its previous task. Retry after it has stopped.');
        fs.renameSync(requestFile,requestFile+'.ended-'+randomUUID());
      }
      await probeWorker(target,true);
      // Additive registration leaves old roster, baton, messages and claims intact.
      mailbox(['init','--add-agents','--agents',target]);
      await waitFor(()=>{
        current();
        const r=spawnSync(process.execPath,[path.join(DIST,'worker-client.js'),'status','--root',root,'--seat',target],{encoding:'utf8',windowsHide:true,timeout:3000});
        return r.status===0;
      },25000,'New seat credential did not become ready; no worker started.');
    }
    before=matching();
    writeManagedWorkers(root,next);published=true;
    let supPid=before.sup?.pid;
    if(!supPid){
      supPid=launchHidden(process.execPath,[path.join(REPO,'scripts','bus-supervise.js'),'--root',root,'--workdir',workdir,'--brain',brainFile,'--seats',next.seats.join(','),'--managed'],path.join(runtime,'bus-supervise.log'));
      if(!supPid)throw new Error('Supervisor did not start.');
    }
    await waitFor(()=>{const rows=current(),sup=rows.filter(x=>x.type==='supervisor');const a=readAck();return sup.length===1&&sup[0].pid===supPid&&managedSupervisor(sup[0])&&a?.pid===supPid&&a.revision===next.revision;},45000,'Supervisor did not acknowledge the new worker list.');
    if(adding){
      await waitFor(()=>{const matches=current().filter(x=>x.type==='brain'&&x.seat===target);if(matches.length>1||matches.some(x=>!sameWorker(x)))throw new Error('Ambiguous worker launch.');if(matches.length!==1)return false;try{const lock=JSON.parse(fs.readFileSync(path.join(runtime,`brain-${target}.lock`),'utf8'));return lock.pid===matches[0].pid&&typeof lock.mark==='string'}catch{return false}},45000,'New worker was not observed with its own lock; check the supervisor log.');
      log(`Added background worker ${target}. Existing workers and bus remain running.`);return;
    }
    // The old supervision sweep has completed and acknowledged exclusion. It cannot respawn this seat.
    worker=current().filter(x=>x.type==='brain'&&x.seat===target);
    if(worker.length>1||worker.some(x=>!sameWorker(x)))throw new Error('Ambiguous worker; no drain sent.');
    if(worker.length){
      log(`${target} stops after its task; waiting for a clean drain`);
      const lock=JSON.parse(fs.readFileSync(path.join(runtime,`brain-${target}.lock`),'utf8'));
      if(lock.pid!==worker[0].pid||typeof lock.mark!=='string')throw new Error('Worker identity could not be verified; no drain sent.');
      if(require('./bus-supervise').staleCodeWarning({coordinationRoot:root,seat:target,pid:lock.pid,distRoot:DIST}))throw new Error('Worker loaded older code; cannot verify cooperative stop support. Let it finish and restart the bus.');
      request={pid:lock.pid,mark:lock.mark,requestId:randomUUID(),expiresAt:mayDefer?Number.MAX_SAFE_INTEGER:Date.now()+60000};
      try {
        const st=fs.lstatSync(requestFile);
        if(!st.isFile()||st.isSymbolicLink()||st.size>4096)throw new Error('Existing drain is not a safe request file');
        const prior=JSON.parse(fs.readFileSync(requestFile,'utf8'));
        if(!Number.isSafeInteger(prior.expiresAt)||prior.expiresAt>Date.now()||typeof prior.requestId!=='string')throw new Error('Another drain request is pending; no new request sent.');
        fs.renameSync(requestFile,requestFile+'.expired-'+randomUUID());
      } catch(e){if(e.code!=='ENOENT')throw e;}
      fs.writeFileSync(requestFile,JSON.stringify(request),{flag:'wx',mode:0o600});
      const waiting='Worker is still working or could not confirm a clean drain. No process was killed.';
      try{await waitFor(()=>{let done;try{done=JSON.parse(fs.readFileSync(receiptFile,'utf8'))}catch{};const matches=current().filter(x=>x.type==='brain'&&x.seat===target);return matches.length===0&&done?.requestId===request.requestId&&done.pid===request.pid&&done.mark===request.mark;},mayDefer?10000:60000,waiting);}
      catch(error){
        if(mayDefer&&error.message===waiting&&current().some(x=>x.type==='brain'&&x.seat===target&&x.pid===request.pid)){leaveDrain=true;log(target+' stops after its task (request saved); nothing was killed.');return;}
        throw error;
      }
    }
    log(`Removed background worker ${target}; its seat, mail and credentials are retained.`);
  }catch(error){
    // Never kill a busy worker or revoke its roster/key. Restore previous supervision on failure.
    if(published&&readManagedWorkers(root)?.revision===next.revision){
      if(!adding)writeManagedWorkers(root,{...cfg,revision:randomUUID()});
      else log('The newly approved seat remains managed; startup was not confirmed. Check status before retrying.');
    }
    throw error;
  }finally{
    if(request&&!leaveDrain){try{const saved=JSON.parse(fs.readFileSync(requestFile,'utf8'));if(saved.requestId===request.requestId)fs.unlinkSync(requestFile)}catch{/* not ours or absent */}}
  }
}

// Overlap these local checks with the existing startup grace period.
async function checkSignIn(seat) {
  try {
    if (!samePath(brainFile, path.join(REPO, 'brains', 'agent-seat.js'))) return '';
    const configs = require(brainFile).providerConfigs(process.env, seat, workdir);
    const provider = configs.find(c => c.kind === 'cli' || c.kind === 'codex');
    if (!provider) return '';
    const tools = require(path.join(DIST, 'brain', 'providers.js'));
    const command = provider.kind === 'cli' ? tools.resolveCliCommand('claude') : tools.resolveCodexCommand();
    return await signInHint(provider.kind, command, workdir);
  } catch { return 'unknown'; }
}
const signIns = Promise.all(brainSeats.map(checkSignIn));

/** Says which worker can't work at all. It only looks for the programs and starts none, so it costs nothing. */
async function missingPrograms() {
  if (!brainSeats.length || !samePath(brainFile, path.join(REPO, 'brains', 'agent-seat.js'))) return;
  const { providerConfigs } = require(brainFile);
  const { resolveChain } = require(path.join(DIST, 'brain', 'providers.js'));
  for (const seat of brainSeats) {
    const health = await Promise.resolve()
      .then(() => resolveChain(providerConfigs(process.env, seat, workdir), {}).probe())
      .catch(() => ({ ok: false, detail: 'Could not check this worker. Check PORTABLE_AI_BUS_PROVIDER_CHAIN for this seat.' }));
    if (health.ok) continue;
    log('');
    log(`${seat} can't work yet: ${health.detail}`);
    log('Install its program, sign in there, and then run this command again.');
    log(`If you don't want to use ${seat}, leave it out: --brains ${brainSeats.filter((other) => other !== seat).join(',') || 'none'}`);
  }
}

setTimeout(async () => {
  log('');
  log(mailbox(['status']).trim());
  const leases = path.join(root, '.ai-bus', 'runtime', 'harness', 'leases.json');
  if (fs.existsSync(leases)) {
    const parsed = JSON.parse(fs.readFileSync(leases, 'utf8'));
    const now = Date.now();
    log('');
    log('attended seats:');
    for (const lease of parsed.leases ?? []) {
      log(`  ${lease.seat.padEnd(8)} ${Math.round((now - Date.parse(lease.lastHeartbeatAt)) / 1000)}s ago`);
    }
    if (!(parsed.leases ?? []).length) log('  NONE - nobody is listening');
  }
  await missingPrograms();
  if (!brainSeats.length) return;
  const hints = await signIns;
  const { staleCodeWarning } = require('./bus-supervise');
  let processes;
  try { processes = processesForRoot(listNodeProcesses(), root); } catch { /* waiting */ }
  brainSeats.forEach((seat, i) => log(workerSummary(seat, processes,
    item => samePath(item.workdir, workdir) && samePath(item.brain, brainFile) &&
      !staleCodeWarning({ coordinationRoot: root, seat, pid: item.pid, distRoot: DIST }), hints[i])));
}, 3000);
