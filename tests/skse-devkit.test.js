const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const test = require('node:test');
require('./helpers/require-fresh-dist')();
const { SkseDevkitAdapter } = require('../dist/adapters/skse-devkit.js');
const execFileAsync = promisify(execFile);

async function makeFakeDevkit(layout = 'real-kit') {
  // realpath the temp dir before building anything on it.
  //
  // The adapter canonicalises with fs.realpath (skse-devkit.ts resolveSourceDir), so it
  // returns long-form paths. os.tmpdir() on Windows can return the 8.3 SHORT form: on a
  // GitHub runner the user is `runneradmin`, whose short name is `RUNNER~1`, and the two
  // strings are not equal even though they are the same directory. Comparing a raw tmpdir
  // path against an adapter result therefore failed on CI while passing on any machine whose
  // username is short enough to escape 8.3 mangling - which is why this never fired locally.
  //
  // Found by the windows-latest matrix on its first run, 2026-08-07. The product is correct;
  // the assertion was.
  const created = await fs.mkdtemp(path.join(os.tmpdir(), 'portable-skse-ws-'));
  const workspace = await fs.realpath(created).catch(() => created);
  const root =
    layout === 'workspace-local'
      ? path.join(workspace, '.ai-bus', 'toolchains', 'skse-devkit')
      : path.join(workspace, 'SKSEDevKit');

  await fs.mkdir(path.join(root, 'tools', 'cmake', 'bin'), { recursive: true });
  await fs.mkdir(path.join(root, 'tools', 'vcpkg', 'scripts', 'buildsystems'), { recursive: true });
  await fs.mkdir(path.join(root, 'tools', 'msvc', 'bin'), { recursive: true });
  await fs.mkdir(path.join(root, 'tools', 'windows-sdk', 'bin'), { recursive: true });
  await fs.mkdir(path.join(root, 'tools', 'windows-sdk', 'bin', '10.0.fake', 'x64'), { recursive: true });
  await fs.mkdir(path.join(root, 'tools', 'windows-sdk', 'Include', '10.0.fake', 'um'), { recursive: true });
  await fs.mkdir(path.join(root, 'tools', 'windows-sdk', 'Include', '10.0.fake', 'shared'), { recursive: true });
  await fs.mkdir(path.join(root, 'tools', 'windows-sdk', 'Include', '10.0.fake', 'ucrt'), { recursive: true });
  await fs.mkdir(path.join(root, 'tools', 'windows-sdk', 'Lib', '10.0.fake', 'um', 'x64'), { recursive: true });
  await fs.mkdir(path.join(root, 'tools', 'windows-sdk', 'Lib', '10.0.fake', 'ucrt', 'x64'), { recursive: true });
  await fs.mkdir(path.join(root, 'libraries', 'CommonLibSSE-NG', 'include', 'RE'), { recursive: true });
  await fs.mkdir(path.join(root, 'vcpkg-triplets'), { recursive: true });
  await fs.mkdir(path.join(root, 'DragonbornLogbookNative', 'build', 'relwithdebinfo'), { recursive: true });

  // Root intentionally has NO CMakeLists.txt (matches real kit).
  await fs.writeFile(path.join(root, 'README.md'), 'fake kit\n', 'utf8');
  await fs.writeFile(path.join(root, 'tools', 'cmake', 'bin', 'cmake.exe'), Buffer.alloc(2048, 1));
  await fs.writeFile(path.join(root, 'tools', 'cmake', 'bin', 'ctest.exe'), Buffer.alloc(2048, 1));
  await fs.writeFile(path.join(root, 'tools', 'ninja.exe'), Buffer.alloc(2048, 2));
  await fs.writeFile(path.join(root, 'tools', 'vcpkg', 'vcpkg.exe'), Buffer.alloc(2048, 3));
  await fs.writeFile(path.join(root, 'tools', 'msvc', 'bin', 'cl.exe'), Buffer.alloc(2048, 4));
  await fs.writeFile(path.join(root, 'tools', 'windows-sdk', 'bin', 'rc.exe'), Buffer.alloc(2048, 5));
  await fs.writeFile(path.join(root, 'tools', 'windows-sdk', 'bin', 'mt.exe'), Buffer.alloc(2048, 6));
  await fs.writeFile(path.join(root, 'tools', 'windows-sdk', 'bin', '10.0.fake', 'x64', 'rc.exe'), Buffer.alloc(2048, 5));
  await fs.writeFile(path.join(root, 'tools', 'windows-sdk', 'bin', '10.0.fake', 'x64', 'mt.exe'), Buffer.alloc(2048, 6));
  await fs.writeFile(path.join(root, 'tools', 'windows-sdk', 'Include', '10.0.fake', 'um', 'windows.h'), '// fake\n');
  await fs.writeFile(path.join(root, 'tools', 'windows-sdk', 'Lib', '10.0.fake', 'um', 'x64', 'kernel32.lib'), Buffer.alloc(2048, 7));
  await fs.writeFile(
    path.join(root, 'tools', 'vcpkg', 'scripts', 'buildsystems', 'vcpkg.cmake'),
    '# toolchain\n',
    'utf8'
  );
  await fs.writeFile(path.join(root, 'vcpkg-triplets', 'x64-windows-static-md-skse.cmake'), '# triplet\n', 'utf8');
  await fs.writeFile(path.join(root, 'libraries', 'CommonLibSSE-NG', 'CMakeLists.txt'), 'project(CommonLibSSE-NG)\n', 'utf8');
  await fs.writeFile(
    path.join(root, 'libraries', 'CommonLibSSE-NG', 'include', 'RE', 'Actor.h'),
    '// class Actor\nnamespace RE { class Actor {}; }\n',
    'utf8'
  );
  await fs.writeFile(
    path.join(root, 'DragonbornLogbookNative', 'CMakeLists.txt'),
    'cmake_minimum_required(VERSION 3.21)\nproject(DragonbornLogbookNative)\n',
    'utf8'
  );
  await fs.writeFile(
    path.join(root, 'DragonbornLogbookNative', 'CMakePresets.json'),
    JSON.stringify({
      version: 3,
      configurePresets: [{ name: 'relwithdebinfo', generator: 'Ninja' }]
    }),
    'utf8'
  );
  await fs.writeFile(
    path.join(root, 'DragonbornLogbookNative', 'build', 'relwithdebinfo', 'DragonbornLogbookNative.dll'),
    Buffer.alloc(4096, 7)
  );
  await fs.writeFile(
    path.join(root, 'DragonbornLogbookNative', 'build', 'relwithdebinfo', 'DragonbornLogbookNative.pdb'),
    Buffer.alloc(2048, 8)
  );

  return { workspace, root };
}

