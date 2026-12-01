import { sha,checkToken,tokenFrom,problem } from './http.js';
const issuer='https://token.actions.githubusercontent.com';
let keyset,refreshAfter=0;
function bytes(s) {
  return Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
}
function decode(s) { return JSON.parse(new TextDecoder().decode(bytes(s))); }
async function verifyWorkflow(token,env) {
  if (!env.GITHUB_REPOSITORY_ID || !env.GITHUB_OWNER_ID || !env.GITHUB_REPOSITORY || !env.PUBLIC_ORIGIN) return false;
  if (token.length>16000) return false;
  try {
    const parts=token.split('.');
    if (parts.length!==3) return false;
    const head=decode(parts[0]),claims=decode(parts[1]),now=Math.floor(Date.now()/1000);
    if (head.alg!=='RS256' || typeof head.kid!=='string' || claims.iss!==issuer ||
        claims.aud!==env.PUBLIC_ORIGIN || ![claims.exp,claims.iat,claims.nbf].every(Number.isSafeInteger) ||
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
    return crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,bytes(parts[2]),new TextEncoder().encode(parts[0]+'.'+parts[1]));
  } catch {return false;}
}
export async function requireRole(request,env,role) {
  if (role==='VERIFIER') {
    if (await verifyWorkflow((request.headers.get('authorization')??'').replace(/^Bearer /,''),env)) return;
    // Only the local Node adapter can inject this function. The hosted environment has string bindings.
    if (typeof env.localVerifier==='function' && await env.localVerifier(tokenFrom(request))) return;
  } else if (role==='REVIEWER' && env.REVIEWER_TOKEN && await checkToken(tokenFrom(request),await sha(env.REVIEWER_TOKEN))) return;
  problem(401,'unauthorized','A valid '+role.toLowerCase()+' identity is required.');
}

