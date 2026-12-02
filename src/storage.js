import { assets } from 'lemmafield:assets';
import { base, leanVersion, axioms } from './catalog.js';
import { api, one, many, problem, searchable, sha, boundedInt, fold, idPattern } from './http.js';

const prepared = (db,sql,...args) => db.prepare(sql).bind(...args);
export const putObject = (db,digest,value) => prepared(db,'INSERT OR IGNORE INTO objects(digest,content) VALUES(?,?)',digest,value);
export const readObject = async (db,digest) => (await one(db,'SELECT content FROM objects WHERE digest=?',digest))?.content;
const proofTypes=['depends_on','imports','kernel_uses'];
export const coreContextTypes = [...proofTypes,'builds_on','addresses','resolves'];
export function event(db,type,id,at,body) {
  return prepared(db,'INSERT INTO events(event,record_id,at,body) VALUES(?,?,?,?)',type,id,at,JSON.stringify(body));
}
export function assertion(db,test,...args) {
  return prepared(db,'INSERT INTO txn_assert(ok) SELECT 0 WHERE NOT ('+test+')',...args);
}
function compact(item) {
  return {id:item.id,kind:item.kind,status:item.kind==='conjecture'?'open':'verified',
    field:item.field,title:item.title,abstract:item.abstract,name:item.claims?.[0]??null,
    published:item.published,author:item.author,origin:item.origin,tags:item.tags??[],
    url:'/records/'+item.id,api:api+'/records/'+item.id};
}
function readSummary(row) {
  const item=JSON.parse(row.summary);
  return {...item,...(row.paper_claims?{claims:JSON.parse(row.paper_claims)}:{}),aliasOf:row.canonical_id===item.id?null:row.canonical_id};
}

