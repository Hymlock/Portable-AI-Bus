'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const api=require('./index'),{locked}=require('./receipts'),dl=require('./downloads');
function fixture(t){
  const stateDir=fs.mkdtempSync(path.join(os.tmpdir(),'bus Käse & 茶-'));
  t.after(()=>fs.promises.rm(stateDir,{recursive:true,force:true}));
  return {stateDir,accepted:[...new Set(api.catalog().flatMap(i=>i.acceptance.map(x=>x.id)))],modelDir:path.join(stateDir,'models'),env:{USERPROFILE:stateDir,APPDATA:stateDir,Path:'old'},
    inventory:{paths:{'winget.exe':{path:'winget.exe'}}},run:async()=>({code:0}),pause:0,tries:2};
}
function file(p,text='fixture'){fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,text);return p}
test('code zero is not proof and a GUI is not a command',async t=>{
  const o=fixture(t);
  o.inventory.apps=[{Name:'OpenAI.Codex',InstallLocation:o.stateDir}];
  o.inventory.installed=[{DisplayName:'Claude'}];
  assert.deepEqual((await api.detect(o)).have,{});
  assert.equal((await api.install(['git'],o))[0].status,'failed');
  assert.deepEqual(api.ours(o),[]);
  await locked(o,()=>assert.rejects(api.install(['git'],o),/busy/));
});
test('existing tools and changed installs are preserved',async t=>{
  const o=fixture(t),p=o.inventory.paths;
  p['git.exe']={path:__filename};
  let count=0;
  o.run=async()=>{count++;p['gh.exe']={path:file(path.join(o.stateDir,'gh.exe')),version:'1'};return {code:0}};
  await api.install(['git','gh'],o);
  assert.deepEqual(api.ours(o),['gh']);
  // Another copy in another place is the user's.
  p['gh.exe']={path:file(path.join(o.stateDir,'mine/gh.exe')),version:'1'};
  assert.deepEqual((await api.uninstall(['git','gh'],o)).map(x=>x.status),['skipped','failed']);
  assert.equal(count,1);
});
test('new Node is used immediately with the roaming npm prefix',async t=>{
  const o=fixture(t),paths=o.inventory.paths;
  o.run=async(cmd,args,{env})=>{
    if(cmd==='winget.exe'){
      paths['node.exe']={path:file(path.join(o.stateDir,'Program Files/node.exe')),version:'22.0.0'};
      file(path.join(o.stateDir,'Program Files/node_modules/npm/bin/npm-cli.js'));
      file(path.join(o.stateDir,'Program Files/node_modules/npm/package.json'),'{"version":"12.0.0"}');
      o.inventory.path='new';
    }else{
      assert.equal(cmd,paths['node.exe'].path);assert.equal(env.PATH,'new');assert.equal(env.Path,undefined);
      const prefix=args[args.indexOf('--prefix')+1];
      assert.equal(prefix,path.join(o.stateDir,'npm'));
      const name=args.at(-1),dir=path.join(prefix,'node_modules',name);
      assert.ok(args.includes('--allow-scripts='+name));
      file(path.join(dir,'bin/claude.exe'),'MZ');file(path.join(prefix,'claude.cmd'));
      fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({name,version:'1'}));
    }
    return {code:0};
  };
  assert.deepEqual((await api.install(['node','claude'],o)).map(r=>r.status),['installed','installed']);
  const removed=[];
  o.run=async(cmd,args)=>{
    if(cmd==='winget.exe'){
      removed.push('node');delete paths['node.exe'];
    }else{
      removed.push('claude');
      fs.unlinkSync(path.join(o.stateDir,'npm/claude.cmd'));fs.renameSync(path.join(o.stateDir,'npm/node_modules/@anthropic-ai'),path.join(o.stateDir,'old'));
    }
    return {code:0};
  };
  assert.deepEqual((await api.uninstall(['node','claude'],o)).map(r=>r.status),['removed','removed']);
  assert.deepEqual(removed,['claude','node']);
  assert.deepEqual(api.ours(o),[]);
});
const sha256=crypto.createHash('sha256').update('abc').digest('hex');
const page='https://huggingface.co/org/name',url=page+'/resolve/'+'a'.repeat(40)+'/test.safetensors';
const f={to:'checkpoints/test.safetensors',url,bytes:3,sha256};
const list={format:1,updated:'2026-12-25',items:['foo','bar'].map(id=>({id,name:id,text:'text',gpuGb:1,use:'picture',business:true,licence:'MIT',page,files:[f]}))};
test('disallow foreign hosts, path escapes and junctions',async t=>{
  const o=fixture(t);
  for(const to of ['../foo','a.exe','CON.txt','foo:bar.txt','x\\b.txt'])assert.throws(()=>dl.validate({...list,items:[{...list.items[0],files:[{...f,to}]}]}));
  const invalid=JSON.parse(JSON.stringify(list).replaceAll('huggingface.co/','huggingface.co.evil/'));
  assert.equal((await api.models({fetch:async()=>Response.json(invalid)})).from,'built-in');
  fs.symlinkSync(o.stateDir,o.modelDir,'junction');
  await assert.rejects(dl.download(f,o.modelDir,o,()=>{}),/leads to another place/);
});
test('short, broken, wrong, cancelled and oversized transfers leave no partial file',async t=>{
  const o=fixture(t);
  for(const data of ['ab','bad','abcd','abc','broken']){
    const c=new AbortController();
    o.signal=c.signal;
    o.fetch=async()=>new Response(data==='broken'?require('stream').Readable.from((async function*(){yield Buffer.from('a');throw Error('offline')})()):data);
    await assert.rejects(dl.download(f,o.modelDir,o,()=>{if(data==='abc')c.abort()}));
    const left=fs.readdirSync(path.join(o.modelDir,'checkpoints'));
    assert.deepEqual(left,[],data);
  }
  await assert.rejects(dl.download({...f,bytes:Number.MAX_SAFE_INTEGER},o.modelDir,o,()=>{}),/space/);
});
test('a shared file survives until both selections are removed',async t=>{
  const o=fixture(t);o.fetch=async()=>new Response('abc');
  assert.equal((await api.models({fetch:async()=>Response.json(list)})).from,'online');
  const ids=['foo','bar'];o.accepted.push(...ids);
  assert.deepEqual((await api.install(ids,o)).map(x=>x.status),['installed','installed']);
  assert.equal((await api.uninstall(['foo'],o))[0].status,'removed');
  assert.equal((await api.verify(['bar'],o))[0].status,'already');
  assert.equal((await api.uninstall(['bar'],o))[0].status,'removed');
  assert.equal(fs.existsSync(path.join(o.modelDir,f.to)),false);
});
test('voice and hearing are independent, removal preserves new personal files',async t=>{
  const o=fixture(t),base=path.join(o.stateDir,'voice');
  o.inventory.paths['python.exe']={version:'3.12.0',path:__filename};
  o.run=async(cmd,args)=>{
    if(args.includes('venv'))file(path.join(base,'Scripts/python.exe'));
    if(args.includes('pip'))file(path.join(base,'Lib/site-packages/faster_whisper/__init__.py'));
    return {code:0};
  };
  assert.equal((await api.install(['voice'],o))[0].status,'installed');
  const {have}=await api.detect(o);
  assert.equal(have.voice.models,path.join(base,'models'));
  assert.equal(have.hear,undefined);
  const own=file(path.join(base,'me.txt'));
  assert.equal((await api.uninstall(['voice'],o))[0].status,'removed');
  assert.equal(fs.readFileSync(own,'utf8'),'fixture');
  assert.equal(fs.existsSync(have.voice.python),false);
});
test('VS Code command shim resolves to the actual program',async t=>{
  const o=fixture(t),exe=file(path.join(o.stateDir,'Code.exe')),vsix=file(path.join(o.stateDir,'extension.vsix'));
  o.inventory.paths['code.cmd']={path:file(path.join(o.stateDir,'bin/code.cmd'),'"%~dp0..\\Code.exe" "%~dp0..\\5333c1dd67\\resources\\app\\out\\cli.js" %*')};
  const cli=file(path.join(o.stateDir,'5333c1dd67/resources/app/out/cli.js'));
  o.assets={vsix};
  let launch;
  o.run=async(cmd,args,{env})=>{
    launch=[cmd,args,env.ELECTRON_RUN_AS_NODE];
    fs.writeFileSync(file(path.join(o.stateDir,'.vscode/extensions/bus/package.json')),JSON.stringify({publisher:'local-dev',name:'portable-ai-bus',version:'1'}));
    return {code:0};
  };
  assert.equal((await api.install(['ext'],o))[0].status,'installed');
  assert.deepEqual(launch,[exe,[cli,'--install-extension',vsix,'--force'],'1']);
  // VS Code only takes a removed extension off its list. The folder stays for a while.
  const list=path.join(o.stateDir,'.vscode/extensions/extensions.json');
  fs.writeFileSync(list,JSON.stringify([{identifier:{id:'local-dev.portable-ai-bus'},relativeLocation:'bus'}]));
  assert.ok((await api.detect(o)).have.ext);
  o.run=async()=>({code:0});
  assert.equal((await api.uninstall(['ext'],o))[0].status,'failed');
  // A list that can't be read completely says nothing.
  for(const odd of ['{','[{"identifier":{"id":"openai.chatgpt"}}]','[null]','[{"identifier":{"id":""},"relativeLocation":"bus"}]','[{"identifier":{"id":"a.b"},"relativeLocation":".."}]','[{"identifier":{"id":"a.b"},"relativeLocation":" "}]']){fs.writeFileSync(list,odd);assert.ok((await api.detect(o)).have.ext,odd)}
  o.run=async()=>{fs.writeFileSync(list,'\uFEFF[]');return {code:0}};
  assert.equal((await api.uninstall(['ext'],o))[0].status,'removed');
});
test('old Node is not replaced and a corrupt fallback MSI is never run',async t=>{
  const o=fixture(t);o.inventory.paths={'node.exe':{path:__filename,version:'18.0.0'}};
  let commands=0,downloads=0;
  o.run=async()=>{commands++;return {code:0}};
  o.fetch=async()=>{downloads++;return new Response('invalid')};
  assert.equal((await api.install(['node'],o))[0].status,'failed');
  assert.equal(downloads,0);
  o.inventory.paths={};
  assert.equal((await api.install(['node'],o))[0].status,'failed');
  assert.equal(downloads,2);
  assert.equal(commands,0);
});
test('a new Windows gets the Visual C++ runtime before joint voice is given up',async t=>{
  const o=fixture(t),root=path.join(o.stateDir,'voice'),seen=[];let runtime=false;
  o.inventory.paths['python.exe']={version:'3.12.0',path:__filename};
  const base=o.run;
  o.run=async(cmd,args,opt)=>{
    if(args.some(a=>/^Microsoft\.VCRedist/.test(a))){seen.push(args);runtime=o.helps;return {code:0,stdout:'',stderr:''}}
    if(args.includes('venv'))file(path.join(root,'Scripts/python.exe'));
    if(args.includes('pip'))file(path.join(root,'Lib/site-packages/faster_whisper/__init__.py'));
    if(args[0]==='-c'&&/faster_whisper/.test(args[1])&&!runtime)return {code:o.code??1,stdout:'',stderr:o.said};
    return base(cmd,args,opt);
  };
  // Other troubles have nothing to do with the runtime.
  for(const said of ["ModuleNotFoundError: No module named 'numpy'",'SyntaxError: invalid syntax','PermissionError: [WinError 5] Access is denied','OSError: [WinError 193] %1 is not a valid Win32 application','']){
    o.said=said;
    const row=(await api.install(['voice'],o))[0];
    assert.equal(row.status,'failed');assert.doesNotMatch(row.reason,/Visual C/);if(said)assert.ok(row.reason.endsWith(said));
  }
  o.said='';for(o.code of [0xC000013A,0xC000001D,0xC000007B,0xFFFFFFFF])assert.equal((await api.install(['voice'],o))[0].status,'failed');
  o.code=1;
  assert.equal(seen.length,0);
  o.said="FileNotFoundError: Could not find module 'C:\\v\\ctranslate2.dll' (or one of its dependencies). Try using the full path with constructor syntax.";
  o.helps=false;
  const bad=(await api.install(['voice'],o))[0];
  assert.equal(bad.status,'failed');assert.match(bad.reason,/vc_redist/);assert.equal(fs.existsSync(root),false);
  o.helps=true;
  assert.equal((await api.install(['voice'],o))[0].status,'installed');
  assert.equal(seen.length,2);
  // Other programs use it too, so it isn't in setup's own list.
  assert.doesNotMatch(fs.readFileSync(path.join(o.stateDir,'installed.json'),'utf8'),/VCRedist/);
});
test('a cancelled or failed voice setup leaves nothing, and the next try works',async t=>{
  const o=fixture(t),c=new AbortController();
  o.signal=c.signal;
  o.inventory.paths['python.exe']={version:'3.12.0',path:__filename};
  o.run=async()=>{
    file(path.join(o.stateDir,'voice/Scripts/python.exe'));
    c.abort();
    return {code:0};
  };
  assert.deepEqual((await api.install(['voice','git'],o)).map(r=>r.status),['skipped','skipped']);
  assert.deepEqual(api.ours(o),[]);
  assert.equal(fs.existsSync(path.join(o.stateDir,'voice')),false);
  delete o.signal;
  let broken=true;
  o.run=async(cmd,args)=>{
    if(args.includes('venv'))file(path.join(o.stateDir,'voice/Scripts/python.exe'));
    if(args.includes('pip'))file(path.join(o.stateDir,'voice/Lib/site-packages/faster_whisper/__init__.py'));
    return {code:broken&&args.includes('-c')?1:0};
  };
  assert.equal((await api.install(['voice'],o))[0].status,'failed');
  assert.equal((await api.verify(['voice'],o))[0].status,'failed');
  broken=false;
  // A power cut leaves the note and the folder. The next try clears both, but not what the user put there since.
  const id='00000000-0000-0000-0000-000000000000',sign=path.join(o.stateDir,'making-'+id+'.time'),mine=path.join(o.stateDir,'voice/mine.txt');
  fs.writeFileSync(path.join(o.stateDir,'installed.json'),JSON.stringify({format:1,tools:{voice:[{kind:'making',key:'voice',id,root:path.join(o.stateDir,'voice')}]}}));
  file(path.join(o.stateDir,'voice/half.txt'));file(sign);
  await new Promise(r=>setTimeout(r,2700));file(mine);
  assert.match((await api.install(['voice'],o))[0].reason,/already files/);
  assert.equal(fs.existsSync(path.join(o.stateDir,'voice/half.txt')),false);
  assert.ok(fs.existsSync(mine)&&!fs.existsSync(sign));
  fs.unlinkSync(mine);
  assert.equal((await api.install(['voice'],o))[0].status,'installed');
  assert.equal(fs.existsSync(path.join(o.stateDir,'voice/half.txt')),false);
});
test('a broken download goes on where it stopped, also in the next start',async t=>{
  const o=fixture(t),asked=[],body=Buffer.from('abc');
  const broken=(from,to)=>new Response(require('stream').Readable.from((async function*(){yield body.subarray(from,to);await new Promise(r=>setTimeout(r,50));throw Error('offline')})()),{status:from?206:200,headers:from?{'content-range':'bytes '+from+'-2/3'}:{}});
  o.tries=1;
  o.fetch=async(_,{headers})=>{asked.push(headers?.range);return broken(0,1)};
  const part=dl.partOf(dl.directory(path.join(o.modelDir,'checkpoints')));
  await assert.rejects(dl.download(f,o.modelDir,o,()=>{},part),/continues where it stopped/);
  o.fetch=async(_,{headers})=>{asked.push(headers?.range);return new Response(body.subarray(1),{status:206,headers:{'content-range':'bytes 1-2/3'}})};
  assert.equal(await dl.download(f,o.modelDir,o,()=>{},part),true);
  assert.deepEqual(asked,[undefined,'bytes=1-']);
  assert.equal(fs.readFileSync(path.join(o.modelDir,f.to),'utf8'),'abc');
});
test('a silent server ends the download, a slow one does not',async t=>{
  const o=fixture(t);o.quiet=300;o.tries=1;
  o.fetch=async(_,{signal})=>new Response(require('stream').Readable.from((async function*(){yield Buffer.from('a');await new Promise((_,no)=>signal.addEventListener('abort',()=>no(Error('stall'))))})()));
  await assert.rejects(dl.download(f,o.modelDir,o,()=>{}),/connection broke/);
  o.fetch=async()=>new Response(require('stream').Readable.from((async function*(){for(const c of 'abc'){await new Promise(r=>setTimeout(r,200));yield Buffer.from(c)}})()));
  assert.equal(await dl.download(f,o.modelDir,o,()=>{}),true);
});
test('only one window works at a time, and an ended program holds nothing',async t=>{
  const o=fixture(t),{take}=require('./receipts'),lock=path.join(o.stateDir,'engine');fs.mkdirSync(o.stateDir,{recursive:true});
  const child=require('child_process').spawn(process.execPath,['-e','require('+JSON.stringify(path.join(__dirname,'receipts.js'))+').take('+JSON.stringify(lock)+').then(()=>{console.log("has it");setInterval(()=>{},1000)})'],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  await new Promise(r=>child.stdout.once('data',r));
  await assert.rejects(take(lock),/still busy/);
  child.kill();await new Promise(r=>child.once('exit',r));
  const two=await Promise.allSettled([take(lock),take(lock)]);
  assert.deepEqual(two.map(x=>x.status).sort(),['fulfilled','rejected']);
  await two.find(x=>x.status==='fulfilled').value();
  await (await take(lock))();
});
test('nothing that setup didn\'t make is deleted, written over or reached through a link',async t=>{
  const o=fixture(t),dir=dl.directory(path.join(o.modelDir,'checkpoints')),list=path.join(o.stateDir,'installed.json'),note=tools=>fs.writeFileSync(list,JSON.stringify({format:1,tools}));
  const model=structuredClone(require('../models.json').items[0]);
  // A file under a similar name, and one that appears at the last moment.
  const mine=file(path.join(dir,'.pab-ba7816bf8f01cfea414140de5dae2223.part'));
  o.fetch=async()=>new Response(require('stream').Readable.from((async function*(){yield 'ab';file(path.join(o.modelDir,f.to));yield 'c'})()));
  await assert.rejects(dl.download(f,o.modelDir,o,()=>{}),/left it alone/);
  assert.equal(fs.readFileSync(path.join(o.modelDir,f.to),'utf8'),'fixture');
  assert.equal(fs.readFileSync(mine,'utf8'),'fixture');
  assert.equal(fs.readdirSync(dir).length,2);
  // The folder of an unfinished download became a link.
  const other=file(path.join(o.stateDir,'other/.pab-00000000-0000-0000-0000-000000000000.part'));
  fs.symlinkSync(path.dirname(other),path.join(o.modelDir,'vae'),'junction');
  note({[model.id]:[{kind:'part',file:path.join(o.modelDir,'vae',path.basename(other))}]});
  assert.equal((await api.uninstall([model.id],o))[0].status,'failed');
  assert.ok(fs.existsSync(other));
  // A folder of an installed tool became a link, and the user's own translated program lies beside setup's.
  const voice=path.join(o.stateDir,'voice'),{snapshot}=require('./receipts');
  file(path.join(voice,'a/x.py'));file(path.join(voice,'b/y.py'));
  const rec=await snapshot(voice);
  fs.renameSync(path.join(voice,'a'),path.join(o.stateDir,'gone'));
  const far=file(path.join(o.stateDir,'far/__pycache__/x.cpython-312.pyc')),near=file(path.join(voice,'b/__pycache__/mine.cpython-312.pyc'));
  file(path.join(voice,'b/__pycache__/y.cpython-312.pyc'));
  fs.symlinkSync(path.join(o.stateDir,'far'),path.join(voice,'a'),'junction');
  note({voice:[rec]});
  assert.equal((await api.uninstall(['voice'],o))[0].kept.length,1);
  assert.ok(fs.existsSync(far)&&fs.existsSync(near)&&fs.existsSync(path.join(voice,'a')));
  assert.deepEqual(fs.readdirSync(path.join(voice,'b/__pycache__')),['mine.cpython-312.pyc']);
  fs.rmdirSync(path.join(voice,'a'));
  // A list that can't be used is kept.
  note({voice:[{kind:'tree',root:'voice'}],nonsense:[{kind:'x'}]});
  assert.deepEqual(api.ours(o),[]);
  await api.uninstall(['voice'],o);
  assert.equal(fs.readdirSync(o.stateDir).filter(n=>n.startsWith('installed.damaged-')).length,1);
});
test('a server that never makes progress is given up',async t=>{
  const o=fixture(t);let n=0;o.tries=3;
  o.fetch=async()=>++n%2?new Response('a'):new Response('',{status:416});
  await assert.rejects(dl.download(f,o.modelDir,o,()=>{}));
  assert.ok(n<8,String(n));
});
test('a repaired package stays the user\'s, and Node.js stays for programs in another npm folder',async t=>{
  const o=fixture(t),p=o.inventory.paths,npm=path.join(o.stateDir,'npm'),pkg=path.join(npm,'node_modules/@anthropic-ai/claude-code');
  p['node.exe']={path:file(path.join(o.stateDir,'node/node.exe')),version:'22.0.0'};
  file(path.join(o.stateDir,'node/node_modules/npm/bin/npm-cli.js'));
  file(path.join(pkg,'package.json'),JSON.stringify({name:'@anthropic-ai/claude-code',version:'1'}));file(path.join(pkg,'bin/claude.exe'),'text');
  o.run=async(cmd,args)=>{if(args.includes('--force'))file(path.join(pkg,'bin/claude.exe'),'MZ');return {code:0}};
  assert.equal((await api.install(['claude'],o))[0].status,'installed');
  assert.deepEqual(api.ours(o),[]);
  fs.renameSync(path.join(npm,'node_modules'),path.join(o.stateDir,'x'));
  file(path.join(o.stateDir,'tools/node_modules/typescript/package.json'));
  o.env.NPM_CONFIG_PREFIX=path.join(o.stateDir,'tools');
  fs.writeFileSync(path.join(o.stateDir,'installed.json'),JSON.stringify({format:1,tools:{node:[{kind:'package',key:'node',method:'winget',path:p['node.exe'].path,how:'PATH'}]}}));
  assert.match((await api.uninstall(['node'],o))[0].reason,/typescript/);
});
test('removing Grok names the folder that its own installer made',async t=>{
  const o=fixture(t),p=o.inventory.paths,pkg=path.join(o.stateDir,'npm/node_modules/@xai-official/grok/package.json');
  o.env.GROK_HOME=path.join(o.stateDir,'grokhome');
  p['node.exe']={path:file(path.join(o.stateDir,'node/node.exe')),version:'22.0.0'};
  file(path.join(o.stateDir,'node/node_modules/npm/bin/npm-cli.js'));
  o.run=async(cmd,args)=>{
    if(args.includes('install')){file(pkg,JSON.stringify({name:'@xai-official/grok',version:'1'}));file(path.join(o.env.GROK_HOME,'bin/grok.exe'),'MZ')}
    if(args.includes('uninstall'))fs.unlinkSync(pkg);
    return {code:0};
  };
  assert.equal((await api.install(['grok'],o))[0].status,'installed');
  const row=(await api.uninstall(['grok'],o))[0];
  assert.equal(row.status,'removed');assert.equal(row.kept.length,1);assert.ok(row.kept[0].startsWith(o.env.GROK_HOME+', because'));
  assert.ok(fs.existsSync(path.join(o.env.GROK_HOME,'bin/grok.exe')));
});
test('winget results become sentences, and what was there before is not setup\'s',async t=>{
  const o=fixture(t),p=o.inventory.paths;
  o.run=async()=>({code:0x8A15010C});
  assert.match((await api.install(['ff'],o))[0].reason,/cancelled/);
  o.run=async()=>{p['gh.exe']={path:file(path.join(o.stateDir,'gh.exe')),version:'1'};return {code:0x8A150061}};
  assert.equal((await api.install(['gh'],o))[0].status,'already');
  o.run=async()=>{p['git.exe']={path:file(path.join(o.stateDir,'git.exe')),version:'1'};return {code:0x8A150109}};
  const git=(await api.install(['git'],o))[0];
  assert.equal(git.status,'installed');assert.equal(git.notes[0].kind,'restart');
  assert.deepEqual(api.ours(o),['git']);
});
test('a removal survives missing files, keeps changed ones and Python, and Git waits for its users',async t=>{
  const o=fixture(t),base=path.join(o.stateDir,'voice'),p=o.inventory.paths;
  o.run=async(cmd,args)=>{
    if(args.includes('Python.Python.3.12'))p['python.exe']={version:'3.12.0',path:file(path.join(o.stateDir,'python.exe'))};
    if(args.includes('venv')){file(path.join(base,'Scripts/python.exe'));fs.mkdirSync(path.join(base,'Include'))}
    if(args.includes('pip')){file(path.join(base,'Lib/site-packages/faster_whisper/__init__.py'));file(path.join(base,'a.cfg'));file(path.join(base,'b.cfg'))}
    return {code:0};
  };
  assert.equal((await api.install(['voice'],o))[0].status,'installed');
  fs.unlinkSync(path.join(base,'a.cfg'));fs.writeFileSync(path.join(base,'b.cfg'),'mine');file(path.join(base,'Lib/site-packages/faster_whisper/__pycache__/__init__.cpython-312.pyc'));
  const gone=(await api.uninstall(['voice'],o))[0];
  assert.equal(gone.status,'removed');
  assert.match(gone.kept.join(),/voice.*Python/);
  assert.ok(p['python.exe']);
  assert.deepEqual(fs.readdirSync(base),['b.cfg']);
  assert.deepEqual(api.ours(o),[]);
  p['git.exe']={path:file(path.join(o.stateDir,'git.exe')),version:'1'};
  p['vcpkg.exe']={path:__filename};
  fs.writeFileSync(path.join(o.stateDir,'installed.json'),JSON.stringify({format:1,tools:{git:[{kind:'package',key:'git',method:'winget',path:p['git.exe'].path,version:'1',how:'PATH'}]}}));
  assert.match((await api.uninstall(['git'],o))[0].reason,/vcpkg/);
});
test('a kit is put together under another name, so nothing in the finished folder is taken for setup\'s',async t=>{
  const o=fixture(t),p=o.inventory.paths,root=path.join(o.stateDir,'sky'),mine=path.join(root,'mine.txt');
  p['git.exe']={path:file(path.join(o.stateDir,'git.exe')),version:'1'};
  const list=()=>JSON.parse(fs.readFileSync(path.join(o.stateDir,'installed.json'),'utf8')).tools;
  o.run=async(cmd,args)=>{
    if(args.includes('checkout')){assert.match(path.basename(args[1]),/^PAB-[0-9a-f]{7}$/);file(path.join(args[1],'include/RE/Skyrim.h'));file(mine)}
    return {code:0};
  };
  // Somebody made a folder of the real name in the meantime.
  assert.match((await api.install(['sky'],o))[0].reason,/already files/);
  assert.deepEqual(fs.readdirSync(root),['mine.txt']);
  assert.equal(fs.readdirSync(o.stateDir).filter(n=>n.startsWith('PAB-')||n.startsWith('making-')).length,0);
  fs.unlinkSync(mine);
  const run=o.run;o.run=async(...a)=>{const r=await run(...a);if(fs.existsSync(mine))fs.unlinkSync(mine);return r};
  assert.equal((await api.install(['sky'],o))[0].status,'installed');
  assert.equal(list().sky[0].from,undefined);
  // A power cut before the new name: the next start gives it.
  const tools=list();fs.renameSync(root,path.join(o.stateDir,'PAB-1234567'));tools.sky[0].from=path.join(o.stateDir,'PAB-1234567');
  fs.writeFileSync(path.join(o.stateDir,'installed.json'),JSON.stringify({format:1,tools}));
  assert.equal((await api.install(['sky'],o))[0].status,'already');
  file(mine);
  assert.equal((await api.uninstall(['sky'],o))[0].kept.length,1);
  assert.deepEqual(fs.readdirSync(root),['mine.txt']);
});

test('programs are found under the names that Windows really lists',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'names-'));
  try{
    fs.mkdirSync(path.join(dir,'jdk/bin'),{recursive:true});fs.mkdirSync(path.join(dir,'nsis'));
    fs.writeFileSync(path.join(dir,'jdk/bin/javac.exe'),'');fs.writeFileSync(path.join(dir,'nsis/makensis.exe'),'');
    const look=installed=>api.detect({env:{USERPROFILE:dir},root:dir,inventory:{installed}});
    const {have}=await look([
      {DisplayName:'Nullsoft Install System',DisplayVersion:'3.13',InstallLocation:path.join(dir,'nsis')},
      {DisplayName:'Eclipse Temurin JDK with Hotspot 17.0.20.1+1 (x64)',DisplayVersion:'17.0.20.1',InstallLocation:path.join(dir,'jdk')}]);
    assert.equal(have.nsis.path,path.join(dir,'nsis/makensis.exe'));
    assert.equal(have.jdk.path,path.join(dir,'jdk/bin/javac.exe'));
    assert.equal((await look([{DisplayName:'Eclipse Temurin JDK with Hotspot 11.0.2+1 (x64)',InstallLocation:dir}])).have.jdk,undefined);
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('install consent preflight rejects unknown, missing and incomplete dependency acceptance before any work',async t=>{
  const o=fixture(t);let invoked=0;o.run=async()=>{invoked++;return {code:0}};o.fetch=async()=>{invoked++;throw Error('unexpected network')};
  delete o.accepted;
  assert.match((await api.install(['git'],o))[0].reason,/Accept the licenses/);
  o.accepted=['git'];
  for(const ids of [['git','not-listed'],['git','python']]){
    const rows=await api.install(ids,o);assert.equal(rows.length,2);assert.ok(rows.every(r=>r.status==='failed'&&/Unknown install choice/.test(r.reason)));
  }
  for(const [ids,accepted,missing] of [[['git','comfy'],['git','comfy'],'vc-runtime'],[['voice'],['voice','vc-runtime'],'python'],[['sky'],['sky','cpp','msvc','cmake','ninja'],'vcpkg'],[['ext'],[],'ext']]){
    o.accepted=accepted;const rows=await api.install(ids,o);assert.ok(rows.every(r=>r.status==='failed'&&r.reason.includes(missing)));
  }
  assert.equal(invoked,0);assert.deepEqual(api.ours(o),[]);
  for(const id of ['voice','sky','comfy','ext']){
    const accepted=api.catalog().find(x=>x.id===id).acceptance.map(x=>x.id);
    assert.equal(api.installConsent([id],accepted),'');
  }
  assert.equal(api.installConsent(['bus','node'],['node']),'');
});
test('receipt places show only absolute recorded paths, unowned tool removal runs nothing',async t=>{
 const o=fixture(t),p=o.inventory.paths;let invoked=0;
 o.run=async(cmd,args)=>{invoked++;if(args.includes('Git.Git')){if(args[0]==='install')p['git.exe']={path:file(path.join(o.stateDir,'owned/git.exe')),version:'1'};else{fs.unlinkSync(p['git.exe'].path);delete p['git.exe'];}}return {code:0}};
 assert.equal((await api.install(['git'],o))[0].status,'installed');
 assert.deepEqual(api.places(o),{git:[path.join(o.stateDir,'owned')]});
 const before=invoked;assert.equal((await api.uninstall(['gh'],o))[0].status,'skipped');assert.equal(invoked,before);
 assert.equal((await api.uninstall(['git'],o))[0].status,'removed');assert.deepEqual(api.places(o),{});
});
test('Android kit names manual SDK folder and detects default, configured or PATH tools',async t=>{
 const o=fixture(t);o.env.LOCALAPPDATA=path.join(o.stateDir,'Local');o.inventory.paths['javac.exe']={path:file(path.join(o.stateDir,'java/bin/javac.exe')),version:'17.0.12'};
 const def=path.join(o.env.LOCALAPPDATA,'Android/Sdk'),expected=path.join(def,'cmdline-tools/latest');
 assert.equal((await api.detect(o)).androidSdk,def);
 const missing=(await api.install(['apk'],o))[0];assert.equal(missing.status,'skipped');assert.ok(missing.reason.includes(expected));
 file(path.join(expected,'bin/sdkmanager.bat'));assert.equal((await api.detect(o)).have.apk.how,'kit');
 o.env.ANDROID_SDK_ROOT=path.join(o.stateDir,'custom-sdk');assert.equal((await api.detect(o)).have.apk,undefined);
 file(path.join(o.env.ANDROID_SDK_ROOT,'cmdline-tools/latest/bin/sdkmanager.bat'));assert.equal((await api.detect(o)).have.apk.how,'kit');
 o.env.ANDROID_HOME=path.join(o.stateDir,'other-sdk');o.inventory.paths['sdkmanager.bat']={path:file(path.join(o.stateDir,'on-path/sdkmanager.bat'))};assert.equal((await api.detect(o)).have.apk.how,'kit');
});
test('computer check exposes unsupported existing Node, not a genuinely fresh machine',async t=>{
 const o=fixture(t);assert.equal((await api.detect(o)).oldNode,false);
 o.inventory.paths['node.exe']={path:file(path.join(o.stateDir,'node.exe')),version:'20.0.0'};
 const old=await api.detect(o);assert.equal(old.oldNode,true);assert.equal(old.have.node,undefined);assert.equal(JSON.parse(JSON.stringify(old)).oldNode,true);
 o.inventory.paths['node.exe'].version='22.0.0';const fresh=await api.detect(o);assert.equal(fresh.oldNode,false);assert.equal(fresh.have.node.version,'22.0.0');
});
test('vcpkg kit fetches exact pinned commit with history; Skyrim keeps shallow pin',async t=>{
 const o=fixture(t),p=o.inventory.paths,calls=[];
 for(const name of ['git.exe','cl.exe','cmake.exe','ninja.exe'])p[name]={path:file(path.join(o.stateDir,name)),version:'1'};
 o.run=async(cmd,args)=>{
  calls.push(args);
  if(args.includes('checkout')&&args.at(-1)==='b93280e832f263dbef44e44cbe2936622a02f91a')file(path.join(args[1],'include/RE/Skyrim.h'));
  if(args.includes('-File')&&args.at(-1)==='-disableMetrics')file(path.join(path.dirname(path.dirname(args[args.indexOf('-File')+1])),'vcpkg.exe'));
  return {code:0};
 };
 assert.equal((await api.install(['cpp'],o))[0].status,'installed');
 const pin='93b43bed9b476f9a4d0b49137cb3f419073f2dfe';
 assert.ok(calls.some(a=>a.includes('remote')&&a.includes('https://github.com/microsoft/vcpkg.git')));
 const fetch=calls.find(a=>a.includes('fetch')&&a.includes(pin));assert.deepEqual(fetch.slice(2),['fetch','origin',pin]);
 assert.ok(calls.some(a=>a.includes('checkout')&&a.at(-1)===pin));
 assert.equal((await api.install(['sky'],o))[0].status,'installed');
 assert.ok(calls.some(a=>a.includes('fetch')&&a.includes('--depth=1')&&a.includes('https://github.com/CharmedBaryon/CommonLibSSE-NG.git')));
});
test('assistant install brief names all catalog licenses and dependencies before asking for consent',()=>{
 const catalog=require('./catalog').catalog(),source=fs.readFileSync(path.join(__dirname,'../app/page.js'),'utf8');
 const from=source.indexOf('const briefLicenses ='),to=source.indexOf('function textDialog()',from);
 assert.ok(from>=0&&to>from);
 const items=catalog.map(i=>({...i,n:i.name,src:i.source,lic:i.licence,page:i.source}));
 const model={id:'model-test',n:'Example model',fromList:true,src:'https://example.invalid/model',page:'https://example.invalid/license',lic:'Model license fixture'};
 const all=[...items,model],BY=Object.fromEntries(all.map(i=>[i.id,i]));
 const context={HOMEPAGE:'https://github.com/Hymlock/Portable-AI-Bus',tools:()=>all.filter(i=>!['bus','other','pic','vid','snd'].includes(i.id)),on:()=>true,BY,modelDir:()=> 'D:\\AI Models'};
 require('node:vm').runInNewContext(source.slice(from,to)+'\nresult=brief()',context);
 const text=context.result;
 for(const item of items){
   assert.ok(item.id==='other'?text.includes("provider's terms"):text.includes(item.licence),item.id+' missing '+item.licence);
   for(const x of item.acceptance){assert.ok(text.includes(x.name+' — '+x.licence),x.id);if(x.source)assert.ok(text.includes(x.source),x.id+' missing link')}
 }
 assert.ok(text.includes(model.lic)&&text.includes(model.page));assert.match(text,/Install nothing before I have said yes to them/);
 assert.ok(text.includes('Microsoft Visual C++ runtime'));
});
