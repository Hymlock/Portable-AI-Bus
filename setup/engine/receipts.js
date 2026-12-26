'use strict';
const fs=require('node:fs'),path=require('node:path'),net=require('node:net'),crypto=require('node:crypto');
const {directory,checkedFile,hash,local,real,plain,gone}=require('./downloads');
function folder(o={}){
  return local(o.stateDir||path.join(real(o.env?.LOCALAPPDATA||process.env.LOCALAPPDATA),'Portable AI Bus'));
}
const FILE='installed.json',empty=()=>({format:1,tools:{}});
const text=x=>typeof x==='string'&&x.length>0,place=x=>text(x)&&path.isAbsolute(x);
const FITS={
  part:r=>place(r.file),reference:r=>place(r.file),model:r=>place(r.file)&&/^[0-9a-f]{64}$/.test(r.sha256)&&Number.isInteger(r.bytes),
  making:r=>place(r.root)&&text(r.key),pending:r=>text(r.key),package:r=>text(r.key),
  tree:r=>place(r.root)&&Array.isArray(r.files)&&r.files.every(f=>text(f?.name)&&text(f.sha256))&&(!r.from||place(r.from))&&(!r.dirs||Array.isArray(r.dirs)&&r.dirs.every(text))
};
/** The list, and whether something in it can't be used. */
function load(o){
  let raw,r;
  try{raw=fs.readFileSync(path.join(folder(o),FILE),'utf8')}catch(e){return {state:empty(),damaged:e.code!=='ENOENT'}}
  try{r=JSON.parse(raw)}catch{return {state:empty(),damaged:true}}
  if(r?.format!==1||!r.tools||Array.isArray(r.tools)||typeof r.tools!=='object')return {state:empty(),damaged:true};
  let damaged=false;
  for(const id of Object.keys(r.tools)){
    const list=r.tools[id];
    if(Array.isArray(list)&&list.length&&list.every(x=>x&&Object.hasOwn(FITS,x.kind)&&FITS[x.kind](x)))continue;
    // A tool without any record was not installed by setup.
    if(!Array.isArray(list)||list.length)damaged=true;
    delete r.tools[id];
  }
  return {state:r,damaged};
}
const read=o=>load(o).state;
function ours(o){return Object.keys(read(o).tools)}
// Only locations explicitly present in valid installer receipts, never guesses.
function places(o){return Object.fromEntries(Object.entries(read(o).tools).map(([id,list])=>[id,[...new Set(list.flatMap(r=>[r.root,r.path,r.file].filter(place).map(p=>p===r.root?p:path.dirname(p))))]]))}
/** Lets only one setup window at a time work on this. Windows itself gives it back when the program ends, however it ends. */
async function take(name){
  const id=crypto.createHash('sha256').update(path.resolve(real(path.dirname(name)),path.basename(name)).toLowerCase()).digest('hex').slice(0,32);
  const server=net.createServer(s=>s.destroy());
  try{await new Promise((ok,no)=>server.once('error',no).listen(process.platform==='win32'?'\\\\.\\pipe\\portable-ai-bus-'+id:'\0portable-ai-bus-'+id,ok))}
  catch(e){plain('Another setup window is still busy. Finish there first.')}
  server.on('error',()=>{});server.unref();
  return ()=>new Promise(done=>server.close(()=>done()));
}
async function locked(o,action){
  const root=directory(folder(o)),release=await take(path.join(root,'engine'));
  try{
    const {state,damaged}=load(o),file=path.join(root,FILE);
    // A damaged list is kept under another name, so that a new one can begin.
    if(damaged)fs.renameSync(file,path.join(root,'installed.damaged-'+Date.now()+'.json'));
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
  }finally{await release()}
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
  // leaf: a folder has to be a real one itself, too.
  const root=directory(rec.root,false),inside=(name,leaf)=>{
    const full=path.resolve(root,String(name));
    if(!name||path.isAbsolute(name)||!full.startsWith(root+path.sep))throw Error('Invalid setup record.');
    for(let dir=leaf===true?full:path.dirname(full);dir.length>root.length;dir=path.dirname(dir))if(fs.lstatSync(dir,{throwIfNoEntry:false})?.isSymbolicLink())return null;
    return full;
  };
  const dirs=new Set((rec.dirs||[]).map(d=>inside(d,true)).filter(Boolean)),remove=[],caches=new Map();
  for(const f of rec.files){
    const file=inside(f.name);
    if(!file||!fs.lstatSync(file,{throwIfNoEntry:false}))continue;
    for(let dir=path.dirname(file);dir.length>root.length;dir=path.dirname(dir))dirs.add(dir);
    if(await checkedFile(file,f.bytes,f.sha256))remove.push(file);
  }
  for(const file of remove)free(file);
  // Asked again right before each removal, because a folder may have been exchanged since.
  const still=file=>inside(path.relative(root,file));
  for(const file of remove)if(still(file))gone(file);
  // Python keeps translated copies of its programs. Only those of setup's own programs go, whatever else is in there stays.
  for(const f of rec.files)if(f.name.endsWith('.py')){
    const cache=inside(path.join(path.dirname(f.name),'__pycache__'),true),base=path.basename(f.name,'.py');
    if(!cache||!fs.lstatSync(cache,{throwIfNoEntry:false})?.isDirectory())continue;
    dirs.add(cache);
    const names=caches.get(cache)||caches.set(cache,fs.readdirSync(cache)).get(cache);
    for(const name of names)if(name.startsWith(base+'.')&&/^\.cpython-\d+(\.opt-\d)?\.pyc$/.test(name.slice(base.length)))try{fs.unlinkSync(path.join(cache,name))}catch{/* it stays */}
  }
  for(const dir of [...dirs].sort((a,b)=>b.length-a.length))if(inside(path.relative(root,dir),true))try{fs.rmdirSync(dir)}catch{/* it holds something of the user's, or is gone */}
  try{fs.rmdirSync(root)}catch{/* the same */}
  return fs.existsSync(root)&&fs.readdirSync(root).length?[root]:[];
}
module.exports={folder,read,ours,places,locked,take,snapshot,removeFiles,same};
