import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {writeFileSync,readFileSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDatabase} from './candidate/tools/local-db.mjs';
import {openDatabase as older} from './baseline/tools/local-db.mjs';
import worker from './candidate/dist/server/index.js';
const digest=x=>createHash('sha256').update(x).digest('hex'),secret=()=>randomBytes(32).toString('hex');
const dec=secret(),resume=secret(),verifier=secret(),read=secret();
const identities=JSON.stringify([[dec,'editor.decide',['read','decide']],[resume,'editor.resume',['resume']],[read,'editor.read',['read']]].map(([t,id,scopes])=>({id,sha256:digest(t),scopes})));
const db=openDatabase(),env={DB:db.binding,REVIEWER_IDENTITIES:identities,localVerifier:t=>t===verifier};
async function call(path,status,body,token,headers={}){
 const r=await worker.fetch(new Request('https://local.invalid/api/v1/'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...headers},body:body?JSON.stringify(body):undefined}),env);
 const b=await r.json();assert.equal(r.status,status,path+' '+JSON.stringify(b));return b;
}
const item=await call('submissions',202,{kind:'theorem',field:'Other',title:'QA',author:'QA',abstract:'QA',statement:'True',significance:'QA',proof:'-- fixed input',claims:['QA.point'],licenseAccepted:true});
const id=item.id, review='ops/review/'+id,finish='ops/verification/'+id;
const approval={decision:'approve',challenge:'-- fixture',by:'client-chosen-name',reason:'QA',statementChecked:true,significanceChecked:true,allClaimsCovered:true};
await call(review,403,approval,read);await call(review,200,approval,dec);
assert.equal((await call('submissions/'+id,200,null,item.receipt)).review.by,'editor.decide');
let previous=[];
const take=async()=> (await call('ops/jobs',200,{},verifier)).jobs;
const receive=job=>({proofHash:job.proofHash,challengeHash:job.challengeHash,lease:job.lease,logDigest:digest('QA'),reason:'resource_limit',outcome:'retry'});
const expire=()=>db.sqlite.prepare('UPDATE submissions SET available_at=0 WHERE id=?').run(id);
for(const step of ['retry','expiry','retry']){
 const [j]=await take();assert.equal(j.id,id);
 const r=receive(j);previous.push(r);
 if(step==='retry'){await call(finish,200,r,verifier);await call(finish,200,r,verifier);}
 expire();
}
for(let i=0;i<4;i++)assert.equal((await take()).length,0);
const state=await call('submissions/'+id,200,null,item.receipt);assert.equal(state.status,'needs_review');assert.equal(state.retry.attempts,3);assert.equal(state.retry.remaining,0);
assert.deepEqual(state.retry.history.map(x=>x.reason),['resource_limit','lease_expired','resource_limit']);
await call(finish,200,previous[0],verifier);await call(finish,409,previous[1],verifier);
const request={decision:'resume',reason:'operator repaired worker',by:'spoofed'};
await call(review,403,request,dec);await call(review,401,request,item.receipt);await call(review,200,request,resume);await call(review,409,request,resume);
const [again]=await take();assert.equal(again.id,id);const row=await call('submissions/'+id,200,null,item.receipt);assert.deepEqual([row.retry.cycle,row.retry.attempts],[2,1]);
assert.equal(db.sqlite.prepare("SELECT reviewer FROM reviewer_actions WHERE decision='resume'").get().reviewer,'editor.resume');
const lease=await call('leases',201,{agent:'QA-free-agent',id:'lf-c-0001'});
await call('frontier/lf-c-0001/checkpoints',201,{note:'QA-free-note',nextStep:'QA-free-next',activity:'computation',records:['lf-t-0001']},lease.lease);
const detail=await call('frontier/lf-c-0001',200),againLease=await call('leases',201,{agent:'QA-reader',id:'lf-c-0001'});
for(const x of [detail,againLease,await call('changes',200)])assert(!JSON.stringify(x).includes('QA-free-'));
assert.equal(detail.checkpoints[0].activity,'computation');assert.deepEqual(detail.checkpoints[0].records,['lf-t-0001']);
const raw=await call(detail.checkpoints[0].raw.replace('/api/v1/',''),200);assert.equal(raw.data.note,'QA-free-note');
const path=join(mkdtempSync(join(tmpdir(),'qa-migration-')),'old.sqlite');
const legacy=older(path);legacy.sqlite.exec("INSERT INTO submissions(id,kind,status,created,updated,body,retry_count,receipt_hash) VALUES('legacy','theorem','approved','t','t','{}',3,'x')");legacy.close();
let upgraded=openDatabase(path);
assert.deepEqual({...upgraded.sqlite.prepare("SELECT verification_hold,attempts FROM submissions WHERE id='legacy'").get()},{verification_hold:1,attempts:3});
upgraded.close();upgraded=openDatabase(path);assert.equal(upgraded.sqlite.prepare("select count(*) n from local_migrations").get().n,3);upgraded.close();db.close();
writeFileSync(new URL('./revised-controls.json',import.meta.url),JSON.stringify({workerSha256:digest(readFileSync(new URL('./candidate/dist/server/index.js',import.meta.url))),mixedAttempts:state.retry.history.map(x=>x.reason),holdStatus:state.status,remaining:state.retry.remaining,afterResume:{cycle:row.retry.cycle,attempts:row.retry.attempts},scopedResume:true,clientSuppliedReviewerIgnored:true,legacyApprovedHeld:true,rawNoteAbsentFromDefaultDetailLeaseAndFeed:true},null,2)+'\n');
console.log('mixed attempt, resume identity, legacy database and structured handoff cases passed');
