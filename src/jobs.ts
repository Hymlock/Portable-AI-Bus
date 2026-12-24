import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { credentialWorkspaceKey } from './workspace-key';

type State = 'queued' | 'running' | 'held' | 'succeeded' | 'failed' | 'cancelled';
type Terminal = 'succeeded' | 'failed' | 'cancelled' | 'held';
type JobSpec = { id: string; resources?: string[]; dependencies?: string[]; kind?: string };
type Entry = {
  workspace: string; id: string; kind: string; resources: string[]; dependencies: string[];
  state: State; createdAt: number; updatedAt: number; token?: string; deadline?: number;
  evidence?: string; checkpoints: { at: number; evidence: string }[];
};
type Database = { version: 1; jobs: Entry[] };
type PublicEntry = Omit<Entry, 'token'> & { stale: boolean };
type Options = { directory?: string; now?: () => number };
const MAX_JOBS = 10_000;
const MAX_LEASE = 25 * 60 * 60_000;
const MAX_CHECKPOINTS = 100;
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,99}$/;
const resourcePattern = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;
const tokenPattern = /^[a-zA-Z0-9_-]{16,100}$/;
const states: State[] = ['queued','running','held','succeeded','failed','cancelled'];

function name(s: unknown, label: string): string {
  if (typeof s !== 'string' || !idPattern.test(s)) throw new Error('Invalid ' + label);
  return s;
}
function sortedUnique(s: unknown, pattern: RegExp, label: string): string[] {
  if (!Array.isArray(s) || s.length > 64 || s.some(x => typeof x !== 'string' || !pattern.test(x))) throw new Error('Invalid ' + label);
  return [...new Set(s)].sort();
}
function evidence(s: unknown): string {
  if (typeof s !== 'string' || !s.trim() || s.length > 1000 || /[\0\r\n]/.test(s)) throw new Error('Evidence/checkpoint must be a bounded nonempty reference');
  return s;
}
function validToken(s: unknown): string {
  if (typeof s !== 'string' || !tokenPattern.test(s)) throw new Error('Invalid lease token (use a fresh random ID)');
  return s;
}
function lease(s: number) {
  if (!Number.isSafeInteger(s) || s < 1000 || s > MAX_LEASE) throw new Error('Lease duration must be 1000..' + MAX_LEASE + 'ms');
  return s;
}
function missing(error: unknown) { return (error as NodeJS.ErrnoException)?.code === 'ENOENT'; }
function sleep(ms: number) { return new Promise(resolve => setTimeout(resolve, ms)); }

/**
 * Local operator reservation ledger. One ledger per OS user, shared by independent
 * bus roots. It is not a sandbox: only commands that opt in can be coordinated.
 * A stale lease never releases a resource, because child/remote render work can
 * outlive the process that submitted it. Recovery requires explicit evidence.
 */
