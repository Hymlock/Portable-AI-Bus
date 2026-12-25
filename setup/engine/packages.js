'use strict';
const path=require('node:path'),fs=require('node:fs');
const {items}=require('./catalog');
const {isFile}=require('./detect');
const {folder}=require('./receipts');
const {directory,download}=require('./downloads');

function fail(reason){throw Object.assign(new Error(reason),{plain:true})}
async function invoke(pc,o,cmd,args,add={},accepted=[0]){
  o.signal?.throwIfAborted();
  if(!cmd)fail('The required program was not found.');
  const r=await (o.run||require('./detect').run)(cmd,args,{signal:o.signal,env:{...pc.runtime.env,...add}});
  if(!accepted.includes(r.code))fail('The program returned error '+Number(r.code)+'.');
}
function system(pc,name){return path.join(pc.runtime.env.SystemRoot||'C:\\Windows','System32',name)}
// Exact sizes and SHASUMS256.txt from https://nodejs.org/dist/v22.24.0/
const msi={
  x64:[31768576,'ae552acceba3ea52df6bfd8be366d25acda0e50f18eebedb3e391dd374bafae7'],
  arm64:[27889664,'3e1b0f23927232a1e3d47ac5efe7e679056ba7ee3a56a2608f7e13db4f3d9478']
};
async function nodeMsi(pc,o,remove,progress){
  const arch=process.arch;
  if(!msi[arch])fail('Open the official page for this computer.');
  const [bytes,sha256]=msi[arch],to='node-v22.24.0-'+arch+'.msi',url='https://nodejs.org/dist/v22.24.0/'+to;
  const root=directory(path.join(folder(o),'cache'));
  const fresh=await download({bytes,sha256,to,url},root,o,n=>progress(n,bytes));
  const msiFile=path.join(root,to);
  try{
    await invoke(pc,o,system(pc,'msiexec.exe'),[remove?'/x':'/i',msiFile,'/passive','/norestart'],{},[0,3010]);
  }finally{
    if(fresh&&await require('./downloads').checkedFile(msiFile,bytes,sha256))fs.unlinkSync(msiFile);
  }
}
function npmPath(pc){return path.join(pc.runtime.env.APPDATA,'npm')}
async function change(id,pc,o,remove,progress,method){
  const item=items.get(id),winget=pc.runtime.paths['winget.exe']?.path;
  if(id==='node'&&(remove?method==='msi':!winget)){
    await nodeMsi(pc,o,remove,progress);return 'msi';
  }
  if(item.how.startsWith('@')||id==='electron'){
    const node=pc.have.node?.path;
    if(!node)fail('Install Node.js first.');
    const prefix=directory(npmPath(pc),!remove);
    if(!remove&&[path.join(prefix,'node_modules',item.how),...['','.cmd','.ps1','.exe'].map(x=>path.join(prefix,id+x))].some(f=>fs.lstatSync(f,{throwIfNoEntry:false})))
      fail('An existing command or package needs to be checked first.');
    await invoke(pc,o,node,[path.join(path.dirname(node),'node_modules/npm/bin/npm-cli.js'),remove?'uninstall':'install','--global','--prefix',prefix,'--registry=https://registry.npmjs.org/','--no-audit','--no-fund',item.how]);
    return 'npm';
  }
  if(id==='ext'){
    const code=pc.have.code?.path;
    if(!code||!isFile(code)||(!remove&&(!path.isAbsolute(o.assets?.vsix||'')||!isFile(o.assets.vsix))))fail('VS Code and the supplied extension are required.');
    await invoke(pc,o,code,[path.join(path.dirname(code),'resources/app/out/cli.js'),...(remove?['--uninstall-extension','local-dev.portable-ai-bus']:['--install-extension',o.assets.vsix,'--force'])],{ELECTRON_RUN_AS_NODE:'1'});
    return 'vsix';
  }
  if(!winget)fail('Windows Package Manager is unavailable so use the official page.');
  if(!/^[\w-]+\.[\w.-]+$/.test(item.how))fail('Use the official page for this program.');
  const args=[remove?'uninstall':'install','--id',item.how,'-e','--source','winget','--silent','--disable-interactivity'];
  if(!remove)args.push('--no-upgrade');
  if(!remove&&id==='msvc')args.push('--override','--wait --passive --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended');
  await invoke(pc,o,winget,args);
  return 'winget';
}
module.exports={change,invoke,fail,system,npmPath};