test('resolves workspace-local toolchain path by default', async (t) => {
  const { workspace, root } = await makeFakeDevkit('workspace-local');
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const adapter = new SkseDevkitAdapter({ workspaceRoot: workspace });
  assert.equal(path.resolve(adapter.root), path.resolve(root));
});

test('explicit root and SKSE_DEVKIT_ROOT win over default', async (t) => {
  const { workspace } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const other = await fs.mkdtemp(path.join(os.tmpdir(), 'portable-skse-other-'));
  t.after(() => fs.rm(other, { recursive: true, force: true }));
  assert.equal(
    path.resolve(SkseDevkitAdapter.resolveRoot({ workspaceRoot: workspace, explicitRoot: other })),
    path.resolve(other)
  );
  assert.equal(
    path.resolve(
      SkseDevkitAdapter.resolveRoot({
        workspaceRoot: workspace,
        env: { ...process.env, SKSE_DEVKIT_ROOT: other }
      })
    ),
    path.resolve(other)
  );
});

test('doctor finds nested real-kit tool and CommonLib paths', async (t) => {
  const { workspace, root } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const { inventory, receipt } = await new SkseDevkitAdapter({
    workspaceRoot: workspace,
    explicitRoot: root
  }).doctor();
  assert.equal(inventory.rootExists, true);
  assert.ok(inventory.tools.find((tool) => tool.name === 'cmake' && tool.present)?.path.includes(`${path.sep}tools${path.sep}cmake${path.sep}bin`));
  assert.ok(inventory.tools.find((tool) => tool.name === 'vcpkg' && tool.present)?.path.includes(`${path.sep}tools${path.sep}vcpkg`));
  assert.ok(inventory.tools.find((tool) => tool.name === 'ninja' && tool.present));
  assert.ok(inventory.commonLib.root?.includes(`${path.sep}libraries${path.sep}CommonLibSSE-NG`));
  assert.equal(inventory.vcpkg.tripletHint, 'x64-windows-static-md-skse');
  assert.ok(inventory.vcpkg.toolchainFile);
  assert.ok(inventory.samples.includes('DragonbornLogbookNative'));
  assert.ok(inventory.notes.some((note) => /no CMakeLists/i.test(note)));
  assert.equal(inventory.ready, true);
  assert.equal(receipt.status, 'passed');
});

