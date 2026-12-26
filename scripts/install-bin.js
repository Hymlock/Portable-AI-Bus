#!/usr/bin/env node
'use strict';
// Stage the built bus binaries into a workspace's .ai-bus/bin, the same file map as
// BusManager.stageBundle (src/bus.ts), and write bin-manifest.json with sha256 hashes so a
// copy can be checked later instead of hand-edited.
//
//   node scripts/install-bin.js --to <workspace>/.ai-bus [--with-brain] [--dry-run] [--allow-dirty] [--replace-scripts]
//
// It only copies files built from this checkout (run `npm run compile` first). It never
// touches the mailbox, state.json, or runtime/.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const repo = path.resolve(__dirname, '..');
const BASE = 'd5b7d54';
const SCRIPTS = ['bus-up.js','bus-down.js','bus-restart.js','bus-processes.js','bus-console.js','bus-tick.js','bus-invite.js','operator-heartbeat.js','bus-supervise.js'];
const FILES = [
  ['bin/tool-catalog.js', 'tool-catalog.js'],
  ['bin/joint-voice.js', 'joint-voice.js'],
  ['bin/joint-voice/config.example.json', 'joint-voice/config.example.json'],
  ['bin/joint-voice/extension/core.js', 'joint-voice/extension/core.js'],
  ['bin/joint-voice/helper/Gate.cs', 'joint-voice/helper/Gate.cs'],
  ['bin/joint-voice/helper/bridge.mjs', 'joint-voice/helper/bridge.mjs'],
  ['bin/joint-voice/helper/ear.py', 'joint-voice/helper/ear.py'],
  ['bin/joint-voice/helper/end.ps1', 'joint-voice/helper/end.ps1'],
  ['bin/joint-voice/helper/gate.ps1', 'joint-voice/helper/gate.ps1'],
  ['bin/joint-voice/helper/limits.mjs', 'joint-voice/helper/limits.mjs'],
  ['bin/joint-voice/helper/pass.ps1', 'joint-voice/helper/pass.ps1'],
  ['bin/joint-voice/helper/Pass.cs', 'joint-voice/helper/Pass.cs'],
  ['bin/joint-voice/helper/PassFiles.cs', 'joint-voice/helper/PassFiles.cs'],
  ['bin/joint-voice/helper/Setup.cs', 'joint-voice/helper/Setup.cs'],
  ['bin/joint-voice/helper/microphone.ps1', 'joint-voice/helper/microphone.ps1'],
  ['bin/joint-voice/helper/switch.mjs', 'joint-voice/helper/switch.mjs'],
  ['bin/joint-voice/helper/turns.mjs', 'joint-voice/helper/turns.mjs'],
  ['bin/joint-voice/relay/chime.py', 'joint-voice/relay/chime.py'],
  ['bin/joint-voice/vbcable/README.txt', 'joint-voice/vbcable/README.txt'],
  ['bin/joint-voice/vbcable/VBCABLE_Driver_Pack46.zip', 'joint-voice/vbcable/VBCABLE_Driver_Pack46.zip'],
  ['bin/joint-voice/voice/voice.py', 'joint-voice/voice/voice.py'],
  ['templates/tool-catalog.json', 'tool-catalog.defaults.json'],
  ['dist/seat-name.js', 'seat-name.js'],
  ['dist/lock-owner.js', 'lock-owner.js'],
  ['dist/mailbox.js', 'mailbox.js'],
  ['dist/evidence.js', 'evidence.js'],
  ['dist/claim-walk.js', 'claim-walk.js'],
  ['dist/capabilities.js', 'capabilities.js'],
  ['dist/jobs.js', 'jobs.js'],
  ['dist/outcome-eval.js', 'outcome-eval.js'],
  ['dist/remote-relay.js', 'remote-relay.js'],
  ['dist/remote-relay-token.js', 'remote-relay-token.js'],
  ['dist/relay-dispatch.js', 'relay-dispatch.js'],
  ['dist/foreign-text.js', 'foreign-text.js'],
  ['dist/remote-connection.js', 'remote-connection.js'],
  ['dist/remote-host-controller.js', 'remote-host-controller.js'],
  ['dist/remote-host-cli.js', 'remote-host-cli.js'],
  ['dist/shared-relay-results.js', 'shared-relay-results.js'],
  ['dist/relay-activate.js', 'relay-activate.js'],
  ['dist/specialist-jobs.js', 'specialist-jobs.js'],
  ['dist/project-specialists.js', 'project-specialists.js'],
  ['dist/reward-accounts.js', 'reward-accounts.js'],
  ['dist/talent-directory.js', 'talent-directory.js'],
  ['dist/talent-playbooks.js', 'talent-playbooks.js'],
  ['dist/harness.js', 'harness.js'],
  ['dist/worker-client.js', 'worker-client.js'],
  ['dist/workspace-key.js', 'workspace-key.js'],
  ['dist/adapters/skse-devkit.js', 'skse-devkit.js']
];

