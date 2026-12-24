#!/usr/bin/env node
'use strict';
// Read-only deployment receipt checker. Never changes the mailbox, runtime, or toolchains.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const CORE = ['harness.js','mailbox.js','worker-client.js','evidence.js','capabilities.js','jobs.js','outcome-eval.js'];
const SHA = /^[0-9a-f]{64}$/i;
const COMMIT = /^[0-9a-f]{40}$/i;
function contained(root, relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\\') || relative.startsWith('/') || relative.includes(':') || relative.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('unsafe manifest path');
  const target = path.resolve(root, ...relative.split('/'));
  const realRoot = fs.realpathSync(root);
  const realTarget = fs.realpathSync(target);
  const within = path.relative(realRoot, realTarget);
  if (!within || within.startsWith('..'+path.sep) || within === '..' || path.isAbsolute(within)) throw new Error('manifest path escapes root');
  if (!fs.statSync(realTarget).isFile()) throw new Error('not a file');
  return realTarget;
}
function digest(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
function verifyOverlay(root, expectedCommit, options={}) {
  if (!COMMIT.test(expectedCommit ?? '')) throw new Error('expected full commit SHA is required');
  const project = fs.realpathSync(path.resolve(root));
  const bus = path.resolve(project,'.ai-bus');
  if (fs.realpathSync(bus) !== bus) throw new Error('redirected bus directory');
  const bin = path.join(bus,'bin');
  if (fs.realpathSync(bin) !== bin) throw new Error('redirected bin directory');
  const manifestPath = contained(bus,'bin/bin-manifest.json');
  const m = JSON.parse(fs.readFileSync(manifestPath,'utf8'));
  if (!COMMIT.test(m.commit ?? '') || m.commit.toLowerCase() !== expectedCommit.toLowerCase() || m.dirty !== false) throw new Error('manifest provenance mismatch or dirty build');
  if (!m.files || typeof m.files !== 'object' || Array.isArray(m.files)) throw new Error('invalid manifest file map');
  const failures = [];
  for (const name of options.required ?? CORE) if (!Object.hasOwn(m.files,name)) failures.push({file:name,reason:'missing required entry'});
  for (const [file, hash] of Object.entries(m.files)) {
    try {
      if (typeof hash !== 'string' || !SHA.test(hash)) throw new Error('invalid SHA-256');
      // Explicit scripts map, if installed, is validated separately below; paths never escape bin.
      if (digest(contained(bin,file)) !== hash.toLowerCase()) throw new Error('hash mismatch');
    } catch (err) { failures.push({file,reason:err.message}); }
  }
  if (m.scripts !== undefined) {
    const scriptDir=path.join(bus,'scripts');
    if (fs.realpathSync(scriptDir)!==scriptDir) throw new Error('redirected script directory');
    if (!m.scripts || typeof m.scripts !== 'object' || Array.isArray(m.scripts)) throw new Error('invalid scripts map');
    for (const [file,hash] of Object.entries(m.scripts)) {
      try {
        if (typeof hash !== 'string' || !SHA.test(hash)) throw new Error('invalid SHA-256');
        if (digest(contained(path.join(bus,'scripts'),file)) !== hash.toLowerCase()) throw new Error('hash mismatch');
      } catch (err) { failures.push({file:'scripts/'+file,reason:err.message}); }
    }
  }
  return {commit:m.commit,checked:Object.keys(m.files).length+Object.keys(m.scripts??{}).length,ok:failures.length===0,failures};
}
function main(argv) {
  if (argv.length!==4 || argv[0]!=='--root' || argv[2]!=='--commit') throw new Error('usage: node scripts/overlay-verify.js --root <project> --commit <full SHA>');
  const result=verifyOverlay(argv[1],argv[3]);
  console.log(JSON.stringify(result,null,2));
  if(!result.ok)process.exitCode=1;
}
if(require.main===module)try{main(process.argv.slice(2));}catch(err){console.error('overlay-verify: '+err.message);process.exitCode=1;}
module.exports={verifyOverlay,CORE};