// All publication effects, including the deduplication decision, run in one SQL transaction.
// Identical canonical encodings must come from the trusted proof worker.
export function publication(db,item,indexes=[]) {
  const {id,kind,field,title,published}=item;
  const statements=[];
  const info=compact(item);
  const primary=indexes.find(form=>form.name===item.claims?.[0]);
  const mayAlias=kind==='theorem' && item.claims?.length===1 && primary;
  const aliasSql=mayAlias
    ? "COALESCE((SELECT c.canonical_id FROM certified_forms f JOIN catalog c ON c.id=f.record_id WHERE f.version=? AND f.hash=? AND f.canonical=? AND c.kind='theorem' ORDER BY c.seq LIMIT 1),?)"
    : '?';
  const aliasArgs=mayAlias?[primary.version,primary.hash,primary.canonical,id]:[item.aliasOf??id];
  statements.push(prepared(db,
    'INSERT INTO catalog(id,kind,field,title,canonical_id,summary,details,published) VALUES(?,?,?,?,'+aliasSql+',?,?,?)',
    id,kind,field,title,...aliasArgs,JSON.stringify(info),JSON.stringify(item),published));
  statements.push(prepared(db,'UPDATE catalog SET is_alias=1 WHERE id=? AND canonical_id<>id',id));
  statements.push(prepared(db,'INSERT INTO search(rowid,terms) SELECT seq,? FROM catalog WHERE id=?',searchable(item)+' '+id,id));
  for (const target of item.edges??[]) {
    statements.push(prepared(db,'INSERT OR IGNORE INTO edges(source,target,type) VALUES(?,?,?)',id,target.target,target.type));
  }
  statements.push(prepared(db,"INSERT OR IGNORE INTO edges(source,target,type) SELECT id,canonical_id,'equivalent_to' FROM catalog WHERE id=? AND is_alias=1",id));
  for (const name of item.claims??[]) statements.push(prepared(db,'INSERT INTO declarations(name,record_id) VALUES(?,?)',name,id));
  for (const form of indexes) {
    statements.push(storeForm(db,id,form));
  }
  statements.push(prepared(db,'INSERT INTO counts(kind,n) SELECT kind,1 FROM catalog WHERE id=? AND is_alias=0 ON CONFLICT(kind) DO UPDATE SET n=n+1',id));
  if (kind==='conjecture') {
    statements.push(prepared(db,"INSERT INTO frontier(record_id,priority,state) VALUES(?,0,'open')",id));
  }
  for (const edge of item.edges??[]) {
    if (edge.type==='resolves') {
      statements.push(prepared(db,"UPDATE catalog SET summary=json_set(summary,'$.status','resolved') WHERE id=?",edge.target));
      statements.push(prepared(db,"UPDATE frontier SET state='resolved',lease_hash=NULL,agent=NULL WHERE record_id=?",edge.target));
    }
    if (edge.type==='addresses') {
      statements.push(prepared(db,"UPDATE frontier SET priority=min(priority+1,100) WHERE record_id=?",edge.target));
    }
  }
  if (item.supersedes) {
    statements.push(prepared(db,'INSERT INTO versions SELECT ?,root_id,record_id,generation+1 FROM versions WHERE record_id=?',id,item.supersedes));
  } else {
    statements.push(prepared(db,'INSERT INTO versions VALUES(?,?,NULL,1)',id,id));
  }
  statements.push(event(db,'published',id,published,{kind,record:api+'/records/'+id,edges:item.edges??[],supersedes:item.supersedes??null}));
  return statements;
}
function storeForm(db,id,form) {
  const table=form.version==='lf-struct-v1'?'forms':'versioned_forms';
  return prepared(db,'INSERT OR IGNORE INTO '+table+'(version,hash,canonical,record_id,declaration,witness) VALUES(?,?,?,?,?,?)',
    form.version,form.hash,form.canonical,id,form.name,JSON.stringify({scope:form.scope,witness:form.witness,certificate:form.certificate}));
}
async function upgradeReferenceForms(db) {
  const marker='reference-forms/2';
  if(await one(db,'SELECT 1 FROM settings WHERE key=?',marker)) return;
  const statements=[];
  for(const record of base.filter(r=>r.name)) {
    const row=await one(db,"SELECT json_extract(details,'$.challengeHash') AS digest FROM catalog WHERE id=?",record.id);
    if(row?.digest!==assets.challengeHash) throw Error('Reference statement differs from the audited source');
    for(const index of [assets.seedIndex,assets.previousIndex]) {
      if(index[record.name]) statements.push(storeForm(db,record.id,index[record.name]));
    }
  }
  statements.push(prepared(db,'INSERT OR IGNORE INTO settings VALUES(?,?)',marker,'complete'));
  await db.batch(statements);
}
let initialized;
export async function initialize(db) {
  // The D1 and the local adapter each refer to one logical database per worker.
  if (!initialized) initialized=new WeakMap();
  if (!initialized.has(db)) {
    const init=bootstrap(db).catch(error=>{initialized.delete(db); throw error});
    initialized.set(db,init);
  }
  await initialized.get(db);
}
async function bootstrap(db) {
  const key='reference-corpus/1';
  if (await one(db,'SELECT 1 FROM settings WHERE key=?',key)) {await upgradeIndexes(db);await upgradeReferenceForms(db);return;}
  const statements=[prepared(db,'INSERT OR IGNORE INTO inbox_size VALUES(1,0)'),prepared(db,'INSERT INTO settings(key,value) VALUES(?,?)',key,assets.proofHash),
    putObject(db,assets.proofHash,assets.proof),putObject(db,assets.challengeHash,assets.challenge)];
  const logHash=assets.reference.logDigest;
  statements.push(putObject(db,logHash,assets.reference.transcript));
  for (const record of base) {
    const item={...record,review:{by:'Lemmafield reference library',reason:record.significance}};
    let forms=[];
    if (item.name) {
      item.claims=[item.name];
      item.toolchain=leanVersion;
      item.proofHash=assets.proofHash;
      item.challengeHash=assets.challengeHash;
      const {semanticIndex,transcript,...receipt}=assets.reference;
      item.verification={...receipt,usedAxioms:assets.reference.axiomAudit,tool:'lake comparator',mode:'paranoid',status:'accepted',axioms,
        kernels:['lean','lean-paranoid','lean4lean','nanoda','con-leche','con-ron'],
        isolation:assets.reference.isolation,logDigest:logHash,
        log:api+'/records/'+item.id+'/comparator.log',targets:assets.targets};
      if (assets.seedIndex[item.name]) forms=[assets.seedIndex[item.name]];
    }
    statements.push(...publication(db,item,forms));
  }
  statements.push(prepared(db,"INSERT INTO settings VALUES('indexes/2','complete')"));
  try { await db.batch(statements); }
  catch (error) { if (!await one(db,'SELECT 1 FROM settings WHERE key=?',key)) throw error; }
  await upgradeReferenceForms(db);
}
// An upgrade from an early deployment backfills existing rows once, in restartable pages.
// Fresh databases install these indexes as each record is published.
async function upgradeIndexes(db) {
  const key='indexes/2';
  for (let page=0;page<4;page++) {
    const progress=await one(db,'SELECT value FROM settings WHERE key=?',key);
    if (progress?.value==='complete') return;
    const cursor=Number(progress?.value??0);
    const block=await many(db,'SELECT seq,id,details FROM catalog WHERE seq>? ORDER BY seq LIMIT 40',cursor);
    const statements=[prepared(db,"INSERT OR IGNORE INTO inbox_size SELECT 1,count(*) FROM submissions WHERE status IN ('queued','approved','verifying')")];
    for (const row of block) {
      const item=JSON.parse(row.details);
      for (const name of item.claims??[]) statements.push(prepared(db,'INSERT OR IGNORE INTO declarations VALUES(?,?)',name,row.id));
      if (item.supersedes) statements.push(prepared(db,'INSERT OR IGNORE INTO versions SELECT ?,root_id,record_id,generation+1 FROM versions WHERE record_id=?',row.id,item.supersedes));
      else statements.push(prepared(db,'INSERT OR IGNORE INTO versions VALUES(?,?,NULL,1)',row.id,row.id));
    }
    const value=block.length<40?'complete':String(block.at(-1).seq);
    statements.push(prepared(db,"INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>'complete' AND (?='complete' OR CAST(value AS INTEGER)<?)",key,value,value,Number(block.at(-1)?.seq??0)));
    await db.batch(statements);
    if (value==='complete') return;
  }
  problem(503,'index_upgrade','An incremental index migration is in progress. Retry to resume it.');
}
export async function getRecord(db,id) {
  if (!idPattern.test(id)) return null;
  const row=await one(db,'SELECT canonical_id,summary,details FROM catalog WHERE id=?',id);
  if (!row) return null;
  const item={...JSON.parse(row.details),...readSummary(row)};
  const link=api+'/records/'+item.id;
  item.artifacts=item.proofHash?{lean:link+'/proof.lean',statement:link+'/challenge.lean',receipt:link+'/receipt',log:link+'/comparator.log'}:null;
  item.paper=item.paperHash?link+'/paper.md':null;
  item.relationEvidence={depends_on:'editor-reviewed prerequisite',imports:'immutable Lean module import',kernel_uses:'parent claim reachable from the checked Lean export; see verification.dependencyAudit.targets',builds_on:'editor-reviewed research context',resolves:'reviewed correspondence of a verified proof to the open question',equivalent_to:'kernel-checked structural transport'};
  item.inheritance=link+'/context';
  item.citation=link+'/citation.bib';
  item.equivalence=api+'/equivalence?id='+item.id;
  if (item.aliasOf && !item.edges.some(edge=>edge.type==='equivalent_to' && edge.target===item.aliasOf)) {
    item.edges=[...item.edges,{type:'equivalent_to',target:item.aliasOf}];
  }
  if (item.kind==='conjecture') item.status=(await one(db,'SELECT state FROM frontier WHERE record_id=?',id))?.state??'open';
  return item;
}
export function listingQuery(params) {
  const q=(params.get('q')??'').trim(), kind=params.get('kind')??'', field=params.get('field')??'';
  if (q.length>200 || field.length>100 || kind && !['theorem','paper','conjecture','proved'].includes(kind))
    problem(422,'invalid_filter','Check the query length, field and record kind.');
  const limit=boundedInt(params,'limit',24,1,60);
  const cursor=boundedInt(params,'cursor',Number.MAX_SAFE_INTEGER,1,Number.MAX_SAFE_INTEGER);
  const filters=['c.seq < ?'],args=[cursor];
  if (kind==='proved') filters.push("c.kind IN ('theorem','paper')");
  else if (kind) {filters.push('c.kind=?');args.push(kind);}
  if (field) {filters.push('c.field=?');args.push(field);}
  let from='catalog c';
  const exact=params.get('name');
  if (exact) {
    if (exact.length>250) problem(422,'name','Declaration names may have up to 250 characters.');
    from='declarations d CROSS JOIN catalog c ON c.id=d.record_id';
    filters.push('d.name=?');args.push(exact);
  } else if (idPattern.test(q)) {filters.push('c.id=?');args.push(q);}
  else {
    if (params.get('aliases')!=='1') filters.push('c.is_alias=0');
    if (q) {
      const tokens=fold(q).match(/[\p{L}\p{N}_]+/gu)??[];
      if (!tokens.length) filters.push('0');
      else {
        // Only quoted prefix terms enter MATCH. Punctuation cannot become query syntax.
        const match=tokens.slice(0,8).map(t=>'"'+t.replaceAll('"','""')+'"*').join(' AND ');
        from='search CROSS JOIN catalog c ON c.seq=search.rowid';
        filters.push('search MATCH ?','search.rowid < ?'); args.push(match,cursor);
      }
    }
  }
  // FTS5 can visit posting lists in descending rowid order and stop at the page boundary.
  const sort=from.startsWith('search')?'search.rowid':'c.seq';
  return {sql:"SELECT c.seq,c.summary,c.canonical_id, CASE WHEN c.kind='paper' THEN json_extract(c.details,'$.claims') END AS paper_claims FROM "+from+' WHERE '+filters.join(' AND ')+' ORDER BY '+sort+' DESC LIMIT ?',
    args:[...args,limit+1],limit};
}
export async function listing(db,params) {
  const term=(params.get('q')??'').trim();
  if (!params.has('name') && term.includes('.') && term.length<=250 && await one(db,'SELECT 1 FROM declarations WHERE name=? LIMIT 1',term)) {
    params=new URLSearchParams(params);params.set('name',term);
  }
  const {sql,args,limit}=listingQuery(params);
  const rows=await many(db,sql,...args);
  return {items:rows.slice(0,limit).map(readSummary),nextCursor:rows.length>limit?String(rows[limit-1].seq):null};
}
export async function stats(db) {
  const values=Object.fromEntries((await many(db,'SELECT kind,n FROM counts')).map(r=>[r.kind,r.n]));
  return {theorems:values.theorem??0,conjectures:values.conjecture??0,papers:values.paper??0};
}
export async function fieldDirectory(db,params=new URLSearchParams()) {
  const limit=boundedInt(params,'limit',48,1,100);
  const after=params.get('after')??'';
  if(after.length>100) problem(422,'field','Invalid field cursor.');
  // Seek once per distinct name in the published-only index, including fields from older releases.
  const rows=await many(db,`WITH RECURSIVE names(field) AS (
    SELECT (SELECT field FROM catalog WHERE is_alias=0 AND field>? ORDER BY field LIMIT 1)
    UNION ALL SELECT (SELECT field FROM catalog WHERE is_alias=0 AND field>names.field ORDER BY field LIMIT 1)
    FROM names WHERE field IS NOT NULL LIMIT ?
  ) SELECT names.field,counts.records FROM names LEFT JOIN research_fields counts USING(field)
    WHERE names.field IS NOT NULL ORDER BY names.field`,after,limit+1);
  const items=rows.slice(0,limit);
  const missing=items.filter(row=>row.records==null).map(row=>row.field);
  if(missing.length) {
    // Populate only unseen counts. The trigger maintains cached values in the publication transaction.
    const values=missing.map(()=>'(?)').join(',');
    const markers=missing.map(()=>'?').join(',');
    const result=await db.batch([
      prepared(db,`WITH requested(field) AS (VALUES ${values})
        INSERT OR IGNORE INTO research_fields(field,records)
        SELECT r.field,(SELECT count(*) FROM catalog c WHERE c.is_alias=0 AND c.field=r.field)
        FROM requested r WHERE NOT EXISTS(SELECT 1 FROM research_fields f WHERE f.field=r.field)`,...missing),
      prepared(db,'SELECT field,records FROM research_fields WHERE field IN ('+markers+')',...missing)
    ]);
    const counts=new Map(result[1].results.map(row=>[row.field,row.records]));
    for(const row of items) if(row.records==null) row.records=counts.get(row.field);
  }
  return {items,nextAfter:rows.length>limit?items.at(-1).field:null};
}
export async function neighbors(db,id) {
  return many(db,'SELECT e.source,e.type,c.title FROM edges e JOIN catalog c ON c.id=e.source WHERE e.target=? ORDER BY e.type,e.source LIMIT 101',id);
}
export async function context(db,id,mode='research') {
  if (!['research','proof'].includes(mode)) problem(422,'invalid_mode','Choose research or proof.');
  const types=mode==='proof'?proofTypes:coreContextTypes;
  const markers=types.map(()=>'?').join(',');
  const walk='WITH RECURSIVE walk(id) AS (VALUES(?) UNION SELECT e.target FROM walk JOIN edges e ON e.source=walk.id WHERE e.type IN ('+markers+') LIMIT 513) ';
  const args=[id,...types];
  const [nodesResult,edgesResult]=await db.batch([
    prepared(db,walk+"SELECT c.id,c.canonical_id,c.summary,json_extract(c.details,'$.proofHash') AS digest,json_extract(c.details,'$.extends') AS extends_id FROM walk JOIN catalog c USING(id)",...args),
    prepared(db,walk+'SELECT e.source,e.target,e.type FROM walk JOIN edges e ON e.source=walk.id WHERE e.type IN ('+markers+')',...args,...types)]);
  if (nodesResult.results.length>512) problem(413,'large_context','Use direct record edges to traverse this closure incrementally. The context limit is 512 nodes.');
  return orderContext(id,nodesResult.results,edgesResult.results,mode);
}
export function orderContext(id,rows,edges,mode) {
  const byId=new Map(rows.map(row=>[row.id,row]));
  const parents=new Map(),order=[],visited=new Set(),active=new Set();
  for (const edge of edges) {
    if (!parents.has(edge.source)) parents.set(edge.source,[]);
    parents.get(edge.source).push(edge.target);
  }
  function visit(node) {
    if (visited.has(node)) return;
    if (active.has(node)) throw new Error('Dependency cycle in published graph');
    active.add(node);
    for (const target of parents.get(node)??[]) visit(target);
    active.delete(node);visited.add(node);order.push(byId.get(node));
  }
  if (byId.has(id)) visit(id);
  const files=new Map();
  for (const row of order) {
    if (!row.digest) continue;
    if (!files.has(row.digest)) files.set(row.digest,{sha256:row.digest,url:api+'/records/'+row.id+'/proof.lean',records:[]});
    files.get(row.digest).records.push(row.id);
  }
  const embedded=new Set(order.map(row=>byId.get(row.extends_id)?.digest).filter(Boolean));
  for(const e of edges) if(e.type==='imports') embedded.add(byId.get(e.target)?.digest);
  const artifacts=[...files.values()];
  return {root:id,mode,nodes:order.map(readSummary),edges,artifacts,imports:artifacts.filter(a=>!embedded.has(a.sha256)).map(a=>a.sha256),toolchain:leanVersion};
}
export async function equivalence(db,id,params=new URLSearchParams()) {
  const match=await one(db,'SELECT kind,canonical_id FROM catalog WHERE id=?',id);
  if (!match) return null;
  const signatures=await many(db,'SELECT version,hash,declaration FROM certified_forms WHERE record_id=? ORDER BY version DESC',id);
  const certificate=signatures.length?api+'/records/'+id+'/forms':null;
  if (match.kind!=='theorem' || !signatures.length) {
    return {relation:match.kind==='paper'&&certificate?'per_declaration':'unindexed',
      canonical:null,items:[],signatures,certificate,nextAfter:null,more:null};
  }
  const after=boundedInt(params,'after',0,0,Number.MAX_SAFE_INTEGER);
  const limit=boundedInt(params,'limit',48,1,100);
  const rows=await many(db,'SELECT seq,summary,canonical_id FROM catalog WHERE canonical_id=? AND seq>? ORDER BY seq LIMIT ?',match.canonical_id,after,limit+1);
  const nextAfter=rows.length>limit?rows[limit-1].seq:null;
  return {relation:'certified_structural_class',canonical:match.canonical_id,items:rows.slice(0,limit).map(readSummary),signatures,certificate,nextAfter,
    more:nextAfter===null?null:api+'/equivalence?id='+encodeURIComponent(id)+'&limit='+limit+'&after='+nextAfter};
}

