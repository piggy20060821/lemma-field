import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {Readable} from 'node:stream';
import {openDatabase} from './local-db.mjs';
import {inherit} from './inherit.mjs';
import worker from '../dist/server/index.js';

const fixture=JSON.parse(await readFile(new URL('../verifier/fixtures/parent-graph.json',import.meta.url),'utf8'));
const {binding,close}=openDatabase(), hash=s=>createHash('sha256').update(s).digest('hex');
const reviewer=randomBytes(32).toString('hex'), verifier=randomBytes(32).toString('hex');
const env={DB:binding,REVIEWER_IDENTITIES:JSON.stringify([{id:'fixture-reviewer',sha256:hash(reviewer),scopes:['decide']}]),localVerifier:t=>t===verifier};
let origin;
const server=createServer(async(req,res)=>{
  const init={method:req.method,headers:req.headers};
  if(req.method==='POST') Object.assign(init,{body:Readable.toWeb(req),duplex:'half'});
  const result=await worker.fetch(new Request(new URL(req.url,origin),init),env);
  res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
origin='http://127.0.0.1:'+server.address().port;
const tmp=await mkdtemp(join(tmpdir(),'lemmafield-graph-'));
async function api(path,data,token,expected=200) {
  const result=await fetch(origin+'/api/v1'+path,{method:data?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(data?{body:JSON.stringify(data)}:{})});
  const value=await result.json();assert.equal(result.status,expected,JSON.stringify(value));return value;
}
async function publish(f,parents) {
  const paper=f.claims.length>1;
  const payload={kind:paper?'paper':'theorem',field:'Number theory',title:f.claims[0],author:'Independent test client',abstract:'Reproducible modular arithmetic test fixture.',
    statement:'The named arithmetic identities hold for every natural number.',significance:'Independent module composition acceptance in an isolated test catalog.',claims:f.claims,
    licenseAccepted:true,proof:f.fragment??f.proof,...(paper?{paper:'Arithmetic identities used in the modular composition acceptance test.'}:{}),...(parents?{parents}:{})};
  const s=await api('/submissions',payload,null,202);
  await api('/ops/review/'+s.id,{decision:'approve',reason:'Frozen independent arithmetic targets for the acceptance fixture.',significanceChecked:true,statementChecked:true,allClaimsCovered:true,challenge:f.challengeFragment??f.challenge},reviewer);
  const job=(await api('/ops/jobs',{},verifier)).jobs[0];
  assert.equal(job.id,s.id);assert.equal(job.proof,f.proof);assert.equal(job.challenge,f.challenge);
  const report={...f.receipt,lease:job.lease};
  if(parents) {
    const {dependencyAudit,...missing}=report;
    await api('/ops/verification/'+job.id,missing,verifier,422);
    const wrong=structuredClone(report);wrong.dependencyAudit.targets['Child.three'][0].module='0'.repeat(64);
    await api('/ops/verification/'+job.id,wrong,verifier,422);
  }
  await api('/ops/verification/'+job.id,report,verifier);
  return {id:s.id,version:1,proofHash:f.proofHash,challengeHash:f.challengeHash};
}
try {
  const parents=[];
  for(const p of fixture.parents) parents.push(await publish(p));
  const child=await publish(fixture.child,parents);
  const record=await api('/records/'+child.id),receipt=await api('/records/'+child.id+'/receipt');
  for(const type of ['imports','kernel_uses']) assert.deepEqual(record.edges.filter(e=>e.type===type).map(e=>e.target).sort(),parents.map(p=>p.id).sort());
  assert.deepEqual(receipt.dependencyAudit.targets['Child.unused'],[]);
  assert.equal(receipt.dependencyAudit.targets['Child.three'].length,3);
  const cwd=join(tmp,'new-agent'),m=await inherit(origin,child.id,cwd);
  assert.equal(m.nodes.length,4);assert.deepEqual(m.imports,[child.proofHash]);
  const pinned=['4d1860effae35d101c93132fce2fef4d93c99e9dfe607ee1c45f284232c18e1d','08d1c53a1d9807cb9a9a97886067c5ea88457023ca5924424c05df4001c8da47','b858eb24443e894c92ffd20f28ccdcd020697623fd2d5e03d84a46b63b28edad','1003acb90e503fafb5e69020e84362cebc18d6a6ca774121a813d058ca4ed0fb'];
  assert.deepEqual(m.artifacts.map(a=>a.sha256).sort(),pinned.sort());
  const compile=process.argv.includes('--compile');
  if(compile) {
    const opts={cwd,encoding:'utf8',timeout:90000,stdio:'pipe'};
    const proof='theorem Fresh.graphReuse (n : Nat) : n * 1 = n := (Child.three n).2.2\n';
    await writeFile(join(cwd,'New.lean'),'import Inherited\n'+proof);
    execFileSync('lake',['build','Inherited'],opts);execFileSync('lake',['env','lean','New.lean'],opts);
    await writeFile(join(cwd,'NoImport.lean'),'import Init\n'+proof);
    assert.throws(()=>execFileSync('lake',['env','lean','NoImport.lean'],opts),e=>e.status===1&&/unknown/i.test(String(e.stdout)));
  }
  console.log(JSON.stringify({transport:'loopback HTTP',verifiedParents:3,verifiedChild:child.proofHash,importedModules:m.artifacts.length,
    auditedPaths:receipt.dependencyAudit.targets,compiledNewTheorem:compile?'Fresh.graphReuse':null,withoutImport:compile?'rejected':null}));
} finally {
  await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});close();await rm(tmp,{recursive:true,force:true});
}
