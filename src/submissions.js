import {kinds,api,caps,namePattern,idPattern,hashPattern,problem,missing,content,list,readJson,distinct,sha,checkToken,tokenFrom,random,stamp,seconds,one,many,write,changed,limitWrite,json} from './http.js';
import {leanVersion,axioms} from './catalog.js';
import {assertion,putObject,readObject,publication,getRecord} from './storage.js';
import {requireRole} from './auth.js';
import {resolveParents,withParentImports,kernelUses} from './dependencies.js';
import {submissionQuota} from './http.js';

const edgeRules=['depends_on','builds_on','cites','addresses','resolves'];
const license={lean:'Apache-2.0',text:'CC-BY-4.0'};
const conflict=()=>problem(409,'state_conflict','The record or lease changed. Fetch its current status.');
const attemptLimit=3;
const reasons=new Set(['runner_setup','resource_limit','isolation_or_resource','judge_protocol','digest_mismatch','challenge_build','solution_build','runtime','comparator','dependency_binding','dependency_challenge_build','dependency_solution_build','dependency_ownership','dependency_comparator','dependency_name_conflict','lease_expired','unspecified']);
const reviewed=(db,id,note,decision)=>db.prepare('INSERT INTO reviewer_actions(submission_id,reviewer,decision,reason,at) VALUES(?,?,?,?,?)').bind(id,note.by,decision,note.reason,note.at);
async function expireLeases(db,now,id) {
  const match=id?' AND id=?':'';
  const verdict=JSON.stringify({outcome:'retry',reason:'lease_expired'});
  await write(db,`UPDATE submissions SET status='approved',lease=NULL,verification_hold=(attempts>=?),available_at=0,updated=?,verdict=?
    WHERE id IN (SELECT id FROM submissions WHERE status='verifying' AND verification_hold=0 AND available_at<=?${match}
    ORDER BY available_at LIMIT 32)`,attemptLimit,stamp(),verdict,now,...(id?[id]:[]));
}
async function normalize(db,input) {
  if (!kinds.includes(input.kind)) problem(422,'invalid_field','Choose theorem, paper or conjecture.');
  const field=content(input.field,'field',100).normalize('NFC');
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(field) || field.length>100) problem(422,'invalid_field','A research field must be a single line of visible text.');
  if (input.licenseAccepted!==true) problem(422,'license','Confirm publication under the listed artifact licenses.');
  const item={kind:input.kind,field:field.replace(/\p{Zs}+/gu,' '),license};
  for (const key of ['title','author','abstract','statement','significance']) item[key]=content(input[key],key,caps[key]);
  if (item.kind==='conjecture') item.nextStep=content(input.nextStep,'nextStep',caps.nextStep);
  else {
    item.claims=list(input.claims,'claims',24);
    if (!item.claims.length || !distinct(item.claims) || item.claims.some(n=>typeof n!=='string'||n.length>200||!namePattern.test(n)))
      problem(422,'claims','Provide unique fully qualified Lean theorem names.');
    if (item.kind==='theorem' && item.claims.length!==1) problem(422,'claims','A theorem entry has one target. Use a paper for several main claims.');
  }
  item.tags=list(input.tags??[],'tags',10).map(t=>content(t,'tag',48));
  item.sources=list(input.sources??[],'sources',8).map(s=>{
    let url;
    try {url=new URL(s.url);} catch {problem(422,'source','Provide a valid HTTPS source URL.');}
    if (url.protocol!=='https:'||url.username||url.password||url.href.length>1200) problem(422,'source','Use a public HTTPS source URL.');
    return {title:content(s.title,'source title',180),url:url.href};
  });
  if (input.supersedes!=null) {
    if (!idPattern.test(input.supersedes) || !(await one(db,'SELECT 1 FROM catalog WHERE id=? AND kind=?',input.supersedes,item.kind)))
      problem(422,'version','The previous version must be a published record of the same kind.');
    item.supersedes=input.supersedes;
  }
  item.edges=[];
  for (const edge of list(input.edges??[],'edges',24)) {
    if (!edge || !edgeRules.includes(edge.type)||!idPattern.test(edge.target)) problem(422,'edge','Invalid relation type or target.');
    if (item.edges.some(e=>e.type===edge.type && e.target===edge.target)) problem(422,'edge','Duplicate relation.');
    const target=await one(db,'SELECT kind FROM catalog WHERE id=?',edge.target);
    if (!target) problem(422,'edge','Every reference must point to an already published record.');
    if (edge.type==='depends_on' && target.kind==='conjecture') problem(422,'edge','Proof premises must have verified proofs.');
    if (['addresses','resolves'].includes(edge.type) && target.kind!=='conjecture') problem(422,'edge','This relation targets a conjecture.');
    if (edge.type==='resolves' && item.kind==='conjecture') problem(422,'edge','A resolution requires a verified proof.');
    item.edges.push({type:edge.type,target:edge.target});
  }
  return item;
}
export async function submit(request,env) {
  const input=await readJson(request), db=env.DB;
  const retry=request.headers.get('Idempotency-Key');
  if (retry!==null && !/^[a-f0-9]{64}$/.test(retry)) problem(422,'retry_key','Use 32 random bytes encoded as lowercase hex for Idempotency-Key.');
  const bodyHash=await sha(JSON.stringify(input)), keyHash=retry?await sha('retry:'+retry):null;
  const receipt=retry?await sha('receipt:'+retry):random(32);
  async function replay() {
    const previous=keyHash&&await one(db,'SELECT body_hash,submission_id FROM retry_keys WHERE key_hash=?',keyHash);
    if (!previous) return null;
    if (previous.body_hash!==bodyHash) problem(409,'retry_key_reused','The retry key is already bound to a different payload.');
    return submissionReceipt(previous.submission_id,receipt,true);
  }
  const existing=await replay();
  if (existing) return existing;
  const item=await normalize(db,input);
  if ((input.parents!=null||input.extends!=null) && item.kind==='conjecture') problem(422,'parents','Only verified proof submissions can import Lean modules.');
  const available=await one(db,'SELECT pending FROM inbox_size WHERE singleton=1');
  if (!available || available.pending>=512) problem(503,'queue_capacity','The review inbox is full. Retry after existing submissions are processed.');
  const objects=[assertion(db,'EXISTS(SELECT 1 FROM inbox_size WHERE singleton=1 AND pending<512)'),
    db.prepare('UPDATE inbox_size SET pending=pending+1 WHERE singleton=1'),...await submissionQuota(request,env)];
  if (item.kind!=='conjecture') {
    content(input.proof,'proof',caps.proof);
    // Keep the exact original UTF-8 source for reproducible hashes.
    if (input.proof.length>caps.proof) problem(413,'proof','Proof exceeds the source limit.');
    let source=input.proof;
    if(input.parents!=null) {
      if(input.extends!=null) problem(422,'parents','Select one composition format per submission.');
      const locked=await resolveParents(db,input.parents);
      if(item.claims.some(name=>locked.names.has(name))) problem(422,'parents','New targets must be distinct from existing imported declarations.');
      source=withParentImports(source,locked.manifest.roots);
      item.parents=locked.direct;item.parentManifestSha256=locked.digest;
      item.edges.push(...locked.direct.map(p=>({type:'imports',target:p.id})));
    }
    if (input.extends!=null) {
      const parent=await getRecord(db,content(input.extends,'extends',26));
      if (!parent?.proofHash) problem(422,'extends','Extending a proof requires a published verified parent.');
      if(parent.parents?.length) problem(422,'extends','Import this modular parent using the parents array.');
      const prior=await readObject(db,parent.proofHash);
      if (prior==null || await sha(prior)!==parent.proofHash) problem(503,'parent_artifact','The parent artifact failed its integrity check.');
      source=prior+'\n'+input.proof;
      if (source.length>caps.proof) problem(413,'proof','Composed Lean source exceeds the current single-module limit.');
      item.extends=parent.id;
      if (!item.edges.some(e=>e.type==='depends_on'&&e.target===parent.id)) item.edges.push({type:'depends_on',target:parent.id});
    }
    if(source.length>caps.proof) problem(413,'proof','The frozen source exceeds the verifier limit.');
    item.proofHash=await sha(source);
    objects.push(putObject(db,item.proofHash,source));
  }
  if (item.kind==='paper') {
    content(input.paper,'paper',caps.paper);
    item.paperHash=await sha(input.paper);
    objects.push(putObject(db,item.paperHash,input.paper));
  }
  const id='lf-'+({theorem:'t',paper:'p',conjecture:'c'})[item.kind]+'-'+random(10);
  const now=stamp(), receiptHash=await sha(receipt);
  objects.push(db.prepare("INSERT INTO submissions(id,kind,status,created,updated,body,receipt_hash,proof_hash) VALUES(?,?,'queued',?,?,?,?,?)")
    .bind(id,item.kind,now,now,JSON.stringify(item),receiptHash,item.proofHash??null));
  if (keyHash) objects.push(db.prepare('INSERT INTO retry_keys VALUES(?,?,?,?)').bind(keyHash,bodyHash,receiptHash,id));
  try {await db.batch(objects);} catch(error) {
    const seen=await replay();if(seen)return seen;
    if(/within_quota/.test(String(error.message)+' '+String(error.cause))) problem(429,'rate_limit','Daily submission limit reached. Retry tomorrow UTC.');
    throw error;
  }
  return submissionReceipt(id,receipt,false);
}
function submissionReceipt(id,receipt,replayed) {
  return json({id,receipt,replayed,statusUrl:api+'/submissions/'+id},replayed?200:202);
}
export async function submissionStatus(request,env,id) {
  let row=await one(env.DB,'SELECT * FROM submissions WHERE id=?',id);
  if (!row || !await checkToken(tokenFrom(request),row.receipt_hash)) missing();
  if(row.status==='verifying'&&row.available_at<=seconds()) {
    await expireLeases(env.DB,seconds(),id);row=await one(env.DB,'SELECT * FROM submissions WHERE id=?',id);
  }
  const attempts=await many(env.DB,'SELECT cycle,attempt,started,finished,outcome,reason,log_digest AS logDigest FROM verification_attempts WHERE submission_id=? ORDER BY cycle DESC,attempt DESC LIMIT 24',id);
  return json({id,status:row.verification_hold?'needs_review':row.status,updated:row.updated,review:row.review?JSON.parse(row.review):null,
    retry:{cycle:row.cycle,attempts:row.attempts,limit:attemptLimit,remaining:Math.max(0,attemptLimit-row.attempts),
      nextAttemptAt:row.status==='approved'&&!row.verification_hold&&row.available_at?row.available_at:null,requiresReview:Boolean(row.verification_hold),history:attempts},
    verification:row.verdict?JSON.parse(row.verdict):null,record:row.status==='published'?api+'/records/'+id:null});
}
export async function reviewQueue(request,env) {
  await requireRole(request,env,'REVIEWER');
  await expireLeases(env.DB,seconds());
  const jobs=await many(env.DB,"SELECT id,status,verification_hold,created,body,verdict FROM submissions WHERE status='queued' OR verification_hold=1 ORDER BY created LIMIT 16");
  return json({jobs:jobs.map(row=>({id:row.id,status:row.verification_hold?'needs_review':row.status,created:row.created,verification:JSON.parse(row.verdict),...JSON.parse(row.body)}))});
}
export async function reviewSource(request,env,id) {
  await requireRole(request,env,'REVIEWER');
  const row=await one(env.DB,'SELECT body FROM submissions WHERE id=?',id);
  if (!row) missing();
  const item=JSON.parse(row.body);
  return json({...item,proof:item.proofHash?await readObject(env.DB,item.proofHash):null,paper:item.paperHash?await readObject(env.DB,item.paperHash):null});
}
export async function review(request,env,id) {
  const input=await readJson(request),db=env.DB;
  const decision=input.decision;
  const by=await requireRole(request,env,'REVIEWER',decision==='resume'?'resume':'decide');
  const row=await one(db,'SELECT status,verification_hold,body FROM submissions WHERE id=?',id);
  if (!row) missing();
  const item=JSON.parse(row.body);
  const at=stamp(),note={by,reason:content(input.reason,'reason',3000),at};
  if (!['approve','reject','resume'].includes(decision)) problem(422,'decision','Choose approve, reject or resume.');
  if(decision==='resume') {
    if(!row.verification_hold) conflict();
    await db.batch([assertion(db,"EXISTS(SELECT 1 FROM submissions WHERE id=? AND verification_hold=1 AND status='approved')",id),
      db.prepare('UPDATE submissions SET verification_hold=0,attempts=0,cycle=cycle+1,available_at=0,updated=? WHERE id=?').bind(at,id),reviewed(db,id,note,decision)]);
    return json({id,status:'approved'});
  }
  if(row.status!=='queued' && !(decision==='reject'&&row.verification_hold)) conflict();
  if (decision==='reject') {
    await db.batch([assertion(db,"EXISTS(SELECT 1 FROM submissions WHERE id=? AND (status='queued' OR verification_hold=1))",id),
      db.prepare("UPDATE submissions SET status='rejected',verification_hold=0,review=?,updated=? WHERE id=?").bind(JSON.stringify(note),at,id),reviewed(db,id,note,decision),
      db.prepare('UPDATE inbox_size SET pending=pending-1 WHERE singleton=1')]);
    return json({id,status:'rejected'});
  }
  if (input.significanceChecked!==true || input.statementChecked!==true || input.allClaimsCovered!==true)
    problem(422,'review','Confirm mathematical significance, statement correspondence and coverage of every main claim.');
  Object.assign(note,{significanceChecked:true,statementChecked:true,allClaimsCovered:true});
  if (item.kind==='conjecture') {
    const published={...item,id,published:at,origin:'submission',review:note};
    await db.batch([assertion(db,"EXISTS(SELECT 1 FROM submissions WHERE id=? AND status='queued')",id),
      db.prepare("UPDATE submissions SET status='published',review=?,updated=? WHERE id=?").bind(JSON.stringify(note),at,id),reviewed(db,id,note,decision),...publication(db,published),db.prepare('UPDATE inbox_size SET pending=pending-1 WHERE singleton=1')]);
    return json({id,status:'published',claimStatus:'open'});
  }
  content(input.challenge,'trusted Lean challenge',90000);
  if (input.challenge.length>90000) problem(413,'challenge','Challenge exceeds the source limit.');
  const frozen=item.parents?withParentImports(input.challenge,[...new Set(item.parents.map(p=>p.proofHash))].sort()):input.challenge;
  if(frozen.length>90000) problem(413,'challenge','The frozen challenge exceeds the verifier limit.');
  const challengeHash=await sha(frozen);
  await db.batch([assertion(db,"EXISTS(SELECT 1 FROM submissions WHERE id=? AND status='queued')",id),
    putObject(db,challengeHash,frozen),reviewed(db,id,note,decision),
    db.prepare("UPDATE submissions SET status='approved',challenge_hash=?,review=?,updated=? WHERE id=?")
      .bind(challengeHash,JSON.stringify(note),at,id)]);
  return json({id,status:'approved',challengeHash});
}
export async function claimVerifierJob(request,env) {
  await requireRole(request,env,'VERIFIER');
  const db=env.DB, now=seconds(), lease=random(32);
  await expireLeases(db,now);
  const row=await one(db,"UPDATE submissions SET status='verifying',attempts=attempts+1,lease=?,available_at=?,updated=? WHERE id=(SELECT id FROM submissions WHERE status='approved' AND verification_hold=0 AND attempts<? AND available_at<=? ORDER BY created,id LIMIT 1) RETURNING id,body,proof_hash,challenge_hash",
    await sha(lease),now+3600,stamp(),attemptLimit,now);
  if (!row) return json({jobs:[]});
  const [proof,challenge]=await Promise.all([readObject(db,row.proof_hash),readObject(db,row.challenge_hash)]);
  const item=JSON.parse(row.body),job={id:row.id,claims:item.claims,proof,challenge,proofHash:row.proof_hash,challengeHash:row.challenge_hash,lease};
  if(item.parents) {
    const locked=await resolveParents(db,item.parents);
    if(locked.digest!==item.parentManifestSha256) problem(503,'parent_artifact','The frozen dependency manifest cannot be reproduced.');
    job.dependencies=locked.manifest;
  }
  return json({jobs:[job]});
}
async function validateForms(index,item,row) {
  if (index==null) return [];
  if (!['lf-struct-v1','lf-struct-v2'].includes(index.version) || !index.declarations || typeof index.declarations!=='object') problem(422,'index','Invalid semantic index.');
  const forms=[];
  for (const claim of item.claims) {
    const form=index.declarations[claim];
    if (!form) continue;
    if (form.name!==claim || form.version!==index.version || typeof form.canonical!=='string' || form.canonical.length>80000 ||
        await sha(form.canonical)!==form.hash || form.certificate?.method!=='lean-kernel-iff-to-normal-form' ||
        form.certificate.challengeSha256!==row.challenge_hash || !hashPattern.test(form.certificate.sourceTypeSha256) || !form.witness)
      problem(422,'index','The semantic certificate is inconsistent with the checked claim.');
    forms.push(form);
  }
  return forms;
}
export async function finishVerification(request,env,id) {
  const identity=await requireRole(request,env,'VERIFIER');
  const db=env.DB,input=await readJson(request,500000),now=seconds();
  if(identity && (!/^\d{1,24}$/.test(identity.runId??'')||input.runId!==identity.runId))
    problem(422,'run_id','The delivery must identify the GitHub run that signed it.');
  const leaseDigest=await sha(content(input.lease,'lease',128));
  const digest=await sha(JSON.stringify(input));
  const delivery=await one(db,'SELECT request_hash,answer FROM deliveries WHERE submission_id=? AND lease_hash=?',id,leaseDigest);
  if (delivery) {
    if (delivery.request_hash!==digest) conflict();
    return json(JSON.parse(delivery.answer));
  }
  const remember=answer=>db.prepare('INSERT INTO deliveries VALUES(?,?,?,?)').bind(id,leaseDigest,digest,JSON.stringify(answer));
  const row=await one(db,'SELECT * FROM submissions WHERE id=?',id);
  if (!row) missing();
  if (row.status!=='verifying' || row.available_at<=now || !await checkToken(input.lease??'',row.lease) ||
      input.proofHash!==row.proof_hash || input.challengeHash!==row.challenge_hash) conflict();
  if (!['accepted','rejected','retry'].includes(input.outcome) || !hashPattern.test(input.logDigest??'')) problem(422,'verdict','Expected a bound verifier outcome and a log digest.');
  const guard=assertion(db,"EXISTS(SELECT 1 FROM submissions WHERE id=? AND lease=? AND status='verifying' AND available_at>?)",id,row.lease,now);
  const at=stamp();
  if (input.outcome!=='accepted') {
    const retry=input.outcome==='retry';
    const hold=retry && row.attempts>=attemptLimit,reason=reasons.has(input.reason)?input.reason:'unspecified';
    const answer={id,outcome:input.outcome,status:hold?'needs_review':retry?'approved':'rejected',reason};
    await db.batch([guard,remember(answer),db.prepare('UPDATE submissions SET status=?,lease=NULL,verification_hold=?,available_at=?,retry_count=retry_count+1,updated=?,verdict=? WHERE id=?')
      .bind(retry?'approved':'rejected',Number(hold),retry&&!hold?now+300*2**Math.max(0,row.attempts-1):0,at,
        JSON.stringify({outcome:input.outcome,reason,logDigest:input.logDigest}),id),...(retry?[]:[db.prepare('UPDATE inbox_size SET pending=pending-1 WHERE singleton=1')])]);
    return json(answer);
  }
  const item=JSON.parse(row.body);
  const audit=input.axiomAudit;
  if (!audit || item.claims.some(claim=>!Array.isArray(audit[claim]) || audit[claim].some(ax=>!axioms.includes(ax))))
    problem(422,'axiom_audit','Provide the independently measured, allowed axioms for every claim.');
  content(input.transcript,'normalized verification transcript',18000);
  if (await sha(input.transcript)!==input.logDigest) problem(422,'verifier_log','The verification transcript and its digest do not match.');
  const forms=await validateForms(input.semanticIndex,item,row);
  const measured=await kernelUses(db,item,input.dependencyAudit);
  const kernels=['lean','lean-paranoid','lean4lean','nanoda','con-leche','con-ron'];
  const config={challenge_module:'Challenge',definition_names:[],permitted_axioms:axioms,solution_module:'Solution',theorem_names:measured.comparatorTargets};
  if (input.comparatorExit!==0 || input.tool!=='lake comparator' || input.mode!=='paranoid' || input.toolchain!==leanVersion ||
      input.isolation!=='linux-bubblewrap-cgroup-v2' || input.policy!=='lemmafield-lean-4.35-v1' ||
      input.commit!=='eb6cafb7290e8bd5f2937522d8d804f58f02bafc' ||
      JSON.stringify(input.claims)!==JSON.stringify(item.claims) || JSON.stringify(input.kernels)!==JSON.stringify(kernels) ||
      JSON.stringify(input.permittedAxioms)!==JSON.stringify(axioms) ||
      input.configSha256!==await sha(JSON.stringify(config)) || !hashPattern.test(input.exports?.solution??'') ||
      !hashPattern.test(input.exports?.challenge??'') || !hashPattern.test(input.rawLogDigest??'') ||
      input.auditMethod!=='Lake.Check.checkAxioms/whitelist-subtraction' ||
      (input.runId!=null && (typeof input.runId!=='string'||!/^\d{1,24}$/.test(input.runId))))
    problem(422,'receipt_policy','The attestation must match the exact isolation, target, kernel and export policy.');
  const types=input.claimTypes;
  if (types!=null && (typeof types!=='object' || Array.isArray(types) ||
      Object.keys(types).length!==item.claims.length || item.claims.some(name=>!Object.hasOwn(types,name) ||
        typeof types[name]?.text!=='string' || !types[name].text.length || [...types[name].text].length>2400 ||
        typeof types[name].truncated!=='boolean'))) problem(422,'claim_types','Invalid per-target kernel type display.');
  const verdict={...(types?{claimTypes:Object.fromEntries(item.claims.map(n=>[n,{text:types[n].text,truncated:types[n].truncated}]))}:{}),comparatorExit:input.comparatorExit,policy:input.policy,commit:input.commit,exports:input.exports,configSha256:input.configSha256,
    auditMethod:input.auditMethod,rawLogDigest:input.rawLogDigest,runId:input.runId??null,tool:input.tool,mode:input.mode,status:'accepted',toolchain:input.toolchain,
    kernels:input.kernels,isolation:input.isolation,axioms:input.permittedAxioms,usedAxioms:audit,targets:input.claims,
    proofHash:row.proof_hash,challengeHash:row.challenge_hash,logDigest:input.logDigest,
    ...(identity?{workflowSha:identity.workflowSha,runAttempt:identity.runAttempt}:{}),
    ...(item.parents?{dependencyAudit:input.dependencyAudit,comparatorTargets:measured.comparatorTargets}:{}),at,log:api+'/records/'+id+'/comparator.log'};
  const published={...item,id,published:at,origin:'submission',review:JSON.parse(row.review),toolchain:leanVersion,
    challengeHash:row.challenge_hash,verification:verdict,edges:[...item.edges,...measured.edges]};
  await db.batch([guard,remember({id,status:'published',record:api+'/records/'+id}),putObject(db,input.logDigest,input.transcript),...publication(db,published,forms),db.prepare('UPDATE inbox_size SET pending=pending-1 WHERE singleton=1'),
    db.prepare("UPDATE submissions SET status='published',lease=NULL,updated=?,verdict=? WHERE id=?").bind(at,JSON.stringify(verdict),id)]);
  return json({id,status:'published',record:api+'/records/'+id});
}

