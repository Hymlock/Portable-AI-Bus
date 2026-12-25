const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const cp=require('node:child_process');
const test=require('node:test');
const scanner=path.resolve(__dirname,'../scripts/publication-check.js');

function scratch(t,contents){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pab-publication-check-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  cp.execFileSync('git',['init','--quiet'],{cwd:root});
  fs.writeFileSync(path.join(root,'fixture.txt'),contents);
  cp.execFileSync('git',['add','fixture.txt'],{cwd:root});
  return cp.spawnSync(process.execPath,[scanner],{cwd:root,encoding:'utf8'});
}

test('stateless GitHub App token is detected without printing the fixture or a credential-bearing line',t=>{
  // Synthetic shape only, assembled at runtime so this checked-in regression
  // is not itself a credential-like source hit.
  const token=['gh','s_12345_','eyJhbGciOiJSUzI1NiJ9','.',
    'eyJmaXh0dXJlIjp0cnVlfQ','.','c2lnbmF0dXJl'].join('');
  // The email rule also hits this line; neither finding may reveal the token.
  const result=scratch(t,'fixture opaque value '+token+' literal '+['reader','fixture.invalid'].join('@')+'\n');
  assert.equal(result.status,1);
  assert.match(result.stderr,/stateless GitHub App token/);
  assert.match(result.stderr,/credential-like line redacted/);
  assert.ok(!result.stderr.includes(token)&&!result.stdout.includes(token));
  assert.ok(!result.stderr.includes('fixture opaque value'));
});

test('legacy API token remains detected and redacted, format documentation remains clean',t=>{
  const token=['gh','s_','legacyFixtureToken0000000'].join('');
  const result=scratch(t,token+'\n');
  assert.equal(result.status,1);assert.match(result.stderr,/bearer or api token/);
  assert.ok(!result.stderr.includes(token));
  const docs=scratch(t,'Shape: '+'ghs_APPID_JWT'+'; no credential material.\n');
  assert.equal(docs.status,0);
});

/** A project with these files in Git. The check runs in `from`. */
function check(t,files,{from='.',args=[],before}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pab-publication-check-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  cp.execFileSync('git',['init','--quiet'],{cwd:root});
  for(const [name,content] of Object.entries(files)){fs.mkdirSync(path.dirname(path.join(root,name)),{recursive:true});fs.writeFileSync(path.join(root,name),content);}
  cp.execFileSync('git',['add','-A'],{cwd:root});
  before?.(root);
  return cp.spawnSync(process.execPath,[scanner,...args],{cwd:path.join(root,from),encoding:'utf8'});
}
// Put together only while the test runs, so that no scanner reports this file.
const fill=n=>'aB3'.repeat(40).slice(0,n);
const keys={
  Anthropic:['sk-','ant-api03-',fill(90)],OpenAI:['sk-','proj-',fill(60)],xAI:['xa','i-',fill(80)],Google:['AI','za',fill(35)],
  'GitHub fine-grained':['github','_pat_',fill(82)],'GitHub user':['gh','u_',fill(36)],npm:['np','m_',fill(36)],PyPI:['py','pi-',fill(100)],
  'Hugging Face':['h','f_',fill(34)],Slack:['xo','xb-',fill(40)],Stripe:['sk','_live_',fill(24)],AWS:['AK','IA','ABCDEFGHIJ234567'],
  bus:['pa','b1.',fill(40)],database:['postgres','://app:',fill(12),'@db.internal/x'],PEM:['-----BEGIN ','ENCRYPTED PRIVATE ','KEY-----']
};
for(const [name,parts] of Object.entries(keys))test('the usual keys are found and not printed: '+name,t=>{
  const key=parts.join(''),result=check(t,{'a.txt':'value = "'+key+'"\n'});
  assert.equal(result.status,1,result.stdout);assert.ok(!(result.stdout+result.stderr).includes(key));
});

test('nothing gets past the check by its place, its name or its kind of text',t=>{
  const key=keys.Anthropic.join('')+'\n';
  const cases={
    'UTF-16 as PowerShell writes it':[{'log.txt':Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(key,'utf16le')])}],
    'started in a subfolder':[{'a.txt':key,'sub/b.txt':'x'},{from:'sub'}],
    'started in a subfolder with --staged':[{'a.txt':key,'sub/b.txt':'x'},{from:'sub',args:['--staged']}],
    'a name with an accent':[{'M\u00fcller notes.txt':key}],
    'taken out in the folder, but still in Git':[{'a.txt':key},{before:root=>fs.writeFileSync(path.join(root,'a.txt'),'clean')}],
    'an ordinary Windows path':[{'a.txt':['D:','Somebody','secret.txt'].join(String.fromCharCode(92))}]
  };
  for(const [name,args] of Object.entries(cases))assert.equal(check(t,...args).status,1,name);
});

test('ordinary text passes, and a file without text is named',t=>{
  const result=check(t,{'a.md':'time 12:30, d:not a path, https://example.com/a, 3a7bd3e2360a3d29eea436fcfb7e44c735d117c4, sk-short\n','p.bin':Buffer.from([1,0,2])});
  assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/NOT checked.*p\.bin/);assert.match(result.stdout,/Older commits were not checked/);
});
