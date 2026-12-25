#!/usr/bin/env node
'use strict';
// Builds "Portable-AI-Bus-Setup-<version>.exe" from one commit.
//   node setup/build.cjs --electron <unpacked Electron for Windows> --makensis <makensis.exe> --out <empty folder> [--vsix <file>]
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { walk } = require('./app/bus-files.js');

const ROOT = path.join(__dirname, '..');
const option = (name, fallback) => { const i = process.argv.indexOf(name); if (i > 0) return path.resolve(process.argv[i + 1]); if (fallback) return fallback; throw new Error(`${name} is missing.`); };
const { version } = require('../package.json');
const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim();

const electron = option('--electron'), makensis = option('--makensis'), out = option('--out'), vsix = option('--vsix', path.join(ROOT, `portable-ai-bus-${version}.vsix`));
if (git('status', '--porcelain') && !process.argv.includes('--test')) throw new Error('Commit first. A setup file is only built from a commit.');
if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`This folder isn't empty: ${out}`);

const app = path.join(out, 'window'), res = path.join(app, 'resources');
fs.cpSync(electron, app, { recursive: true });
fs.renameSync(path.join(app, 'electron.exe'), path.join(app, 'Portable AI Bus.exe'));
fs.rmSync(path.join(res, 'default_app.asar'), { force: true });
fs.rmSync(path.join(app, '.verified-runtime-sha256'), { force: true });
// The page is in English only.
for (const file of fs.readdirSync(path.join(app, 'locales'))) if (file !== 'en-US.pak') fs.rmSync(path.join(app, 'locales', file));

const code = path.join(res, 'app');
for (const part of ['app', 'engine']) fs.cpSync(path.join(__dirname, part), path.join(code, 'setup', part), { recursive: true, filter: (f) => !f.endsWith('.test.js') });
fs.copyFileSync(path.join(__dirname, 'models.json'), path.join(code, 'setup', 'models.json'));
fs.writeFileSync(path.join(code, 'package.json'), JSON.stringify({ name: 'portable-ai-bus-setup', productName: 'Portable AI Bus', version, main: 'setup/app/main.js', license: 'MIT' }, null, 1));

// The bus itself is exactly what the VS Code file holds, so that both ways install the same thing.
const unpacked = path.join(out, 'vsix');
fs.mkdirSync(unpacked);
execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', vsix, '-C', unpacked]);
const bus = path.join(res, 'bus');
fs.renameSync(path.join(unpacked, 'extension'), bus);
fs.rmSync(unpacked, { recursive: true });
if (require(path.join(bus, 'package.json')).version !== version) throw new Error('The VS Code file belongs to another version.');
for (const part of ['dist', 'scripts', 'docs', 'brains', 'templates', 'bin', 'providers']) if (fs.existsSync(path.join(bus, part))) for (const file of walk(path.join(bus, part))) {
  const now = path.join(ROOT, part, file);
  if (!fs.existsSync(now) || !fs.readFileSync(path.join(bus, part, file)).equals(fs.readFileSync(now))) throw new Error(`The VS Code file has another ${part}/${file}. Run "npm run package" again.`);
}
fs.mkdirSync(path.join(bus, 'setup', 'app'), { recursive: true });
fs.copyFileSync(path.join(__dirname, 'app', 'bus-tool.js'), path.join(bus, 'setup', 'app', 'bus-tool.js'));
fs.copyFileSync(vsix, path.join(res, 'portable-ai-bus.vsix'));

// Name, icon and version in the program file itself.
const { NtExecutable, NtExecutableResource, Data, Resource } = require('resedit');
const file = path.join(app, 'Portable AI Bus.exe'), exe = NtExecutable.from(fs.readFileSync(file)), table = NtExecutableResource.from(exe);
const icon = Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'app', 'icon.ico')));
const group = Resource.IconGroupEntry.fromEntries(table.entries)[0];
Resource.IconGroupEntry.replaceIconsForResource(table.entries, group.id, group.lang, icon.icons.map((i) => i.data));
const info = Resource.VersionInfo.fromEntries(table.entries)[0], numbers = version.split('.').map(Number);
info.setFileVersion(...numbers, 0); info.setProductVersion(...numbers, 0);
info.setStringValues({ lang: 1033, codepage: 1200 }, { ProductName: 'Portable AI Bus', FileDescription: 'Portable AI Bus', CompanyName: 'Hymlock Groves', LegalCopyright: 'MIT license', OriginalFilename: 'Portable AI Bus.exe', InternalName: 'Portable AI Bus' });
info.outputToResourceEntries(table.entries); table.outputResource(exe);
fs.writeFileSync(file, Buffer.from(exe.generate()));

// The list that the cleaner uses: every file by its own name, then the folders if they are empty.
const names = walk(app), q = (rel) => `"$INSTDIR\\${rel.replaceAll('/', '\\').replaceAll('$', '$$$$')}"`;
const dirs = [...new Set(names.flatMap((n) => { const parts = n.split('/').slice(0, -1); return parts.map((_, i) => parts.slice(0, i + 1).join('/')); }))].sort((a, b) => b.length - a.length);
const own = path.join(out, 'own-files.nsh');
fs.writeFileSync(own, '\ufeff' + [...names.map((n) => `Delete ${q(n)}`), `Delete ${q('Remove setup.exe')}`, ...dirs.map((d) => `RMDir ${q(d)}`)].join('\r\n') + '\r\n');

const target = path.join(out, `Portable-AI-Bus-Setup-${version}.exe`);
execFileSync(makensis, ['/V2', '/INPUTCHARSET', 'UTF8', `/DVERSION=${version}`, `/DAPP=${app}`, `/DOWN=${own}`, `/DOUT=${target}`, path.join(__dirname, 'setup.nsi')], { stdio: 'inherit' });
const data = fs.readFileSync(target);
const receipt = { file: path.basename(target), bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), commit: git('rev-parse', 'HEAD'), ...(git('status', '--porcelain') ? { note: 'Built for a test, with changes that are in no commit.' } : {}), electron: fs.readFileSync(path.join(app, 'version'), 'utf8').trim(), files: names.length };
fs.writeFileSync(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 1));
console.log(JSON.stringify(receipt, null, 1));
