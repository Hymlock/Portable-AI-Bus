'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {verifyOverlay,CORE}=require('../scripts/overlay-verify');
const commit='a'.repeat(40);
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pab-verify-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const bin=path.join(root,'.ai-bus','bin');fs.mkdirSync(bin,{recursive:true});
  const m={commit,dirty:false,files:{}};
  for(const file of CORE){fs.writeFileSync(path.join(bin,file),file);m.files[file]=crypto.createHash('sha256').update(file).digest('hex');}
  const save=()=>fs.writeFileSync(path.join(bin,'bin-manifest.json'),JSON.stringify(m));save();return{root,bin,m,save};
}
test('accepts only exact clean compiled version and checks hashes',t=>{const f=fixture(t);assert.equal(verifyOverlay(f.root,commit).ok,true);fs.appendFileSync(path.join(f.bin,'harness.js'),'changed');assert.equal(verifyOverlay(f.root,commit).ok,false);assert.throws(()=>verifyOverlay(f.root,'b'.repeat(40)),/provenance/);});
test('rejects missing critical modules, unsafe paths and dirty deployment',t=>{const f=fixture(t);delete f.m.files['jobs.js'];f.m.files['../runtime/secret']='f'.repeat(64);f.save();const r=verifyOverlay(f.root,commit);assert.equal(r.ok,false);assert.equal(r.failures.length,2);f.m.dirty=true;f.save();assert.throws(()=>verifyOverlay(f.root,commit),/dirty/);});
