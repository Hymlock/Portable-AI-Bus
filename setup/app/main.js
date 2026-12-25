'use strict';
// The setup window. The page asks by name for one of the actions below and gets nothing else of this computer.
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu, net } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const files = require('./bus-files.js');
const engine = require('../engine/index.js');

const VERSION = app.getVersion();
const packed = (name) => path.join(app.isPackaged ? process.resourcesPath : process.env.PORTABLE_AI_BUS_SETUP_ASSETS ?? '', name);
const DATA = process.env.PORTABLE_AI_BUS_SETUP_DATA || path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'Portable AI Bus');
const STATE = path.join(DATA, 'state.json');
const REPORT = path.join(DATA, 'setup-report.txt');
const MODELS = 'https://raw.githubusercontent.com/Hymlock/Portable-AI-Bus/main/setup/models.json';
const RELEASES = 'https://api.github.com/repos/Hymlock/Portable-AI-Bus/releases/latest';
const DOWNLOADS = 'https://github.com/Hymlock/Portable-AI-Bus/releases/download/';
const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PortableAIBus';
// The downloaded file gives its window a temporary folder, so that Cancel leaves nothing behind. The installed window keeps its own.
const WINDOW = path.join(DATA, 'window');
app.setPath('userData', process.env.PORTABLE_AI_BUS_SETUP_WINDOW || WINDOW);

let win, busy = null, found = null, offer = null, uninstaller = null;
const empty = { bus: '', icon: false, projects: [], me: '', waiting: null };
const read = () => { try { return { ...empty, ...JSON.parse(fs.readFileSync(STATE, 'utf8')) }; } catch { return { ...empty }; } };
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
  if (!bus || !fs.existsSync(tool)) throw new Error('The bus is not installed on this computer.');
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
const hasBus = (root) => fs.existsSync(path.join(root, '.ai-bus'));
const backups = () => path.join(app.getPath('documents'), 'Portable AI Bus backups');