test('doctor fails loudly when a required tool makes the kit non-self-contained', async (t) => {
  const { workspace, root } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  await fs.rm(path.join(root, 'tools', 'cmake', 'bin', 'cmake.exe'));
  const { inventory, receipt } = await new SkseDevkitAdapter({
    workspaceRoot: workspace,
    explicitRoot: root,
    env: { PATH: '' }
  }).doctor();
  assert.equal(inventory.ready, false);
  assert.equal(receipt.status, 'failed');
  assert.match(inventory.notes.join('\n'), /missing required tools:.*cmake/i);
});

test('ordinary Windows shell can inject a captured trusted MSVC environment', { skip: process.platform !== 'win32' }, async (t) => {
  const { workspace, root } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  await fs.rm(path.join(root, 'tools', 'msvc'), { recursive: true, force: true });
  const externalBin = path.join(root, 'fixture-vs', 'bin');
  await fs.mkdir(externalBin, { recursive: true });
  await fs.writeFile(path.join(externalBin, 'cl.exe'), Buffer.alloc(2048, 9));
  let calls = 0;
  const { inventory } = await new SkseDevkitAdapter({
    workspaceRoot: workspace,
    explicitRoot: root,
    env: { PATH: '' },
    async toolchainBootstrap(env) {
      calls += 1;
      return { ...env, PATH: externalBin, VSINSTALLDIR: path.join(root, 'fixture-vs') };
    }
  }).doctor();
  assert.equal(calls, 1);
  assert.equal(inventory.ready, true);
  assert.match(inventory.tools.find((tool) => tool.name === 'cl').path, /fixture-vs/);
});

test('sourceDir defaults to kit sample when workspace has no CMake project', async (t) => {
  const { workspace, root } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const adapter = new SkseDevkitAdapter({ workspaceRoot: workspace, explicitRoot: root });
  const sourceDir = await adapter.resolveSourceDir();
  assert.equal(path.resolve(sourceDir), path.resolve(root, 'DragonbornLogbookNative'));
});

test('sourceDir prefers workspace CMakeLists when present', async (t) => {
  const { workspace, root } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  await fs.writeFile(path.join(workspace, 'CMakeLists.txt'), 'project(Plugin)\n', 'utf8');
  const adapter = new SkseDevkitAdapter({ workspaceRoot: workspace, explicitRoot: root });
  const sourceDir = await adapter.resolveSourceDir();
  assert.equal(path.resolve(sourceDir), path.resolve(workspace));
});

test('configure uses project sourceDir not devkit root', async (t) => {
  const { workspace, root } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const adapter = new SkseDevkitAdapter({ workspaceRoot: workspace, explicitRoot: root });
  const receipt = await adapter.configure({ timeoutMs: 2_000 });
  assert.equal(receipt.action, 'configure');
  assert.ok(receipt.sourceDir?.endsWith('DragonbornLogbookNative'));
  assert.notEqual(path.resolve(receipt.sourceDir), path.resolve(root));
  assert.equal(receipt.args[0], '-S');
  assert.ok(receipt.args.includes(path.resolve(root, 'DragonbornLogbookNative')) || receipt.args.includes(receipt.sourceDir));
  assert.ok(receipt.args.includes('-B'));
  assert.ok(receipt.args.includes('-G'));
  assert.ok(receipt.args.includes('Ninja'));
  assert.ok(receipt.args.some((item) => String(item).includes('CMAKE_TOOLCHAIN_FILE')));
  assert.ok(receipt.args.some((item) => String(item).includes('VCPKG_TARGET_TRIPLET=x64-windows-static-md-skse')));
  assert.ok(['passed', 'failed', 'launch_error', 'timed_out'].includes(receipt.status));
});

