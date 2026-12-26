'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {folder,snapshot,same}=require('./receipts');
const {isFile}=require('./detect');
const {directory,download,folders,gone}=require('./downloads');
const {invoke,system,fail,FINE:ANY}=require('./packages');
const hearing=[
  ['config.json',2227,'f3bc3821e9fc76a27bae538e11ae5b677dcdd352b4600429ce7951d398569aeb'],
  ['tokenizer.json',2128466,'929c5252409436dce1b38a75d1abbcb5e132d170d8e324e4e04ed915fa2d22df'],
  ['vocabulary.txt',422309,'ff77588746d3a2595d32ab5b69ffd7b95ce2441ac57533cb66fc3eb575a115cf'],
  ['model.bin',145216508,'2a166925539a16005f14ff328359f9b9adb9dc4fb631bb3b227526862e93e2ef']
];
const addons=[
  // GPL-3.0 LICENSE.txt, LICENSE.txt and LICENSE respectively. Keep the entire source and notices.
  ['Comfy-Org/ComfyUI-Manager','84cabe99f46bec114a5cf205fa1431ab0b56d4eb'],
  ['ltdrdata/ComfyUI-Impact-Pack','05383c9237dc675b6754277928ff5716ae6fb4c5'],
  ['Kosinkadink/ComfyUI-VideoHelperSuite','079c7abc852394afeec2f516696b13372e23fb35'],
  // MIT LICENSE, Jordan Thompson.
  ['WASasquatch/was-node-suite-comfyui','23e1d4ad741c9cb36f2479b604658a7680447478']
];
// A system file is missing, or an old one ended the program. Python writes these words in English on every Windows.
// The numbers: a library, an entry in it or its start is missing, and the crash that a too old runtime causes.
const native=e=>[0xC0000135,0xC0000139,0xC0000142,0xC0000005].includes(e.code)||/Could not find module '[^'\r\n]*\.dll'|\[WinError (126|127|1114)\]|DLL load failed while importing/.test(e.said||'')&&!/\[WinError (5|193)\]/.test(e.said);
const words=e=>{const line=String(e.said||'').trim().split(/\r?\n/).pop().trim().slice(0,200);return 'It was installed, but it doesn\'t start.'+(line?' Python says: '+line:' '+e.message)};
// Tries what was just installed. A new Windows lacks Microsoft's Visual C++ runtime, and an old one can be too old for it.
async function tryOut(pc,o,python,args){
  try{return await invoke(pc,o,python,args)}catch(e){if(e.code===undefined)throw e;if(!native(e))fail(words(e))}
  const winget=pc.runtime.paths['winget.exe']?.path,page='It needs Microsoft\'s Visual C++ runtime. Install it from https://aka.ms/vs/17/release/vc_redist.x64.exe, then try again.';
  if(!winget)fail(page);
  // The user accepted the licenses on the review page. Other programs use this runtime too, so setup never removes it.
  await invoke(pc,o,winget,['install','--id','Microsoft.VCRedist.2015+.x64','-e','--source','winget','--silent','--disable-interactivity','--accept-source-agreements','--accept-package-agreements'],{},ANY);
  try{await invoke(pc,o,python,args)}catch(e){if(e.code===undefined)throw e;fail(native(e)&&e.code!==0xC0000005?words(e)+' '+page:words(e))}
}
async function checkout(pc,o,root,repo,sha,history=false){
  const git=pc.have.git?.path;
  if(!isFile(git))fail('Install Git first.');
  const run=args=>invoke(pc,o,git,['-C',root,...args],{GIT_TERMINAL_PROMPT:'0'});
  await run(['init','--quiet']);
  if(history){
    // vcpkg resolves older baseline and port tree objects. Fetch the pinned commit with its history, not the moving tip.
    await run(['remote','add','origin','https://github.com/'+repo+'.git']);
    await run(['fetch','origin',sha]);
  }else await run(['fetch','--depth=1','https://github.com/'+repo+'.git',sha]);
  await run(['checkout','--detach',sha]);
}
// Sizes and checksums as GitHub shows them for release v0.50.0.
const editions={
  nvidia:[1970315900,'ee186ed7678eba4ce4afde6c1d4c0ff8eff708043fa7bf926c2bdb28e7b59f1d','run_nvidia_gpu.bat'],
  amd:[1587621825,'e225d57f159956f0625d7118ce92f6a370e01d71751b7440c55cb3ed8baf7563','run_amd_gpu.bat'],
  intel:[1403003776,'85404bb9242ed73f56c0eef7eb67f766433632744ecd93bfbb4789f6a146bbc7','run_intel_gpu.bat']
};
const nvidia=gpu=>/nvidia|geforce|quadro|rtx|gtx/i.test(gpu?.name||'');
const edition=gpu=>/\b(amd|radeon)\b/i.test(gpu?.name||'')?'amd':/\barc\b/i.test(gpu?.name||'')?'intel':'nvidia';
async function comfy(root,pc,o,progress){
  const kind=edition(pc.gpu),[bytes,sha256]=editions[kind];
  const to='ComfyUI_windows_portable_'+kind+'.7z',archive=path.join(root,to);
  await download({to,bytes,sha256,url:'https://github.com/Comfy-Org/ComfyUI/releases/download/v0.50.0/'+to},root,o,n=>progress(n,bytes));
  const tar=system(pc,'tar.exe');
  try{await invoke(pc,o,tar,['-xf',archive,'-C',root])}
  catch{fail('Windows couldn\'t unpack ComfyUI. Some versions of Windows 10 can\'t do this. Open the official page and unpack it with 7-Zip.')}
  fs.unlinkSync(archive);
  const base=path.join(root,'ComfyUI_windows_portable'),python=path.join(base,'python_embeded/python.exe');
  const app=directory(path.join(base,'ComfyUI'),false),nodes=directory(path.join(app,'custom_nodes'),false);
  if(!isFile(python)||!isFile(path.join(app,'main.py')))fail('The portable program could not be found.');
  for(const [repo,sha] of addons){
    const dir=path.join(nodes,repo.split('/')[1]);
    if(repo.endsWith('-Manager')&&(isFile(path.join(dir,'__init__.py'))||fs.readdirSync(path.join(base,'python_embeded/Lib/site-packages')).some(n=>/^comfyui_manager/i.test(n))))continue;
    fs.mkdirSync(dir);
    await checkout(pc,o,dir,repo,sha);
    const requirements=path.join(dir,'requirements.txt');
    if(isFile(requirements))await invoke(pc,o,python,['-s','-m','pip','install','--no-input','-r',requirements]);
  }
  await tryOut(pc,o,python,['-s','-c','import torch']);
  // Without a fitting card the maker's start file stops with an error.
  if(kind==='nvidia'&&!nvidia(pc.gpu)&&!fs.existsSync(path.join(base,'run_cpu.bat')))fs.writeFileSync(path.join(base,'run_cpu.bat'),'@echo off\r\ncd /d "%~dp0"\r\n.\\python_embeded\\python.exe -s ComfyUI\\main.py --cpu --windows-standalone-build\r\npause\r\n',{flag:'wx'});
  fs.writeFileSync(path.join(app,'extra_model_paths.yaml'),'bus:\n  base_path: '+JSON.stringify(o.modelDir)+'\n'+folders.map(p=>'  '+p+': '+p).join('\n')+'\n',{flag:'wx'});
}
/** Whether this ComfyUI already looks for models in that folder. */
function connected(have,modelDir){
  if(have.how!=='portable')return false;
  try{return fs.readFileSync(path.join(path.dirname(have.path),'extra_model_paths.yaml'),'utf8').includes(JSON.stringify(modelDir))}catch{return false}
}
const place=(key,o,pc)=>key==='hear'?path.join(pc.have.voice.path,'models'):key==='comfy'?path.join(directory(o.modelDir),'PAB-ComfyUI'):path.join(folder(o),key);
/**
 * ComfyUI and the C++ libraries are put together under a name of their own and get their real name when they are complete.
 * So nothing that somebody saves in the finished folder is ever taken for setup's. Joint voice can't be moved, and lies in setup's own data folder.
 */
