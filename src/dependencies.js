import {problem,one,sha,idPattern,hashPattern,list} from './http.js';

const maxModules=32, maxRecords=64, maxClaims=256, maxBytes=2*1024*1024;
const invalid=(message)=>problem(422,'dependency_lock',message);
const compare=(a,b)=>a<b?-1:a>b?1:0;

export async function resolveParents(db,requested) {
  const roots=list(requested,'parents',8);
  if (!roots.length) invalid('Supply at least one immutable parent record.');
  const pins=new Map(), modules=new Map(), versions=new Map(), names=new Map(), visiting=new Set();
  let bytes=0;
  async function visit(pin) {
    if (!pin || typeof pin!=='object' || !idPattern.test(pin.id??'') ||
        Object.keys(pin).some(k=>!['id','version','proofHash','challengeHash'].includes(k)) ||
        (pin.version!=null && (!Number.isSafeInteger(pin.version)||pin.version<1)) ||
        ['proofHash','challengeHash'].some(k=>pin[k]!=null&&!hashPattern.test(pin[k])))
      invalid('Each parent needs an immutable record ID and optional exact generation or SHA-256 pins.');
    if (visiting.has(pin.id)) invalid('Cyclic parent imports.');
    let value=pins.get(pin.id);
    if (!value) {
      if (pins.size>=maxRecords) invalid('The import closure exceeds 64 record versions.');
      const row=await one(db,`SELECT c.details,v.root_id,v.generation FROM catalog c JOIN versions v ON v.record_id=c.id
        WHERE c.id=? AND c.kind IN ('theorem','paper')`,pin.id);
      if (!row) invalid('Every parent must be an already published proof.');
      const item=JSON.parse(row.details);
      if (!hashPattern.test(item.proofHash??'')||!hashPattern.test(item.challengeHash??'')||!item.verification || !item.claims?.length)
        invalid('The parent has no reproducible mathematical artifacts.');
      if (versions.has(row.root_id) && versions.get(row.root_id)!==pin.id) invalid('Two versions of the same research record cannot be loaded together.');
      versions.set(row.root_id,pin.id);
      value={id:pin.id,version:row.generation,proofHash:item.proofHash,challengeHash:item.challengeHash};
      pins.set(pin.id,value);visiting.add(pin.id);
      for (const ancestor of item.parents??[]) await visit(ancestor);
      visiting.delete(pin.id);
      let module=modules.get(item.proofHash);
      if (!module) {
        if (modules.size>=maxModules) invalid('The import closure exceeds 32 Lean modules.');
        const [a,b]=await Promise.all([one(db,'SELECT content FROM objects WHERE digest=?',item.proofHash),one(db,'SELECT content FROM objects WHERE digest=?',item.challengeHash)]);
        if (!a||!b||await sha(a.content)!==item.proofHash||await sha(b.content)!==item.challengeHash)
          problem(503,'parent_artifact','A published parent failed its content integrity check.');
        bytes+=new TextEncoder().encode(a.content).length+new TextEncoder().encode(b.content).length;
        if(bytes>maxBytes) invalid('The combined parent sources exceed 2 MiB.');
        module={sha256:item.proofHash,source:a.content,challengeSha256:item.challengeHash,challenge:b.content,claims:[]};
        modules.set(item.proofHash,module);
      }
      if(module.challengeSha256!==item.challengeHash) invalid('The same source was frozen against different statements.');
      for (const claim of item.claims) {
        if(names.has(claim)&&names.get(claim).hash!==item.proofHash) invalid('Two different Lean modules export the same claim name: '+claim);
        if(!names.has(claim)) names.set(claim,{hash:item.proofHash,records:[]});
        names.get(claim).records.push(pin.id);
        if(!module.claims.includes(claim)) module.claims.push(claim);
      }
      if(names.size>maxClaims) invalid('The closure exceeds 256 parent claims.');
    }
    if(['version','proofHash','challengeHash'].some(k=>pin[k]!=null&&value[k]!==pin[k])) invalid('A requested version or content digest differs from the published record.');
    return value;
  }
  const direct=[];
  for(const p of roots) {
    const lock=await visit(p);
    if(direct.some(x=>x.id===lock.id)) invalid('Repeated direct parent.');
    direct.push(lock);
  }
  direct.sort((a,b)=>compare(a.id,b.id));
  const manifest={version:1,roots:[...new Set(direct.map(x=>x.proofHash))].sort(),modules:[...modules.values()].sort((a,b)=>compare(a.sha256,b.sha256))};
  for(const m of manifest.modules) m.claims.sort();
  const digest=await sha(JSON.stringify([1,manifest.roots,manifest.modules.map(m=>[m.sha256,m.challengeSha256,m.claims])]));
  return {direct,manifest,digest,names};
}

export function withParentImports(source,roots) {
  // FieldDeps is reserved. Both independently supplied fragments receive the same byte-exact header.
  if(source.includes('FieldDeps')) invalid('The registry supplies all FieldDeps imports from the immutable parent pins.');
  return roots.map(h=>'import FieldDeps.D'+h+'\n').join('')+source;
}
export async function kernelUses(db,item,audit) {
  if(!item.parents) {
    if(audit!=null) invalid('Unexpected parent provenance for a self-contained job.');
    return {edges:[],comparatorTargets:item.claims};
  }
  const {digest,names}=await resolveParents(db,item.parents);
  if(digest!==item.parentManifestSha256||audit?.version!==1||audit.method!=='lean-export-parent-closure-v1'||
      audit.manifestSha256!==digest||!hashPattern.test(audit.referenceExportSha256??'')||!audit.targets||
      Object.keys(audit.targets).length!==item.claims.length) invalid('The audited parent exports do not match the frozen manifest.');
  const used=new Set();
  for(const claim of item.claims) {
    const paths=audit.targets[claim];
    if(!Array.isArray(paths)||paths.length>maxClaims) invalid('Missing per-target parent evidence.');
    const seen=new Set();
    for(const usage of paths) {
      const named=names.get(usage?.declaration), path=usage?.path;
      if(!named||named.hash!==usage.module||seen.has(usage.declaration)||!Array.isArray(path)||
          path.length<2||path.length>256||path[0]!==claim||path.at(-1)!==usage.declaration||
          path.some(n=>typeof n!=='string'||n.length>512||!n.length)) invalid('A dependency path does not identify a frozen parent claim.');
      seen.add(usage.declaration);
      for(const id of named.records) used.add(id);
    }
  }
  return {edges:[...used].sort().map(target=>({type:'kernel_uses',target})),comparatorTargets:[...item.claims,...[...names.keys()].sort()]};
}
