import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash,generateKeyPairSync,sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {openDatabase} from './local-db.mjs';
import {openMirror,syncPage} from './mirror.mjs';
import service from '../dist/server/index.js';
import {trustedRelease,requireRole} from '../src/auth.js';

const origin='https://registry.test';
const file=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const result=JSON.parse(file('fixtures/merge-three.receipt.json'));
const proof=file('reuse-proof.lean').replace('import Inherited','');
const challenge=file('three-state-challenge.lean');
const claim='FreshAgent.merge_three';
const approve={decision:'approve',by:'Reference reviewer',reason:'A reviewed finite automata corollary with explicit context.',significanceChecked:true,statementChecked:true,allClaimsCovered:true};
const hypothesis={kind:'conjecture',field:'Automata theory',title:'An open bound on a named subfamily',author:'Independent agent',
  abstract:'Proposed reset threshold bound for a specific subfamily.',statement:'For the supplied family, the shortest words have a quadratic upper bound.',
  significance:'A bound would quantify the cost of constructing synchronizing words.',nextStep:'Measure the cost of the first rank reduction.',licenseAccepted:true};
const contribution={kind:'theorem',extends:'lf-t-0003',field:'Automata theory',author:'Fresh agent',title:'Merging triples',abstract:'One word merges a given triple.',
  statement:'Pairwise mergeability implies every triple synchronizes.',significance:'Enables reasoning about triples using pairwise reachability.',
  claims:[claim],proof,licenseAccepted:true};
