'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const api=require('./index'),{locked}=require('./receipts'),dl=require('./downloads');
function fixture(t){
  const stateDir=fs.mkdtempSync(path.join(os.tmpdir(),'bus Käse & 茶-'));
  t.after(()=>fs.rmSync(stateDir,{recursive:true,force:true}));
  return {stateDir,modelDir:path.join(stateDir,'models'),env:{USERPROFILE:stateDir,APPDATA:stateDir,Path:'old'},
    inventory:{paths:{'winget.exe':{path:'winget.exe'}}},run:async()=>({code:0})};
}
function file(p){fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,'fixture');return p}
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
  p['gh.exe'].version='2';
  assert.deepEqual((await api.uninstall(['git','gh'],o)).map(x=>x.status),['skipped','failed']);
  assert.equal(count,1);
});
test('new Node is used immediately with the roaming npm prefix',async t=>{
  const o=fixture(t),paths=o.inventory.paths;
  o.run=async(cmd,args,{env})=>{
    if(cmd==='winget.exe'){
      paths['node.exe']={path:file(path.join(o.stateDir,'Program Files/node.exe')),version:'22.0.0'};
      o.inventory.path='new';
    }else{
      assert.equal(cmd,paths['node.exe'].path);assert.equal(env.PATH,'new');assert.equal(env.Path,undefined);
      const prefix=args[args.indexOf('--prefix')+1];
      assert.equal(prefix,path.join(o.stateDir,'npm'));
      const name=args.at(-1),dir=path.join(prefix,'node_modules',name);
      file(path.join(dir,'cli.js'));file(path.join(prefix,'claude.cmd'));
      fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({name,version:'1',bin:{claude:'cli.js'}}));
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
      fs.unlinkSync(path.join(o.stateDir,'npm/claude.cmd'));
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
  await assert.rejects(dl.download(f,o.modelDir,o,()=>{}),/redirected/);
});
test('short, broken, wrong, cancelled and oversized transfers leave no partial file',async t=>{
  const o=fixture(t);
  for(const data of ['ab','bad','abcd','abc','broken']){
    const c=new AbortController();
    o.signal=c.signal;
    o.fetch=async()=>new Response(data==='broken'?require('stream').Readable.from((async function*(){yield Buffer.from('a');throw Error('offline')})()):data);
    await assert.rejects(dl.download(f,o.modelDir,o,()=>{if(data==='abc')c.abort()}));
    assert.deepEqual(fs.readdirSync(path.join(o.modelDir,'checkpoints')),[]);
  }
  await assert.rejects(dl.download({...f,bytes:Number.MAX_SAFE_INTEGER},o.modelDir,o,()=>{}),/space/);
});
test('a shared file survives until both selections are removed',async t=>{
  const o=fixture(t);o.fetch=async()=>new Response('abc');
  assert.equal((await api.models({fetch:async()=>Response.json(list)})).from,'online');
  const ids=['foo','bar'];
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
  o.inventory.paths['code.cmd']={path:file(path.join(o.stateDir,'bin/code.cmd'))};
  o.assets={vsix};
  let launch;
  o.run=async(cmd,args,{env})=>{
    launch=[cmd,args,env.ELECTRON_RUN_AS_NODE];
    fs.writeFileSync(file(path.join(o.stateDir,'.vscode/extensions/bus/package.json')),JSON.stringify({publisher:'local-dev',name:'portable-ai-bus',version:'1'}));
    return {code:0};
  };
  assert.equal((await api.install(['ext'],o))[0].status,'installed');
  assert.deepEqual(launch,[exe,[path.join(o.stateDir,'resources/app/out/cli.js'),'--install-extension',vsix,'--force'],'1']);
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
  assert.equal(downloads,1);
  assert.equal(commands,0);
});
test('cancelled voice setup can be removed without taking personal data',async t=>{
  const o=fixture(t),c=new AbortController();
  o.signal=c.signal;
  o.inventory.paths['python.exe']={version:'3.12.0',path:__filename};
  o.run=async()=>{
    file(path.join(o.stateDir,'voice/Scripts/python.exe'));
    c.abort();
    return {code:0};
  };
  assert.deepEqual((await api.install(['voice','git'],o)).map(r=>r.status),['skipped','skipped']);
  assert.deepEqual(api.ours(o),['voice']);
  const user=file(path.join(o.stateDir,'voice/new-user-file.txt'));
  delete o.signal;
  assert.equal((await api.uninstall(['voice'],o))[0].status,'removed');
  assert.equal(fs.readFileSync(user,'utf8'),'fixture');
  assert.deepEqual(api.ours(o),[]);
});
