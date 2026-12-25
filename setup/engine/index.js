'use strict';
const fs=require('node:fs'),path=require('node:path');
const {items,catalog,kits}=require('./catalog');
const {detect,run}=require('./detect');
const result=(id,status,reason)=>({id,status,reason});
function readReport(text){
  const lines=String(text).slice(0,131072).split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const items=[];
  for(const line of lines){
    const [name,status,file,...extra]=line.split('|').map(s=>s.trim());
    if(name&&['installed','skipped','failed'].includes(status)&&file!==undefined&&!extra.length)
      items.push({name,status,path:file});
  }
  return {finished:lines.at(-1)==='finished',items};
}
const {models,lookup,directory,download,checkedFile}=require('./downloads');
const {locked,ours,identity,removeFiles}=require('./receipts');
const {change,fail}=require('./packages');
function errorResult(id,e,o){
  if(e.skip)return result(id,'skipped',e.message);
  if(o.signal?.aborted)return result(id,'skipped','Cancelled.');
  const safe=e.plain||/^(A different file|There is not enough|Download size|Folder is missing|Model changed|The installation changed)/.test(e.message);
  return result(id,'failed',e.code==='ENOSPC'?'There is not enough free space.':safe?e.message:'Setup could not complete this step safely.');
}
async function verify(ids,o={}){
  const {have}=await detect(o);
  return Promise.all(ids.map(async id=>{
    let ok=Object.hasOwn(have,id);
    try{
      const model=lookup(id);
      if(model){
        ok=true;
        for(const f of model.files){
          const file=path.join(directory(o.modelDir,false),f.to);
          directory(path.dirname(file),false);
          if(!await checkedFile(file,f.bytes,f.sha256)){ok=false;break}
        }
      }
    }catch{ok=false}
    return result(id,ok?'already':'failed',ok?'Found on this computer.':'Not detected.');
  }));
}
async function batch(ids,o,action){
  return locked(o,async tx=>{
    const out=[];
    for(const id of ids){
      const report=(phase,done=0,total=1)=>o.on?.({id,phase,done,total});
      try{
        report('starting');
        o.signal?.throwIfAborted();
        out.push(await action(id,tx,(n,t)=>report('downloading',n,t)));
      }catch(e){out.push(errorResult(id,e,o))}
      report(out.at(-1).status,1);
    }
    return out;
  });
}
async function install(ids,o={}){
  return batch(ids,o,async(id,tx,progress)=>{
    const model=lookup(id),item=items.get(id);
    let pc=await detect(o),added=false;
    if(model){
      const root=directory(o.modelDir);
      let done=0;
      const total=model.files.reduce((s,f)=>s+f.bytes,0);
      for(const f of model.files){
        const file=path.join(root,f.to);
        if(await download(f,root,o,n=>progress(done+n,total))){
          tx.record(id,{kind:'model',file,identity:identity(file),bytes:f.bytes,sha256:f.sha256});
          added=true;
        }else if(Object.values(tx.state.tools).some(list=>list.some(r=>r.kind==='model'&&r.file===file))&&
          !tx.state.tools[id]?.some(r=>r.file===file)){
          tx.record(id,{kind:'reference',file});added=true;
        }
        done+=f.bytes;
      }
    }else{
      if(!item||item.how==='manual'||item.how==='bundled')return result(id,'skipped','Use the separate setup for this item.');
      if(item.how==='workflow'&&!pc.have.comfy)return result(id,'skipped','Install ComfyUI first.');
      async function part(key){
        if(pc.have[key])return;
        const tool=items.get(key);
        if(key==='node'&&pc.runtime.existingNode)fail('Update the existing Node.js installation to version 22 or later first.');
        if(key==='voice'&&!pc.have.python&&pc.runtime.paths['python.exe']&&!/WindowsApps/i.test(pc.runtime.paths['python.exe'].path))fail('Update the existing Python installation first.');
        if(tool.how==='manual')throw Object.assign(Error('Google asks you to accept its license yourself. Open the official page and get the command line tools there.'),{skip:true});
        if(key==='voice'&&!pc.have.python)await part('python');
        if(['voice','hear','vcpkg','sky','comfy'].includes(key)){
          await require('./private').installTree(key,pc,o,progress,rec=>tx.record(id,rec));
          pc=await detect(o);
        }else{
          const method=await change(key,pc,o,false,progress);
          pc=await detect(o);
          const fresh=pc.have[key];
          if(!fresh)fail('The command finished but setup could not find the program.');
          const stamp=fresh.path&&fs.existsSync(fresh.path)?identity(fresh.path):null;
          tx.record(id,{kind:'package',key,method,...fresh,stamp});
        }
        if(!pc.have[key])fail('The new program could not be verified.');
        added=true;
      }
      for(const key of Object.hasOwn(kits,id)?kits[id]:[id])await part(key);
    }
    return result(id,added?'installed':'already',added?'Installed and verified.':'Already present.');
  });
}
async function uninstall(ids,o={}){
  // Keep Node, the editor and voice available until their dependants have been removed.
  const priority=id=>['node','code','voice','git','cpp'].includes(id)?1:0;
  const ordered=ids.map((id,i)=>({id,i})).sort((a,b)=>priority(a.id)-priority(b.id));
  const rows=await batch(ordered.map(x=>x.id),o,async(id,tx,progress)=>{
    if(!Object.hasOwn(tx.state.tools,id))return result(id,'skipped','No setup receipt was found.');
    if(id==='voice'&&tx.state.tools.hear)fail('Remove the hearing model first.');
    const list=tx.state.tools[id];
    while(list.length){
      const rec=list.at(-1);
      if(rec.kind==='package'){
        if(!items.has(id)||!(Object.hasOwn(kits,id)?kits[id]:[id,...(id==='voice'?['python']:[])]).includes(rec.key)||!items.has(rec.key))fail('Unrecognized receipt.');
        const pc=await detect(o),now=pc.have[rec.key];
        if(!rec.stamp||!now||now.path!==rec.path||now.version!==rec.version||now.how!==rec.how||identity(now.path)!==rec.stamp)
          fail('The program has changed or cannot be identified safely.');
        if(rec.method==='npm'){
          const base=directory(path.join(require('./packages').npmPath(pc),'node_modules'),false);
          const expected=path.join(base,items.get(rec.key).how,'package.json');
          directory(path.dirname(expected),false);
          if(rec.key==='codex'? !now.path.startsWith(path.join(base,'@openai','codex')):now.path!==expected)fail('The npm folder has changed.');
        }
        if(rec.key==='node'&&['claude','codex','grok','electron'].some(k=>pc.have[k]?.how==='npm'))fail('Keep Node.js until the commands using it have been removed.');
        await change(rec.key,pc,o,true,progress,rec.method);
        if((await detect(o)).have[rec.key])fail('The program is still present.');
      }else if(rec.kind==='tree'||rec.kind==='model'){
        const ref=rec.kind==='model'&&Object.values(tx.state.tools).flat().find(r=>r.kind==='reference'&&r.file===rec.file);
        if(ref)Object.assign(ref,rec);
        else await removeFiles(rec);
      }else if(rec.kind!=='reference')fail('Unrecognized receipt.');
      list.pop();
      if(!list.length)delete tx.state.tools[id];
      tx.save();
    }
    return result(id,'removed','Setup removed its own files.');
  });
  const results=[];
  ordered.forEach(({i},n)=>{results[i]=rows[n]});
  return results;
}
module.exports={detect,catalog,models,install,readReport,verify,ours,uninstall,run};
