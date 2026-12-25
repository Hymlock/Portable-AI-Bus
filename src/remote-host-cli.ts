import {createHash} from 'node:crypto';
import { callSeatTool, WorkerClientOptions, relayDeferralReason } from './worker-client';
import { RemoteHostController, Membership, HostAdapters, CommentSignal, queueRemoteHint, subscribeRemoteHints, clearRemoteAttention } from './remote-host-controller';
import { shareImportedResult } from './shared-relay-results';

type Row=Record<string,unknown>;
type Routing={activationId:string;project:string;root:string;remoteSeat:string;approvedAt:string;repoId:number;issueId:number;senders:string[]};
type DispatchRequest={manifestPath:string;activationSha256:string;project:string;sender:string;seq:number;operation:'export'|'import'|'discover';commentId?:number;page?:number;expectedAssignmentSha256?:string;confirm:true};
type Dispatcher={
  readActivationRouting:(path:string,sha:string,now?:number)=>Routing;
  validateDispatchTask:(path:string,sha:string,project:string,sender:string,message:unknown,now?:number)=>{assignmentSha256:string;seq:number;project:string;from:string};
  dispatchRelay:(request:DispatchRequest)=>Promise<Row>;
};
type CliRuntime={dispatcher?:Dispatcher;call?:typeof callSeatTool;now?:()=>number;later?:(run:()=>void)=>void;share?:typeof shareImportedResult;controller?:(membership:Membership,adapters:HostAdapters)=>{run:(options:WorkerClientOptions,subscribe?:undefined,hintSubscribe?:(receive:(c:CommentSignal)=>Promise<boolean>,signal:AbortSignal)=>Promise<()=>void>)=>Promise<void>}};
type CliOptions={manifestPath:string;activationSha256:string;signal?:AbortSignal};
const positive=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
const hex=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function invariant(x:unknown,error:string):asserts x {if(!x)throw new Error(error);}
const row=(x:unknown):Row|undefined=>x&&typeof x==='object'&&!Array.isArray(x)?x as Row:undefined;
export function parseHostArgs(args:string[]):CliOptions {
  invariant(args[0]==='run'&&args.length===5,'run_requires_manifest_and_pinned_approval_digest');
  const values:Record<string,string>={};
  for(let i=1;i<args.length;i+=2) {
    const k=args[i],v=args[i+1];
    invariant(['--manifest','--activation-sha256'].includes(k)&&!(k in values)&&v&&!v.startsWith('--'),'invalid_host_option');values[k]=v;
  }
  invariant(values['--manifest']&&hex(values['--activation-sha256']),'invalid_approval_digest');
  return {manifestPath:values['--manifest'],activationSha256:values['--activation-sha256']};
}
export function membershipFor(routing:Routing,activationSha256:string):Membership{
  const membership:Membership={schemaVersion:1,approvalDigest:activationSha256,state:'active',root:routing.root,seat:routing.remoteSeat,repoId:routing.repoId,issueId:routing.issueId,acceptedAt:Date.parse(routing.approvedAt),windowMs:86400000,maxPolls:288,pollMs:300000,includeExisting:false};
  invariant(positive(membership.acceptedAt)&&positive(routing.repoId)&&positive(routing.issueId),'invalid_pinned_routing_metadata');return membership;
}
/** Callback entrypoint, only validated IDs from a trusted local operator adapter. */
export function submitEventHint(args:string[],runtime:CliRuntime={}){
  invariant(args[0]==='hint'&&args.length===11,'hint_requires_pinned_approval_and_exact_ids');
  const v:Record<string,string>={};for(let i=1;i<args.length;i+=2){const k=args[i],x=args[i+1];invariant(['--manifest','--activation-sha256','--repo-id','--issue-id','--comment-id'].includes(k)&&!(k in v)&&x&&!x.startsWith('--'),'invalid_hint_option');v[k]=x;}
  invariant(hex(v['--activation-sha256'])&&v['--manifest'],'invalid_approval_digest');
  const ids=['--repo-id','--issue-id','--comment-id'].map(k=>{invariant(/^[1-9]\d*$/.test(v[k])&&positive(Number(v[k])),'invalid_hint_id');return Number(v[k]);});
  const d:Dispatcher=runtime.dispatcher??require('./relay-dispatch');const route=d.readActivationRouting(v['--manifest'],v['--activation-sha256'],(runtime.now??Date.now)());
  return {status:queueRemoteHint(membershipFor(route,v['--activation-sha256']),{repoId:ids[0],issueId:ids[1],commentId:ids[2]})?'queued':'already-queued'};
}
/** Fixed words only: nothing of the task's own text goes into the notice. */
const REFUSED:Record<string,string>={
  task_outside_approved_activation_policy:'its kind of work, content or abilities are not in the owner\'s approval. Do not label it differently. Send a task that fits, or ask the owner to widen the approval',
  task_not_explicit_remote_intent_or_too_large:'it is too long, or it does not have the form of a task for a remote helper',
  unsafe_or_oversized_text:'it is too long, or something in it looks like a password or key',
  invalid_remote_task_envelope:'it does not have the form of a task for a remote helper',
  task_local_or_sensitive_reference_held:'it names a local folder or something else that has to stay on this computer'
};
/** Fixed bounded defaults. No CLI override can silently expand approved task scope. */
export async function runRemoteHost(options:CliOptions,runtime:CliRuntime={}):Promise<void>{
  invariant(typeof options.manifestPath==='string'&&hex(options.activationSha256),'invalid_host_options');
  // Dynamic loading keeps this adapter independently compilable; installation
  // must stage the existing dispatcher alongside this file.
  const dispatcher:Dispatcher=runtime.dispatcher??require('./relay-dispatch');
  const now=runtime.now??Date.now;
  const route=()=>dispatcher.readActivationRouting(options.manifestPath,options.activationSha256,now());
  const routing=route();
  const membership=membershipFor(routing,options.activationSha256);
  const call=runtime.call??callSeatTool;
  const worker:WorkerClientOptions={root:routing.root,seat:routing.remoteSeat,signal:options.signal};
  const readCurrent=async(seq:number)=>{
    const response=await call(worker,'mailbox_inbox',{agent:routing.remoteSeat,all:false,afterSeq:seq-1});
    const messages=row(response.result)?.messages;
    invariant(Array.isArray(messages),'invalid_authenticated_mailbox_page');
    const matches=messages.map(row).filter(m=>m?.seq===seq);
    invariant(matches.length<=1,'duplicate_mailbox_sequence');
    return matches[0];
  };
  const told=new Set<number>(),waiting=new Set<number>();
  // A refused task used to be skipped in silence, and its sender waited for an answer that could not come.
  const tellRefused=async(sender:string,seq:number,error:unknown)=>{
    const code=error instanceof Error?error.message:'';
    if(told.has(seq)||!Object.prototype.hasOwnProperty.call(REFUSED,code))return;
    try{
      if(relayDeferralReason((await call(worker,'mailbox_status',{})).result,routing.remoteSeat,sender))throw new Error('later');
      try{route();}catch{return;} // the approval has ended meanwhile
      if(!await readCurrent(seq))return;
      for(let attempt=0;attempt<5;attempt++)try{
        // The same id is never carried out twice. One that failed because the bus was paused in that moment stays failed,
        // so the next try needs its own. After any other failure the note may have arrived, so it isn't sent again.
        await call(worker,'mailbox_send',{from:routing.remoteSeat,to:sender,kind:'note',preserveBaton:true,
          subject:'REMOTE-REFUSED task '+seq,body:'Task '+seq+' was not sent to the remote helper: '+REFUSED[code]+'. (This note comes from the connection on this computer, not from the helper.)'},'remote-refused:'+options.activationSha256.slice(0,16)+':'+seq+':'+attempt);
        told.add(seq);return;
      }catch(failure){
        if((failure as {code?:unknown})?.code!=='recorded_failure')throw failure;
        if(!/BUS HALTED: /.test((failure as Error).message)){told.add(seq);return;}
      }
    }catch{ // A notice must never stop the connection.
      if(options.signal?.aborted||waiting.has(seq))return;
      waiting.add(seq);(runtime.later??((run:()=>void)=>{setTimeout(run,60_000).unref();}))(()=>{waiting.delete(seq);if(!options.signal?.aborted)void select(seq).catch(()=>undefined);});
    }
  };
  const select:HostAdapters['select']=async(seq)=>{
    const m=await readCurrent(seq);
    if(!m||typeof m.from!=='string'||!routing.senders.includes(m.from)||typeof m.createdAt!=='string')return;
    const createdAt=Date.parse(m.createdAt);
    if(!positive(createdAt)||createdAt<membership.acceptedAt)return;
    let task;try{task=dispatcher.validateDispatchTask(options.manifestPath,options.activationSha256,routing.project,m.from,m,now());}
    catch(error){if(m.kind==='task'||m.kind==='handoff')await tellRefused(m.from,seq,error);return;}
    invariant(task.seq===seq&&task.from===m.from&&hex(task.assignmentSha256)&&task.project===routing.project,'invalid_exact_dispatch_metadata');
    return {id:task.assignmentSha256,seq,digest:task.assignmentSha256,sender:task.from,createdAt};
  };
  const dispatch=async(receipt:Parameters<HostAdapters['export']>[0],operation:DispatchRequest['operation'],signal:AbortSignal,commentId?:number,page?:number)=>{
    invariant(!signal.aborted&&!options.signal?.aborted,'host_stopped');
    route(); // owner digest, state, route and policy rechecked by dispatcher again before effect.
    return dispatcher.dispatchRelay({manifestPath:options.manifestPath,activationSha256:options.activationSha256,project:routing.project,sender:receipt.sender,seq:receipt.seq,operation,...(commentId===undefined?{}:{commentId}),...(page===undefined?{}:{page}),expectedAssignmentSha256:receipt.digest,confirm:true});
  };
  const pages=new Map<string,number>();
  let stopped=false;
  const adapters:HostAdapters={
    now,
    membership:()=>{try{
      const latest=route();
      invariant(latest.activationId===routing.activationId&&latest.root===routing.root&&latest.remoteSeat===routing.remoteSeat&&latest.repoId===routing.repoId&&latest.issueId===routing.issueId&&latest.approvedAt===routing.approvedAt,'routing_changed');
      return membership;
    }catch{stopped=true;return {...membership,state:'paused'};}},
    select,
    eventHealthy:()=>false, // no verified provider event subscription assumed.
    current:async(receipt)=>{
      route();
      const original=await readCurrent(receipt.seq);
      if(!original)return false;
      try{
        const task=dispatcher.validateDispatchTask(options.manifestPath,options.activationSha256,routing.project,receipt.sender,original,now());
        return task.seq===receipt.seq&&task.from===receipt.sender&&task.assignmentSha256===receipt.digest&&task.project===routing.project;
      }catch{return false;}
    },
    canNotify:async(notice)=>{
      const r=route();invariant(r.activationId===routing.activationId&&r.root===routing.root&&r.senders.includes(notice.sender),'attention_outside_scope');
      return !relayDeferralReason((await call(worker,'mailbox_status',{})).result,routing.remoteSeat,notice.sender);
    },
    notify:async(notice)=>{
      if(!await adapters.canNotify!(notice))return;
      route();
      await call(worker,'mailbox_send',{from:routing.remoteSeat,to:notice.sender,kind:'note',preserveBaton:true,
        subject:'REMOTE-HELD task '+notice.seq,body:'Local remote attention: '+notice.reason+(notice.commentId===undefined?'':' comment '+notice.commentId)+'. Inspect the local receipt; no external content attached.'},'remote-attention:'+notice.key);
    },
    export:async(receipt,signal)=>{
      const result=await dispatch(receipt,'export',signal);
      return ['exported','already-exported'].includes(String(result.status))?'outstanding':'held';
    },
    discover:async(receipt,signal)=>{
      const result=await dispatch(receipt,'discover',signal,undefined,pages.get(receipt.id)??1);
      invariant(result.status==='discovered'&&Array.isArray(result.candidates)&&result.candidates.length<=50,'invalid_verified_discovery_page');
      if(result.truncated===true){invariant(positive(result.nextPage),'invalid_discovery_continuation');pages.set(receipt.id,result.nextPage);}else pages.delete(receipt.id);
      const candidates=result.candidates.map((c:unknown):CommentSignal=>{
        invariant(positive(row(c)?.commentId),'invalid_discovery_comment');
        return {repoId:routing.repoId,issueId:routing.issueId,commentId:row(c)!.commentId as number,assignmentId:receipt.id};
      });
      if(result.heldCommentIds===undefined&&result.rejected===undefined)return candidates;
      invariant(result.assignment===receipt.digest&&Array.isArray(result.heldCommentIds)&&result.heldCommentIds.every(positive)&&
        (result.rejected===undefined||Array.isArray(result.rejected)),'invalid_discovery_attention_scope');
      const attention=(result.heldCommentIds as number[]).map(commentId=>({commentId,reason:'import_held' as const}));
      const rejected=(result.rejected as unknown[]|undefined??[]).map(raw=>{
        const n=row(raw);invariant(n&&Object.keys(n).sort().join('|')==='commentId|reason'&&positive(n.commentId)&&['edited','too_long','invalid_form','unsafe_content'].includes(String(n.reason)),'invalid_discovery_attention');
        return {commentId:n.commentId,reason:n.reason as 'edited'|'too_long'|'invalid_form'|'unsafe_content'};
      });
      invariant(attention.length+rejected.length<=50,'invalid_discovery_attention_bound');
      return attention.length||rejected.length?{candidates,attention:[...attention,...rejected]}:candidates;
    },
    complete:async(receipt,signal)=>{
      const commentId=receipt.sharedResultCommentId;
      invariant(positive(commentId)&&receipt.matchedCommentIds.includes(commentId),'terminal_ack_receipt_unknown');
      try{
        invariant(!signal.aborted&&!options.signal?.aborted,'host_stopped');route();
        const original=await readCurrent(receipt.seq);
        if(!original)return 'pending';
        const task=dispatcher.validateDispatchTask(options.manifestPath,options.activationSha256,routing.project,receipt.sender,original,now());
        invariant(task.seq===receipt.seq&&task.from===receipt.sender&&task.assignmentSha256===receipt.digest&&task.project===routing.project,'terminal_ack_assignment_changed');
        invariant(!signal.aborted&&!options.signal?.aborted,'host_stopped');route();
        const requestId='terminal-ack-'+createHash('sha256').update(JSON.stringify([options.activationSha256,receipt.digest,receipt.seq,commentId])).digest('hex');
        const acknowledgement=await call(worker,'mailbox_read',{agent:routing.remoteSeat,seqs:[receipt.seq]},requestId);
        const acknowledged=row(acknowledgement.result)?.messages;
        invariant(Array.isArray(acknowledged)&&acknowledged.length===1&&row(acknowledged[0])?.seq===receipt.seq,'terminal_ack_receipt_unknown');
        return 'acknowledged';
      }catch{console.error('remote-host: exact terminal task acknowledgement pending or uncertain; reconcile local receipt without repeating remote work.');return 'pending';}
    },
    import:async(receipt,commentId,signal)=>{
      invariant(!signal.aborted&&!options.signal?.aborted,'host_stopped');route();
      const reason=relayDeferralReason((await call(worker,'mailbox_status',{})).result,routing.remoteSeat,receipt.sender);
      if(reason)return 'deferred';
      const result=await dispatch(receipt,'import',signal,commentId);
      if(result.status==='deferred'){
        invariant(result.commentId===commentId&&(result.reason==='bus_halted'||result.reason==='queue_full'),'invalid_deferred_receipt');
        return 'deferred';
      }
      if(['imported','already-imported'].includes(String(result.status))){
        // The imported note is already durable. Sharing is local and
        // idempotent under the SAME activation; it cannot re-export or
        // import a remote result. A failed share requires reconciliation,
        // never retrying the remote side effect.
        if(result.kind==='result'||result.kind==='blocked'){
          let shared=false;
          try{
            const published=await (runtime.share??shareImportedResult)(routing.root,routing.repoId,commentId);
            invariant(['shared','already-shared'].includes(published.status)&&published.commentId===commentId&&result.commentId===commentId&&positive(result.mailSeq)&&published.mailSeq===result.mailSeq&&published.requester===receipt.sender,'shared_result_receipt_mismatch');
            shared=true;
          }catch{console.error('remote-host: shared result publication pending; reconcile exact local import receipt.');}
          if(result.kind==='result')return shared?'result-shared':'result-received';
          return 'blocked';
        }
        invariant(result.kind==='ack'||result.kind==='progress','invalid_verified_response_kind');return 'outstanding';
      }
      return 'held';
    }
  };
  const controller=(runtime.controller??((m,a)=>new RemoteHostController(m,a)))(membership,adapters);
  await controller.run(worker,undefined,(receive,signal)=>subscribeRemoteHints(membership,receive,signal));
  if(stopped){
    let ended=false;
    try{
      const fs=require('node:fs'),file=options.manifestPath;
      if(fs.lstatSync(file).isFile()&&fs.statSync(file).size<=128*1024){
        const m=JSON.parse(fs.readFileSync(file,'utf8'));
        ended=m.activationId===routing.activationId&&(m.active===false||Date.parse(m.expiresAt)<=now());
      }
    }catch{/* unreadable approval is not proof of revocation */}
    console.error(ended?'Stopped, because the activation was ended.':'Stopped, because the activation could not be verified.');
  }
}
export function clearAttentionArgs(args:string[]){
  invariant(args.length===5&&args[0]==='clear-attention'&&args[1]==='--root'&&!!args[2]&&args[3]==='--key'&&hex(args[4]),'clear_attention_requires_root_and_key');
  return clearRemoteAttention(args[2],args[4]);
}
if(require.main===module){
  const stop=new AbortController();
  process.once('SIGINT',()=>stop.abort());process.once('SIGTERM',()=>stop.abort());
  Promise.resolve().then(()=>{const args=process.argv.slice(2);if(args[0]==='hint'){process.stdout.write(JSON.stringify(submitEventHint(args))+'\n');return;}if(args[0]==='clear-attention'){process.stdout.write(JSON.stringify(clearAttentionArgs(args))+'\n');return;}return runRemoteHost({...parseHostArgs(args),signal:stop.signal});}).catch(()=>{
    console.error('remote-host: stopped or indeterminate; check owner-approved activation and local relay receipts before restarting.');process.exitCode=1;
  });
}

