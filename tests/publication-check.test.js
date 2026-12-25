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
  const token=['gh','s_','legacyFixtureTokenq7RkZ2vNf9Xb'].join('');
  const result=scratch(t,token+'\n');
  assert.equal(result.status,1);assert.match(result.stderr,/GitHub token/);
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
const W = 'q7RkZ2vNf9XbT4mLw8HsJd3YcPg6UaEe5KtVrBn1QxMi0CoSyGhDzFuAlIpOjWq7'; // 64 letters and digits
const H = '9f3c1ab87e52d046c8b1f7a93e60d25b48c7e19fa2d350b6';                 // 48 hex digits
const D = '7302918465';
const EXAMPLES = [
  ['Anthropic key or sign-in token', 'sk-ant' + '-api03-' + W + W.slice(0, 29) + 'AA'],
  ['Anthropic key or sign-in token', 'sk-ant' + '-oat01-' + W + W.slice(0, 29) + 'AA'],
  ['OpenAI key', 'sk-' + W.slice(0, 20) + 'T3Blbk' + 'FJ' + W.slice(20, 40)],
  ['OpenAI key', 'sk-' + 'proj-' + W + 'T3Blbk' + 'FJ' + W],
  ['xAI key', 'xai' + '-' + W + W.slice(0, 16)],
  ['Google API key', 'AI' + 'za' + W.slice(0, 35)],
  ['Google API key', 'AQ' + '.Ab' + W.slice(0, 48)],
  ['Mistral key', 'MISTRAL_API_KEY' + '=' + W.slice(0, 32)],
  ['Groq key', 'gsk' + '_' + W.slice(0, 52)],
  ['Hugging Face token', 'hf' + '_' + W.slice(0, 34)],
  ['Replicate token', 'r8' + '_' + W.slice(0, 37)],
  ['ElevenLabs key', 'sk' + '_' + H],
  ...['p', 'o', 'u', 's', 'r'].map((k) => ['GitHub token', 'gh' + k + '_' + W.slice(0, 36)]),
  ['GitHub fine-grained token', 'github' + '_pat_' + W.slice(0, 22) + '_' + W.slice(0, 59)],
  ['npm token', 'npm' + '_' + W.slice(0, 36)],
  ['PyPI token', 'pypi' + '-AgEIcHlwaS5vcmc' + W + W],
  ['Slack token', 'xox' + 'b-' + D + '-' + D + '-' + W.slice(0, 24)],
  ['Slack token', 'xa' + 'pp-1-A' + D + '-' + D + '-' + H],
  ['Slack webhook', 'https://hooks.slack' + '.com/services/T' + D + '/B' + D + '/' + W.slice(0, 24)],
  ['Discord bot token', Buffer.from(D + '46810357').toString('base64') + '.' + W.slice(0, 6) + '.' + W.slice(0, 38)],
  ['Discord webhook', 'https://discord' + '.com/api/webhooks/' + D + '46810357/' + W + 'a1b2'],
  ['Telegram bot token', D + ':' + 'AA' + W.slice(0, 33)],
  ['Stripe secret key', 'sk' + '_live_' + W.slice(0, 24)],
  ['AWS key ID', 'AK' + 'IA' + 'Q7RZ2VNF6XBT4MLW'],
  ['AWS secret key', 'aws_secret_access_key' + ' = ' + W.slice(0, 40)],
  ['Azure storage key', 'Account' + 'Key=' + W + W.slice(0, 22) + '=='],
  ['private key block', '-----BEGIN ' + 'ENCRYPTED PRIVATE KEY-----\n' + W],
  ['database address with password', 'postgres' + '://app:' + W.slice(0, 12) + '@' + 'db.internal/main'],
  ['sign-in in an npm or pip file', '//registry.example/:_auth' + 'Token=' + W.slice(0, 36)],
  ['bus token', 'pab1' + '.codex.' + W.slice(0, 43)]
];
test('each usual key is found under its name and never printed',t=>{
  const result=check(t,Object.fromEntries(EXAMPLES.map(([,key],i)=>['f'+String(i).padStart(2,'0')+'.txt','value = "'+key+'"\n'])));
  assert.equal(result.status,1);
  EXAMPLES.forEach(([name,key],i)=>{
    const part=result.stderr.split('  f'+String(i).padStart(2,'0')+'.txt')[1]?.split(/\n  f/)[0]??'';
    assert.ok(part.includes('['+name+']'),name+' was not found: '+part);
    assert.ok(!result.stderr.includes(key.split('\n')[0])||name==='private key block',name+' was printed');
  });
});

test('invented keys in a guide pass, and one never hides a real one behind it',t=>{
  const real=EXAMPLES[0][1],fake='sk-ant'+'-api03-'+'x'.repeat(60);
  assert.equal(check(t,{'a.md':fake+' postgres'+'://app:password@localhost/db AK'+'IAIOSFODNN7EXAMPLE\n'}).status,0);
  assert.equal(check(t,{'a.md':fake+' '+real+'\n'}).status,1);
  assert.equal(check(t,{'.env':'A=1\n'}).status,1);
  assert.equal(check(t,{'.env.example':'A=1\n'}).status,0);
});

test('nothing gets past the check by its place, its name or its kind of text',t=>{
  const key=EXAMPLES[0][1]+'\n';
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

test('a key that was taken out again is found in the older commits',t=>{
  const git=(root,...a)=>cp.execFileSync('git',['-c','user.name=t','-c','user.email='+['t','example.invalid'].join('@'),...a],{cwd:root,encoding:'utf8'}).trim();
  let start;
  const before=root=>{
    git(root,'commit','-qm','start');start=git(root,'rev-parse','HEAD');
    for(const text of [EXAMPLES[0][1],'clean']){fs.writeFileSync(path.join(root,'a.txt'),text);git(root,'commit','-qam','c');}
    git(root,'tag','start',start);
  };
  assert.equal(check(t,{'a.txt':'x'},{before}).status,0);
  const found=check(t,{'a.txt':'x'},{before,args:['--since','start']});
  assert.equal(found.status,1);assert.match(found.stderr,/a\.txt \(version/);
  assert.equal(check(t,{'a.txt':'x'},{before,args:['--since','nothing-here']}).status,2);
});

test('a repair that is only staged does not hide what is committed',t=>{
  const before=root=>{
    cp.execFileSync('git',['-c','user.name=t','-c','user.email='+['t','example.invalid'].join('@'),'commit','-qm','c'],{cwd:root});
    fs.writeFileSync(path.join(root,'a.txt'),'clean');cp.execFileSync('git',['add','a.txt'],{cwd:root});
  };
  const found=check(t,{'a.txt':EXAMPLES[0][1]},{before});
  assert.equal(found.status,1);assert.match(found.stderr,/a\.txt \(as committed\)/);
  assert.equal(check(t,{'a.txt':EXAMPLES[0][1]},{before,args:['--staged']}).status,0);
});
