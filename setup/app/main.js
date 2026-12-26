'use strict';
// The setup window. The page asks by name for one of the actions below and gets nothing else of this computer.
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu, net, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const files = require('./bus-files.js');
const engine = require('../engine/index.js');
const { take } = require('../engine/receipts.js');

const VERSION = app.getVersion();
const packed = (name) => path.join(app.isPackaged ? process.resourcesPath : process.env.PORTABLE_AI_BUS_SETUP_ASSETS ?? '', name);
const DATA = process.env.PORTABLE_AI_BUS_SETUP_DATA || path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'Portable AI Bus');
const STATE = path.join(DATA, 'state.json');
const REPORT = path.join(DATA, 'setup-report.txt');
const MODELS = 'https://raw.githubusercontent.com/Hymlock/Portable-AI-Bus/main/setup/models.json';
const HOMEPAGE = 'https://github.com/Hymlock/Portable-AI-Bus';
const RELEASES = 'https://api.github.com/repos/Hymlock/Portable-AI-Bus/releases/latest';
const DOWNLOADS = 'https://github.com/Hymlock/Portable-AI-Bus/releases/download/';
const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PortableAIBus';
// The downloaded file gives its window a temporary folder, so that Cancel leaves nothing behind. The installed window keeps its own.
const WINDOW = path.join(DATA, 'window');
app.setPath('userData', process.env.PORTABLE_AI_BUS_SETUP_WINDOW || WINDOW);

let win, busy = null, found = null, offer = null, uninstaller = null;
function read() {
  let state = {};
  try { state = JSON.parse(fs.readFileSync(STATE, 'utf8')) ?? {}; } catch { /* the first start */ }
  const text = (v) => (typeof v === 'string' ? v : '');
  return { bus: text(state.bus), icon: state.icon === true, projects: (Array.isArray(state.projects) ? state.projects : []).filter((p) => typeof p === 'string' && path.isAbsolute(p)), me: text(state.me), download: path.dirname(text(state.download)) === path.resolve(app.getPath('temp')) && /^portable-ai-bus-\w{6}$/.test(path.basename(state.download)) ? state.download : '', other: state.other === true, waiting: Array.isArray(state.waiting?.ids) ? state.waiting : null };
}
function save(change) {
  const next = { ...read(), ...change }, tmp = `${STATE}.new`;
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(next, null, 1));
  fs.renameSync(tmp, STATE);
  return next;
}
const tell = (value) => { if (win && !win.isDestroyed()) win.webContents.send('progress', value); };
const run = (file, args, options = {}) => new Promise((resolve, reject) => execFile(file, args, { windowsHide: true, encoding: 'utf8', maxBuffer: 8 << 20, ...options },
  (error, out, err) => (error ? reject(Object.assign(new Error((err || out || error.message).trim()), { out })) : resolve(out))));

/** The bus runs in the user's own Node.js, never in this window. */
async function nodePath() {
  if (!found?.have?.node) found = await engine.detect();
  if (!found.have?.node?.path) throw new Error('Node.js is missing. Open "Add more tools" and install it.');
  return found.have.node.path;
}
async function busTool(command, root, ...rest) {
  const { bus } = read(), tool = path.join(bus, 'setup', 'app', 'bus-tool.js');
  if (!bus || !fs.existsSync(tool)) throw new Error(bus && files.busVersion(bus) ? 'The bus isn\'t complete. Open the setup file that you downloaded and choose "Repair".' : 'The bus is not installed on this computer.');
  let out;
  try { out = await run(await nodePath(), [tool, command, '--root', root, '--bus', bus, ...rest], { timeout: 240_000 }); } catch (error) { if (!error.out) throw error; out = error.out; }
  const answer = JSON.parse(out.trim().split('\n').at(-1));
  if (answer.error) throw new Error(answer.error);
  return answer;
}
const sameFolder = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const known = (root) => read().projects.some((p) => sameFolder(p, root));
const remember = (root) => { if (!known(root)) save({ projects: [...read().projects, path.resolve(root)] }); };
const forget = (root) => save({ projects: read().projects.filter((p) => !sameFolder(p, root)) });
const mustKnow = (root) => { if (!known(root)) throw new Error('This project is not on the list.'); };
/** An update or a removal that was cut off can leave the messages without the programs. That is still a bus. */
const hasBus = (root) => ['bin/mailbox.js', 'install-state.json', 'runtime/mailbox'].some((name) => fs.existsSync(path.join(root, '.ai-bus', name)));
const backups = () => path.join(app.getPath('documents'), 'Portable AI Bus backups');