const STAGED=['comfy','sky','vcpkg'],workName=id=>'PAB-'+id.slice(0,7);
/** Gives a complete tool its real name. The note of it is already written. */
async function settle(rec,o){
  for(let n=0;fs.lstatSync(rec.from,{throwIfNoEntry:false});n++){
    try{fs.rmdirSync(rec.root)}catch{/* it isn't there */}
    if(fs.lstatSync(rec.root,{throwIfNoEntry:false}))fail('There are already files in '+rec.root+', and setup leaves them alone. Move this folder away, then try again.');
    try{fs.renameSync(rec.from,rec.root)}catch(e){
      // A virus scanner often looks at new files first.
      if(n>=20)fail('Setup can\'t finish '+rec.root+', because a file in '+rec.from+' is in use. Close other programs, then try again.');
      await new Promise(r=>setTimeout(r,o.pause??1000));
    }
  }
  delete rec.from;
}
/** While setup works in a folder, this file shows since when and until when. It lies beside setup's own list. */
const beat=(rec,o)=>path.join(folder(o),'making-'+rec.id+'.time');
/**
 * Takes away what an unfinished install left in a folder that setup itself had made.
 * Whatever got there or changed after setup stopped isn't setup's and stays. Returns what stays.
 */
async function clear(rec,o){
  const base=folder(o),fine=STAGED.includes(rec.key)?path.basename(rec.root)===workName(String(rec.id)):[path.join(base,'voice'),path.join(base,'voice','models')].some(p=>same(p,rec.root));
  const st=fs.lstatSync(rec.root,{throwIfNoEntry:false}),sign=/^[0-9a-f-]{36}$/.test(rec.id)&&beat(rec,o);
  if(!st){if(sign)gone(sign);return []}
  if(!fine||!sign||!st.isDirectory()||st.isSymbolicLink())fail('Setup can\'t tell whether everything in '+rec.root+' is its own, so it left this folder alone. Remove it yourself if you don\'t need it.');
  directory(rec.root,false);
  // The time of the last change to a file, its name included. No program can set it to an earlier one.
  const until=(fs.statSync(sign,{throwIfNoEntry:false})?.mtimeMs??0)+2500;
  let busy='';
  async function visit(dir){
    for(const ent of await fs.promises.readdir(dir,{withFileTypes:true})){
      const file=path.join(dir,ent.name),at=await fs.promises.lstat(file).catch(()=>null);
      if(at?.isDirectory())await visit(file);
      else if(at?.isFile()&&at.ctimeMs<=until){
        for(let n=0;;n++)try{
          if(!(at.mode&0o200))fs.chmodSync(file,0o666);
          fs.unlinkSync(file);break;
        }catch(e){if(e.code==='ENOENT')break;if(n>=3){busy||=file;break}await new Promise(r=>setTimeout(r,o.pause??400))}
      }
    }
    try{fs.rmdirSync(dir)}catch{/* something stays in it */}
  }
  await visit(rec.root);
  if(busy)fail('An unfinished install couldn\'t be cleaned up, because this file is in use: '+busy+'. Close other programs, then try again.');
  gone(sign);
  return fs.existsSync(rec.root)?[rec.root]:[];
}
async function installTree(key,pc,o,progress,tx,id){
  // Everything that can be known before is checked before the first file is written.
  if(key==='hear'&&!pc.have.voice)fail('Install joint voice first.');
  if(['comfy','sky','vcpkg'].includes(key)&&!isFile(pc.have.git?.path))fail('Install Git first.');
  if(key==='comfy'&&process.arch!=='x64')fail('Open the official page for the edition for this computer.');
  const root=place(key,o,pc),parent=directory(path.dirname(root));
  if(key==='comfy'){
    if(root.length>75)fail('This folder\'s path is too long for ComfyUI. Choose a shorter one, such as D:\\AI Models.');
    const space=fs.statfsSync(parent);
    if(space.bavail*space.bsize<10e9)fail('ComfyUI needs about 10 GB on drive '+root.slice(0,2)+' while it is set up. Make room or choose another drive.');
  }
  for(const [other,list] of Object.entries(tx.state.tools))for(const old of list.filter(r=>r.kind==='making'&&r.key===key)){await clear(old,o);tx.drop(other,old)}
  if(fs.lstatSync(root,{throwIfNoEntry:false})){
    let empty=false;try{empty=!fs.readdirSync(root).length}catch{}
    if(!empty)fail('There are already files in '+root+', and setup leaves them alone. Move this folder away, then try again.');
  }
  // Noted before the folder exists, so that a power cut leaves nothing that setup doesn't know.
  const id0=randomUUID(),work=STAGED.includes(key)?path.join(parent,workName(id0)):root,making={kind:'making',key,root:work,id:id0},sign=beat(making,o);
  fs.writeFileSync(sign,'',{flag:'wx'});
  const rec=tx.record(id,making),clock=setInterval(()=>{const now=new Date();fs.utimes(sign,now,now,()=>{})},1000);
  try{
    if(work!==root&&fs.lstatSync(work,{throwIfNoEntry:false}))fail('Try again.');
    directory(work);
    if(key==='voice'){
      await invoke(pc,o,pc.have.python.path,['-m','venv',root]);
      const python=path.join(root,'Scripts/python.exe');
      await invoke(pc,o,python,['-m','pip','install','--no-input','faster-whisper']);
      await tryOut(pc,o,python,['-c','import onnxruntime; from faster_whisper import WhisperModel']);
      // detect() counts the voice only with this file, so a broken install is never taken for a finished one.
      fs.writeFileSync(path.join(root,'setup-ready.txt'),'Portable AI Bus Setup installed joint voice here and tried it.\nDon\'t keep files of your own in this folder.\n');
    }else if(key==='hear'){
      let done=0;
      const total=hearing.reduce((n,f)=>n+f[1],0);
      for(const [to,bytes,sha256] of hearing){
        await download({to,bytes,sha256,url:'https://huggingface.co/Systran/faster-whisper-base.en/resolve/3d3d5dee26484f91867d81cb899cfcf72b96be6c/'+to},root,o,n=>progress(done+n,total));
        done+=bytes;
      }
    }else if(key==='comfy')await comfy(work,pc,o,progress);
    else if(key==='sky')await checkout(pc,o,work,'CharmedBaryon/CommonLibSSE-NG','b93280e832f263dbef44e44cbe2936622a02f91a');
    else if(key==='vcpkg'){
      await checkout(pc,o,work,'microsoft/vcpkg','93b43bed9b476f9a4d0b49137cb3f419073f2dfe',true);
      // What bootstrap-vcpkg.bat does, but without a command line that trips over an & in the user's name.
      await invoke(pc,o,system(pc,'WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(work,'scripts/bootstrap.ps1'),'-disableMetrics']);
    }
    const done=await snapshot(work);
    clearInterval(clock);
    if(fs.existsSync(root)&&work!==root&&fs.readdirSync(root).length)fail('There are already files in '+root+', and setup leaves them alone. Move this folder away, then try again.');
    delete rec.id;Object.assign(rec,done,{key,root},work===root?{}:{from:work});tx.save();gone(sign);
    if(rec.from){await settle(rec,o);tx.save()}
  }catch(e){
    // Half a tool is no use. The next try starts afresh.
    clearInterval(clock);
    if(rec.kind!=='making')throw e;
    const now=new Date();fs.utimesSync(sign,now,now);
    await clear(rec,o);tx.drop(id,rec);
    throw e;
  }
}
module.exports={installTree,settle,clear,connected,edition};