function parse(argv) {
  const args = { dryRun: false, withBrain: false, allowDirty: false, replaceScripts: false, to: '' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dry-run') args.dryRun = true;
    else if (argv[i] === '--allow-dirty') args.allowDirty = true;
    else if (argv[i] === '--with-brain') args.withBrain = true;
    else if (argv[i] === '--replace-scripts') args.replaceScripts = true;
    else if (argv[i] === '--to') args.to = argv[++i] || '';
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (!args.to) throw new Error('--to <workspace>/.ai-bus is required');
  return args;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function walk(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else out.push(path.relative(base, full));
  }
  return out;
}

function main() {
  const args = parse(process.argv.slice(2));
  const busDir = path.resolve(args.to);
  if (path.basename(busDir) !== '.ai-bus') throw new Error(`--to must name a .ai-bus directory, got ${busDir}`);
  const binDir = path.join(busDir, 'bin');
  const plan = FILES.map(([from, to]) => ({ from: path.join(repo, from), to: path.join(binDir, to), rel: to }));
  const withBrain = args.withBrain || fs.existsSync(path.join(binDir, 'brain'));
  if (withBrain) {
    const brainSrc = path.join(repo, 'dist', 'brain');
    for (const rel of walk(brainSrc)) {
      plan.push({ from: path.join(brainSrc, rel), to: path.join(binDir, 'brain', rel), rel: path.posix.join('brain', rel.split(path.sep).join('/')) });
    }
  }
  const scriptsDir = path.join(busDir, 'scripts');
  const scriptPlan = SCRIPTS.map(rel => ({ from: path.join(repo,'scripts',rel), to: path.join(scriptsDir,rel), rel }));
  const missing = [...plan,...scriptPlan].filter((entry) => !fs.existsSync(entry.from)).map((entry) => entry.from);
  if (missing.length) throw new Error(`build output missing (run npm run compile): ${missing.join(', ')}`);
  // Check every staged compiled JS against its corresponding TypeScript source.
  // Packaged installs may omit source files; allow only the committed dist there.
  for (const entry of plan) {
    const compiled = path.relative(path.join(repo, 'dist'), entry.from);
    if (compiled.startsWith('..') || path.isAbsolute(compiled) || !compiled.endsWith('.js')) continue;
    const source = path.join(repo, 'src', compiled.replace(/\.js$/, '.ts'));
    if (fs.existsSync(source) && fs.statSync(source).mtimeMs > fs.statSync(entry.from).mtimeMs) {
      throw new Error(`${path.relative(repo, entry.from)} is older than ${path.relative(repo, source)}; run npm run compile`);
    }
  }
  // This is the same subset of BusManager.stageBundle (src/bus.ts) named above.
  // Provenance is fail-closed: --allow-dirty permits a known dirty tree, never unknown Git state.
  const commit = gitHead();
  const dirty = gitDirty();
  if (dirty.length > 0 && !args.allowDirty && !args.dryRun) {
    throw new Error(`source worktree is dirty (${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ', ...' : ''}); commit first or pass --allow-dirty`);
  }
  // Guard local overlay paths; avoid following customized links out of the bus.
  const manifestFile = path.join(binDir,'bin-manifest.json');
  for (const entry of [...plan,...scriptPlan]) validateTarget(busDir,entry.to);
  validateTarget(busDir,manifestFile);
  let prior;
  if (fs.existsSync(manifestFile)) prior = JSON.parse(fs.readFileSync(manifestFile,'utf8'));
  const conflictScripts = scriptPlan.filter(entry => fs.existsSync(entry.to) &&
    sha256(entry.to) !== sha256(entry.from) && prior?.scripts?.[entry.rel] !== sha256(entry.to));
  if (conflictScripts.length && !args.replaceScripts && !args.dryRun) {
    throw new Error('Unknown or customized local scripts would change: '+ conflictScripts.map(entry=>entry.rel).join(', ') +
      '. Preserve them first or rerun with --replace-scripts to create a backup before replacing.');
  }
  // Files in bin that differ from what the last installation wrote were changed here: they are replaced, but kept.
  const changedBins = plan.filter(entry => fs.existsSync(entry.to) && sha256(entry.to) !== sha256(entry.from) && prior?.files?.[entry.rel] !== sha256(entry.to));
  // Parts that only the VS Code setup installs. They keep working from the version that wrote them.
  const notUpdated = ['brains','providers','templates','docs'].filter(name => fs.existsSync(path.join(busDir,name)));
  // Running programs keep the old code in memory until they are started again.
  let inUse = false;
  try { process.kill(JSON.parse(fs.readFileSync(path.join(busDir,'runtime','harness','endpoint.json'),'utf8')).pid,0); inUse = true; } catch (error) { inUse = error.code === 'EPERM'; }
  const manifest = { source: repo, base: BASE, commit, dirty: dirty.length > 0, installedAt: new Date().toISOString(), files: {}, scripts: {} };
  const backupRoot = path.join(busDir,'upgrade-backups',new Date().toISOString().replace(/[-:.TZ]/g,'')+'-'+crypto.randomUUID());
  if (!args.dryRun && changedBins.length) {
    for (const entry of changedBins) {
      const dst=path.join(backupRoot,'bin',entry.rel);
      validateTarget(busDir,dst); fs.mkdirSync(path.dirname(dst),{recursive:true});
      fs.copyFileSync(entry.to,dst,fs.constants.COPYFILE_EXCL);
      if (sha256(dst)!==sha256(entry.to)) throw new Error('Backup verification failed: '+entry.rel);
    }
    manifest.binBackup = path.relative(busDir,path.join(backupRoot,'bin')).split(path.sep).join('/');
  }
  if (!args.dryRun && conflictScripts.length) {
    const backupDir = path.join(backupRoot,'scripts');
    for (const entry of conflictScripts) {
      const dst=path.join(backupDir,entry.rel);
      validateTarget(busDir,dst); fs.mkdirSync(path.dirname(dst),{recursive:true});
      fs.copyFileSync(entry.to,dst,fs.constants.COPYFILE_EXCL);
      if (sha256(dst)!==sha256(entry.to)) throw new Error('Script backup verification failed: '+entry.rel);
    }
    manifest.scriptBackup = path.relative(busDir,backupDir).split(path.sep).join('/');
  }
  for (const entry of plan) manifest.files[entry.rel] = sha256(entry.from);
  for (const entry of scriptPlan) manifest.scripts[entry.rel] = sha256(entry.from);
  if (!args.dryRun) {
    // First all new files under other names, then the changes of name. So a full disk changes nothing.
    const ready = [];
    const prepare = (to, write) => {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      const tmp = to + '.tmp-' + crypto.randomUUID();
      ready.push({ tmp, to });
      write(tmp);
    };
    let done = 0;
    try {
      for (const entry of [...plan, ...scriptPlan]) prepare(entry.to, (tmp) => fs.copyFileSync(entry.from, tmp, fs.constants.COPYFILE_EXCL));
      prepare(manifestFile, (tmp) => fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' }));
      for (const { tmp, to } of ready) { patientRename(tmp, to); done += 1; }
    } catch (error) {
      throw new Error(done === 0 ? `nothing was changed: ${error.message}`
        : `stopped half way: ${done} of ${ready.length} files are new. Don't start the bus. Run the same command again. (${error.message})`);
    } finally {
      for (const { tmp } of ready) try { fs.unlinkSync(tmp); } catch { /* still held; it does no harm */ }
    }
  }
  console.log(JSON.stringify({ dryRun: args.dryRun, binDir, commit: manifest.commit, files: Object.keys(manifest.files).length, scripts: Object.keys(manifest.scripts).length, conflictScripts: conflictScripts.map(entry=>entry.rel), scriptBackup: manifest.scriptBackup, changedBins: changedBins.map(entry=>entry.rel), binBackup: manifest.binBackup, notUpdated }, null, 2));
  if (inUse && !args.dryRun) console.error('The bus of this project is running with the older programs. Run bus-restart.js so that it uses the new ones.');
  if (notUpdated.length) console.error('Not updated: '+notUpdated.join(', ')+'. To update them too, use Initialize Workspace in VS Code with the new extension.');
}

/** On Windows a virus scanner or a synchronised folder can hold a file for a moment. */
function patientRename(from, to) {
  for (const until = Date.now() + 2000; ;) {
    try { return fs.renameSync(from, to); } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || Date.now() >= until) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
    }
  }
}

