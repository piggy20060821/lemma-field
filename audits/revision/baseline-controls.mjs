// Fixed, offline state-machine controls. No external endpoint or contributor code runs.
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {openDatabase} from './baseline/tools/local-db.mjs';
import worker from './baseline/dist/server/index.js';
const db=openDatabase(),secret=()=>randomBytes(32).toString('hex');
const reviewer=secret(),verifier=secret(),env={DB:db.binding,REVIEWER_TOKEN:reviewer,localVerifier:t=>t===verifier};
async function call(path,status,body,token){
 const r=await worker.fetch(new Request('https://local.invalid/api/v1/'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined}),env);
 assert.equal(r.status,status,path);return r.json();
}
const fake={kind:'theorem',field:'Other',title:'Independent control',author:'QA',abstract:'Control',statement:'True',significance:'QA control',proof:'-- fixture data only',claims:['Control.X'],licenseAccepted:true};
const item=await call('submissions',202,fake);const id=item.id;
await call('ops/review/'+id,200,{decision:'approve',by:'reviewer',reason:'QA',challenge:'-- fixture only',significanceChecked:true,statementChecked:true,allClaimsCovered:true},reviewer);
const trace=[];const digest=createHash('sha256').update('fixed').digest('hex');let last;
for(let i=0;i<8;i++){
 const [job]=(await call('ops/jobs',200,{},verifier)).jobs;
 assert.equal(job.id,id);
 const result={lease:job.lease,proofHash:job.proofHash,challengeHash:job.challengeHash,logDigest:digest,outcome:'retry'};
 if(i<4){db.sqlite.prepare('UPDATE submissions SET available_at=0 WHERE id=?').run(id);trace.push('lease expired');}
 else {
    await call('ops/verification/'+id,200,result,verifier);await call('ops/verification/'+id,200,result,verifier);
    const r=db.sqlite.prepare('SELECT status,retry_count FROM submissions WHERE id=?').get(id);assert.equal(r.retry_count,i-3);
    trace.push('one retry counted; identical replay not charged');
    db.sqlite.prepare('UPDATE submissions SET available_at=0 WHERE id=?').run(id);
 }
 last=result;
}
assert((await call('ops/jobs',200,{},verifier)).jobs.length===1);
const lease=await call('leases',201,{id:'lf-c-0001',agent:'ordinary-QA'});
await call('frontier/lf-c-0001/checkpoints',201,{note:'ordinary workshop observation',nextStep:'repeat sample'},lease.lease);
const published=await call('frontier/lf-c-0001',200);
assert.equal(published.checkpoints[0].note,'ordinary workshop observation');
writeFileSync(new URL('./baseline-controls.json',import.meta.url),JSON.stringify({leaseTrace:trace,afterwardsStillDispatched:true,ordinaryPublicTaskShowsCheckpoint:true},null,2)+'\n');
db.close();
