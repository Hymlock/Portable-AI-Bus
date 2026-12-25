'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {directory,checkedFile,hash,local}=require('./downloads');
function folder(o={}){
  return local(o.stateDir||path.join(o.env?.LOCALAPPDATA||process.env.LOCALAPPDATA,'Portable AI Bus'));
}
function read(o){
  const file=path.join(folder(o),'installed.json');
  if(!fs.lstatSync(file,{throwIfNoEntry:false}))return {format:1,tools:{}};
  directory(folder(o),false);
  if(!fs.lstatSync(file).isFile()||fs.lstatSync(file).nlink!==1)throw Error('Unsafe setup receipt.');
  const r=JSON.parse(fs.readFileSync(file,'utf8'));
  if(r?.format!==1||!r.tools||Array.isArray(r.tools)||typeof r.tools!=='object')throw Error('Unrecognized setup receipt.');
  return r;
}
function ours(o){return Object.keys(read(o).tools)}
async function locked(o,action){
  const root=directory(folder(o)),lock=path.join(root,'engine.lock');
  let fd;
  try{fd=fs.openSync(lock,'wx')}catch{throw Error('Setup is busy or interrupted. Check that no other setup is open.')}
  try{
    const state=read(o);
    function save(){
      const tmp=path.join(root,crypto.randomUUID()+'.tmp');
      try{
        fs.writeFileSync(tmp,JSON.stringify(state),{flag:'wx',flush:true});
        fs.renameSync(tmp,path.join(root,'installed.json'));
      }finally{fs.rmSync(tmp,{force:true})}
    }
    function record(id,entry){
      if(!Object.hasOwn(state.tools,id))state.tools[id]=[];
      state.tools[id].push(entry);
      save();
    }
    return await action({state,record,save});
  }finally{fs.closeSync(fd);fs.unlinkSync(lock)}
}
function identity(file){
  const st=fs.lstatSync(file,{bigint:true});
  if(st.isSymbolicLink())throw Error('Refusing a redirected path.');
  return [st.dev,st.ino,st.birthtimeNs].join(':');
}
async function snapshot(root){
  const files=[];
  async function visit(dir){
    for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
      const file=path.join(dir,ent.name);
      if(ent.isDirectory()&&!ent.isSymbolicLink())await visit(file);
      else if(ent.isFile())files.push({name:path.relative(root,file),identity:identity(file),bytes:fs.statSync(file).size,sha256:await hash(file)});
      else throw Error('Unexpected link in the new folder.');
    }
  }
  await visit(directory(root,false));
  return {kind:'tree',root,identity:identity(root),files};
}
// Remove only unchanged files from a new, setup-created tree. No recursive removal.
async function removeFiles(rec){
  if(rec.kind==='model'){
    directory(path.dirname(rec.file),false);
    if(identity(rec.file)!==rec.identity||!await checkedFile(rec.file,rec.bytes,rec.sha256))throw Error('Model changed. Kept it.');
    fs.unlinkSync(rec.file);return;
  }
  const root=directory(rec.root,false);
  if(identity(root)!==rec.identity)throw Error('The folder was replaced. Kept it.');
  const dirs=new Set([root]),remove=[];
  for(const f of rec.files){
    const target=path.resolve(root,f.name);
    if(!f.name||path.isAbsolute(f.name)||f.name.split(/[\\/]/).includes('..'))throw Error('Invalid setup record.');
    if(!target.startsWith(root+path.sep))throw Error('Invalid setup record.');
    let parent=directory(path.dirname(target),false);
    while(parent!==root){dirs.add(parent);parent=path.dirname(parent)}
    if(identity(target)!==f.identity||!await checkedFile(target,f.bytes,f.sha256))throw Error('The installation changed. Kept it.');
    remove.push(target);
  }
  for(const file of remove)fs.unlinkSync(file);
  for(const dir of [...dirs].sort((a,b)=>b.length-a.length)){
    try{fs.rmdirSync(dir)}catch(e){if(!['ENOTEMPTY','EEXIST'].includes(e.code))throw e}
  }
}
module.exports={folder,read,ours,locked,identity,snapshot,removeFiles};