export class JobRegistry {
  readonly workspace: string;
  readonly directory: string;
  private readonly now: () => number;
  constructor(root: string, options: Options = {}) {
    this.workspace = credentialWorkspaceKey(root);
    this.directory = path.resolve(options.directory ?? path.join(os.homedir(), '.portable-ai-bus', 'jobs-v1'));
    this.now = options.now ?? Date.now;
  }
  private public(j: Entry): PublicEntry {
    const { token: _private, ...safe } = j;
    return { ...safe, stale: (j.state === 'running' && (j.deadline ?? 0) <= this.now()) || j.state === 'held' };
  }
  private find(db: Database, id: string): Entry {
    const j = db.jobs.find(x => x.workspace === this.workspace && x.id === name(id, 'job ID'));
    if (!j) throw new Error('Unknown job: ' + id);
    return j;
  }
  private specification(spec: JobSpec) {
    const id = name(spec.id, 'job ID');
    const resources = sortedUnique(spec.resources ?? [], resourcePattern, 'resource names (lowercase only)');
    const dependencies = sortedUnique(spec.dependencies ?? [], idPattern, 'dependency IDs');
    if (dependencies.includes(id)) throw new Error('Job cannot depend on itself');
    return { id, resources, dependencies, kind: name(spec.kind ?? 'external', 'job kind') };
  }
  private add(db: Database, spec: JobSpec) {
    const s = this.specification(spec);
    const existing = db.jobs.find(j => j.workspace === this.workspace && j.id === s.id);
    if (existing) {
      if (JSON.stringify([existing.kind, existing.resources, existing.dependencies]) !== JSON.stringify([s.kind,s.resources,s.dependencies])) {
        throw new Error('Job ID already exists with a different immutable specification');
      }
      return { j: existing, created: false };
    }
    // Dependencies must be declared first, preserving an acyclic graph by construction.
    s.dependencies.forEach(id => this.find(db, id));
    if (db.jobs.length >= MAX_JOBS) throw new Error('Registry job limit reached; preserve evidence and have an operator archive the ledger');
    const time = this.now();
    const j: Entry = { workspace: this.workspace, ...s, state: 'queued', createdAt: time, updatedAt: time, checkpoints: [] };
    db.jobs.push(j);
    return { j, created: true };
  }
  private launch(db: Database, j: Entry, token: string, duration: number) {
    validToken(token); lease(duration);
    if (j.state === 'running' && j.token === token && (j.deadline ?? 0) > this.now()) return { acquired: false, job: this.public(j) };
    if (j.state !== 'queued') throw new Error('Job cannot be acquired in state ' + j.state);
    for (const dependency of j.dependencies) {
      if (this.find(db, dependency).state !== 'succeeded') throw new Error('Dependency not succeeded: ' + dependency);
    }
    for (const other of db.jobs) {
      if (other.state !== 'running' && other.state !== 'held') continue;
      const conflict = j.resources.find(r => other.resources.includes(r));
      if (conflict) throw new Error('Resource busy: ' + conflict + ' (' + other.workspace + '/' + other.id + ')');
    }
    j.state = 'running'; j.token = token; j.updatedAt = this.now(); j.deadline = j.updatedAt + duration;
    return { acquired: true, job: this.public(j) };
  }
  private owned(db: Database, id: string, token: string) {
    const j = this.find(db, id);
    if (j.state !== 'running' || j.token !== validToken(token)) throw new Error('Job is not running under this token');
    if ((j.deadline ?? 0) <= this.now()) throw new Error('Job lease is stale; reconcile actual work with operator recovery');
    return j;
  }
  async enqueue(spec: JobSpec) { return this.transact(db => this.public(this.add(db, spec).j)); }
  async reserve(spec: JobSpec, token: string, duration: number) {
    return this.transact(db => this.launch(db, this.add(db, spec).j, token, duration));
  }
  async start(id: string, token: string, duration: number) {
    return this.transact(db => this.launch(db, this.find(db, id), token, duration));
  }
  async heartbeat(id: string, token: string, duration: number) {
    lease(duration);
    return this.transact(db => {
      const j = this.owned(db, id, token);
      j.updatedAt = this.now(); j.deadline = j.updatedAt + duration;
      return this.public(j);
    });
  }
  async checkpoint(id: string, token: string, reference: string) {
    const ref = evidence(reference);
    return this.transact(db => {
      const j = this.owned(db, id, token);
      if (j.checkpoints.some(c => c.evidence === ref)) return this.public(j);
      if (j.checkpoints.length >= MAX_CHECKPOINTS) throw new Error('Job checkpoint limit reached');
      j.updatedAt = this.now();
      j.checkpoints.push({ at: j.updatedAt, evidence: ref });
      return this.public(j);
    });
  }
  async finish(id: string, token: string, state: Terminal, reference: string) {
    const ref = evidence(reference);
    if (!['succeeded','failed','cancelled','held'].includes(state)) throw new Error('Invalid finish state');
    return this.transact(db => {
      const previous = this.find(db,id);
      // Completion retry is harmless. It must not start another process.
      if (previous.state === state && previous.token === validToken(token) && previous.evidence === ref) return this.public(previous);
      const j = this.owned(db,id,token);
      j.state = state; j.evidence = ref; j.updatedAt = this.now();
      return this.public(j);
    });
  }
  async recover(id: string, state: 'failed' | 'cancelled' | 'succeeded', reference: string) {
    const ref = evidence(reference);
    if (!['failed','cancelled','succeeded'].includes(state)) throw new Error('Recovery must resolve to a terminal state');
    return this.transact(db => {
      const j = this.find(db, id);
      if (j.state === state && j.evidence === ref) return this.public(j);
      if (j.state !== 'held' && !(j.state === 'running' && (j.deadline ?? 0) <= this.now())) {
        throw new Error('Recovery requires held/stale work; do not release a live reservation');
      }
      j.updatedAt = this.now(); j.state = state; j.evidence = ref;
      delete j.token;
      return this.public(j);
    });
  }
  async list(all = false) {
    return this.transact(db => db.jobs.filter(j => all || j.workspace === this.workspace).map(j => this.public(j)), false);
  }

