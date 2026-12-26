'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const engine=require('./index');
test('isolated install keeps going and never trusts an assistant report',async t=>{
  const stateDir=require('fs').mkdtempSync(require('path').join(require('os').tmpdir(),'setup-'));
  t.after(()=>require('fs').promises.rm(stateDir,{recursive:true,force:true}));
  const inventory={windows:'10',paths:{'winget.exe':{path:'winget.exe'}}};
  const calls=[];
  const opts={stateDir,inventory,accepted:['ff','git'],env:{USERPROFILE:__dirname},run:async(cmd,args)=>{
    calls.push(args[2]);if(args[2]==='Git.Git')inventory.paths['git.exe']={path:__filename};
    return {code:args[2]==='Git.Git'?0:1};
  }};
  assert.deepEqual((await engine.install(['ff','git','git'],opts)).map(x=>x.status),['failed','installed','already']);
  assert.deepEqual(calls,['Gyan.FFmpeg','Git.Git']);
  assert.equal(engine.readReport('FFmpeg | installed | fake\nfinished').finished,true);
  assert.equal((await engine.verify(['ff'],opts))[0].status,'failed');
});
