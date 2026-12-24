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
