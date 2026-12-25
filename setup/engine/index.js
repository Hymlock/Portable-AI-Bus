'use strict';
const fs=require('node:fs'),path=require('node:path');
const {items,catalog,kits}=require('./catalog');
const {detect,run,json}=require('./detect');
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
function folder(o){return o.stateDir||path.join(process.env.LOCALAPPDATA,'Portable AI Bus')}
function ours(o={}){return Object.keys(json(path.join(folder(o),'installed.json'))?.tools||{})}
async function models(){const data=json(path.join(__dirname,'../models.json'));return {updated:data?.updated||'',from:'built-in',items:data?.items||[]}}
async function verify(ids,o={}){
  const {have}=await detect(o);
  return ids.map(id=>Object.hasOwn(have,id)?result(id,'already','Found on this computer.'):result(id,'failed','Not detected.'));
}
async function install(ids,o={}){
  const out=[];
  let pc=await detect(o);
  const invoke=async(cmd,args)=>{
    const r=await (o.run||run)(cmd,args,{signal:o.signal,env:pc.runtime.env});
    if(r.code!==0)throw Error('The installer did not finish. Exit code '+r.code+'.');
    pc=await detect(o);
  };
  async function one(id){
    if(o.signal?.aborted)return result(id,'skipped','Cancelled.');
    const item=items.get(id);
    if(!item)return result(id,'skipped','Unknown item.');
    if(pc.have[id])return result(id,'already','Found on this computer.');
    if(Object.hasOwn(kits,id)){
      for(const sub of kits[id]){
        const part=await one(sub);
        if(!['installed','already'].includes(part.status))return {...part,id};
      }
    }else if(item.how==='workflow'){
      if(!pc.have.comfy)return result(id,'skipped','Install ComfyUI first.');
    }else if(item.how==='manual'||item.how==='bundled'||item.how==='git'||item.how==='python'){
      return result(id,'skipped','Open the official page. '+item.source);
    }else if(item.how.startsWith('@')||id==='electron'){
      const node=pc.runtime.paths['node.exe']?.path;
      if(!node)return result(id,'skipped','Install Node.js first.');
      const cli=path.join(path.dirname(node),'node_modules/npm/bin/npm-cli.js');
      await invoke(node,[cli,'install','--global','--registry=https://registry.npmjs.org/',item.how]);
    }else if(id==='ext'){
      const exe=pc.have.code?.path,vsix=o.assets?.vsix;
      if(!exe||!vsix)return result(id,'skipped','VS Code and the extension file are required.');
      await invoke(exe,['--install-extension',vsix,'--force']);
    }else{
      const winget=pc.runtime.paths['winget.exe']?.path;
      if(!winget)return result(id,'skipped','Windows Package Manager is missing. '+item.source);
      await invoke(winget,['install','--id',item.how,'-e','--source','winget','--silent','--no-upgrade','--disable-interactivity']);
    }
    return result(id,'installed','Installation completed.');
  }
  for(const id of ids){
    o.on?.({id,phase:'starting',done:0,total:1});
    try{out.push(await one(id))}catch(e){out.push(result(id,o.signal?.aborted?'skipped':'failed',o.signal?.aborted?'Cancelled.':e.message))}
    o.on?.({id,phase:out.at(-1).status,done:1,total:1});
  }
  return out;
}
async function uninstall(ids){return ids.map(id=>result(id,'skipped','No verified setup receipt.'))}
module.exports={detect,catalog,models,install,readReport,verify,ours,uninstall,run};
