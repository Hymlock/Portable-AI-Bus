'use strict';
const fs=require('node:fs'),path=require('node:path');
const {items,catalog,kits,acceptance}=require('./catalog');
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
const {models,lookup,directory,download,checkedFile,partOf,dropPart}=require('./downloads');
const {locked,ours,places,removeFiles,same}=require('./receipts');
const {change,fail}=require('./packages');
const {installTree,settle,clear,connected}=require('./private');
const nameOf=id=>items.get(id)?.name||lookup(id)?.name||id;
function errorResult(id,e,o){
  if(e.skip)return result(id,'skipped',e.message);
  if(o.signal?.aborted)return result(id,'skipped','You stopped the install.');
  if(e.plain)return result(id,'failed',e.message);
  const code={ENOSPC:'The drive is full.',EPERM:'Windows didn\'t allow a change. A file may be in use, or a virus scanner may have stopped it.',EBUSY:'A file is in use. Close other programs, then try again.'};
  code.EACCES=code.EPERM;
  return result(id,'failed',code[e.code]||'Setup could not complete this step ('+String(e.message).split('\n')[0].slice(0,160)+').');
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
    return result(id,ok?'already':'failed',ok?'Found on this computer.':'It wasn\'t found on this computer.');
  }));
}
const all=tx=>Object.values(tx.state.tools).flat();
async function batch(ids,o,action){
  return locked(o,async tx=>{
    const out=[],waiting=Object.entries(tx.state.tools).flatMap(([id,list])=>list.filter(r=>r.kind==='pending').map(r=>[id,r]));
    // What needed a restart of Windows can be found now.
    if(waiting.length){
      const {have}=await detect(o);
      for(const [,r] of waiting)if(have[r.key])Object.assign(r,{kind:'package',path:have[r.key].path,version:have[r.key].version,how:have[r.key].how});
      tx.save();
    }
    // A power cut came right before the last step.
    for(const r of all(tx).filter(r=>r.from))try{await settle(r,o);tx.save()}catch{/* it is said when its turn comes */}
    for(const id of ids){
      const report=(phase,done=0,total=1)=>o.on?.({id,phase,done,total});
      try{
        report('starting');
        // Cancel counts between two tools. A tool that has started is finished.
        o.signal?.throwIfAborted();
        out.push(await action(id,tx,(n,t)=>report('downloading',n,t)));
      }catch(e){out.push(errorResult(id,e,o))}
      report(out.at(-1).status,1);
    }
    return out;
  });
}
async function installModel(id,model,tx,o,progress){
  const root=directory(o.modelDir),total=model.files.reduce((s,f)=>s+f.bytes,0);
  let done=0,added=false;
  for(const f of model.files){
    const file=path.join(root,f.to),mine=()=>tx.state.tools[id]?.some(r=>r.file&&same(r.file,file)&&r.kind!=='part');
    // Noted first, so that a part that a power cut leaves behind is found again and can be removed.
    const dir=directory(path.dirname(file)),notes=(tx.state.tools[id]||[]).filter(r=>r.kind==='part'&&r.sha256===f.sha256&&same(path.dirname(r.file),dir));
    let part=notes.find(r=>fs.existsSync(r.file));
    if(!part&&!fs.existsSync(file))part=tx.record(id,{kind:'part',file:partOf(dir),sha256:f.sha256});
    try{
      if(await download(f,root,o,n=>progress(done+n,total),part&&path.join(dir,path.basename(part.file)))){
        tx.record(id,{kind:'model',file,bytes:f.bytes,sha256:f.sha256});added=true;
      }else if(!mine()&&all(tx).some(r=>r.kind==='model'&&same(r.file,file))){
        tx.record(id,{kind:'reference',file});added=true;
      }
    }finally{
      for(const r of new Set([...notes,part].filter(Boolean)))if(!fs.existsSync(r.file))tx.drop(id,r);
    }
    done+=f.bytes;
  }
  return added;
}
// This is the authoritative preflight, before any receipt lock, detection, download or program invocation.
function installConsent(ids,accepted){
  const listed=new Set(catalog().map(x=>x.id));
  if(!Array.isArray(ids)||!ids.every(id=>typeof id==='string'&&(listed.has(id)||lookup(id))))return 'Unknown install choice.';
  const yes=new Set(Array.isArray(accepted)?accepted.filter(id=>typeof id==='string'):[]);
  const missing=[...new Set(ids.flatMap(id=>lookup(id)?[id]:acceptance(id).map(x=>x.id)))].filter(id=>!yes.has(id));
  return missing.length?'Accept the licenses on the Review page first: '+missing.join(', ')+'.':'';
}
async function install(ids,o={}){
  const refusal=installConsent(ids,o.accepted);
  if(refusal)return (Array.isArray(ids)?ids:[]).map(id=>result(id,'failed',refusal));
  return batch(ids,o,async(id,tx,progress)=>{
    const model=lookup(id),item=items.get(id);
    let pc=await detect(o),added=false,restart=false;
    const notes=[];
    if(model){
      added=await installModel(id,model,tx,o,progress);
      if(pc.have.comfy&&!connected(pc.have.comfy,o.modelDir))notes.push({kind:'models',dir:directory(o.modelDir)});
    }else{
      if(!item||item.how==='manual'||item.how==='bundled')return result(id,'skipped','Install this one yourself.');
      if(item.how==='workflow'&&!pc.have.comfy)return result(id,'skipped','Install ComfyUI first.');
      async function part(key){
        if(pc.have[key])return;
        const tool=items.get(key);
        if(key==='node'&&pc.runtime.existingNode)fail('This computer has an older Node.js. Update it to version 22 or newer from its official page, then try again.');
        if(tool.how==='manual')throw Object.assign(Error((added?'Java is ready. ':'')+'Google asks you to accept its license yourself. Open the official page and download the command line tools only for Windows. Unpack the contents of cmdline-tools into '+path.join(pc.androidSdk,'cmdline-tools/latest')+' (so bin/sdkmanager.bat is in that folder). Then press Try again.'),{skip:true});
        if(key==='voice')await part('python');
        o.signal?.throwIfAborted();
        if(['voice','hear','vcpkg','sky','comfy'].includes(key)){
          await installTree(key,pc,o,progress,tx,id);
          pc=await detect(o);
        }else{
          const method=await change(key,pc,o,false,progress);
          pc=await detect(o);
          restart||=/restart/.test(method);
          const fresh=pc.have[key];
          if(!fresh&&restart)tx.record(id,{kind:'pending',key,method:method.split(',')[0]});
          if(!fresh)fail(restart?'Restart Windows, then open setup again. The new program is ready after that.':method==='present'?'Windows says that '+tool.name+' is already installed, but setup can\'t find it. Restart Windows, then try again.':'The install finished, but setup can\'t find '+tool.name+'. Restart Windows, then try again.');
          // What was there before stays the user's own.
          if(method==='present')return;
          if(method==='repaired'){added=true;return}
          tx.record(id,{kind:'package',key,method:method.split(',')[0],path:fresh.path,version:fresh.version,how:fresh.how});
        }
        if(!pc.have[key])fail(tool.name+' was installed, but it doesn\'t start. Try again.');
        added=true;
      }
      for(const key of Object.hasOwn(kits,id)?kits[id]:[id])await part(key);
      if(id==='comfy'&&added)notes.push({kind:'comfy',path:pc.have.comfy.start||pc.have.comfy.path});
    }
    if(restart)notes.push({kind:'restart',name:nameOf(id)});
    return {...result(id,added?'installed':'already',added?'Installed and checked.':'Already present.'),...(notes.length?{notes}:{})};
  });
}
const users={git:['comfy','sky','vcpkg'],node:['claude','codex','grok','electron'],code:['ext']};
/** Why another tool still needs this one, or ''. */
function needed(key,pc){
  const by=(users[key]||[]).filter(k=>pc.have[k]&&(key!=='node'||pc.have[k].how==='npm'));
  if(by.length)return by.map(nameOf).join(', ');
  if(key!=='node')return '';
  const list=dir=>{try{return fs.readdirSync(dir)}catch{return []}};
  const env=pc.runtime.env,roots=[require('./packages').npmPath(pc),pc.have.node&&path.dirname(pc.have.node.path)];
  for(const [name,value] of Object.entries(env))if(name.toLowerCase()==='npm_config_prefix')roots.push(value);
  // A folder of the user's own choice for npm's programs.
  try{roots.push(/^\s*prefix\s*=\s*"?([^"\r\n]+?)"?\s*$/m.exec(fs.readFileSync(path.join(env.USERPROFILE,'.npmrc'),'utf8'))?.[1].replace(/\$\{(\w+)\}/g,(_,n)=>env[n]||''))}catch{/* there is none */}
  const other=[...new Set(roots.filter(Boolean).map(r=>path.join(r,'node_modules')))].flatMap(root=>list(root).flatMap(n=>n.startsWith('@')?list(path.join(root,n)).map(x=>n+'/'+x):[n])).filter(n=>!n.startsWith('.')&&!['npm','corepack'].includes(n));
  return [...new Set(other)].join(', ');
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function uninstall(ids,o={}){
  // What other tools need goes last.
  const priority=id=>['node','code','git'].includes(id)?2:['voice','cpp'].includes(id)?1:0;
  const ordered=ids.map((id,i)=>({id,i})).sort((a,b)=>priority(a.id)-priority(b.id));
  const rows=await batch(ordered.map(x=>x.id),o,async(id,tx,progress)=>{
    if(!Object.hasOwn(tx.state.tools,id))return result(id,'skipped','Setup didn\'t install this one.');
    if(id==='voice'&&tx.state.tools.hear)fail('Remove the speech model first.');
    const list=tx.state.tools[id],kept=[];
    while(list.length){
      const rec=list.at(-1);
      if(rec.kind==='package'){
        if(!items.has(id)||!(Object.hasOwn(kits,id)?kits[id]:[id,...(id==='voice'?['python']:[])]).includes(rec.key)||!items.has(rec.key))fail('Setup can\'t read its own note about this tool, so it left it alone.');
        const pc=await detect(o),now=pc.have[rec.key],tool=items.get(rec.key).name;
        if(rec.key==='python'&&id==='voice')kept.push('Python'+(rec.path&&path.isAbsolute(rec.path)?' in '+path.dirname(rec.path):'')+', because other programs may use it');
        else if(now){
          // The bus window for VS Code gets a new folder with every version.
          if(rec.key!=='ext'&&(!same(now.path||'.',rec.path||'.')||(rec.method==='npm')!==(now.how==='npm'))){
            // If setup's own copy is gone, there is nothing left to note.
            if(rec.path&&!fs.existsSync(rec.path))tx.drop(id,rec);
            fail(tool+' has changed since setup installed it, so setup left it alone. You can remove it in the Windows settings under Apps.');
          }
          const by=needed(rec.key,pc);
          if(by)fail(tool+' stays, because this still needs it: '+by+'.');
          await change(rec.key,pc,o,true,progress,rec.method);
          // Some uninstallers go on for a moment after they reported back.
          for(let n=0;n<10&&rec.path&&fs.existsSync(rec.path);n++)await wait(o.pause??1500);
          const after=(await detect(o)).have[rec.key];
          if(after&&(rec.key==='ext'||same(after.path||'.',rec.path||'.')))fail(tool+' is still there. Its own uninstaller stopped.');
          // Grok's own installer keeps the program, the settings and the sign-in in this folder.
          const own=path.join((o.env||process.env).GROK_HOME||path.join((o.env||process.env).USERPROFILE||require('node:os').homedir(),'.grok'),'bin/grok.exe');
          if(rec.key==='grok'&&fs.existsSync(own))kept.push(path.dirname(path.dirname(own))+', because Grok keeps its program, settings and sign-in there');
        }
      }else if(rec.kind==='tree'||rec.kind==='model'){
        if(rec.from)await settle(rec,o);
        const ref=rec.kind==='model'&&all(tx).find(r=>r.kind==='reference'&&same(r.file,rec.file));
        if(ref)Object.assign(ref,rec);
        else for(const file of await removeFiles(rec))kept.push(file+', because it holds files that setup didn\'t put there');
      }else if(rec.kind==='making'){for(const file of await clear(rec,o))kept.push(file+', because it holds files that setup didn\'t put there')}
      else if(rec.kind==='part')dropPart(rec.file);
      else if(!['reference','pending'].includes(rec.kind))fail('Setup can\'t read its own note about this tool, so it left it alone.');
      tx.drop(id,rec);
    }
    return {...result(id,'removed','Removed.'),...(kept.length?{kept}:{})};
  });
  const results=[];
  ordered.forEach(({i},n)=>{results[i]=rows[n]});
  return results;
}
module.exports={detect,catalog,models,install,installConsent,readReport,verify,ours,places,uninstall,run};
