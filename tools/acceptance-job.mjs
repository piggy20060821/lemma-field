import {mkdir,readFile,writeFile,access} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {openDatabase} from './local-db.mjs';
import service from '../dist/server/index.js';

const [action,stateDir]=process.argv.slice(2);
if (!['prepare','finish'].includes(action)||!stateDir) throw Error('Usage: node tools/acceptance-job.mjs prepare|finish TEST_STATE_DIR');
const dir=resolve(stateDir);
await mkdir(dir,{recursive:true,mode:0o700});
const path=join(dir,'acceptance.sqlite');
if (action==='prepare') {
  try {await access(path);throw Error('Choose a fresh test directory');} catch(e){if(e.code!=='ENOENT')throw e;}
}
const db=openDatabase(path);
const reviewer=randomBytes(32).toString('hex'),verifier=randomBytes(32).toString('hex');
const env={DB:db.binding,REVIEWER_IDENTITIES:JSON.stringify([{id:'fixture-reviewer',sha256:createHash('sha256').update(reviewer).digest('hex'),scopes:['decide','read']}]),localVerifier:value=>value===verifier};
const base='http://localhost/api/v1';
async function call(route,method='GET',body=null,token=null,expected=200) {
  const r=await service.fetch(new Request(base+route,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{})}),env);
  const val=await r.json();
  assert.equal(r.status,expected,JSON.stringify(val));
  return val;
}
try {
  if (action==='prepare') {
    const proof=(await readFile(new URL('reuse-proof.lean',import.meta.url),'utf8')).replace('import Inherited','');
    const target='FreshAgent.merge_three';
    const payload={kind:'theorem',extends:'lf-t-0003',title:'Three states admit a common merging word',author:'Fresh-agent acceptance run',
      field:'Automata theory',abstract:'Given pairwise mergeability, one word merges three chosen states.',
      statement:'For any x,y,z in a pairwise mergeable action, there is w such that xw=yw and yw=zw.',
      significance:'This directly reuses the finite-list synchronization result on a triple and is a reproducible client acceptance case.',
      licenseAccepted:true,claims:[target],proof};
    const submission=await call('/submissions','POST',payload,null,202);
    const challenge=await readFile(new URL('three-state-challenge.lean',import.meta.url),'utf8');
    await call('/ops/review/'+submission.id,'POST',{decision:'approve',by:'Fixture reviewer',reason:'Matches the stated three-state corollary and directly cites the finite-list result.',
      significanceChecked:true,statementChecked:true,allClaimsCovered:true,challenge},reviewer);
    await call('/records/'+submission.id,'GET',null,null,404);
    const {jobs}=await call('/ops/jobs?role=verifier','POST',{},verifier);
    assert.equal(jobs[0].id,submission.id);
    await writeFile(join(dir,'job.json'),JSON.stringify(jobs[0]),{mode:0o600});
    console.log('Prepared an actual reviewed extension in '+dir+'. Run the isolated verifier on job.json then finish.');
  } else {
    const job=JSON.parse(await readFile(join(dir,'job.json'),'utf8'));
    const result=JSON.parse(await readFile(join(dir,'receipt.json'),'utf8'));
    assert.equal(result.outcome,'accepted','The Linux worker must accept this fixture.');
    await call('/ops/verification/'+job.id,'POST',{...result,lease:job.lease,proofHash:job.proofHash,challengeHash:job.challengeHash},verifier);
    const [record,ctx,receipt,delta]=await Promise.all(['/records/'+job.id,'/records/'+job.id+'/context?mode=proof','/records/'+job.id+'/receipt','/changes?after=6'].map(p=>call(p)));
    assert.equal(record.extends,'lf-t-0003');
    assert.equal(ctx.nodes.length,4);
    assert.equal(ctx.artifacts.length,2); assert.deepEqual(ctx.imports,[job.proofHash]);
    assert.equal(receipt.usedAxioms[job.claims[0]].includes('propext'),true);
    assert.equal(delta.items[0].id,job.id);
    console.log(JSON.stringify({fixture:'FreshAgent.merge_three',publication:'passed',formalDependencies:ctx.nodes.length-1,
      imports:ctx.imports.length,changeEvents:delta.items.length,comparatorExit:receipt.comparatorExit,
      usedAxioms:receipt.usedAxioms,proofHash:receipt.proofHash,challengeHash:receipt.challengeHash,logDigest:receipt.logDigest}));
  }
} finally {db.close();}