test('configure --preset uses fixed argv and jailed build dir', async (t) => {
  const { workspace, root } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const adapter = new SkseDevkitAdapter({ workspaceRoot: workspace, explicitRoot: root });
  const receipt = await adapter.configure({ preset: 'relwithdebinfo', timeoutMs: 2_000 });
  assert.deepEqual(receipt.args.slice(0, 2), ['--preset', 'relwithdebinfo']);
  assert.deepEqual(receipt.args.slice(2), ['-B', receipt.buildDir]);
  assert.ok(receipt.buildDir?.replace(/\\/g, '/').endsWith('DragonbornLogbookNative/build/relwithdebinfo'));
  const explicitBuild = path.join(workspace, 'clean build');
  const overridden = await adapter.configure({ preset: 'relwithdebinfo', buildDir: explicitBuild, timeoutMs: 2_000 });
  assert.equal(path.resolve(overridden.buildDir), path.resolve(explicitBuild));
  assert.deepEqual(overridden.args, ['--preset', 'relwithdebinfo', '-B', overridden.buildDir]);
});

test('path jail rejects sourceDir outside workspace and devkit', async (t) => {
  const { workspace, root } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'portable-skse-out-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  await fs.writeFile(path.join(outside, 'CMakeLists.txt'), 'project(X)\n', 'utf8');
  const adapter = new SkseDevkitAdapter({ workspaceRoot: workspace, explicitRoot: root });
  await assert.rejects(() => adapter.configure({ sourceDir: outside, timeoutMs: 500 }), /jail/i);
});

test('CommonLib search hits libraries/ tree', async (t) => {
  const { workspace, root } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const hits = await new SkseDevkitAdapter({ workspaceRoot: workspace, explicitRoot: root }).searchCommonLib('class Actor');
  assert.ok(hits.length >= 1);
  assert.match(hits[0].path.replace(/\\/g, '/'), /libraries\/CommonLibSSE-NG\/include\/RE\/Actor\.h$/);
});

test('validatePluginArtifacts finds sample preset output', async (t) => {
  const { workspace, root } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const report = await new SkseDevkitAdapter({ workspaceRoot: workspace, explicitRoot: root }).validatePluginArtifacts({
    sourceDir: path.join(root, 'DragonbornLogbookNative'),
    preset: 'relwithdebinfo'
  });
  assert.equal(report.ok, true);
  assert.equal(report.dll.bytes, 4096);
  assert.equal(report.dll.sha256.length, 64);
  assert.equal(report.pdb.exists, true);
});

test('explicit Windows toolchain selection overrides discovery and never silently falls back', { skip: process.platform !== 'win32' }, async (t) => {
  const { workspace, root } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  let called = 0;
  const adapter = new SkseDevkitAdapter({ workspaceRoot: workspace, explicitRoot: root,
    env: { PATH: '', SKSE_VCVARS64: 'explicit-selection' },
    async toolchainBootstrap(env) { called++; return env; }
  });
  await adapter.doctor();
  assert.equal(called, 1, 'must override even when the fixture already supplies cl.exe');
  const refused = new SkseDevkitAdapter({ workspaceRoot: workspace, explicitRoot: root,
    env: { PATH: '', SKSE_VCVARS64: 'untrusted-command.bat' }
  });
  await assert.rejects(() => refused.doctor(), /failed validation/);
});

test('CTest treats an empty suite as an error instead of false validation', async (t) => {
  const { workspace, root } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const receipt = await new SkseDevkitAdapter({ workspaceRoot: workspace, explicitRoot: root }).test({ timeoutMs: 2_000 });
  assert.ok(receipt.args.includes('--no-tests=error'));
});

test('CLI returns failure when a build receipt fails instead of reporting false success', async (t) => {
  const { workspace, root } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const cli = path.resolve(__dirname, '..', 'dist', 'adapters', 'skse-devkit.js');
  await assert.rejects(
    execFileAsync(process.execPath, [cli, 'build', '--workspace', workspace, '--root', root, '--timeout-ms', '1000']),
    (error) => error.code !== 0 && /"status":\s*"(?:failed|launch_error|timed_out)"/.test(error.stdout)
  );
});