function validateTarget(root, target) {
  const rel=path.relative(root,target);
  if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)) throw new Error('Overlay target escapes bus');
  let current=root;
  for(const segment of ['',...rel.split(path.sep)]) {
    if(segment) current=path.join(current,segment);
    let stat;
    try { stat=fs.lstatSync(current); } catch(err){if(err.code==='ENOENT') continue; throw err;}
    if(stat.isSymbolicLink()) throw new Error('Overlay target contains symbolic link or junction: '+current);
    if(current!==target && !stat.isDirectory()) throw new Error('Overlay parent is not a directory: '+current);
    if(current===target && !stat.isFile()) throw new Error('Overlay destination is not a regular file: '+current);
  }
}

function gitDirty() {
  const args = ['-C', repo, 'status', '--porcelain', '--', 'src', 'scripts', 'bin', 'templates', 'brains', 'providers', 'package.json', 'package-lock.json', 'tsconfig.json'];
  let out;
  try {
    out = require('child_process').execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    throw new Error(`cannot verify source provenance: git status failed (${error.status ?? error.code ?? 'error'}); refusing to install`);
  }
  return out.split('\n').map((line) => line.trim()).filter(Boolean);
}

function gitHead() {
  try {
    const head = require('child_process').execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    if (!head) throw new Error('empty HEAD');
    return head;
  } catch (error) {
    throw new Error(`cannot verify source provenance: git rev-parse HEAD failed (${error.status ?? error.code ?? 'error'}); refusing to install`);
  }
}

try {
  main();
} catch (error) {
  console.error(`install-bin: ${error.message}`);
  process.exit(1);
}