  private async transact<T>(fn: (db: Database) => T, write = true): Promise<T> {
    const directory = this.directory;
    await fs.mkdir(directory,{recursive:true,mode:0o700});
    const dirParent = await fs.lstat(path.dirname(directory));
    if (!dirParent.isDirectory() || dirParent.isSymbolicLink()) throw new Error('Unsafe registry parent directory');
    const dirStat = await fs.lstat(directory);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) throw new Error('Unsafe registry directory');
    const lock = path.join(directory,'registry.lock');
    const owner = path.join(directory,'owner-'+process.pid+'-'+randomUUID()+'.tmp');
    // Hard-link a fully written owner record atomically; no empty lock window.
    await fs.writeFile(owner, JSON.stringify({pid: process.pid, createdAt: Date.now()}), {flag:'wx',mode:0o600});
    let acquired = false;
    try {
      const until = Date.now()+10_000;
      for (;;) {
        try { await fs.link(owner,lock); acquired = true; break; }
        catch(err) {
          if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
          if (Date.now() >= until) throw new Error('Registry lock not released; inspect owner PID and reconcile manually; never steal it');
          await sleep(30);
        }
      }
      const file = path.join(directory,'registry.json');
      // Sibling marker survives loss of registry.json or even the registry directory.
      // Written and flushed BEFORE initial state publication while holding the lock.
      const marker = directory+'.initialized';
      const markerContent = 'portable-ai-bus job registry v1\n';
      let established = false;
      try {
        const st=await fs.lstat(marker);
        if (!st.isFile() || st.isSymbolicLink() || st.size !== Buffer.byteLength(markerContent) ||
            await fs.readFile(marker,'utf8') !== markerContent) throw new Error('Invalid registry initialization marker; reconcile manually');
        established=true;
      } catch(err) { if (!missing(err)) throw err; }
      let db: Database = {version:1,jobs:[]};
      let hasState=false;
      try {
        const st = await fs.lstat(file);
        if (!st.isFile() || st.isSymbolicLink() || st.size > 32 * 1024 * 1024) throw new Error('Unsafe registry state');
        db = JSON.parse(await fs.readFile(file,'utf8'));
        this.verify(db);
        hasState=true;
      } catch(err) { if (!missing(err)) throw err; }
      if (established && !hasState) throw new Error('Established registry state missing; restore/reconcile, do not reset reservations');
      if (!established && hasState) throw new Error('Registry initialization marker missing; reconcile state manually before use');
      const result = fn(db);
      if (write) {
        this.verify(db);
        if (!established) {
          const mark = await fs.open(marker,'wx',0o600);
          try { await mark.writeFile(markerContent); await mark.sync(); } finally { await mark.close(); }
          // POSIX durable metadata boundary; Windows directory handles cannot
          // reliably be fsynced by Node, so retain the flushed marker.
          if (process.platform !== 'win32') {
            const parent = await fs.open(path.dirname(marker),'r');
            try { await parent.sync(); } finally { await parent.close(); }
          }
        }
        const tmp = path.join(directory,'registry-'+randomUUID()+'.tmp');
        const fh = await fs.open(tmp,'wx',0o600);
        try { await fh.writeFile(JSON.stringify(db)+'\n'); await fh.sync(); } finally { await fh.close(); }
        // fs.rename is atomic; retry Windows sharing violations within a bounded window.
        try {
          const until = Date.now()+2000;
          for (;;) {
            try { await fs.rename(tmp,file); break; }
            catch(err) {
              if (!['EPERM','EACCES','EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '') || Date.now()>=until) throw err;
              await sleep(30);
            }
          }
        } finally { await fs.unlink(tmp).catch(err => { if (!missing(err)) throw err; }); }
        if (process.platform !== 'win32') {
          const savedDir = await fs.open(directory,'r');
          try { await savedDir.sync(); } finally { await savedDir.close(); }
        }
      }
      return result;
    } finally {
      if (acquired) await fs.unlink(lock);
      await fs.unlink(owner);
    }
  }
  private verify(db: Database) {
    if (!db || db.version !== 1 || !Array.isArray(db.jobs) || db.jobs.length > MAX_JOBS) throw new Error('Invalid registry schema');
    const ids = new Set<string>();
    const resources = new Set<string>();
    for (const j of db.jobs) {
      if (!j || !/^[0-9a-f]{24}$/.test(j.workspace) || !states.includes(j.state) ||
        !Number.isFinite(j.createdAt) || !Number.isFinite(j.updatedAt) || j.updatedAt<j.createdAt ||
        !Array.isArray(j.checkpoints) || j.checkpoints.length>MAX_CHECKPOINTS) throw new Error('Invalid registry job');
      const s = this.specification(j);
      if (s.kind!==j.kind || JSON.stringify(s.resources)!==JSON.stringify(j.resources) || JSON.stringify(s.dependencies)!==JSON.stringify(j.dependencies)) throw new Error('Noncanonical registry job');
      const key = j.workspace+'/'+j.id;
      if (ids.has(key)) throw new Error('Duplicate registry job');
      for (const dependency of j.dependencies) if (!ids.has(j.workspace+'/'+dependency)) throw new Error('Unknown/out-of-order dependency');
      ids.add(key);
      if (j.token !== undefined) validToken(j.token);
      if (j.state === 'running' || j.state === 'held') {
        validToken(j.token);
        if (!Number.isFinite(j.deadline)) throw new Error('Invalid registry lease');
        for (const r of j.resources) {
          if (resources.has(r)) throw new Error('Conflicting resource ownership in registry');
          resources.add(r);
        }
      }
      if (j.evidence !== undefined) evidence(j.evidence);
      if (['held','succeeded','failed','cancelled'].includes(j.state) && j.evidence === undefined) throw new Error('Missing terminal evidence');
      for (const c of j.checkpoints) if (!Number.isFinite(c.at) || !evidence(c.evidence)) throw new Error('Invalid checkpoint');
    }
  }
}
function cliOptions(argv: string[], allowed: string[]) {
  const out: Record<string,string> = {};
  for (let i=0;i<argv.length;i+=2) {
    const key=argv[i], value=argv[i+1];
    if (!allowed.includes(key) || Object.hasOwn(out,key) || !value || value.startsWith('--')) throw new Error('Invalid or duplicated CLI option: '+key);
    out[key]=value;
  }
  return out;
}
async function cli() {
  const [command,...args] = process.argv.slice(2);
  const flags: Record<string,string[]> = {
    list:['--all'], enqueue:['--id','--resources','--dependencies','--kind'],
    start:['--id','--token','--lease-ms'], heartbeat:['--id','--token','--lease-ms'],
    checkpoint:['--id','--token','--evidence'],
    finish:['--id','--token','--state','--evidence'],
    recover:['--id','--state','--evidence','--confirmed']
  };
  if (!Object.hasOwn(flags,command)) throw new Error('Usage: jobs.js list|enqueue|start|heartbeat|checkpoint|finish|recover --root <workspace> [command options]');
  const a=cliOptions(args,['--root',...flags[command]]);
  const registry=new JobRegistry(a['--root'] ?? process.cwd());
  const id=a['--id'], token=a['--token'];
  const duration=Number(a['--lease-ms'] ?? 600_000);
  let result: unknown;
  switch(command) {
    case 'list': if (a['--all']!==undefined && a['--all']!=='true') throw new Error('--all must be true'); result=await registry.list(a['--all']==='true'); break;
    case 'enqueue': result=await registry.enqueue({id,kind:a['--kind'],resources:a['--resources']?.split(','),dependencies:a['--dependencies']?.split(',')}); break;
    case 'start': result=await registry.start(id,token,duration); break;
    case 'heartbeat': result=await registry.heartbeat(id,token,duration); break;
    case 'checkpoint': result=await registry.checkpoint(id,token,a['--evidence']); break;
    case 'finish': result=await registry.finish(id,token,a['--state'] as Terminal,a['--evidence']); break;
    case 'recover':
      if (a['--confirmed']!=='true') throw new Error('Recovery requires --confirmed true after verifying actual process/queue termination or completed evidence');
      result=await registry.recover(id,a['--state'] as 'succeeded'|'failed'|'cancelled',a['--evidence']); break;
  }
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
}
if (require.main===module) cli().catch((e:unknown)=>{process.stderr.write((e instanceof Error?e.message:String(e))+'\n');process.exitCode=1;});
