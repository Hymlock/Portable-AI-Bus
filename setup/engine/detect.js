'use strict';
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {execFile}=require('node:child_process');
const {folder,read}=require('./receipts');
const {real}=require('./downloads');
const {items,kits}=require('./catalog');
function run(cmd,args,{signal,env=process.env,timeout=4*3600000}={}) {
  return new Promise((resolve,reject)=>{
    execFile(cmd,args,{signal,env,windowsHide:true,timeout,maxBuffer:64*1024*1024},(err,stdout,stderr)=>{
      if(err && typeof err.code!=='number')return reject(err);
      resolve({code:err?.code||0,stdout,stderr});
    });
  });
}
const ps = String.raw`[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$ErrorActionPreference='SilentlyContinue'
$env:Path=@([Environment]::GetEnvironmentVariable('Path','Machine'),[Environment]::GetEnvironmentVariable('Path','User'),$env:Path) -join ';'
$cards=@(Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\*' | Where-Object {$_.'HardwareInformation.qwMemorySize'} | ForEach-Object {
 $v=$_.'HardwareInformation.qwMemorySize'
 if($v -is [byte[]]){$v=[BitConverter]::ToUInt64($v,0)}
 [pscustomobject]@{name=$_.DriverDesc;gb=[math]::Round($v/1GB,2)}
})
$smi=Get-Command nvidia-smi.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if($smi){
 $nv=@(& $smi.Source --query-gpu=name,memory.total --format=csv,noheader,nounits | ForEach-Object {
  if($_ -match '^(.+),\s*(\d+)$'){[pscustomobject]@{name=$Matches[1];gb=[math]::Round([double]$Matches[2]/1024,2)}}
 })
 if($nv.Count){$cards=$nv}
}
$drives=@{}
[IO.DriveInfo]::GetDrives() | Where-Object {$_.DriveType -eq 'Fixed' -and $_.IsReady} | ForEach-Object {$drives[$_.Name.Substring(0,1)]=@{freeGb=[math]::Floor($_.AvailableFreeSpace/1e9)}}
$paths=@{}
foreach($n in ($env:PAB_NAMES -split ';')){
 $f=Get-Command $n -CommandType Application | Select-Object -First 1
 if($f){$paths[$n]=@{path=$f.Source;version=[string]$f.Version}}
}
$finder=Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Microsoft Visual Studio\Installer\vswhere.exe'
if(!$paths['cl.exe'] -and (Test-Path -LiteralPath $finder)){
 $compiler=& $finder -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -find 'VC\Tools\MSVC\*\bin\Hostx64\x64\cl.exe' | Select-Object -First 1
 if($compiler){$paths['cl.exe']=@{path=$compiler;version=(Get-Item -LiteralPath $compiler).VersionInfo.FileVersion}}
}
$pythons=@(Get-ItemProperty 'HKCU:\Software\Python\PythonCore\*\InstallPath','HKLM:\Software\Python\PythonCore\*\InstallPath' | Where-Object {$_.ExecutablePath -and (Test-Path -LiteralPath $_.ExecutablePath)} | ForEach-Object {
 [pscustomobject]@{path=$_.ExecutablePath;version=(Get-Item -LiteralPath $_.ExecutablePath).VersionInfo.ProductVersion}
})
$apps=@(Get-AppxPackage | Where-Object {$_.Name -match 'OpenAI|Anthropic|GrokAI|xAI\.Grok'} | Select-Object Name,InstallLocation,Version)
$installed=@(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' | Where-Object {$_.DisplayName} | Select-Object DisplayName,DisplayVersion,InstallLocation)
@{windows=[Environment]::OSVersion.Version.ToString();drives=$drives;cards=$cards;paths=$paths;apps=$apps;pythons=$pythons;installed=$installed;path=$env:Path} | ConvertTo-Json -Depth 5 -Compress`;
const display={node:/^Node\.js\b/i,code:/^Microsoft Visual Studio Code\b/i,git:/^Git( version [\d.]+)?$/i,gh:/^GitHub CLI\b/i,
  aud:/^Audacity\b/i,blend:/^Blender\b/i,lms:/^LM Studio\b/i,comfy:/^ComfyUI\b/i,nsis:/^(Nullsoft Install System|NSIS)\b/i,cmake:/^CMake\b/i,
  jdk:/^Eclipse Temurin JDK (with Hotspot )?(1[7-9]|[2-9]\d)\./i};
