'use strict';
const path=require('node:path'),fs=require('node:fs');
const {items}=require('./catalog');
const {isFile,json}=require('./detect');
const {folder}=require('./receipts');
const {directory,download,real}=require('./downloads');

function fail(reason,more){throw Object.assign(new Error(reason),{plain:true,...more})}
// https://learn.microsoft.com/windows/package-manager/winget/returncodes
const RESTART=[0x8A150109,0x8A15010B],PRESENT=[0x8A150061,0x8A15002B,0x8A15010D,0x8A15010E];
const WINGET={
  0x8A150102:'Another installation is running. Wait until it is finished, then try again.',
  0x8A150101:'The program is open. Close it, then try again.',
  0x8A150103:'A file of this program is in use. Close it, then try again.',
  0x8A150105:'The drive is full.',
  0x8A150106:'There is not enough memory. Close some programs, then try again.',
  0x8A150107:'There was no internet connection. Check it, then try again.',
  0x8A15010C:'The installation was cancelled.',
  0x8A15010A:'Windows has to restart first. Restart it, then try again.',
  0x8A15010F:'Your organization doesn\'t allow this program.',
  0x8A150111:'The program is in use by another one. Close it, then try again.',
  0x8A150113:'This version of Windows can\'t run it.',
  0x8A150008:'The download didn\'t work. Check your internet connection, then try again.',
  0x8A150011:'The download was damaged. Try again.',
  0x8A150014:'Windows Package Manager doesn\'t know this program right now. Open the official page.',
  0x8A15003A:'Your organization doesn\'t allow this.',
  1602:'The installation was cancelled.',1223:'The installation was cancelled.',
  1618:'Another installation is running. Wait until it is finished, then try again.'
};
const explain=code=>WINGET[code>>>0]||'Its own installer stopped with number '+(code>>>0>65535?'0x'+(code>>>0).toString(16).toUpperCase():code)+'. Open the official page.';
async function invoke(pc,o,cmd,args,add={},accepted=[0]){
  o.signal?.throwIfAborted();
  if(!cmd)fail('The required program was not found.');
  // A program that has started may finish. Ending it here would leave its own installer running on its own.
  let r;
  try{r=await (o.run||require('./detect').run)(cmd,args,{env:{...pc.runtime.env,...add},timeout:4*3600000})}
  catch(e){if(e.plain)throw e;fail(e.killed?path.basename(cmd)+' took too long and was ended.':'Setup couldn\'t start '+path.basename(cmd)+'. A virus scanner may have stopped it.')}
  if(!accepted.includes(r.code>>>0))fail(explain(r.code),{code:r.code>>>0,said:String(r.stderr||'').slice(-4000)});
  return r.code>>>0;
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
    return await invoke(pc,o,system(pc,'msiexec.exe'),[remove?'/x':'/i',msiFile,'/passive','/norestart'],{},[0,3010,1641]);
  }finally{
    if(fresh&&await require('./downloads').checkedFile(msiFile,bytes,sha256))fs.unlinkSync(msiFile);
  }
}
function npmPath(pc){return path.join(real(pc.runtime.env.APPDATA),'npm')}
/** VS Code keeps its command in a folder that is named after the version. Its own code.cmd says which. */
function codeCli(code){
  const dir=path.dirname(code);
  try{
    const m=/"%~dp0\.\.\\((?:[0-9a-f]+\\)?resources\\app\\out\\cli\.js)"/i.exec(fs.readFileSync(path.join(dir,'bin/code.cmd'),'utf8'));
    if(m&&isFile(path.join(dir,m[1])))return path.join(dir,m[1]);
  }catch{/* an older layout */}
  const old=path.join(dir,'resources/app/out/cli.js');
  if(!isFile(old))fail('Setup can\'t find the command of VS Code. In VS Code, open Extensions, choose "Install from VSIX" and take the file from the bus\'s download page.');
  return old;
}
async function change(id,pc,o,remove,progress,method){
  const item=items.get(id),winget=pc.runtime.paths['winget.exe']?.path;
  if(id==='node'&&(remove?method==='msi':!winget)){
    return await nodeMsi(pc,o,remove,progress)?'msi, restart':'msi';
  }
  if(item.how.startsWith('@')||id==='electron'){
    const node=pc.have.node?.path;
    if(!node)fail('Install Node.js first.');
    const prefix=directory(npmPath(pc),!remove),npm=path.join(path.dirname(node),'node_modules/npm'),cli=path.join(npm,'bin/npm-cli.js');
    if(!isFile(cli))fail('Setup can\'t find npm beside Node.js in '+path.dirname(node)+'. Open the official page to install this one yourself.');
    const there=json(path.join(prefix,'node_modules',item.how,'package.json'))?.name===item.how,command=['','.cmd','.ps1','.exe'].map(x=>path.join(prefix,id+x)).find(f=>fs.lstatSync(f,{throwIfNoEntry:false}));
    // A package that is there but can't start is put in place again.
    if(!remove&&!there&&command)fail('There is already a command that setup doesn\'t know: '+command+'. Move it away, then try again.');
    // From version 12 on, npm runs a package's own setup step only if it is named here.
    const allow=!remove&&parseInt(json(path.join(npm,'package.json'))?.version,10)>=12?['--allow-scripts='+item.how]:[];
    await invoke(pc,o,node,[cli,remove?'uninstall':'install','--global','--prefix',prefix,'--registry=https://registry.npmjs.org/','--no-audit','--no-fund',...allow,...(there&&!remove?['--force']:[]),item.how]);
    // It was the user's before, so it stays the user's.
    return there&&!remove?'repaired':'npm';
  }
  if(id==='ext'){
    const code=pc.have.code?.path;
    if(!code||!isFile(code)||(!remove&&(!path.isAbsolute(o.assets?.vsix||'')||!isFile(o.assets.vsix))))fail('VS Code and the supplied extension are required.');
    await invoke(pc,o,code,[codeCli(code),...(remove?['--uninstall-extension','local-dev.portable-ai-bus']:['--install-extension',o.assets.vsix,'--force'])],{ELECTRON_RUN_AS_NODE:'1'});
    return 'vsix';
  }
  if(!winget)fail('Windows Package Manager is missing on this computer. Open the official page to install this one yourself.');
  if(!/^[\w-]+\.[\w.-]+$/.test(item.how))fail('Use the official page for this program.');
  const args=[remove?'uninstall':'install','--id',item.how,'-e','--source','winget','--silent','--disable-interactivity','--accept-source-agreements'];
  // The user accepted the licenses on the review page.
  if(!remove)args.push('--accept-package-agreements','--no-upgrade');
  // Python's own tests and manual are two more packages that some computers check for minutes.
  if(!remove&&id==='python')args.push('--custom','Include_test=0 Include_doc=0');
  if(!remove&&id==='msvc')args.push('--override','--wait --passive --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended');
  const code=await invoke(pc,o,winget,args,{},[0,...RESTART,...(remove?[]:PRESENT)]);
  return RESTART.includes(code)?'winget, restart':PRESENT.includes(code)?'present':'winget';
}
module.exports={change,invoke,fail,system,npmPath,FINE:[0,...RESTART,...PRESENT]};
