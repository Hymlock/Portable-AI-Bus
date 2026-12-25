'use strict';
const fs=require('node:fs'), path=require('node:path'),crypto=require('node:crypto');
const {Readable,Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {items}=require('./catalog');
const LIST='https://raw.githubusercontent.com/Hymlock/Portable-AI-Bus/main/setup/models.json';
const HF='https://huggingface.co/';
const folders=['checkpoints','diffusion_models','text_encoders','vae','clip_vision','loras','audio_encoders'];
const digest=/^[a-f0-9]{64}$/;
const bad=msg=>{throw Error(msg)};
const clean=s=>typeof s==='string'&&s.trim()&&s.length<300&&!/[\x00-\x1f<>\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(s);
function safeRelative(file){
  if(typeof file!=='string'||file.length>300||file.split('/').some(p=>
    !/^[\w -][\w .+-]*$/.test(p)||/[. ]$/.test(p)||/^(con|nul|aux|prn|com\d|lpt\d)(\.|$)/i.test(p)))
    bad('Unsafe file name.');
  return file;
}
function validate(data){
  if(data?.format!==1||!clean(data.updated)||!Array.isArray(data.items)||!data.items.length||data.items.length>200)bad('Unsupported catalogue.');
  const ids=new Set(),destinations=new Map();
  for(const item of data.items){
    const {id,name,use,text,gpuGb,business,licence,page,files}=item;
    if(!clean(id)||!/^[a-z][a-z0-9_-]{0,63}$/.test(id)||ids.has(id)||items.has(id)||id in Object.prototype||
      ![name,text,licence,page].every(clean)||!['picture','video','sound'].includes(use)||
      !Number.isFinite(gpuGb)||gpuGb<0||typeof business!=='boolean'||!page.startsWith(HF)||
      !Array.isArray(files)||!files.length||files.length>128)bad('Invalid model entry.');
    ids.add(id);
    for(const {url,bytes,sha256,to} of files){
      if(typeof url!=='string'||!/^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[0-9a-f]{40}\/[\w./%+~-]+$/.test(url)||
         /\/\.{1,2}\/|%2e|%2f|%5c/i.test(url)||!Number.isSafeInteger(bytes)||bytes<1||bytes>512e9||
         typeof sha256!=='string'||!digest.test(sha256)||!/\.(safetensors|gguf|onnx|json|model|txt)$/i.test(safeRelative(to)))
        bad('Invalid model file.');
      // Only folders that setup tells ComfyUI about.
      if(!folders.includes(to.split('/')[0]))bad('Unknown model folder.');
      const key=to.toLowerCase();
      if(destinations.has(key)&&destinations.get(key)!==sha256)bad('Conflicting model files.');
      destinations.set(key,sha256);
    }
  }
  return data;
}
let selected;
function builtIn(){
  try{return validate(JSON.parse(fs.readFileSync(path.join(__dirname,'../models.json'),'utf8')))}
  catch{return {updated:'',items:[]}}
}
async function models({url=LIST,fetch=globalThis.fetch,signal}={}){
  let from='built-in',data;
  try{
    if(url!==LIST)bad('Unrecognized catalogue address.');
    const response=await fetch(LIST,{redirect:'error',signal:timeout(signal,10000)});
    if(!response.ok||response.redirected||Number(response.headers?.get('content-length'))>2e6)bad('Catalogue unavailable.');
    if(response.body){
      let n=0;const chunks=[];
      for await(const chunk of response.body){
        n+=chunk.length;if(n>2e6)bad('Catalogue too large.');
        chunks.push(Buffer.from(chunk));
      }
      data=validate(JSON.parse(Buffer.concat(chunks).toString()));
    }else data=validate(await response.json());
    from='online';
  }catch{data=builtIn()}
  selected=structuredClone(data.items);
  return {from,updated:data.updated,items:data.items};
}
function lookup(id){return (selected||builtIn().items).find(m=>m.id===id)}
function timeout(signal,ms){const limit=AbortSignal.timeout(ms);return signal?AbortSignal.any([limit,signal]):limit}
// A profile that was moved to another drive is reached through a link. That is the user's own arrangement.
const real=p=>{try{return fs.realpathSync(p)}catch{return p}};
function local(p){
  if(typeof p!=='string'||!path.isAbsolute(p)||/^[\\/]{2}|[\0\r\n]/.test(p)||p===path.parse(p).root)plain('Choose a folder on a drive in this computer, such as D:\\AI Models.');
  const full=path.resolve(p);if(full===path.parse(full).root||process.platform==='win32'&&!/^[a-z]:\\/i.test(full))plain('Choose a folder on a drive in this computer, such as D:\\AI Models.');return full;
}
// Refuse links and junctions before creating children. Never replace a user's existing file.
function directory(p,create=true){
  const full=local(p),root=path.parse(full).root;
  let current=root;
  for(const part of full.slice(root.length).split(path.sep)){
    current=path.join(current,part);
    if(process.platform==='win32'&&(/:|[. ]$/.test(part)))plain('Windows can\'t use this folder name: '+current);
    let st=fs.lstatSync(current,{throwIfNoEntry:false});
    if(!st&&create){
      try{fs.mkdirSync(current)}catch(e){plain(current===path.join(root,part)&&!fs.existsSync(root)?'There is no drive '+root+' on this computer.':'Setup may not create the folder '+current+'. Choose another one.')}
      st=fs.lstatSync(current);
    }
    if(!st?.isDirectory()||st.isSymbolicLink())plain('This folder is missing or leads to another place: '+current);
  }
  return full;
}
async function hash(file){
  const h=crypto.createHash('sha256');
  for await(const chunk of fs.createReadStream(file))h.update(chunk);
  return h.digest('hex');
}
async function checkedFile(file,bytes,sha256){
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  return !!stat?.isFile()&&stat.nlink===1&&stat.size===bytes&&await hash(file)===sha256;
}
// rmSync leaves files behind in some versions of Node.js if the path holds letters such as \u00e4.
const gone=file=>{try{fs.unlinkSync(file)}catch(e){if(e.code!=='ENOENT')throw e}};
const plain=(msg,more={})=>{throw Object.assign(Error(msg),{plain:true,...more})};
// A name that nobody else has. Whoever wants to continue a download later has to keep it.
const partOf=dir=>path.join(dir,'.pab-'+crypto.randomUUID()+'.part');
/** Removes an unfinished download, but only an ordinary file under such a name, and never through a link. */
function dropPart(file){
  if(!/^\.pab-[0-9a-f-]{36}\.part$/.test(path.basename(file)))plain('Setup can\'t read its own note about a download, so it left it alone.');
  if(!fs.lstatSync(file,{throwIfNoEntry:false}))return;
  directory(path.dirname(file),false);
  if(fs.lstatSync(file).isFile())gone(file);
}
const HOSTS=['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com','nodejs.org'];
const known=(url,hf)=>url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
  (hf?/(^|\.)(huggingface\.co|hf\.co)$/.test(url.host):HOSTS.includes(url.host));
/** Opens the file from byte `from` on and follows redirects only to addresses of the same maker. */
async function open(file,from,o,signal){
  let url=new URL(file.url),response;
  for(let i=0;i<6;i++){
    if(!known(url,file.url.startsWith(HF)))plain('The website sent setup to an address it doesn\'t know, so it stopped.');
    response=await (o.fetch||fetch)(url.href,{redirect:'manual',signal,...(from?{headers:{range:'bytes='+from+'-'}}:{})});
    if(response.status<300||response.status>=400)break;
    const next=response.headers.get('location');
    await response.body?.cancel?.();
    if(!next)break;
    url=new URL(next,url);
  }
  if([404,410].includes(response.status))plain('This file is no longer at its official address. Open the official page.');
  if(response.status===416)return {response,from:0,again:true};
  if(!response.ok||response.redirected||!response.body)throw Object.assign(Error('busy'),{status:response.status});
  // A server that ignores the wish for the rest sends the whole file again.
  const rest=response.status===206&&response.headers.get('content-range')==='bytes '+from+'-'+(file.bytes-1)+'/'+file.bytes;
  if(from&&response.status===206&&!rest)throw Error('wrong part');
  return {response,from:rest?from:0};
}
/** Puts a finished download in its place. Never over a file that appeared there in the meantime. */
function publish(part,target){
  const taken=()=>plain('A different file is already there, so setup left it alone: '+target);
  try{fs.linkSync(part,target)}catch(e){
    if(e.code==='EEXIST')taken();
    // Drives such as exFAT know no second name for a file.
    if(fs.lstatSync(target,{throwIfNoEntry:false}))taken();
    fs.renameSync(part,target);return;
  }
  gone(part);
}
/** Downloads one file and checks it. A broken connection is continued where it stopped. With the name of an own part also after a new start. */
async function download(file,root,o,progress,mine){
  const part=mine||partOf(path.dirname(path.join(local(root),safeRelative(file.to))));
  try{return await fetchFile(file,root,o,progress,part)}
  catch(e){if(!mine)try{dropPart(part)}catch{/* it is in a folder that is gone */}throw e}
}
async function fetchFile(file,root,o,progress,part){
  const target=path.join(local(root),safeRelative(file.to));
  const dir=directory(path.dirname(target));
  const taken=()=>fs.lstatSync(target,{throwIfNoEntry:false});
  // A power cut between the last two steps leaves the finished file under both names.
  if(taken()?.isFile()&&fs.lstatSync(part,{throwIfNoEntry:false})?.isFile()&&fs.lstatSync(part,{bigint:true}).ino===fs.lstatSync(target,{bigint:true}).ino)gone(part);
  if(taken()){
    if(await checkedFile(target,file.bytes,file.sha256)){progress(file.bytes);return false}
    plain('A different file is already there, so setup left it alone: '+target);
  }
  if(path.dirname(part)!==dir)plain('Setup can\'t read its own note about a download, so it left it alone.');
  const size=()=>{const st=fs.lstatSync(part,{throwIfNoEntry:false});return st?.isFile()&&st.nlink===1&&st.size<=file.bytes?st.size:0};
  const drop=()=>dropPart(part);
  if(!size())drop();
  // Anything else under this name isn't setup's.
  if(!size()&&fs.lstatSync(part,{throwIfNoEntry:false}))plain('Something else is in the way: '+part);
  const space=fs.statfsSync(dir);
  if(space.bavail*space.bsize<file.bytes-size())plain('There is not enough free space on drive '+dir.slice(0,2)+'.');
  const quiet=o.quiet??60000,pause=o.pause??2000;
  let failures=0,best=size(),status;
  for(;;){
    o.signal?.throwIfAborted();
    const had=size();
    if(had===file.bytes)break;
    // Only silence ends a slow download, not its length.
    const stall=new AbortController();
    let clock=setTimeout(()=>stall.abort(),quiet);
    const signal=o.signal?AbortSignal.any([stall.signal,o.signal]):stall.signal;
    try{
      const got=await open(file,had,o,signal);
      if(got.again){drop();throw Error('start again')}
      let bytes=got.from;
      const count=new Transform({transform(chunk,_,cb){
        bytes+=chunk.length;
        if(bytes>file.bytes)return cb(Object.assign(Error('The download is larger than it should be, so setup deleted it. Try again later.'),{plain:true,broken:true}));
        clearTimeout(clock);clock=setTimeout(()=>stall.abort(),quiet);
        progress(bytes);cb(null,chunk);
      }});
      const output=fs.createWriteStream(part,{flags:got.from?'a':had?'w':fs.existsSync(part)?'w':'wx'});
      const closed=new Promise(resolve=>output.once('close',resolve));
      try{await pipeline(Readable.from(got.response.body),count,output,{signal})}
      finally{output.destroy();await closed}
      if(size()<file.bytes)throw Error('ended early');
    }catch(e){
      if(o.signal?.aborted||e.broken){drop();throw e}
      if(e.plain)throw e;
      if(e.code==='ENOSPC')plain('There is not enough free space on drive '+dir.slice(0,2)+'.');
      if(['EFBIG','EINVAL','EIO'].includes(e.code)&&file.bytes>=4294967295)plain('This drive can\'t hold a file of this size. Choose a drive formatted as NTFS.');
      if(['EPERM','EACCES','EBUSY','EROFS'].includes(e.code))plain('Setup may not write to '+dir+'. Choose another folder.');
      status=e.status;
      // Only more than ever before counts as progress, so that a confused server can't keep setup busy forever.
      failures=size()>best?1:failures+1;best=Math.max(best,size());
      if(failures>=(o.tries??5))plain(status?'The website is busy (answer '+status+'). Try again later.':size()?'The connection broke. Try again, and setup continues where it stopped.':'The download couldn\'t start. Check your internet connection, then try again.');
      await new Promise(r=>setTimeout(r,pause*failures));
    }finally{clearTimeout(clock)}
  }
  if(await hash(part)!==file.sha256){drop();plain('The download was damaged, so setup deleted it. Try again.')}
  o.signal?.throwIfAborted();directory(dir,false);
  publish(part,target);
  return true;
}
module.exports={real,folders,models,validate,lookup,directory,local,download,checkedFile,hash,safeRelative,partOf,dropPart,plain,gone};