const isFile=f=>{try{return fs.statSync(f).isFile()}catch{return false}};
// npm leaves a small text file with this name if it skipped the step that brings the real program.
const isExe=f=>{try{const fd=fs.openSync(f,'r'),b=Buffer.alloc(2);try{fs.readSync(fd,b,0,2,0)}finally{fs.closeSync(fd)}return b.toString('latin1')==='MZ'}catch{return false}};
const json=f=>{try{return JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''))}catch{return null}};
async function detect(o={}) {
  const env=o.env||process.env,home=env.USERPROFILE||os.homedir();
  const have={},cpu=os.cpus()[0]?.model||os.arch(),ramGb=Math.round(os.totalmem()/2**30);
  const names=[...items.values()].map(t=>t.exe).filter(Boolean).concat(['winget.exe','npm.cmd','code.cmd','claude.cmd','codex.cmd','grok.cmd']);
  let facts=o.inventory;
  if(!facts && (process.platform==='win32'||o.run)){
    const cmd=path.win32.join(env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    try{
      const r=await (o.run||run)(cmd,['-NoProfile','-NonInteractive','-Command',ps],{env:{...env,PAB_NAMES:names.join(';')},timeout:90000});
      facts=JSON.parse(r.stdout.replace(/^\uFEFF/,''));
    }catch{throw Object.assign(Error('Windows didn\'t answer the question which programs are installed. Try again in a moment.'),{plain:true})}
  }
  facts ||= {};
  const put=(id,version,file,how)=>{if(!have[id])have[id]={version:String(version||''),path:file||'',how}};
  const usable=v=>/^3\.1[0-4]\./.test(String(v)+'.');
  for(const t of items.values()){
    const found=facts.paths?.[t.exe];
    if(t.id==='jdk'&&!(parseInt(found?.version,10)>=17)||t.id==='python'&&!usable(found?.version))continue;
    if(found && !(t.id==='codex'&&/cmd$/i.test(found.path)) && !(t.id==='python'&&/WindowsApps/i.test(found.path)))put(t.id,found.version,found.path,/WindowsApps/i.test(found.path)?'Store':'PATH');
  }
  const py=[facts.pythons||[]].flat().filter(p=>usable(p.version)).sort((a,b)=>/^3\.12/.test(b.version)-/^3\.12/.test(a.version))[0];
  if(py)put('python',py.version,py.path,'registry');
  // The bus looks for Grok here first.
  const grok=path.join(env.GROK_HOME||path.join(home,'.grok'),'bin/grok.exe');
  const codeShim=facts.paths?.['code.cmd']?.path;
  if(codeShim){
    const exe=path.resolve(path.dirname(codeShim),'../Code.exe');
    if(isFile(exe))put('code','',exe,'PATH');
  }
  for(const id of ['claude','codex','grok','electron','bus']){
    const name=id==='bus'?'portable-ai-bus':items.get(id).how;
    // The bus itself starts only assistants that are in this folder or have an .exe on the PATH.
    const mine=env.APPDATA&&path.join(real(env.APPDATA),'npm');
    for(const dir of [mine,...(id==='bus'?[facts.paths?.['npm.cmd']&&path.dirname(facts.paths['npm.cmd'].path)]:[])].filter(Boolean)){
      const pkg=path.join(dir,'node_modules',name,'package.json'),p=json(pkg);
      if(p?.name!==name)continue;
      let entry=typeof p.bin==='string'?p.bin:p.bin?.[id];
      if(id==='codex'){
        if(have.codex)continue;
        const base=path.dirname(path.dirname(pkg));
        let bin;try{bin=fs.readdirSync(base,{recursive:true}).find(f=>/^codex/i.test(f)&&path.basename(f)==='codex.exe')}catch{}
        if(bin)put(id,p.version,path.join(base,bin),'npm');
      }else if(id==='claude'?isExe(path.join(path.dirname(pkg),'bin/claude.exe')):id==='grok'?isExe(grok):id==='bus'||(entry&&isFile(path.resolve(path.dirname(pkg),entry))&&isFile(path.join(dir,id+'.cmd')))){
        have[id]={version:p.version,path:pkg,how:'npm'};
      }
      if(have[id])break;
    }
  }
  for(const app of facts.apps||[]){
    if(app.Name!=='OpenAI.Codex'||!app.InstallLocation)continue;
    const exe=path.join(app.InstallLocation,'app/resources/codex.exe');
    if(isFile(exe)&&have.codex?.path===exe)have.codex={path:exe,version:app.Version,how:'Store'};
  }
  const ext=path.join(home,'.vscode','extensions');
  let folders=[];try{folders=fs.readdirSync(ext,{withFileTypes:true})}catch{}
  // VS Code takes a removed extension off this list at once, but deletes its folder only later.
  const listed=json(path.join(ext,'extensions.json')),entries=Array.isArray(listed)&&listed.map(e=>{const id=e?.identifier?.id,dir=e?.relativeLocation||path.posix.basename(String(e?.location?.path||''));return /^[\w-]+\.[\w.-]+$/.test(id)&&/^[^\\/:*?"<>|\s][^\\/:*?"<>|]*$/.test(dir)&&!/^\.+$/.test(dir)?(id+'|'+dir).toLowerCase():''});
  // Only a list that can be read completely says that something is gone.
  const known=entries&&entries.every(Boolean)&&entries;
  for(const folder of folders){
    const file=path.join(ext,folder.name,'package.json'),p=json(file);
    if(!p||known&&!known.includes((p.publisher+'.'+p.name+'|'+folder.name).toLowerCase()))continue;
    const id=({'openai.chatgpt':'codex','anthropic.claude-code':'claude','xai.grok':'grok','local-dev.portable-ai-bus':'ext'})[(p.publisher+'.'+p.name).toLowerCase()];
    if(id==='ext')put(id,p.version,file,'VS Code');
    if(id==='codex')for(const arch of [process.arch==='arm64'?'windows-aarch64':'windows-x86_64','windows-x86_64','']){
      const exe=path.join(path.dirname(file),'bin',arch,'codex.exe');
      if(isFile(exe))put(id,p.version,exe,'VS Code');
    }
  }
  for(const app of facts.installed||[])for(const [id,re] of Object.entries(display))
    if(id!=='node'&&re.test(app.DisplayName)){
      const exe=app.InstallLocation&&items.get(id).exe&&path.join(app.InstallLocation,id==='jdk'?'bin':'',items.get(id).exe);
      put(id,app.DisplayVersion,isFile(exe)?exe:app.InstallLocation,'Installed apps');
    }
  for(const [id,file] of Object.entries({code:'Microsoft VS Code/Code.exe',lms:'LM Studio/LM Studio.exe',comfy:'ComfyUI/ComfyUI.exe'})){
    const f=path.join(env.LOCALAPPDATA||home,'Programs',file);
    if(isFile(f))put(id,'',f,'desktop');
  }
  const androidSdk=env.ANDROID_HOME||env.ANDROID_SDK_ROOT||path.join(env.LOCALAPPDATA||path.join(home,'AppData/Local'),'Android/Sdk');
  for(const [id,dir] of [['vcpkg',env.VCPKG_ROOT],['sdk',androidSdk],['sky',env.CommonLibSSEPath]]){
    if(!dir)continue;
    const f=path.join(dir,({vcpkg:'vcpkg.exe',sdk:'cmdline-tools/latest/bin/sdkmanager.bat',sky:'include/RE/Skyrim.h'})[id]);
    if(isFile(f))put(id,'',f,'folder');
  }
  if(isExe(grok))put('grok','',grok,'folder');
  if(have.node&&!(parseInt(have.node.version,10)>=22))delete have.node;
  const root=folder(o),voice=path.join(root,'voice'),python=path.join(voice,'Scripts/python.exe'),models=path.join(voice,'models');
  if(isFile(python)&&isFile(path.join(voice,'setup-ready.txt'))&&isFile(path.join(voice,'Lib/site-packages/faster_whisper/__init__.py'))){
    have.voice={path:voice,python,models,how:'venv',version:fs.readdirSync(path.join(voice,'Lib/site-packages')).find(n=>n.startsWith('faster_whisper-'))?.slice(15).split('.dist-info')[0]||''};
    if(['model.bin','config.json','tokenizer.json','vocabulary.txt'].every(f=>isFile(path.join(models,f))))put('hear','base.en',models,'whisper');
  }
  for(const [id,file] of [['sky','sky/include/RE/Skyrim.h'],['vcpkg','vcpkg/vcpkg.exe']]){
    const p=path.join(root,file);if(isFile(p))put(id,'',p,'folder');
  }
  let owned;try{owned=read(o).tools.comfy?.find(r=>r.kind==='tree')?.root}catch{}
  if(owned||o.modelDir){
    const p=path.join(owned||path.join(o.modelDir,'PAB-ComfyUI'),'ComfyUI_windows_portable/ComfyUI/main.py');
    if(isFile(p)&&isFile(path.join(path.dirname(p),'extra_model_paths.yaml'))){
      put('comfy','0.50.0',p,'portable');
      const base=path.dirname(path.dirname(p)),all=fs.readdirSync(base);
      let start=all.find(n=>/^run_(nvidia|amd|intel)_gpu\.bat$/.test(n));
      // Without a fitting card, ComfyUI starts only this way.
      if(start==='run_nvidia_gpu.bat'&&!(facts.cards||[]).some(c=>/nvidia|geforce|quadro|rtx|gtx/i.test(c.name))&&all.includes('run_cpu.bat'))start='run_cpu.bat';
      if(start&&have.comfy.path===p)have.comfy.start=path.join(base,start);
    }
  }
  if(have.comfy)for(const id of ['pic','vid','snd'])put(id,have.comfy.version,have.comfy.path,'workflow');
  for(const [id,parts] of Object.entries(kits))if(parts.every(k=>have[k]))put(id,'',have[parts[0]].path,'kit');
  const gpu=(facts.cards||[]).sort((a,b)=>b.gb-a.gb)[0]||null;
  const existingNode=!!facts.paths?.['node.exe']||(facts.installed||[]).some(a=>display.node.test(a.DisplayName));
  const result={windows:facts.windows||false,cpu,ramGb,gpu,drives:facts.drives||{},have,androidSdk,oldNode:!have.node&&existingNode};
  const fresh={...env};for(const k in fresh)if(k.toUpperCase()==='PATH')delete fresh[k];
  fresh.PATH=facts.path||env.PATH||env.Path||'';
  Object.defineProperty(result,'runtime',{value:{env:fresh,existingNode,paths:facts.paths||{}}});
  return result;
}
module.exports={detect,run,isFile,isExe,json};
