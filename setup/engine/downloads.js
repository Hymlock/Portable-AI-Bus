'use strict';
const fs=require('node:fs'), path=require('node:path'),crypto=require('node:crypto');
const {Readable,Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {items}=require('./catalog');
const LIST='https://raw.githubusercontent.com/Hymlock/Portable-AI-Bus/main/setup/models.json';
const HF='https://huggingface.co/';
const digest=/^[a-f0-9]{64}$/;
const bad=msg=>{throw Error(msg)};
const clean=s=>typeof s==='string'&&s.trim()&&s.length<512&&!/[\x00-\x1f<>]/.test(s);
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
function local(p){
  if(typeof p!=='string'||!path.isAbsolute(p)||/^[\\/]{2}|[\0\r\n]/.test(p)||p===path.parse(p).root)bad('Choose a local folder.');
  const full=path.resolve(p);if(full===path.parse(full).root||process.platform==='win32'&&!/^[a-z]:\\/i.test(full))bad('Choose a subfolder.');return full;
}
// Refuse links and junctions before creating children. Never replace a user's existing file.
function directory(p,create=true){
  const full=local(p),root=path.parse(full).root;
  let current=root;
  for(const part of full.slice(root.length).split(path.sep)){
    current=path.join(current,part);
    if(process.platform==='win32'&&(/:|[. ]$/.test(part)))bad('Invalid Windows folder.');
    let st=fs.lstatSync(current,{throwIfNoEntry:false});
    if(!st&&create){fs.mkdirSync(current);st=fs.lstatSync(current)}
    if(!st?.isDirectory()||st.isSymbolicLink())bad('Folder is missing or redirected.');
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
async function download(file,root,o,progress){
  const target=path.join(local(root),safeRelative(file.to));
  const dir=directory(path.dirname(target));
  if(fs.lstatSync(target,{throwIfNoEntry:false})){
    if(await checkedFile(target,file.bytes,file.sha256)){progress(file.bytes);return false}
    bad('A different file already exists. Nothing was overwritten.');
  }
  const space=fs.statfsSync(dir);
  if(space.bavail*space.bsize<file.bytes)bad('There is not enough free space.');
  const signal=timeout(o.signal,4*3600000);
  const allowed=file.url.startsWith(HF)?['huggingface.co','cdn-lfs.huggingface.co','cdn-lfs.hf.co','cas-bridge.xethub.hf.co','us.aws.cdn.hf.co','cdn-lfs-us-1.hf.co']:['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com','dl.google.com','nodejs.org'];
  let url=new URL(file.url),response;
  for(let i=0;i<6;i++){
    if(url.protocol!=='https:'||!allowed.includes(url.host)||url.username||url.password)bad('Unexpected download host.');
    response=await (o.fetch||fetch)(url.href,{redirect:'manual',signal});
    if(response.status<300||response.status>=400)break;
    await response.body?.cancel?.();
    url=new URL(response.headers.get('location'),url);
  }
  if(!response.ok||response.redirected||!response.body)bad('Download failed. Check the connection and the official page.');
  const tmp=path.join(dir,'.pab-'+crypto.randomUUID()+'.part');
  let bytes=0;
  const sum=crypto.createHash('sha256');
  const count=new Transform({transform(chunk,_,cb){
    bytes+=chunk.length;
    if(bytes>file.bytes)return cb(Error('Download exceeds its listed size.'));
    sum.update(chunk);progress(bytes);cb(null,chunk);
  }});
  const output=fs.createWriteStream(tmp,{flags:'wx'});
  const closed=new Promise(resolve=>output.once('close',resolve));
  try{
    await pipeline(Readable.from(response.body),count,output,{signal});
    if(bytes!==file.bytes||sum.digest('hex')!==file.sha256)bad('Download size or checksum did not match.');
    signal.throwIfAborted();directory(dir,false);
    fs.linkSync(tmp,target);
    return true;
  }finally{output.destroy();await closed;if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
}
module.exports={models,validate,lookup,directory,local,download,checkedFile,hash,safeRelative};
