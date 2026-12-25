'use strict';
const fs=require('node:fs'),path=require('node:path');
const {folder,snapshot}=require('./receipts');
const {isFile}=require('./detect');
const {directory,download}=require('./downloads');
const {invoke,system,fail}=require('./packages');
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
async function checkout(pc,o,root,repo,sha){
  const git=pc.have.git?.path;
  if(!isFile(git))fail('Install Git first.');
  const run=args=>invoke(pc,o,git,['-C',root,...args],{GIT_TERMINAL_PROMPT:'0'});
  await run(['init','--quiet']);
  await run(['fetch','--depth=1','https://github.com/'+repo+'.git',sha]);
  await run(['checkout','--detach',sha]);
}
async function comfy(root,pc,o,progress){
  const to='ComfyUI_windows_portable_nvidia.7z',archive=path.join(root,to),bytes=1970315900;
  await download({to,bytes,url:'https://github.com/Comfy-Org/ComfyUI/releases/download/v0.50.0/'+to,
    sha256:'ee186ed7678eba4ce4afde6c1d4c0ff8eff708043fa7bf926c2bdb28e7b59f1d'},root,o,n=>progress(n,bytes));
  const tar=system(pc,'tar.exe');
  await invoke(pc,o,tar,['-xf',archive,'-C',root]);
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
  const paths=['checkpoints','diffusion_models','text_encoders','vae','clip_vision','loras','audio_encoders'];
  fs.writeFileSync(path.join(app,'extra_model_paths.yaml'),'bus:\n  base_path: '+JSON.stringify(o.modelDir)+'\n'+paths.map(p=>'  '+p+': '+p).join('\n')+'\n',{flag:'wx'});
}
async function installTree(key,pc,o,progress,record){
  let root=path.join(folder(o),key);
  if(key==='hear'){
    if(!pc.have.voice)fail('Install joint voice first.');
    root=pc.have.voice.models;
  }
  if(key==='comfy'){
    if(!/nvidia/i.test(pc.gpu?.name)||process.arch!=='x64')fail('Use the official page for the edition for your graphics card.');
    if(!pc.have.git)fail('Install Git for the ComfyUI add-ons first.');
    root=path.join(directory(o.modelDir),'PAB-ComfyUI');
  }
  directory(path.dirname(root),false);
  if(fs.lstatSync(root,{throwIfNoEntry:false}))fail('The destination already exists and was left alone.');
  fs.mkdirSync(root);
  try{
    if(key==='voice'){
      await invoke(pc,o,pc.have.python.path,['-m','venv',root]);
      const python=path.join(root,'Scripts/python.exe');
      await invoke(pc,o,python,['-m','pip','install','--no-input','faster-whisper']);
      await invoke(pc,o,python,['-c','from faster_whisper import WhisperModel']);
    }else if(key==='hear'){
      let done=0;
      const total=hearing.reduce((n,f)=>n+f[1],0);
      for(const [to,bytes,sha256] of hearing){
        await download({to,bytes,sha256,url:'https://huggingface.co/Systran/faster-whisper-base.en/resolve/3d3d5dee26484f91867d81cb899cfcf72b96be6c/'+to},root,o,n=>progress(done+n,total));
        done+=bytes;
      }
    }else if(key==='comfy')await comfy(root,pc,o,progress);
    else if(key==='sky')await checkout(pc,o,root,'CharmedBaryon/CommonLibSSE-NG','b93280e832f263dbef44e44cbe2936622a02f91a');
    else if(key==='vcpkg'){
      await checkout(pc,o,root,'microsoft/vcpkg','93b43bed9b476f9a4d0b49137cb3f419073f2dfe');
      await invoke(pc,o,system(pc,'WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',"& (Join-Path $env:PAB_DIR 'bootstrap-vcpkg.bat') -disableMetrics; exit $LASTEXITCODE"],{PAB_DIR:root});
    }
  }finally{record({...await snapshot(root),key})}
}
module.exports={installTree};
