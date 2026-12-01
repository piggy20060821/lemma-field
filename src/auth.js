import { checkToken,tokenFrom,problem,hashPattern } from './http.js';
const issuer='https://token.actions.githubusercontent.com';
let keyset,refreshAfter=0;
function bytes(s) {
  return Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
}
function decode(s) { return JSON.parse(new TextDecoder().decode(bytes(s))); }
export function trustedRelease(claims,env) {
  const pins=(env.GITHUB_VERIFIER_SHAS??'').split(',').map(p=>p.trim());
  return pins.length<=8 && pins.every(p=>/^[a-f0-9]{40}$/.test(p)) &&
    pins.includes(claims.workflow_sha) && claims.sha===claims.workflow_sha &&
    (claims.ref_protected===true || claims.ref_protected==='true') && claims.environment==='verification';
}
async function verifyWorkflow(token,env) {
  if (!env.GITHUB_REPOSITORY_ID || !env.GITHUB_OWNER_ID || !env.GITHUB_REPOSITORY || !env.PUBLIC_ORIGIN) return false;
  if (token.length>16000) return false;
  try {
    const parts=token.split('.');
    if (parts.length!==3) return false;
    const head=decode(parts[0]),claims=decode(parts[1]),now=Math.floor(Date.now()/1000);
    if (head.alg!=='RS256' || typeof head.kid!=='string' || claims.iss!==issuer ||
        claims.aud!==env.PUBLIC_ORIGIN || !trustedRelease(claims,env) || ![claims.exp,claims.iat,claims.nbf].every(Number.isSafeInteger) ||
        claims.exp<=now || claims.iat>now+30 || claims.nbf>now+30 || claims.iat<now-900 ||
        claims.repository!==env.GITHUB_REPOSITORY || claims.repository_id!==env.GITHUB_REPOSITORY_ID ||
        claims.repository_owner_id!==env.GITHUB_OWNER_ID || claims.ref!=='refs/heads/main' ||
        !['schedule','workflow_dispatch'].includes(claims.event_name) || claims.runner_environment!=='github-hosted' ||
        claims.workflow_ref!==env.GITHUB_REPOSITORY+'/.github/workflows/verify.yml@refs/heads/main') return false;
    if (!keyset || now>=refreshAfter) {
      const r=await fetch(issuer+'/.well-known/jwks',{redirect:'error',signal:AbortSignal.timeout(5000)});
      if (!r.ok) return false;
      keyset=(await r.json()).keys;
      refreshAfter=now+300;
    }
    const jwk=keyset.find(key=>key.kid===head.kid && key.kty==='RSA' && (!key.use||key.use==='sig'));
    if (!jwk) return false;
    const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    const verified=await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,bytes(parts[2]),new TextEncoder().encode(parts[0]+'.'+parts[1]));
    return verified && {workflowSha:claims.workflow_sha,runId:claims.run_id,runAttempt:claims.run_attempt};
  } catch {return false;}
}
export async function requireRole(request,env,role,scope='read') {
  if (role==='VERIFIER') {
    const identity=await verifyWorkflow((request.headers.get('authorization')??'').replace(/^Bearer /,''),env);
    if (identity) return identity;
    // Only the local Node adapter can inject this function. The hosted environment has string bindings.
    if (typeof env.localVerifier==='function' && await env.localVerifier(tokenFrom(request))) return;
  } else if (role==='REVIEWER') {
    let identities;
    try {identities=JSON.parse(env.REVIEWER_IDENTITIES??'[]');} catch {identities=null;}
    if (Array.isArray(identities) && identities.length<=64) {
      const seenIds=new Set(),seenHashes=new Set();
      for(const entry of identities) {
        if(!entry || !/^[a-z][a-z0-9._-]{1,63}$/.test(entry.id??'') || !hashPattern.test(entry.sha256??'') ||
            seenIds.has(entry.id)||seenHashes.has(entry.sha256)||!Array.isArray(entry.scopes)||
            entry.scopes.some(s=>!['read','decide','resume'].includes(s))) problem(503,'reviewer_config','Reviewer identities require operator attention.');
        seenIds.add(entry.id);seenHashes.add(entry.sha256);
      }
      for(const entry of identities) {
        if(await checkToken(tokenFrom(request),entry.sha256)) {
          if(entry.expiresAt!=null && !(Date.parse(entry.expiresAt)>Date.now())) break;
          if(!entry.scopes.includes(scope)) problem(403,'review_scope','This reviewer has no permission for this operation.');
          return entry.id;
        }
      }
    }
  }
  problem(401,'unauthorized','A valid '+role.toLowerCase()+' identity is required.');
}

