import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
const project=resolve(process.argv[2]??fileURLToPath(new URL('./candidate',import.meta.url)));
const started=new Date().toISOString(),hash=x=>createHash('sha256').update(x).digest('hex'),key=()=>randomBytes(32).toString('hex'),editor=key(),temp=mkdtempSync(join(tmpdir(),'independent-http-'));
const proof=i=>({title:'QA independent '+i,author:'QA',kind:'theorem',field:'Other',statement:'True',abstract:'fixed QA',significance:'QA',claims:['LocalQA.claim'+i],proof:'-- audited fixture '+i,licenseAccepted:true});
async function server(file){
 const reserve=createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');const port=reserve.address().port;await new Promise(y=>reserve.close(y));
 const child=spawn(process.execPath,['tools/server.mjs'],{cwd:project,env:{PATH:process.env.PATH,PORT:String(port),LEMMAFIELD_DATABASE:file,REVIEWER_IDENTITIES:JSON.stringify([{id:'qa.http',sha256:hash(editor),scopes:['read','decide']}])},stdio:['ignore','pipe','inherit']});
 const exit=once(child,'exit');await Promise.race([once(child.stdout,'data'),exit.then(()=>{throw Error('server exited')})]);
 return {close:async()=>{child.kill('SIGTERM');await exit},request:async(path,body,token,retry)=>{
   const start=performance.now(),r=await fetch('http://127.0.0.1:'+port+'/api/v1/'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(retry?{'Idempotency-Key':retry}:{})},body:body?JSON.stringify(body):undefined});
   return {status:r.status,value:await r.json(),elapsed:performance.now()-start};
 }};
}
const file=join(temp,'first.sqlite'),keys=Array.from({length:24},key);
let s=await server(file);let accepted,burst,duplicateCheck;
try{
 const begin=performance.now();
 accepted=await Promise.all(keys.map((k,i)=>s.request('submissions',proof(i),null,k)));burst=performance.now()-begin;
 assert(accepted.every(r=>r.status===202));assert.equal(new Set(accepted.map(r=>r.value.id)).size,24);
 duplicateCheck=await Promise.all(Array.from({length:12},()=>s.request('submissions',proof(0),null,keys[0])));
 assert(duplicateCheck.every(r=>r.status===200&&r.value.id===accepted[0].value.id&&r.value.receipt===accepted[0].value.receipt));
 assert.equal((await s.request('submissions',proof(98),null,keys[0])).status,409);
 assert.equal((await s.request('submissions',proof(24),null,key())).status,429);
 assert.equal((await s.request('records?aliases=1')).value.items.length,6);
 for(const r of accepted)assert.equal((await s.request('records/'+r.value.id)).status,404);
}finally{await s.close();}
s=await server(file);
try{
 for(const [i,r] of accepted.entries()){
  assert.equal((await s.request('submissions/'+r.value.id,null,r.value.receipt)).value.status,'queued');
  assert.equal((await s.request('submissions',proof(i),null,keys[i])).value.id,r.value.id);
 }
 assert.equal((await s.request('ops/review',null,editor)).status,200);
 assert.equal((await s.request('ops/review/'+accepted[0].value.id,{decision:'reject',reason:'QA'},editor)).status,200);
}finally{await s.close();}
const readCounts=file=>{const db=new DatabaseSync(file,{readOnly:true});try{return Object.fromEntries(['catalog','events','submissions','retry_keys'].map(t=>[t,db.prepare('SELECT count(*) n FROM '+t).get().n]).concat([['pending',db.prepare('SELECT pending FROM inbox_size').get().pending]]));}finally{db.close();}};
const uniqueCounts=readCounts(file);assert.deepEqual(uniqueCounts,{catalog:6,events:6,submissions:24,retry_keys:24,pending:23});
const coldFile=join(temp,'cold.sqlite');s=await server(coldFile);let cold;
try{const shared=key();cold=await Promise.all(Array.from({length:16},()=>s.request('submissions',proof(99),null,shared)));assert.equal(new Set(cold.map(r=>r.value.id)).size,1);assert(cold.every(r=>[200,202].includes(r.status)));assert.equal(cold.filter(r=>r.status===202).length,1);}finally{await s.close();}
const coldCounts=readCounts(coldFile);assert.deepEqual(coldCounts,{catalog:6,events:6,submissions:1,retry_keys:1,pending:1});
const combinedFile=join(temp,'combined.sqlite');s=await server(combinedFile);
let combined;
try {
 const requests=[...Array.from({length:8},()=>0),...Array.from({length:24},(_,i)=>i)];
 const responses=await Promise.all(requests.map(i=>s.request('submissions',proof(i),null,keys[i])));
 const distinctAccepted=new Set(responses.filter(r=>r.value.id).map(r=>r.value.id));
 const perStatus=Object.fromEntries([...new Set(responses.map(r=>r.status))].map(code=>[code,responses.filter(r=>r.status===code).length]));
 combined={offeredConcurrent:32,differentKeys:24,statuses:perStatus,distinctCommitted:distinctAccepted.size};
} finally { await s.close(); }
const charge=file=>{const db=new DatabaseSync(file,{readOnly:true});try{return db.prepare("SELECT count FROM limits ORDER BY count").all().map(x=>x.count);}finally{db.close();}};
combined.stored=readCounts(combinedFile);combined.rateCharges=charge(combinedFile);
assert.deepEqual(combined.statuses,{'200':8,'202':24});assert.equal(combined.distinctCommitted,24);assert.deepEqual(combined.rateCharges,[24,24]);assert.deepEqual(charge(coldFile),[1,1]);
const ms=x=>Number(x.toFixed(3)),times=accepted.map(r=>r.elapsed).sort((a,b)=>a-b);
const distribution=rows=>rows.reduce((v,r)=>(v[r.status]=(v[r.status]??0)+1,v),{});
const result={startedUtc:started,finishedUtc:new Date().toISOString(),workerSha256:hash(readFileSync(join(project,'dist/server/index.js'))),environment:{node:process.version,platform:process.platform,arch:process.arch},uniqueBurst:{concurrency:24,requests:24,statuses:distribution(accepted),wallMs:ms(burst),p50Ms:ms(times[11]),p95Ms:ms(times[22]),p99Ms:ms(times[23])},warmReplay:{concurrency:12,statuses:distribution(duplicateCheck)},mixedSameAndDifferentKeys:combined,coldReplay:{rateCharges:charge(coldFile),freshDatabase:true,concurrency:16,statuses:distribution(cold),counts:coldCounts},afterFileReopenAndOneReviewerRejection:uniqueCounts,unknownPublicReads404:24,privateReceiptsRecovered:24,quota25:429,changedBodyExistingKey:409};
writeFileSync(new URL('./http-write.json',import.meta.url),JSON.stringify(result,null,2)+'\n');console.log(result);