test('CLI artifact validation exits nonzero when the plugin DLL is missing', async (t) => {
  const { workspace, root } = await makeFakeDevkit();
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const empty = path.join(root, 'empty-build');
  await fs.mkdir(empty);
  const cli = path.resolve(__dirname, '..', 'dist', 'adapters', 'skse-devkit.js');
  await assert.rejects(
    execFileAsync(process.execPath, [cli, 'validate-artifacts', '--workspace', workspace, '--root', root, '--search-dir', empty]),
    (error) => error.code === 1 && /"ok":\s*false/.test(error.stdout)
  );
});
async function setupOwnedFixture(t) {
  const kit=await makeFakeDevkit();
  t.after(()=>fs.rm(kit.workspace,{recursive:true,force:true}));
  const project=path.join(kit.workspace,'Plugin Project'),local=path.join(kit.workspace,'local'),setup=path.join(local,'Portable AI Bus');
  const put=async(file,text='x')=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,text);};
  await put(path.join(project,'CMakeLists.txt'),'project(Plugin)\n');
  const sky=['CMakeLists.txt','include/RE/Skyrim.h','src/RE/A/Actor.cpp'],vcpkg=['vcpkg.exe','.vcpkg-root','scripts/buildsystems/vcpkg.cmake'];
  for(const f of sky)await put(path.join(setup,'sky',f),f.endsWith('.cpp')?'class Actor':'x');
  for(const f of vcpkg)await put(path.join(setup,'vcpkg',f));
  const tree=(key,names)=>({kind:'tree',key,root:path.join(setup,key),files:names.map(name=>({name,bytes:1,sha256:'a'.repeat(64)}))});
  const normal=()=>({sky:[tree('sky',sky)],cpp:[tree('vcpkg',vcpkg)]});
  const note=tools=>put(path.join(setup,'installed.json'),JSON.stringify({format:1,tools}));
  await note(normal());
  const bin=path.join(kit.workspace,'tools-on-path'),suffix=process.platform==='win32'?'.exe':'';
  for(const name of ['cmake','ctest','ninja','cl','rc','mt'])await put(path.join(bin,name+suffix));
  const env={PATH:bin,LOCALAPPDATA:local,SystemRoot:process.env.SystemRoot,WindowsSdkDir:path.join(kit.root,'tools','windows-sdk')};
  const adapter=(more={})=>new SkseDevkitAdapter({workspaceRoot:project,env:{...env,...more.env},explicitRoot:more.root});
  return {kit,project,setup,env,put,sky,vcpkg,tree,normal,note,adapter};
}

test('Skyrim doctor and each fixed child command use only validated setup-owned paths',async t=>{
  const {setup,env,adapter}=await setupOwnedFixture(t),a=adapter();
  const oldCommon=process.env.CommonLibSSEPath,oldVcpkg=process.env.VCPKG_ROOT;
  const found=(await a.doctor()).inventory;
  assert.equal(found.ready,true,found.notes.join('\n'));assert.equal(found.rootExists,false);
  assert.equal(found.commonLib.root,path.join(setup,'sky'));assert.equal(found.vcpkg.root,path.join(setup,'vcpkg'));
  assert.equal(found.tools.find(x=>x.name==='vcpkg').path,path.join(setup,'vcpkg','vcpkg.exe'));
  assert.equal(found.notes.filter(x=>x.includes('setup-owned installation')).length,2);
  const hits=await a.searchCommonLib('class Actor');assert.deepEqual(hits.map(x=>x.path),['src/RE/A/Actor.cpp']);
  // Observe the real spawn call without executing or installing a build tool.
  const cp=require('node:child_process'),{EventEmitter}=require('node:events'),{PassThrough}=require('node:stream'),seen=[];
  t.mock.method(cp,'spawn',(exe,args,opts)=>{
    seen.push({exe,args,env:opts.env,cwd:opts.cwd,shell:opts.shell});
    const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>true;
    setImmediate(()=>{child.stdout.end();child.stderr.end();child.emit('close',0,null)});return child;
  });
  for(const op of ['configure','build','test'])assert.equal((await a[op]()).status,'passed');
  assert.equal(seen.length,3);
  for(const x of seen){assert.equal(x.env.CommonLibSSEPath,path.join(setup,'sky'));assert.equal(x.env.VCPKG_ROOT,path.join(setup,'vcpkg'));assert.equal(x.shell,false);}
  assert.ok(seen[0].args.includes('-DCMAKE_TOOLCHAIN_FILE='+path.join(setup,'vcpkg','scripts','buildsystems','vcpkg.cmake')));
  assert.equal(env.CommonLibSSEPath,undefined);assert.equal(env.VCPKG_ROOT,undefined);
  assert.equal(process.env.CommonLibSSEPath,oldCommon);assert.equal(process.env.VCPKG_ROOT,oldVcpkg);
});

