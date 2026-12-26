#!/usr/bin/env node
'use strict';
// Compare installed bytes to an explicitly selected, clean, compiled source checkout.
// This does not infer provenance from the untrusted destination manifest or mutate any state.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const SOURCES={'tool-catalog.js':'bin/tool-catalog.js','joint-voice.js':'bin/joint-voice.js','joint-voice/config.example.json':'bin/joint-voice/config.example.json','joint-voice/extension/core.js':'bin/joint-voice/extension/core.js','joint-voice/helper/Gate.cs':'bin/joint-voice/helper/Gate.cs','joint-voice/helper/bridge.mjs':'bin/joint-voice/helper/bridge.mjs','joint-voice/helper/ear.py':'bin/joint-voice/helper/ear.py','joint-voice/helper/end.ps1':'bin/joint-voice/helper/end.ps1','joint-voice/helper/gate.ps1':'bin/joint-voice/helper/gate.ps1','joint-voice/helper/limits.mjs':'bin/joint-voice/helper/limits.mjs','joint-voice/helper/pass.ps1':'bin/joint-voice/helper/pass.ps1','joint-voice/helper/Pass.cs':'bin/joint-voice/helper/Pass.cs','joint-voice/helper/PassFiles.cs':'bin/joint-voice/helper/PassFiles.cs','joint-voice/helper/Setup.cs':'bin/joint-voice/helper/Setup.cs','joint-voice/helper/microphone.ps1':'bin/joint-voice/helper/microphone.ps1','joint-voice/vbcable/README.txt':'bin/joint-voice/vbcable/README.txt','joint-voice/vbcable/VBCABLE_Driver_Pack46.zip':'bin/joint-voice/vbcable/VBCABLE_Driver_Pack46.zip','joint-voice/helper/switch.mjs':'bin/joint-voice/helper/switch.mjs','joint-voice/helper/turns.mjs':'bin/joint-voice/helper/turns.mjs','joint-voice/relay/chime.py':'bin/joint-voice/relay/chime.py','joint-voice/voice/voice.py':'bin/joint-voice/voice/voice.py','tool-catalog.defaults.json':'templates/tool-catalog.json','seat-name.js':'dist/seat-name.js','lock-owner.js':'dist/lock-owner.js','mailbox.js':'dist/mailbox.js','evidence.js':'dist/evidence.js','claim-walk.js':'dist/claim-walk.js','capabilities.js':'dist/capabilities.js','jobs.js':'dist/jobs.js','outcome-eval.js':'dist/outcome-eval.js','remote-relay.js':'dist/remote-relay.js','remote-relay-token.js':'dist/remote-relay-token.js','remote-connection.js':'dist/remote-connection.js','relay-dispatch.js':'dist/relay-dispatch.js','foreign-text.js':'dist/foreign-text.js','remote-host-controller.js':'dist/remote-host-controller.js','remote-host-cli.js':'dist/remote-host-cli.js','shared-relay-results.js':'dist/shared-relay-results.js','relay-activate.js':'dist/relay-activate.js','specialist-jobs.js':'dist/specialist-jobs.js','project-specialists.js':'dist/project-specialists.js','reward-accounts.js':'dist/reward-accounts.js','talent-directory.js':'dist/talent-directory.js','talent-playbooks.js':'dist/talent-playbooks.js','harness.js':'dist/harness.js','worker-client.js':'dist/worker-client.js','workspace-key.js':'dist/workspace-key.js','skse-devkit.js':'dist/adapters/skse-devkit.js'};
const CORE=Object.keys(SOURCES);
const SCRIPTS=['bus-up.js','bus-down.js','bus-restart.js','bus-processes.js','bus-console.js','bus-tick.js','bus-invite.js','operator-heartbeat.js','bus-supervise.js'];
const SHA=/^[0-9a-f]{64}$/i,COMMIT=/^[0-9a-f]{40}$/i;
function contained(root,relative){
  if(typeof relative!=='string'||!relative||relative.includes('\\')||relative.startsWith('/')||relative.includes(':')||relative.split('/').some(p=>!p||p==='.'||p==='..'))throw new Error('unsafe manifest path');
  const realRoot=fs.realpathSync(root),realTarget=fs.realpathSync(path.resolve(root,...relative.split('/'))),within=path.relative(realRoot,realTarget);
  if(!within||within.startsWith('..'+path.sep)||within==='..'||path.isAbsolute(within))throw new Error('manifest path escapes root');
  if(!fs.statSync(realTarget).isFile())throw new Error('not a file');return realTarget;
}
function digest(p){return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');}
function brainPaths(root,base=root){const entries=[];for(const e of fs.readdirSync(root,{withFileTypes:true})){const p=path.join(root,e.name);if(e.isDirectory())entries.push(...brainPaths(p,base));else if(e.isFile())entries.push(path.relative(base,p).split(path.sep).join('/'));else throw new Error('unexpected linked or special build entry');}return entries;}
function sourceManifest(source,commit){
  if(!COMMIT.test(commit??''))throw new Error('expected full commit SHA required');
  const root=fs.realpathSync(path.resolve(source));
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  if(git('rev-parse','HEAD').toLowerCase()!==commit.toLowerCase()||git('status','--porcelain','--','src','scripts','bin','templates','brains','providers','package.json','package-lock.json','tsconfig.json'))throw new Error('trusted source does not match clean release commit');
  const files=Object.fromEntries(Object.entries(SOURCES).map(([name,src])=>[name,digest(contained(root,src))]));
  for(const p of brainPaths(path.join(root,'dist','brain')))files['brain/'+p]=digest(contained(root,'dist/brain/'+p));
  const scripts=Object.fromEntries(SCRIPTS.map(f=>[f,digest(contained(root,'scripts/'+f))]));
  return{commit,files,scripts};
}
function verifyOverlay(root,expectedCommit,expected){
  if(!COMMIT.test(expectedCommit??'')||!expected||expected.commit.toLowerCase()!==expectedCommit.toLowerCase())throw new Error('trusted source receipt required');
  const project=fs.realpathSync(path.resolve(root)),bus=path.join(project,'.ai-bus');
  if(fs.realpathSync(bus)!==bus)throw new Error('redirected bus directory');
  const bin=path.join(bus,'bin'),scripts=path.join(bus,'scripts');
  if(fs.realpathSync(bin)!==bin||fs.realpathSync(scripts)!==scripts)throw new Error('redirected overlay directory');
  const m=JSON.parse(fs.readFileSync(contained(bin,'bin-manifest.json'),'utf8'));
  if(!COMMIT.test(m.commit??'')||m.commit.toLowerCase()!==expectedCommit.toLowerCase()||m.dirty!==false)throw new Error('manifest provenance mismatch or dirty build');
  const failures=[];
  for(const [label,dir,required] of [['files',bin,CORE],['scripts',scripts,SCRIPTS]]){
    const want=expected[label],got=m[label];
    if(!want||!got||typeof got!=='object'||Array.isArray(got))throw new Error('missing manifest '+label);
    for(const name of required)if(!Object.hasOwn(want,name))throw new Error('incomplete trusted source '+label);
    for(const name of Object.keys(got))if(!Object.hasOwn(want,name))failures.push({file:label+'/'+name,reason:'unexpected manifest entry'});
    for(const [file,hash] of Object.entries(want)){
      try{if(!SHA.test(hash)||!Object.hasOwn(got,file)||got[file]!==hash)throw new Error('manifest differs from trusted build');if(digest(contained(dir,file))!==hash.toLowerCase())throw new Error('installed hash differs from trusted build');}
      catch(err){failures.push({file:label+'/'+file,reason:err.message});}
    }
  }
  return{commit:m.commit,checked:Object.keys(expected.files).length+Object.keys(expected.scripts).length,ok:failures.length===0,failures,notChecked:['brains','providers','templates','docs'].filter(name=>fs.existsSync(path.join(bus,name)))};
}
function main(argv){
  if(argv.length!==6||argv[0]!=='--root'||argv[2]!=='--commit'||argv[4]!=='--source')throw new Error('usage: node scripts/overlay-verify.js --root <project> --commit <full SHA> --source <clean compiled checkout>');
  const result=verifyOverlay(argv[1],argv[3],sourceManifest(argv[5],argv[3]));console.log(JSON.stringify(result,null,2));if(!result.ok)process.exitCode=1;
}
if(require.main===module)try{main(process.argv.slice(2));}catch(err){console.error('overlay-verify: '+err.message);process.exitCode=1;}
module.exports={verifyOverlay,sourceManifest,CORE,SCRIPTS};
