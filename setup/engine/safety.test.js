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