// ---------- the bus itself: its files, the Start menu, the desktop icon and Windows' list of installed apps ----------
// A desktop on a drive that is away gives no path. Then there is no icon either.
const place = (name) => { try { return app.getPath(name); } catch { return ''; } };
const links = () => ({ start: path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Portable AI Bus.lnk'), desk: place('desktop') && path.join(place('desktop'), 'Portable AI Bus.lnk') });
const ownLink = (file, bus) => { try { return shell.readShortcutLink(file).target.toLowerCase().startsWith(path.resolve(bus).toLowerCase() + path.sep); } catch { return false; } };
const { newer } = files;
/** Setup's own data folder can't be the bus's folder too. */
const ownData = (bus) => { const full = path.resolve(bus || '.').toLowerCase(), data = path.resolve(DATA).toLowerCase(); return full === data || full.startsWith(data + path.sep) ? 'Setup keeps its own files in this folder. Choose another one.' : ''; };
const elsewhere = (bus) => { const old = read().bus; return old && !sameFolder(old, bus) && files.busVersion(old) ? `The bus is already installed in ${old}. Uninstall it there first.` : ''; };
async function placeBus(bus, icon) {
  const problem = files.folderProblem(bus) || ownData(bus) || elsewhere(bus);
  if (problem) throw new Error(problem);
  const home = path.join(bus, 'Setup'), here = path.dirname(process.execPath), window = app.isPackaged && !sameFolder(home, here);
  // A window that was itself cut off in an update can't be the source for a repair.
  if (app.isPackaged && !window && files.halfDone(bus)) throw new Error(`The last change to the bus was cut off. Open the setup file that you downloaded and choose "Repair". You get the newest one at ${HOMEPAGE}/releases.`);
  // This window goes along, so that it can be opened again without the downloaded file.
  const sources = [[packed('bus'), ''], ...(window ? [[here, 'Setup/']] : [])];
  for (let tries = 0; ; tries++) {
    // During an update the old window may need a moment to close.
    try { files.installBus(sources, bus, VERSION, window ? '' : 'Setup/'); break; } catch (error) { if (tries > 5 || !/still in use/.test(error.message)) throw error; await new Promise((r) => setTimeout(r, 1000)); }
  }
  save({ bus: path.resolve(bus), icon });
  if (!app.isPackaged) return;
  const target = path.join(home, path.basename(process.execPath)), { start, desk } = links(), description = 'Start, pause and manage the Portable AI Bus';
  shell.writeShortcutLink(start, 'create', { target, cwd: home, description });
  if (icon && desk) shell.writeShortcutLink(desk, 'create', { target, args: '--panel', cwd: home, description });
  else if (ownLink(desk, bus)) fs.rmSync(desk, { force: true });
  const values = { DisplayName: 'Portable AI Bus', DisplayVersion: VERSION, Publisher: 'Hymlock Groves', DisplayIcon: target, InstallLocation: path.resolve(bus), UninstallString: `"${target}" --uninstall`, URLInfoAbout: 'https://github.com/Hymlock/Portable-AI-Bus' };
  for (const [name, value] of Object.entries(values)) await run('reg.exe', ['add', KEY, '/v', name, '/t', 'REG_SZ', '/d', value, '/f']);
  for (const name of ['NoModify', 'NoRepair']) await run('reg.exe', ['add', KEY, '/v', name, '/t', 'REG_DWORD', '/d', '1', '/f']);
}
async function takeBusAway() {
  const { bus } = read(), { start, desk } = links();
  // This window's own folder can only go once the window has closed. The package's cleaner does that.
  const inside = app.isPackaged && sameFolder(path.join(bus, 'Setup'), path.dirname(process.execPath)), own = path.join(bus, 'Setup', 'Remove setup.exe');
  const { left } = files.removeBus(bus, inside ? 'Setup/' : '');
  for (const link of [start, desk]) if (link && ownLink(link, bus)) fs.rmSync(link, { force: true });
  if (app.isPackaged) await run('reg.exe', ['delete', KEY, '/f']).catch(() => {});
  if (inside && fs.existsSync(own)) uninstaller = own;
  // This window's own files are still open. The cleaner takes them.
  if (path.resolve(app.getPath('userData')) !== path.resolve(WINDOW)) fs.rmSync(WINDOW, { recursive: true, force: true });
  save({ bus: '', icon: false });
  return left;
}

/** One change at a time, also with a second setup window, so that nobody works on the same files. */
const LOCK = path.join(DATA, 'working.json');
const lock = () => { fs.mkdirSync(DATA, { recursive: true }); return take(LOCK, engine.run); };
async function alone(work) {
  if (busy) throw new Error('Setup is still working on something else.');
  busy = new AbortController();
  let release;
  try { release = await lock(); } catch (error) { busy = null; throw error; }
  try { return await work(busy.signal); } finally { busy = null; release(); try { fs.rmdirSync(DATA); } catch { /* it holds something */ } }
}
const chosen = (dir) => String(dir ?? '').trim();
/** Opens a program of its own that goes on after this window. */
const launch = (file, args) => new Promise((resolve, reject) => { const child = spawn(file, args, { cwd: app.getPath('temp'), detached: true, stdio: 'ignore' }); child.once('error', () => reject(new Error(`Windows didn't let setup open ${file}. A virus scanner may have stopped it.`))); child.once('spawn', () => { child.unref(); resolve(); }); });

/** Puts projects that were started by command on the list too. */
async function discover() { for (const root of (await busTool('running', DATA)).roots) if (hasBus(root)) remember(root); }
/** Ends the bus in every project on the list and in those that were started by command. They are then on the list too. */
async function endAll() {
  await discover();
  const all = read().projects.filter(hasBus);
  for (const root of all) await busTool('stop', root);
  return all;
}

function selectedOwnedTools(tools) {
  const owned = new Set(engine.ours());
  if (!Array.isArray(tools) || new Set(tools).size !== tools.length || tools.some(id=>typeof id!=='string'||!owned.has(id))) throw new Error('Only tools listed in setup’s own installation records can be removed.');
  return tools;
}
function retained(kept) {
  if(fs.existsSync(path.join(process.env.ProgramFiles || 'C:\\Program Files','VB','CABLE'))) kept.push('VB-CABLE by VB-Audio stays, if you have it. You can remove it in Windows under Settings, Apps: "VBCABLE, The Virtual Audio Cable"');
  if(fs.existsSync(backups())) kept.push('Backups from earlier updates stay in '+backups());
  const letter=path.join(app.getPath('documents'),'Portable AI Bus instructions.txt');
  if(fs.existsSync(letter)) kept.push('The text for your assistant stays in '+letter);
  if(fs.existsSync(DATA)) kept.push('Setup’s own notes, including project and tool names, stay in '+DATA);
}
async function removeOwnedTools(tools,gone,kept,trouble){
  if(tools.length) try { for (const r of await engine.uninstall(tools, { on: tell })) { if (r.status === 'removed') gone.push(r.id); else trouble.push(r); kept.push(...(r.kept ?? [])); } } catch (error) { trouble.push(...tools.map((id) => ({ id, reason: error.message }))); }
}
const ACTIONS = {
  begin() {
    // The file of the last update has done its work.
    const { download } = read();
    if (download && !process.argv.includes('--update')) try { for (const name of fs.readdirSync(download)) if (/^Portable-AI-Bus-Setup-[\d.]+\.exe$/.test(name)) fs.unlinkSync(path.join(download, name)); fs.rmdirSync(download); save({ download: '' }); } catch { save({ download: '' }); }
    const state = read(), installed = state.bus ? files.busVersion(state.bus) : null, wants = (flag) => process.argv.includes(flag);
    const inside = installed && sameFolder(path.join(state.bus, 'Setup'), path.dirname(process.execPath));
    return { version: VERSION, state, installed, newer: Boolean(installed) && !inside && newer(VERSION, installed), same: installed === VERSION && !inside, half: Boolean(installed) && files.halfDone(state.bus), inside: Boolean(inside), old: Boolean(installed) && !inside && newer(installed, VERSION), suggestion: `${(process.env.SystemDrive ?? 'C:')}\\Portable AI Bus`, view: !installed ? '' : wants('--uninstall') ? 'uninstall' : wants('--update') ? 'update' : wants('--panel') ? 'panel' : 'home' };
  },
  detect: async () => (found = await engine.detect()),
  catalog: () => engine.catalog(),
  models: () => engine.models({ url: MODELS }),
  ours: () => engine.ours(),
  places: () => engine.places(),
  removeTools: (tools) => alone(async () => {
    if(read().bus)throw new Error('Uninstall the recorded bus first before removing its tools separately.');
    selectedOwnedTools(tools);
    const gone=[],kept=[],trouble=[];
    await removeOwnedTools(tools,gone,kept,trouble);retained(kept);
    return {gone,kept,trouble,left:[],stays:engine.places(),busRemoved:false};
  }),
  folder: (dir) => files.folderProblem(chosen(dir)) || ownData(chosen(dir)) || elsewhere(chosen(dir)) || (files.mayWrite(chosen(dir)) ? '' : 'You may not create files there. Choose another folder, for example C:\\Portable AI Bus.'),
  async browse(title, start) {
    const r = await dialog.showOpenDialog(win, { title, defaultPath: start || undefined, properties: ['openDirectory', 'createDirectory', 'promptToCreate'] });
    return r.canceled ? null : r.filePaths[0];
  },
  async open(address) {
    const url = new URL(address);
    if (url.protocol !== 'https:') throw new Error('Only secure web pages are opened.');
    await shell.openExternal(url.href);
  },
  copy: (text) => clipboard.writeText(String(text)),
  close: () => win.close(),

  /** Installs what was ticked. The bus comes last, so that a stopped install may leave tools behind, but no half bus. */
  install: ({ ids, bus: typed, icon, modelDir, other, accepted }) => alone(async (signal) => {
    const refusal = engine.installConsent(ids, accepted);
    if (refusal) throw new Error(refusal);
    const bus = chosen(typed);
    if (other) save({ other: true });
    const results = [], tools = ids.filter((id) => id !== 'bus');
    if (tools.length) results.push(...await engine.install(tools, { assets: { vsix: packed('portable-ai-bus.vsix') }, busDir: bus, modelDir, accepted, signal, on: tell }));
    if (ids.includes('bus')) {
      found = await engine.detect();
      if (signal.aborted) results.push({ id: 'bus', status: 'skipped', reason: 'You stopped the install.' });
      else if (!found.have.node) results.push({ id: 'bus', status: 'skipped', reason: 'The bus needs Node.js, which is missing. Install Node.js, then try again.' });
      else {
        tell({ id: 'bus', phase: 'setting up' });
        try { await placeBus(bus, icon); results.push({ id: 'bus', status: 'installed' }); } catch (error) { results.push({ id: 'bus', status: 'failed', reason: error.message }); }
      }
    }
    found = await engine.detect();
    return results;
  }),
  stopInstall: () => { busy?.abort(); },

  // ---------- the user's own assistant ----------
  handOver({ text, ids, bus, icon, modelDir, other }) {
    fs.mkdirSync(DATA, { recursive: true });
    // An old report must not speak for a new install.
    if (!read().waiting) fs.rmSync(REPORT, { force: true });
    save({ waiting: { ids, bus: chosen(bus), icon, modelDir, text }, ...(other ? { other } : {}) });
    // An own file of the same name stays.
    const dir = app.getPath('documents'), ours = (file) => { try { return fs.readFileSync(file, 'utf8').includes('Portable AI Bus\\setup-report.txt'); } catch { return false; } };
    let copy = path.join(dir, 'Portable AI Bus instructions.txt');
    for (let n = 2; fs.existsSync(copy) && !ours(copy); n++) copy = path.join(dir, `Portable AI Bus instructions ${n}.txt`);
    fs.writeFileSync(copy, String(text).replace(/\r?\n/g, '\r\n'));
    return copy;
  },
  report() {
    if (!fs.existsSync(REPORT)) return engine.readReport('');
    const bytes = fs.readFileSync(REPORT).subarray(0, 400_000);
    // Windows PowerShell writes two bytes for each letter, also behind text that has one. The report itself needs only plain letters.
    const text = bytes.filter((b) => b !== 0 && b < 0xfe).toString('utf8').replace(/^\ufeff/, '');
    // An assistant may write "Installed", or leave out the folder.
    return engine.readReport(text.toLowerCase().split(/\r?\n/).map((line) => (line.split('|').length === 2 ? `${line} | ` : line)).join('\n'));
  },
  /** Looks for each tool itself. The bus is always placed by setup, so that its window, Start menu entry and uninstaller are there too. */
  verify: (ids) => alone(async () => {
    const { waiting } = read(), list = await engine.verify(ids.filter((id) => id !== 'bus'), { modelDir: waiting?.modelDir, busDir: waiting?.bus });
    found = await engine.detect();
    if (ids.includes('bus')) {
      if (!found.have.node) list.push({ id: 'bus', status: 'skipped', reason: 'The bus needs Node.js, which is missing. Install Node.js, then try again.' });
      else try { await placeBus(waiting.bus, waiting.icon); list.push({ id: 'bus', status: 'installed' }); } catch (error) { list.push({ id: 'bus', status: 'failed', reason: error.message }); }
    }
    return list;
  }),
  handBack: () => { save({ waiting: null }); },

  // ---------- the small window and the projects ----------
  async projects() {
    const out = [];
    let problem = '';
    // Without Node.js nothing can be running.
    if ((found ??= await engine.detect()).have.node) await discover().catch((error) => { problem = `Setup couldn't look for projects where the bus runs: ${error.message}`; });
    for (const root of read().projects) {
      if (!fs.existsSync(root)) { out.push({ root, state: 'gone' }); continue; }
      try { out.push({ root, ...await busTool('status', root) }); } catch (error) { out.push({ root, state: 'unknown', reason: error.message }); }
    }
    return { list: out, problem };
  },
  start: (root, seat, brains) => alone(async () => {
    if (!['claude','codex','grok','helper'].includes(seat) || !Array.isArray(brains) || brains.length > 2 || new Set(brains).size !== brains.length || brains.some(id => id === seat || !['claude','codex','grok'].includes(id))) throw new Error('Choose at most two different signed-in background assistants, not the assistant you chat with.');
    const answer = await busTool('start', root, '--console', seat, '--brains', brains.join(',') || 'none');
    remember(root); save({ me: seat });
    return answer;
  }),
  pause: (root) => alone(() => busTool('pause', root)),
  resume: (root) => alone(() => busTool('resume', root)),
  /** The start of joint voice's microphone helper at sign-in: "on", "off", or only look. */
  microphone: (root, set) => { mustKnow(root); if (![undefined, 'on', 'off'].includes(set)) throw new Error('Choose on or off.'); return set ? alone(() => busTool('microphone', root, '--set', set)) : busTool('microphone', root); },
  addProject: (root) => alone(async () => { const answer = await busTool('add', root, '--to', backups()); remember(root); return answer; }),
  updateProject: (root) => alone(() => { mustKnow(root); return busTool('update', root, '--to', backups()); }),
  removeProject: (root, keep) => alone(async () => {
    mustKnow(root);
    const answer = hasBus(root) ? await busTool('remove', root, ...(keep ? ['--to', backups()] : [])) : {};
    forget(root);
    return answer;
  }),

  // ---------- a new version ----------
  async look() {
    const response = await net.fetch(RELEASES, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error('GitHub can\'t be reached right now. Try again later.');
    const release = await response.json(), version = String(release.tag_name ?? '').replace(/^v/, '');
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('GitHub gave no version number.');
    const asset = (release.assets ?? []).find((a) => /^Portable[ .-]AI[ .-]Bus[ .-]Setup.*\.exe$/i.test(a.name));
    const isNewer = newer(version, files.busVersion(read().bus) ?? VERSION);
    offer = isNewer && asset?.digest?.startsWith('sha256:') && asset.browser_download_url.startsWith(DOWNLOADS) ? { version, url: asset.browser_download_url, digest: asset.digest, bytes: asset.size } : null;
    return { version, newer: isNewer, ready: Boolean(offer) };
  },
  /** Gets the new setup file, compares its checksum with GitHub's, and lets it update the bus and every project. */
  update: () => alone(async (signal) => {
    if (!offer) throw new Error('Download the new version from the bus\'s GitHub page instead.');
    const dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'portable-ai-bus-')), file = path.join(dir, `Portable-AI-Bus-Setup-${offer.version}.exe`);
    // A minute without any data counts as a broken connection.
    const quiet = new AbortController(), stop = AbortSignal.any([signal, quiet.signal]);
    let done = 0, clock = setTimeout(() => quiet.abort(), 60_000);
    try {
      const response = await net.fetch(offer.url, { signal: stop });
      if (!response.ok) throw new Error('The download didn\'t start. Try again later.');
      const out = fs.openSync(file, 'wx');
      try {
        for await (const part of response.body) {
          stop.throwIfAborted(); clearTimeout(clock); clock = setTimeout(() => quiet.abort(), 60_000);
          fs.writeSync(out, part); done += part.length; tell({ id: 'update', phase: 'downloading', done, total: offer.bytes });
        }
      } finally { fs.closeSync(out); }
    } catch (error) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw signal.aborted ? new Error('You stopped the download. Nothing was changed.') : quiet.signal.aborted ? new Error('The connection broke. Nothing was changed. Try again later.') : error;
    } finally { clearTimeout(clock); }
    if (`sha256:${files.hash(file)}` !== offer.digest) { fs.rmSync(dir, { recursive: true, force: true }); throw new Error('The download was damaged, so it was deleted. Try again.'); }
    save({ download: dir });
    await launch(file, ['--update']);
    setTimeout(() => app.quit(), 500);
  }),
  /** Runs in the new version: every bus ends, the program is replaced, then each project gets a backup and the new files. */
  applyUpdate: () => alone(async () => {
    const state = read(), out = [], ready = fs.existsSync(path.join(state.bus, 'setup', 'app', 'bus-tool.js'));
    // A bus that was cut off in an install has nothing that could run.
    let roots = state.projects.filter(hasBus);
    if (ready) try { roots = await endAll(); } catch (error) { if (!files.halfDone(state.bus)) throw error; }
    await placeBus(state.bus, state.icon);
    for (const root of roots) {
      tell({ id: 'update', phase: 'project', root });
      try { const result = await busTool('update', root, '--to', backups()); out.push({ root, ok: true, backup: result.backup }); } catch (error) { out.push({ root, ok: false, reason: error.message }); }
    }
    return out;
  }),

  /** roots: the projects that the user saw by name. */
  uninstall: ({ data, shared, tools, roots: seen = [] }) => alone(async () => {
    const state = read(), gone = [], kept = [], trouble = [], home = path.join(state.bus, 'Setup');
    selectedOwnedTools(tools);
    // First everything that could stop the removal, then the changes.
    files.mustRead(state.bus);
    found = await engine.detect();
    const node = Boolean(found.have.node), works = node && fs.existsSync(path.join(state.bus, 'setup', 'app', 'bus-tool.js')), away = state.projects.filter((root) => !fs.existsSync(root));
    if (data && !works && state.projects.some(hasBus)) throw new Error(`Nothing was removed. Deleting what the bus saved in your projects needs ${node ? 'a complete bus. Open the setup file that you downloaded and choose "Repair" first' : 'Node.js, which is missing. Install it first with "Add tools"'}, or leave that box unticked.`);
    if (works) await discover();
    const more = read().projects.filter((root) => hasBus(root) && !seen.some((x) => sameFolder(x, root)));
    if (data && more.length) throw new Error(`Nothing was removed. The bus is also in ${more.join(', ')}. Look at the list again, then uninstall.`);
    const roots = works ? await endAll() : state.projects.filter(hasBus);
    // Now that the bus has ended, only another program can still hold a file.
    files.checkRemoval(state.bus, app.isPackaged && sameFolder(home, path.dirname(process.execPath)) ? 'Setup/' : '');
    if (data && roots.some((root) => !seen.some((x) => sameFolder(x, root)))) throw new Error('Nothing was removed, because the bus was just started in another project. Look at the list again, then uninstall.');
    try {
      // What the bus saved in a project may stay, but nothing of it may go on starting with Windows.
      if (works) for (const root of roots) await busTool('microphone', root, '--set', 'forget').catch(() => kept.push(`The entry "Portable AI Bus microphone" in the Windows Task Scheduler, if joint voice made one for ${root}`));
      if (data) for (const root of roots) { const { notes = [] } = await busTool('remove', root); forget(root); gone.push(`what the bus saved in ${root}`); for (const n of notes) if (!kept.includes(n)) kept.push(n); } else if (roots.length) for(const root of roots) kept.push('What the bus saved in '+path.join(root,'.ai-bus'));
      if (data) for (const root of away) kept.push(`what the bus saved in ${root}, because this folder can't be reached now`);
      const shelf = path.join(app.getPath('home'), '.portable-ai-bus');
      if (shared) { for (const name of ['talent-v1', 'talent-v1.initialized']) fs.rmSync(path.join(shelf, name), { recursive: true, force: true }); gone.push('your shared specialists'); } else kept.push('Your shared specialists stay in '+path.join(shelf,'talent-v1'));
      if (fs.existsSync(path.join(shelf, 'credentials'))) kept.push(`the bus's own keys in ${shelf}`);
      const left = await takeBusAway();
      await removeOwnedTools(tools,gone,kept,trouble);retained(kept);
      return { gone, kept, trouble, left, stays:engine.places(),busRemoved:true };
    } catch (error) { throw new Error(`${error.message}${gone.length ? ` Already removed: ${gone.join(', ')}.` : ''}`); }
  })
};

ipcMain.handle('setup', async (event, name, args) => {
  if (event.senderFrame !== win?.webContents.mainFrame || !Object.hasOwn(ACTIONS, name)) return { error: 'Not allowed.' };
  try { return { value: await ACTIONS[name](...args) }; } catch (error) { return { error: String(error?.message ?? error) }; }
});

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.on('quit', () => { if (uninstaller) { const child = spawn(uninstaller, ['/S'], { cwd: app.getPath('temp'), detached: true, stdio: 'ignore' }); child.on('error', () => {}); child.unref(); } });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    const room = screen.getPrimaryDisplay().workAreaSize;
    win = new BrowserWindow({ width: Math.min(1000, room.width), height: Math.min(740, room.height), minWidth: Math.min(420, room.width), minHeight: Math.min(480, room.height), title: 'Portable AI Bus Setup', icon: path.join(__dirname, 'icon.ico'), show: false,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.once('ready-to-show', () => win.show());
    // Closing in the middle of an install or a removal would leave half of it behind, so the page asks first.
    win.on('close', (event) => { if (busy) { event.preventDefault(); tell({ closing: true }); } });
    win.loadFile(path.join(__dirname, 'index.html'));
  });
}