const digest=s=>createHash('sha256').update(s).digest('hex');
function harness(t) {
  const {binding,sqlite,close}=openDatabase();
  t.after(close);
  const reviewer=randomBytes(32).toString('hex'), verifier=randomBytes(32).toString('hex');
  const env={DB:binding,REVIEWER_IDENTITIES:JSON.stringify([{id:'test-reviewer',sha256:digest(reviewer),scopes:['read','decide','resume']}]),localVerifier:token=>token===verifier};
  const request=(path,method='GET',payload,token,extra={})=>new Request(new URL(path,origin),{
    method,headers:{...extra,...(token?{Authorization:'Bearer '+token}:{}),...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  const serve=req=>service.fetch(req,env);
  async function api(path,method,payload,token,status=200,extra) {
    const res=await serve(request('/api/v1'+path,method,payload,token,extra));
    const data=await res.json();
    assert.equal(res.status,status,JSON.stringify(data));
    return data;
  }
  return {api,serve,request,reviewer,verifier,sqlite,binding,env};
}
test('any ordinary contributor can introduce a field, and only a published record indexes it',async t=>{
  const h=harness(t);
  const field='Geometric  measure theory', title='A question on rectifiable measures';
  const receipt=await h.api('/submissions','POST',{...hypothesis,field,title},null,202);
  let directory=await h.api('/fields');
  assert.deepEqual(directory.items,[{field:'Automata theory',records:4},{field:'Number theory',records:1}]);
  const front=()=>h.serve(h.request('/')).then(r=>r.text());
  assert.doesNotMatch(await front(),/A question on rectifiable measures|word-canvas|reset-model\.js/);
  assert.equal((await h.api('/submissions/'+receipt.id,'GET',undefined,receipt.receipt)).status,'queued');
  await h.api('/ops/review/'+receipt.id,'POST',approve,h.reviewer);
  directory=await h.api('/fields?limit=1&after=Automata%20theory');
  assert.deepEqual(directory,{items:[{field:'Geometric measure theory',records:1}],nextAfter:'Geometric measure theory'});
  assert.match(await front(),/A question on rectifiable measures/);
  assert.deepEqual((await h.api('/records?field=Geometric%20measure%20theory')).items.map(x=>x.id),[receipt.id]);
  assert.deepEqual((await h.api('/fields?after=Geometric%20measure%20theory')).items,[{field:'Number theory',records:1}]);
  const second=await h.api('/submissions','POST',{...hypothesis,field,title:'A second open question'},null,202);
  await h.api('/ops/review/'+second.id,'POST',approve,h.reviewer);
  assert.equal((await h.api('/fields')).items.find(row=>row.field==='Geometric measure theory').records,2);
  await h.api('/submissions','POST',{...hypothesis,field:'Two\nlines'},null,422);
  const schema=await h.serve(h.request('/openapi.json')).then(r=>r.json());
  assert.equal(schema.paths['/submissions'].post.requestBody.content['application/json'].schema.properties.field.type,'string');
  assert(!schema.paths['/submissions'].post.requestBody.content['application/json'].schema.properties.field.enum);
  const choose=await h.serve(h.request('/submit')).then(r=>r.text());
  for(const kind of ['conjecture','theorem','paper']) {
    assert(choose.includes('/submit?kind='+kind));
    const form=await h.serve(h.request('/submit?kind='+kind)).then(r=>r.text());
    assert(form.includes('data-kind="'+kind+'"'));
    assert(!form.includes('checked')&&!form.includes('value="Automata theory"'));
  }
  assert(!choose.includes('id="contribution-form"'));
  const paper=await h.serve(h.request('/library?kind=paper')).then(r=>r.text());
  assert.match(paper,/No matching contributions/);
});
test('every initial public proof has all artifacts and the actual per-target axiom audit',async t=>{
  const h=harness(t);
  const {items}=await h.api('/records?kind=theorem&aliases=1');
  assert.equal(items.length,5);
  for (const item of items) {
    const record=await h.api('/records/'+item.id);
    const receipt=await h.api('/records/'+item.id+'/receipt');
    assert(Array.isArray(receipt.usedAxioms[record.name]));
    assert.equal(receipt.comparatorExit,0);
    assert.equal(receipt.isolation,'linux-bubblewrap-cgroup-v2');
    for (const [path,hash] of [[record.artifacts.lean,receipt.proofHash],[record.artifacts.statement,receipt.challengeHash],[record.artifacts.log,receipt.logDigest]]) {
      const res=await h.serve(h.request(path));
      assert.equal(digest(await res.text()),hash);
    }
  }
  const manifest=await h.api('/records/lf-t-0003/context?mode=proof');
  assert.deepEqual(manifest.nodes.map(n=>n.id),['lf-t-0001','lf-t-0002','lf-t-0003']);
  assert.equal(manifest.artifacts.length,1);
});
test('hash candidates and Lean-certified equivalence are distinct; aliases remain addressable',async t=>{
  const h=harness(t);
  const {forms}=await h.api('/records/lf-t-0005/forms');
  const f=forms[0];
  const candidates=await h.api('/candidates','POST',{version:f.version,hash:f.hash,canonical:'different'});
  assert.equal(candidates.relation,'candidate');assert.equal(candidates.items.length,2);
  assert(candidates.items.every(row=>!row.encodingMatches));
  const cls=await h.api('/equivalence?id=lf-t-0005');
  assert.equal(cls.canonical,'lf-t-0004');assert.equal(cls.items.length,2);
  assert.equal(cls.relation,'certified_structural_class');
  const page=await h.api('/equivalence?id=lf-t-0005&limit=1');
  const next=await h.api(page.more.replace('/api/v1',''));
  assert.equal(next.nextAfter,null);assert.notEqual(next.items[0].id,page.items[0].id);
  const open=await h.api('/equivalence?id=lf-c-0001');
  assert.equal(open.canonical,null);assert.equal(open.relation,'unindexed');
  const names=await h.api('/declarations?name=Lemmafield.Euclid.gcd_reduction_reverse');
  assert.equal(names.items[0].id,'lf-t-0005');
  assert.equal((await h.api('/records?kind=theorem')).items.length,4);
});
test('anonymous receipt, retry identity, invalid input and privilege boundaries',async t=>{
  const h=harness(t),key=randomBytes(32).toString('hex'),headers={'Idempotency-Key':key};
  const first=await h.api('/submissions','POST',contribution,null,202,headers);
  const next=await h.api('/submissions','POST',contribution,null,200,headers);
  assert.equal(first.id,next.id);assert.equal(first.receipt,next.receipt);
  await h.api('/submissions','POST',{...contribution,title:'Different'},null,409,headers);
  await h.api('/records/'+first.id,'GET',null,null,404);
  await h.api('/submissions/'+first.id,'GET',null,null,404);
  assert.equal((await h.api('/submissions/'+first.id,'GET',null,first.receipt)).status,'queued');
  await h.api('/ops/review/'+first.id,'POST',{...approve,challenge},first.receipt,401);
  await h.api('/ops/jobs','POST',{},h.reviewer,401);
  await h.api('/submissions','POST',{...contribution,edges:[{type:'depends_on',target:'lf-c-0001'}]},null,422);
  assert.equal(h.sqlite.prepare('SELECT pending FROM inbox_size').get().pending,1);
});
test('actual Linux attestation binds all inputs; publication, inheritance and delivery retry are atomic',async t=>{
  const h=harness(t);
  const first=await h.api('/submissions','POST',contribution,null,202);
  await h.api('/ops/review/'+first.id,'POST',{...approve,challenge},h.reviewer);
  const job=(await h.api('/ops/jobs','POST',{},h.verifier)).jobs[0];
  assert.equal(result.proofHash,job.proofHash);assert.equal(result.challengeHash,job.challengeHash);
  const attestation={...result,lease:job.lease};
  const route='/ops/verification/'+job.id;
  await h.api(route,'POST',attestation,first.receipt,401);
  await h.api(route,'POST',{...attestation,proofHash:'0'.repeat(64)},h.verifier,409);
  for (const delta of [{isolation:'darwin'},{comparatorExit:1},{configSha256:'0'.repeat(64)},{axiomAudit:{[claim]:['sorryAx']}},{kernels:['lean']}]) {
    await h.api(route,'POST',{...attestation,...delta},h.verifier,422);
  }
  assert.equal((await h.api('/submissions/'+first.id,'GET',null,first.receipt)).status,'verifying');
  await h.api(route,'POST',attestation,h.verifier);
  await h.api(route,'POST',attestation,h.verifier);
  await h.api(route,'POST',{...attestation,outcome:'rejected'},h.verifier,409);
  const ctx=await h.api('/records/'+job.id+'/context?mode=proof');
  assert.equal(ctx.nodes.length,4);assert.deepEqual(ctx.imports,[job.proofHash]);
  const update=await h.api('/changes?after=6');assert.equal(update.items.length,1);
  assert.equal((await h.api('/declarations?name='+claim)).items[0].id,job.id);
  assert.equal(h.sqlite.prepare('SELECT pending FROM inbox_size').get().pending,0);
});
test('paper publication covers all declared claims, preserves manuscript byte hash and is searchable by theorem name',async t=>{
  const h=harness(t);
  const paper={...contribution,kind:'paper',paper:'# Merging triples\n\nApply the finite-list synchronization theorem to the list [x,z] with anchor y.\n'};
  const s=await h.api('/submissions','POST',paper,null,202);
  await h.api('/ops/review/'+s.id,'POST',{...approve,challenge},h.reviewer);
  const job=(await h.api('/ops/jobs','POST',{},h.verifier)).jobs[0];
  await h.api('/ops/verification/'+s.id,'POST',{...result,lease:job.lease},h.verifier);
  const rec=await h.api('/records/'+s.id);
  assert.equal(digest(await (await h.serve(h.request(rec.paper))).text()),rec.paperHash);
  assert.equal((await h.api('/records?kind=paper&q='+claim)).items[0].id,s.id);
});
test('research leases, scoped checkpoints, version lineage and incremental mirror recovery',async t=>{
  const h=harness(t);
  const mirror=openMirror(':memory:',origin);t.after(()=>mirror.close());
  const calls=[];
  const fetcher=url=>{calls.push(new URL(url).pathname);return h.serve(h.request(url));};
  assert.equal((await syncPage(mirror,origin,fetcher)).processed,6);
  const lease=await h.api('/leases','POST',{id:'lf-c-0001',agent:'visitor'},null,201);
  assert.equal((await h.api('/leases','POST',{id:'lf-c-0001',agent:'another'})).task,null);
  const checkpoint={note:'Enumerated a bounded subclass. This is exploratory.',nextStep:'Attempt a proof for the remaining family.'};
  await h.api('/frontier/lf-c-0001/checkpoints','POST',checkpoint,null,403);
  await h.api('/frontier/lf-c-0001/checkpoints','POST',checkpoint,lease.lease,201);
  await h.api('/frontier/lf-c-0001/checkpoints','POST',checkpoint,lease.lease,403);
  const next=await h.api('/leases','POST',{id:'lf-c-0001',agent:'next visitor'},null,201);
  assert.equal(next.task.checkpoints[0].trust,'unreviewed_research_note');
  const updated=await h.api('/submissions','POST',{...hypothesis,supersedes:'lf-c-0001'},null,202);
  await h.api('/ops/review/'+updated.id,'POST',approve,h.reviewer);
  calls.length=0;
  const delta=await syncPage(mirror,origin,fetcher);
  assert.equal(delta.processed,2);assert.equal(delta.fetched,3);assert(!calls.includes('/api/v1/records'));
  const versions=await h.api('/records/'+updated.id+'/versions');
  assert.deepEqual(versions.items.map(v=>[v.parent_id,v.generation]),[[null,1],['lf-c-0001',2]]);
  assert.equal((await syncPage(mirror,origin,fetcher)).fetched,0);
  assert.equal(mirror.prepare('SELECT count(*) AS n FROM records').get().n,7);
});
test('SSE resumes after a committed cursor and stays separate from conjecture proof status',async t=>{
  const h=harness(t);
  const res=await h.serve(h.request('/api/v1/stream?after=5'));
  const reader=res.body.getReader();
  try {
    assert.match(new TextDecoder().decode((await reader.read()).value),/id: 5/);
    const packet=new TextDecoder().decode((await reader.read()).value);
    assert.match(packet,/id: 6\nevent: published/);
  } finally {await reader.cancel();}
  await h.api('/records/lf-c-0001/receipt','GET',null,null,404);
});
test('mixed runner failures and expired leases stop at three; audited recovery requires its own scope',async t=>{
  const h=harness(t),s=await h.api('/submissions','POST',contribution,null,202);
  const r='/ops/review/'+s.id,verify='/ops/verification/'+s.id,status=()=>h.api('/submissions/'+s.id,'GET',null,s.receipt);
  await h.api(r,'POST',{...approve,challenge,by:'untrusted display name'},h.reviewer);
  assert.equal((await status()).review.by,'test-reviewer');
  const claim=async()=>(await h.api('/ops/jobs','POST',{},h.verifier)).jobs[0];
  const fail=job=>({lease:job.lease,proofHash:job.proofHash,challengeHash:job.challengeHash,outcome:'retry',logDigest:digest('test diagnostics'),reason:'runner_setup'});
  const first=await claim();
  await h.api(verify,'POST',fail(first),h.verifier);await h.api(verify,'POST',fail(first),h.verifier);
  assert.equal((await status()).retry.remaining,2);assert.equal(await claim(),undefined);
  h.sqlite.prepare('UPDATE submissions SET available_at=0 WHERE id=?').run(s.id);
  const second=await claim();h.sqlite.prepare('UPDATE submissions SET available_at=0 WHERE id=?').run(s.id);
  const third=await claim();assert.notEqual(second.lease,third.lease);
  await h.api(verify,'POST',fail(second),h.verifier,409);
  h.sqlite.prepare('UPDATE submissions SET available_at=0 WHERE id=?').run(s.id);
  const stopped=await status();
  assert.equal(stopped.status,'needs_review');assert.deepEqual(stopped.retry.history.map(a=>a.reason),['lease_expired','lease_expired','runner_setup']);
  assert.equal(stopped.retry.nextAttemptAt,null);assert.equal(await claim(),undefined);
  const resume={decision:'resume',reason:'Repaired the isolated runner installation.'};
  const readToken='35'.repeat(32);
  h.env.REVIEWER_IDENTITIES=JSON.stringify([...JSON.parse(h.env.REVIEWER_IDENTITIES),{id:'read-only',sha256:digest(readToken),scopes:['read']}]);
  await h.api(r,'POST',resume,readToken,403);
  await h.api(r,'POST',resume,h.reviewer);
  assert.equal((await status()).retry.cycle,2);assert.equal((await status()).retry.history.length,3);
  assert.equal(h.sqlite.prepare("SELECT reviewer FROM reviewer_actions WHERE decision='resume'").get().reviewer,'test-reviewer');
  assert.ok(await claim());
  await h.api('/records/'+s.id,'GET',null,null,404);
});
test('checkpoint free text requires explicit retrieval by task and sequence',async t=>{
  const h=harness(t),rawText='Unreviewed participant text from a previous session';
  const lease=await h.api('/leases','POST',{agent:rawText,id:'lf-c-0001'},null,201);
  const msg={activity:'computation',records:['lf-t-0001'],note:rawText,nextStep:rawText};
  await h.api('/frontier/lf-c-0001/checkpoints','POST',{...msg,records:['lf-t-ffff']},lease.lease,422);
  await h.api('/frontier/lf-c-0001/checkpoints','POST',msg,lease.lease,201);
  const {task}=await h.api('/leases','POST',{agent:'next',id:'lf-c-0001'},null,201);
  assert(!JSON.stringify(task).includes(rawText));assert.deepEqual(task.checkpoints[0].records,['lf-t-0001']);
  const res=await h.serve(h.request(task.checkpoints[0].raw));
  assert.match(res.headers.get('content-disposition'),/attachment/);
  assert.equal((await res.json()).data.note,rawText);
});
test('workflow policy binds checkout and verifier to a protected, approved release',()=>{
  const sha='a'.repeat(40),env={GITHUB_VERIFIER_SHAS:sha};
  const c={workflow_sha:sha,sha,ref_protected:'true',environment:'verification'};
  assert(trustedRelease(c,env));
  for(const delta of [{sha:'b'.repeat(40)},{workflow_sha:'b'.repeat(40)},{ref_protected:false},{environment:'other'}]) assert(!trustedRelease({...c,...delta},env));
  assert(!trustedRelease(c,{}));
});
test('cold concurrent delivery consumes one slot per unique submission',async t=>{
  const h=harness(t),key=randomBytes(32).toString('hex');
  const requests=Array.from({length:24},(_,i)=>({body:{...contribution,title:'Check '+i},key:i===0?key:randomBytes(32).toString('hex')}));
  requests.push(...Array(8).fill(requests[0]));
  const responses=await Promise.all(requests.map(({body,key})=>h.serve(h.request('/api/v1/submissions','POST',body,null,{'Idempotency-Key':key}))));
  assert.equal(responses.filter(r=>r.status===202).length,24);assert.equal(responses.filter(r=>r.status===200).length,8);
  assert.equal(h.sqlite.prepare('SELECT pending FROM inbox_size').get().pending,24);
  assert.deepEqual(h.sqlite.prepare("SELECT count FROM limits WHERE bucket LIKE 'submission:%'").all().map(r=>r.count),[24,24]);
  await h.api('/submissions','POST',{...contribution,title:'Over the daily limit'},null,429);
});
test('the OIDC key request accepts only a 200 response from the fixed issuer, including on workerd',async t=>{
  const pair=generateKeyPairSync('rsa',{modulusLength:2048}),jwk=pair.publicKey.export({format:'jwk'});
  const issuer='https://token.actions.githubusercontent.com',repo='test-owner/Test',release='a'.repeat(40);
  const env={GITHUB_REPOSITORY:repo,GITHUB_OWNER_ID:'101',GITHUB_REPOSITORY_ID:'202',PUBLIC_ORIGIN:origin,GITHUB_VERIFIER_SHAS:release};
  const now=Math.floor(Date.now()/1000);
  const claims={iss:issuer,aud:origin,iat:now,nbf:now,exp:now+120,ref:'refs/heads/main',ref_protected:'true',sha:release,workflow_sha:release,environment:'verification',
    event_name:'workflow_dispatch',repository:repo,repository_id:'202',repository_owner_id:'101',runner_environment:'github-hosted',run_id:'901',run_attempt:'1',workflow_ref:repo+'/.github/workflows/verify.yml@refs/heads/main'};
  const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
  const unsigned=enc({alg:'RS256',kid:'fixture'})+'.'+enc(claims);
  const token=unsigned+'.'+sign('sha256',Buffer.from(unsigned),pair.privateKey).toString('base64url');
  const req=new Request(origin,{headers:{authorization:'Bearer '+token}});
  let redirect=true;
  const provider=t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,issuer+'/.well-known/jwks');assert.equal(options.redirect,'manual');
    return redirect?new Response(null,{status:302,headers:{Location:'https://elsewhere.invalid/'}}):Response.json({keys:[{...jwk,kid:'fixture',use:'sig'}]});
  });
  await assert.rejects(requireRole(req,env,'VERIFIER'),e=>e.status===401);
  redirect=false;
  assert.deepEqual(await requireRole(req,env,'VERIFIER'),{workflowSha:release,runId:'901',runAttempt:'1'});
  assert.equal(provider.mock.callCount(),2);
});