// ---------- the bus itself: its files, the Start menu, the desktop icon and Windows' list of installed apps ----------
const links = () => ({ start: path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Portable AI Bus.lnk'), desk: path.join(app.getPath('desktop'), 'Portable AI Bus.lnk') });
const ownLink = (file, bus) => { try { return shell.readShortcutLink(file).target.toLowerCase().startsWith(path.resolve(bus).toLowerCase() + path.sep); } catch { return false; } };
const elsewhere = (bus) => { const old = read().bus; return old && !sameFolder(old, bus) && files.busVersion(old) ? `The bus is already installed in ${old}. Uninstall it there first.` : ''; };
async function placeBus(bus, icon) {
  const problem = files.folderProblem(bus) || elsewhere(bus);
  if (problem) throw new Error(problem);
  const home = path.join(bus, 'Setup'), here = path.dirname(process.execPath), window = app.isPackaged && !sameFolder(home, here);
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
  if (icon) shell.writeShortcutLink(desk, 'create', { target, args: '--panel', cwd: home, description });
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
  for (const link of [start, desk]) if (ownLink(link, bus)) fs.rmSync(link, { force: true });
  if (app.isPackaged) await run('reg.exe', ['delete', KEY, '/f']).catch(() => {});
  if (inside && fs.existsSync(own)) uninstaller = own;
  // This window's own files are still open. The cleaner takes them.
  if (path.resolve(app.getPath('userData')) !== path.resolve(WINDOW)) fs.rmSync(WINDOW, { recursive: true, force: true });
  save({ bus: '', icon: false });
  return left;
}

/** One change at a time, so that two buttons never work on the same files. */
async function alone(work) {
  if (busy) throw new Error('Setup is still working on something else.');
  busy = new AbortController();
  try { return await work(busy.signal); } finally { busy = null; }
}
const newer = (a, b) => { const [x, y] = [a, b].map((v) => v.split('.').map(Number)); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

const ACTIONS = {
  begin() {
    const state = read(), installed = state.bus ? files.busVersion(state.bus) : null, wants = (flag) => process.argv.includes(flag);
    return { version: VERSION, state, installed, suggestion: `${(process.env.SystemDrive ?? 'C:')}\\Portable AI Bus`, view: !installed ? '' : wants('--uninstall') ? 'uninstall' : wants('--update') ? 'update' : wants('--panel') ? 'panel' : 'home' };
  },
  detect: async () => (found = await engine.detect()),
  catalog: () => engine.catalog(),
  models: () => engine.models({ url: MODELS }),
  ours: () => engine.ours(),
  folder: (dir) => files.folderProblem(dir) || elsewhere(dir),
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
  install: ({ ids, bus, icon, modelDir }) => alone(async (signal) => {
    const results = [], tools = ids.filter((id) => id !== 'bus');
    if (tools.length) results.push(...await engine.install(tools, { assets: { vsix: packed('portable-ai-bus.vsix') }, busDir: bus, modelDir, signal, on: tell }));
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
  handOver({ text, ids, bus, icon, modelDir }) {
    fs.mkdirSync(DATA, { recursive: true });
    // An old report must not speak for a new install.
    if (!read().waiting) fs.rmSync(REPORT, { force: true });
    const copy = path.join(app.getPath('documents'), 'Portable AI Bus instructions.txt');
    fs.writeFileSync(copy, String(text).replace(/\r?\n/g, '\r\n'));
    save({ waiting: { ids, bus, icon, modelDir, text } });
    return copy;
  },
  report: () => engine.readReport(fs.existsSync(REPORT) ? fs.readFileSync(REPORT, 'utf8').slice(0, 200_000) : ''),
  async verify(ids) {
    const list = [...await engine.verify(ids.filter((id) => id !== 'bus'), { modelDir: read().waiting?.modelDir, busDir: read().waiting?.bus })], { waiting } = read();
    if (ids.includes('bus')) {
      // The report only says where to look. The bus counts when its programs are really there.
      const said = ACTIONS.report().items.filter((item) => /portable ai bus/i.test(item.name)).map((item) => item.path);
      const at = [...said, waiting?.bus].find((dir) => dir && ['scripts/bus-up.js', 'dist/harness.js', 'node_modules'].every((f) => fs.existsSync(path.join(dir, f))));
      if (at) save({ bus: path.resolve(at) });
      list.push({ id: 'bus', status: at ? 'installed' : 'missing', path: at });
    }
    found = await engine.detect();
    return list;
  },
  handBack: () => { save({ waiting: null }); },

  // ---------- the small window and the projects ----------
  async projects() {
    const out = [];
    for (const root of read().projects) {
      if (!fs.existsSync(root)) { out.push({ root, state: 'gone' }); continue; }
      try { out.push({ root, ...await busTool('status', root) }); } catch (error) { out.push({ root, state: 'unknown', reason: error.message }); }
    }
    return out;
  },
  start: (root, seat, brains) => alone(async () => {
    const answer = await busTool('start', root, '--console', seat, '--brains', brains.join(',') || 'none');
    remember(root); save({ me: seat });
    return answer;
  }),
  pause: (root) => alone(() => busTool('pause', root)),
  resume: (root) => alone(() => busTool('resume', root)),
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
    const asset = (release.assets ?? []).find((a) => /^Portable[ .]AI[ .]Bus[ .]Setup.*\.exe$/i.test(a.name));
    const isNewer = newer(version, files.busVersion(read().bus) ?? VERSION);
    offer = isNewer && asset?.digest?.startsWith('sha256:') && asset.browser_download_url.startsWith(DOWNLOADS) ? { version, url: asset.browser_download_url, digest: asset.digest, bytes: asset.size } : null;
    return { version, newer: isNewer, ready: Boolean(offer) };
  },
  /** Gets the new setup file, compares its checksum with GitHub's, and lets it update the bus and every project. */
  update: () => alone(async (signal) => {
    if (!offer) throw new Error('Download the new version from the bus\'s GitHub page instead.');
    const file = path.join(app.getPath('temp'), `Portable AI Bus Setup ${offer.version}.exe`), response = await net.fetch(offer.url, { signal });
    if (!response.ok) throw new Error('The download didn\'t start. Try again later.');
    const out = fs.openSync(file, 'w');
    let done = 0;
    try { for await (const part of response.body) { fs.writeSync(out, part); done += part.length; tell({ id: 'update', phase: 'downloading', done, total: offer.bytes }); } } finally { fs.closeSync(out); }
    if (`sha256:${files.hash(file)}` !== offer.digest) { fs.rmSync(file, { force: true }); throw new Error('The download was damaged, so it was deleted. Try again.'); }
    spawn(file, ['--update'], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => app.quit(), 500);
  }),
  /** Runs in the new version: every bus ends, the program is replaced, then each project gets a backup and the new files. */
  applyUpdate: () => alone(async () => {
    const state = read(), roots = state.projects.filter(hasBus), out = [];
    for (const root of roots) await busTool('stop', root);
    await placeBus(state.bus, state.icon);
    for (const root of roots) {
      tell({ id: 'update', phase: 'project', root });
      try { await busTool('update', root, '--to', backups()); out.push({ root, ok: true }); } catch (error) { out.push({ root, ok: false, reason: error.message }); }
    }
    return out;
  }),

  uninstall: ({ data, shared, tools }) => alone(async () => {
    const state = read(), roots = state.projects.filter(hasBus), gone = [], kept = [], trouble = [];
    // Every project's bus ends first. If one can't, nothing at all is removed.
    for (const root of roots) await busTool('stop', root);
    if (data) for (const root of roots) { await busTool('remove', root); forget(root); }
    if (roots.length) (data ? gone : kept).push('what the bus saved in your projects');
    const shelf = path.join(app.getPath('home'), '.portable-ai-bus');
    if (shared) for (const name of ['talent-v1', 'talent-v1.initialized']) fs.rmSync(path.join(shelf, name), { recursive: true, force: true });
    (shared ? gone : kept).push('your shared specialists');
    const left = await takeBusAway();
    if (tools.length) for (const r of await engine.uninstall(tools, { on: tell })) if (r.status === 'removed') gone.push(r.id); else trouble.push(r);
    return { gone, kept, trouble, left };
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
  app.on('quit', () => { if (uninstaller) spawn(uninstaller, ['/S'], { cwd: app.getPath('temp'), detached: true, stdio: 'ignore' }).unref(); });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    win = new BrowserWindow({ width: 1000, height: 740, minWidth: 420, minHeight: 480, title: 'Portable AI Bus Setup', icon: path.join(__dirname, 'icon.ico'), show: false,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.once('ready-to-show', () => win.show());
    // Closing in the middle of an install or a removal would leave half of it behind, so the page asks first.
    win.on('close', (event) => { if (busy) { event.preventDefault(); tell({ closing: true }); } });
    win.loadFile(path.join(__dirname, 'index.html'));
  });
}
