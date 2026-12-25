'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {directory,checkedFile,hash,local,real,plain,gone}=require('./downloads');
function folder(o={}){
  return local(o.stateDir||path.join(real(o.env?.LOCALAPPDATA||process.env.LOCALAPPDATA),'Portable AI Bus'));
}
const FILE='installed.json',empty=()=>({format:1,tools:{}});
function read(o){
  const file=path.join(folder(o),FILE);
  try{
    const r=JSON.parse(fs.readFileSync(file,'utf8'));
    if(r?.format!==1||!r.tools||Array.isArray(r.tools)||typeof r.tools!=='object')return empty();
    // A tool without any record was not installed by setup.
    for(const id of Object.keys(r.tools))if(!Array.isArray(r.tools[id])||!r.tools[id].length||r.tools[id].some(x=>!x||typeof x!=='object'))delete r.tools[id];
    return r;
  }catch{return empty()}
}
function ours(o){return Object.keys(read(o).tools)}
/** Whether the program that wrote this file is gone. Windows gives old numbers to new programs, so the start time counts too. */
async function abandoned(file,run){
  let pid,made;
  try{pid=Number(JSON.parse(fs.readFileSync(file,'utf8')).pid);made=fs.statSync(file).mtimeMs}catch(e){
    // Somebody may be writing it at this very moment.
    try{return Date.now()-fs.statSync(file).mtimeMs>10000}catch{return true}
  }
  if(pid===process.pid)return false;
  if(made<Date.now()-os.uptime()*1000)return true;
  try{process.kill(pid,0)}catch(e){if(e.code!=='EPERM')return true}
  if(process.platform!=='win32')return false;
  try{
    const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
    const r=await run(ps,['-NoProfile','-NonInteractive','-Command','([DateTimeOffset](Get-Process -Id '+pid+' -ErrorAction Stop).StartTime).ToUnixTimeMilliseconds()'],{timeout:20000});
    return r.code!==0||Number(r.stdout)>made+2000;
  }catch{return false}
}
/** Takes a lock file and returns the function that gives it back. */
async function take(file,run){
  for(let tries=0;;tries++){
    try{fs.writeFileSync(file,JSON.stringify({pid:process.pid}),{flag:'wx'});break}
    catch(e){
      if(e.code==='ENOSPC')plain('There is not enough free space on drive '+file.slice(0,2)+'.');
      if(e.code!=='EEXIST')plain('Setup may not write to '+path.dirname(file)+'.');
      if(tries||!await abandoned(file,run))plain('Another setup window is still busy. Finish there first.');
      gone(file);
    }
  }
  return ()=>gone(file);
}
async function locked(o,action){
  const root=directory(folder(o)),release=await take(path.join(root,'engine.lock'),require('./detect').run);
  try{
    const state=read(o),file=path.join(root,FILE);
    // A damaged list is kept under another name, so that a new one can begin.
    if(fs.existsSync(file))try{JSON.parse(fs.readFileSync(file,'utf8'))}catch{fs.renameSync(file,path.join(root,'installed.damaged-'+Date.now()+'.json'))}
    function save(){
      const tmp=path.join(root,crypto.randomUUID()+'.tmp');
      try{
        fs.writeFileSync(tmp,JSON.stringify(state),{flag:'wx',flush:true});
        fs.renameSync(tmp,file);
      }finally{gone(tmp)}
    }
    function record(id,entry){
      if(!Object.hasOwn(state.tools,id))state.tools[id]=[];
      state.tools[id].push(entry);
      save();
      return entry;
    }
    function drop(id,entry){
      const list=state.tools[id],at=list?.indexOf(entry)??-1;
      if(at>=0)list.splice(at,1);
      if(list&&!list.length)delete state.tools[id];
      save();
    }
    return await action({state,record,drop,save});
  }finally{release()}
}
/** Every file and folder of a finished install. */
async function snapshot(root){
  const files=[],dirs=[];
  async function visit(dir){
    for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
      const file=path.join(dir,ent.name);
      if(ent.isDirectory()&&!ent.isSymbolicLink()){dirs.push(path.relative(root,file));await visit(file)}
      else if(ent.isFile())files.push({name:path.relative(root,file),bytes:fs.statSync(file).size,sha256:await hash(file)});
      // A link isn't followed and isn't removed either.
    }
  }
  await visit(directory(root,false));
  return {kind:'tree',root,files,dirs};
}
const same=(a,b)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
/** A program that runs or holds a file stops the removal before anything is gone. */
function free(file){
  try{
    fs.renameSync(file,file);
    if(fs.statSync(file).mode&0o200)fs.closeSync(fs.openSync(file,'r+'));
  }catch(e){if(e.code!=='ENOENT')plain('Nothing was removed, because this file is in use: '+file+'. Close the program that uses it, then try again.')}
}
/** Removes only files that are still as setup made them. What is already gone counts as removed. Returns what stays. */
async function removeFiles(rec){
  if(rec.kind==='model'){
    if(!fs.lstatSync(rec.file,{throwIfNoEntry:false}))return [];
    directory(path.dirname(rec.file),false);
    if(!await checkedFile(rec.file,rec.bytes,rec.sha256))return [rec.file];
    free(rec.file);fs.unlinkSync(rec.file);return [];
  }
  if(!fs.lstatSync(rec.root,{throwIfNoEntry:false}))return [];
  const root=directory(rec.root,false),inside=name=>{
    const full=path.resolve(root,String(name));
    if(!name||path.isAbsolute(name)||!full.startsWith(root+path.sep))throw Error('Invalid setup record.');
    for(let dir=path.dirname(full);dir.length>root.length;dir=path.dirname(dir))if(fs.lstatSync(dir,{throwIfNoEntry:false})?.isSymbolicLink())return null;
    return full;
  };
  const dirs=new Set((rec.dirs||[]).map(inside).filter(Boolean)),remove=[];
  for(const f of rec.files){
    const file=inside(f.name);
    if(!file||!fs.lstatSync(file,{throwIfNoEntry:false}))continue;
    for(let dir=path.dirname(file);dir.length>root.length;dir=path.dirname(dir))dirs.add(dir);
    if(await checkedFile(file,f.bytes,f.sha256))remove.push(file);
  }
  for(const file of remove)free(file);
  for(const file of remove)gone(file);
  // Python writes these copies of its own programs again and again. They hold nothing of the user's.
  for(const dir of [...dirs,...[...dirs].map(d=>path.join(d,'__pycache__'))])if(path.basename(dir)==='__pycache__'&&fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()){
    dirs.add(dir);
    for(const name of fs.readdirSync(dir))if(name.endsWith('.pyc'))try{fs.unlinkSync(path.join(dir,name))}catch{}
  }
  for(const dir of [...dirs].sort((a,b)=>b.length-a.length).concat(root))try{fs.rmdirSync(dir)}catch{/* it holds something of the user's, or is gone */}
  return fs.existsSync(root)&&fs.readdirSync(root).length?[root]:[];
}
module.exports={folder,read,ours,locked,take,snapshot,removeFiles,same};