test('Skyrim named/project kits and an owner-specified vcpkg take priority',async t=>{
  const {kit,project,setup,put,adapter}=await setupOwnedFixture(t);
  const named=(await adapter({root:kit.root}).doctor()).inventory;
  assert.equal(named.commonLib.root,path.join(kit.root,'libraries','CommonLibSSE-NG'));
  assert.equal(named.vcpkg.root,path.join(kit.root,'tools','vcpkg'));
  const empty=path.join(kit.workspace,'empty');await fs.mkdir(empty);
  const missing=(await adapter({root:empty}).doctor()).inventory;assert.equal(missing.ready,false);assert.equal(missing.commonLib.root,null);assert.equal(missing.vcpkg.root,null);
  const owner=(await adapter({env:{VCPKG_ROOT:path.join(kit.root,'tools','vcpkg')}}).doctor()).inventory;
  assert.equal(owner.vcpkg.root,path.join(kit.root,'tools','vcpkg'));
  assert.equal(owner.commonLib.root,path.join(setup,'sky'));
  const localLib=path.join(project,'.ai-bus','toolchains','skse-devkit','libraries','CommonLibSSE-NG');
  await put(path.join(localLib,'CMakeLists.txt'));
  assert.equal((await adapter().doctor()).inventory.commonLib.root,localLib);
});

test('Skyrim setup discovery refuses missing, moved, malformed, unfinished and partial receipts',async t=>{
  const {setup,normal,note,adapter,put,sky}=await setupOwnedFixture(t);
  const skyRoot=path.join(setup,'sky'),vroot=path.join(setup,'vcpkg');
  const read=async()=>(await adapter().doctor()).inventory;
  await fs.unlink(path.join(setup,'installed.json'));
  let inv=await read();assert.equal(inv.ready,false);assert.equal(inv.commonLib.root,null);assert.match(inv.notes.join(' '),/no installer receipt/);
  const wrong=normal();wrong.sky[0].root=path.join(setup,'moved');await note(wrong);
  inv=await read();assert.equal(inv.ready,false);assert.match(inv.notes.join(' '),/different or moved/);
  const traversal=normal();traversal.sky[0].files.push({name:'../unexpected',bytes:1,sha256:'a'.repeat(64)});await note(traversal);
  inv=await read();assert.equal(inv.commonLib.root,null);assert.match(inv.notes.join(' '),/unsafe file path/);
  const making=normal();making.sky[0].kind='making';await note(making);
  inv=await read();assert.equal(inv.commonLib.root,null);assert.match(inv.notes.join(' '),/incomplete/);
  const unfinished=normal();unfinished.sky[0].from=path.join(setup,'temp');await note(unfinished);
  assert.equal((await read()).commonLib.root,null);
  await note(normal());await fs.unlink(path.join(skyRoot,sky[2]));
  inv=await read();assert.equal(inv.ready,false);assert.equal(inv.commonLib.root,null);assert.match(inv.notes.join(' '),/recorded file is missing/);
  await put(path.join(skyRoot,sky[2]));await fs.unlink(path.join(vroot,'.vcpkg-root'));
  inv=await read();assert.equal(inv.ready,false);assert.equal(inv.vcpkg.root,null);assert.match(inv.notes.join(' '),/\.vcpkg-root/);
});
