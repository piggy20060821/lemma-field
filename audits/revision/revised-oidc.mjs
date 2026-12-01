import {generateKeyPairSync,sign} from 'node:crypto';
import assert from 'node:assert/strict';
import {requireRole} from './candidate/src/auth.js';
const key=generateKeyPairSync('rsa',{modulusLength:2048}),jwk=key.publicKey.export({format:'jwk'});
const issuer='https://token.actions.githubusercontent.com',keyId='independent-local-fixture';
globalThis.fetch=async url=>{assert.equal(url,issuer+'/.well-known/jwks');return Response.json({keys:[{...jwk,kid:keyId,use:'sig'}]});};
const pin='12345'.repeat(8);
const env={GITHUB_VERIFIER_SHAS:pin,PUBLIC_ORIGIN:'https://example.invalid',GITHUB_REPOSITORY:'owner/sample',GITHUB_REPOSITORY_ID:'123',GITHUB_OWNER_ID:'321'},ts=Math.floor(Date.now()/1000);
const claims={workflow_sha:pin,sha:pin,ref_protected:'true',environment:'verification',iss:issuer,aud:env.PUBLIC_ORIGIN,exp:ts+200,iat:ts,nbf:ts-10,repository:env.GITHUB_REPOSITORY,repository_id:'123',repository_owner_id:'321',ref:'refs/heads/main',workflow_ref:'owner/sample/.github/workflows/verify.yml@refs/heads/main',event_name:'schedule',runner_environment:'github-hosted'};
const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
for(const [name,delta,expected] of [['correct',{},1],['different immutable SHA',{workflow_sha:'a'.repeat(40),sha:'a'.repeat(40)},0],['commit mismatches workflow',{sha:'b'.repeat(40)},0],['unprotected ref',{ref_protected:false},0],['different environment',{environment:'staging'},0],['audience',{aud:'unexpected'},0],['repo id',{repository_id:'555'},0],['self-hosted',{runner_environment:'self-hosted'},0],['pull request',{event_name:'pull_request'},0],['other workflow',{workflow_ref:'different'},0],['wrong branch',{ref:'refs/heads/test'},0],['expired',{exp:ts-1},0]]){
  const data=enc({alg:'RS256',kid:keyId})+'.'+enc({...claims,...delta}),sig=sign('sha256',Buffer.from(data),key.privateKey).toString('base64url');
  let accepted=true;
  try{await requireRole(new Request(env.PUBLIC_ORIGIN,{headers:{authorization:'Bearer '+data+'.'+sig}}),env,'VERIFIER');}catch(e){assert.equal(e.status,401);accepted=false;}
  assert.equal(accepted,!!expected);console.log(name,accepted?'accepted':'rejected');
}
