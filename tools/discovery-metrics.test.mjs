import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {advanceDiscoveryGraph,discoveryMetrics,recordDiscoveryRequest,recordMcpTool} from '../src/discovery-metrics.js';
import {openDatabase} from './local-db.mjs';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const origin='https://registry.example';
const req=(path,method='GET',headers={})=>new Request(origin+path,{method,headers});
const reply=(status=200,type='application/json')=>new Response(null,{status,headers:{'Content-Type':type}});
const chosen=()=>0;
const skipped=()=>0.125;
const weekNow=sqlite=>sqlite.prepare('SELECT CAST((unixepoch()-345600)/604800 AS INTEGER) AS w').get().w;
const todaySamples=sqlite=>Object.fromEntries(sqlite.prepare('SELECT operation,samples FROM discovery_weekly_samples').all().map(row=>[row.operation,row.samples]));
function database(t) {
  const local=openDatabase();
  t.after(()=>local.close());
  return local;
}

test('public GET, outer MCP operation and landing referrals produce disjoint anonymous samples',async t=>{
  const {sqlite,binding}=database(t);
  const path='/api/v1/records/lf-t-0001';
  const query='super-secret-unpublished-question';
  const headers={'User-Agent':'private-agent-identity','CF-Connecting-IP':'192.0.2.200','Cookie':'session=private-receipt',
    'Referer':'https://www.google.com/search?q='+query};
  const record=(request,response=reply(),draw=chosen)=>recordDiscoveryRequest(binding,request,response,draw);
  await record(req('/api/v1/records?q='+query,'GET',headers));
  await record(req('/api/v1/declarations?name=Private.Proof'));
  await record(req('/api/v1/records?q=%20'));
  await record(req('/library?q='+query),reply(200,'text/html'));
  await record(req(path+'/proof.lean'));
  await record(req(path+'/context?mode=proof'));
  await record(req(path+'/metadata'));
  await record(req('/api/v1/records/lf-p-0001/claims/Example.A'));
  await record(req('/api/v1/candidates','POST'));
  await record(req('/records/lf-t-0001','GET',headers),reply(200,'text/html; charset=utf-8'));
  await record(req('/records/lf-p-0001/claims/Example.A','GET',headers),reply(200,'text/html'));
  await record(req('/records/lf-t-0001','GET',{Referer:'https://chatgpt.com/c/private-conversation'}),reply(200,'text/html'));
  await record(req('/mcp','POST'));
  await recordMcpTool(binding,'get_formal_proof',req('/mcp','POST',headers),chosen);
  await recordMcpTool(binding,'get_dependencies',req('/api/mcp','POST'),chosen);
  await recordMcpTool(binding,'find_equivalent_theorems',req('/mcp','POST'),chosen);
  await recordMcpTool(binding,'get_verification_receipt',req('/mcp','POST'),chosen);
  await record(req(path+'/proof.lean'),reply(),skipped);
  assert.deepEqual(todaySamples(sqlite),{
    http_search:2,http_other_public:4,web_search:1,http_proof:1,http_context:1,
    web_search_referral:2,web_assistant_referral:1,mcp_proof:1,mcp_context:1,mcp_search:1,mcp_other_public:1,
  });
  assert.deepEqual(sqlite.prepare('PRAGMA table_info(discovery_weekly_samples)').all().map(c=>c.name),['week','operation','samples']);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM discovery_graph_counts').get().n,0);
  assert.equal((await discoveryMetrics(binding)).traffic.coverageStartedWeek,null);
  const stored=sqlite.prepare('SELECT * FROM discovery_weekly_samples').all();
  for (const secret of [query,'192.0.2.200','private-receipt','private-conversation','private-agent-identity','Private.Proof','google.com']) {
    assert.equal(JSON.stringify(stored).includes(secret),false);
  }
});

test('errors, private and administrative routes, opt-outs, untrusted referrer lookalikes and non-tool MCP calls leave no observations',async t=>{
  const {sqlite,binding}=database(t);
  const counted='/api/v1/records/lf-t-0001/proof.lean';
  const mark=(request,response=reply())=>recordDiscoveryRequest(binding,request,response,chosen);
  for (const status of [206,302,304,400,401,403,404,422,429,500]) await mark(req(counted),reply(status));
  for (const path of ['/api/v1/submissions/lf-t-0001','/api/v1/ops/source/lf-t-0001','/api/v1/ops/review',
    '/api/v1/stream','/api/v1/discovery/metrics','/api/v1/frontier/lf-c-0001/checkpoints/7/raw','/submission-status','/robots.txt']) await mark(req(path));
  for (const method of ['HEAD','OPTIONS','POST']) await mark(req(counted,method));
  for (const path of ['/api/v1/submissions','/api/v1/ops/jobs','/api/v1/leases','/api/v1/ops/verification/lf-t-0001']) await mark(req(path,'POST'));
  for (const headers of [{'Sec-GPC':'1'},{DNT:'1'},{Authorization:'Bearer never-log'}]) {
    await mark(req(counted,'GET',headers));
    await recordMcpTool(binding,'get_formal_proof',req('/mcp','POST',headers),chosen);
  }
  for (const referer of ['https://www.google.com.example.org/?q=x','https://chatgpt.com@example.org',
    'https://mail.google.com/','https://www.google.com:7443/search','https://user:pass@www.google.com/',
    'http://www.google.com/search','https://registry.example/query','invalid','']) {
    await mark(req('/records/lf-t-0001','GET',{referer}),reply(200,'text/html'));
  }
  await mark(req('/records/lf-t-0001','GET',{referer:'https://www.google.com/'}),reply(200,'application/ld+json'));
  for (const name of ['submit_theorem','tools/list','initialize','unknown','__proto__']) {
    await recordMcpTool(binding,name,req('/mcp','POST'),chosen);
  }
  await recordMcpTool(binding,'search_theorems',req('/mcp'),chosen);
  await recordMcpTool(binding,'search_theorems',req('/api/v1/submissions','POST'),chosen);
  await recordMcpTool(binding,'get_formal_proof',null,chosen);
  assert.deepEqual(todaySamples(sqlite),{});
});

test('closed UTC weeks, threshold, partial launch week and bounded retention',async t=>{
  const {sqlite,binding}=database(t), current=weekNow(sqlite);
  const insert=sqlite.prepare('INSERT INTO discovery_weekly_samples VALUES (?,?,?)');
  sqlite.prepare('INSERT INTO discovery_graph_counts(singleton) VALUES(1)').run();
  const setStart=week=>sqlite.prepare('UPDATE discovery_graph_counts SET started_week=? WHERE singleton=1').run(week);
  setStart(current-1);
  insert.run(current-1,'http_proof',4);
  insert.run(current-1,'http_context',5);
  insert.run(current,'http_search',1000);
  const report=await discoveryMetrics(binding);
  assert.equal(report.traffic.sampleProbability,1/8);
  assert.equal(report.traffic.minimumReportedSamples,5);
  assert.equal(report.traffic.weeks.length,1);
  assert.equal(report.traffic.weeks[0].partial,true);
  assert.equal(report.traffic.weeks[0].samples.http_proof,null);
  assert.equal(report.traffic.weeks[0].samples.http_search,null);
  assert.equal(report.traffic.weeks[0].samples.http_context,5);
  assert.equal(new Date(report.traffic.weeks[0].weekStarting+'T00:00:00Z').getUTCDay(),1);
  setStart(current-32);
  for (let i=1;i<=32;i++) insert.run(current-i,'web_search',10);
  const stored=sqlite.prepare('SELECT MIN(week) AS first,MAX(week) AS last FROM discovery_weekly_samples').get();
  assert.equal(stored.first,current-12);
  assert.equal(stored.last,current);
  const recent=await discoveryMetrics(binding);
  assert.equal(recent.traffic.weeks.length,12);
  assert(recent.traffic.weeks.every(w=>!w.partial && w.samples.web_search===10));
  // Each accepted public request attempts at most one atomic upsert.
  await Promise.all(Array.from({length:120},()=>recordDiscoveryRequest(binding,req('/api/v1/records?q=lattice'),reply(),chosen)));
  assert.equal(sqlite.prepare("SELECT samples FROM discovery_weekly_samples WHERE operation='http_search' AND week=?").get(current).samples,1120);
});

const checked={tool:'lake comparator',status:'accepted',comparatorExit:0};
const audited={...checked,dependencyAudit:{version:1,method:'lean-export-parent-closure-v1'}};
function record(sqlite,id,author,{canonical=id,kind='theorem',verification=checked,origin='submission'}={}) {
  sqlite.prepare('INSERT INTO catalog(id,kind,field,title,canonical_id,summary,details,published) VALUES(?,?,?,?,?,?,?,?)')
    .run(id,kind,'test fixtures',id,canonical,JSON.stringify({author,origin}),JSON.stringify({verification}),'2026-01-01');
}
function edge(sqlite,source,type,target) {
  sqlite.prepare('INSERT OR IGNORE INTO edges(source,type,target) VALUES(?,?,?)').run(source,type,target);
}
function fixture(sqlite) {
  record(sqlite,'p','A',{origin:'reference'});
  record(sqlite,'p2','B');
  record(sqlite,'p3','B');
  record(sqlite,'child','A',{kind:'paper',verification:audited});
  record(sqlite,'child2','B',{verification:audited});
  record(sqlite,'legacy','B');
  record(sqlite,'alias','alias-only author',{canonical:'p2',verification:audited});
  record(sqlite,'question','D',{kind:'conjecture',verification:null});
  record(sqlite,'metadata','metadata-only author',{verification:null,origin:'lean-toolchain-metadata'});
  for (const parent of ['p','p2','p3','question']) edge(sqlite,'child','kernel_uses',parent);
  edge(sqlite,'child','kernel_uses','p2');
  edge(sqlite,'child2','kernel_uses','p2');
  edge(sqlite,'legacy','kernel_uses','p');
  edge(sqlite,'alias','kernel_uses','p');
  edge(sqlite,'child','imports','p2');
  edge(sqlite,'legacy','depends_on','p');
  edge(sqlite,'legacy','cites','p');
  edge(sqlite,'child','cites','question');
  edge(sqlite,'alias','cites','p');
  edge(sqlite,'question','cites','p');
}

test('incremental publication counters match the historical backfill and rollback atomically',async t=>{
  const {sqlite,binding}=database(t);
  fixture(sqlite);
  const report=(await discoveryMetrics(binding)).publishedGraph;
  const {scope,coverage,...counts}=report;
  assert.deepEqual(coverage,{status:'complete',throughCatalogSeq:9,latestCatalogSeq:9,maxRecordsPerAdvance:32});
  assert.deepEqual(counts,{
    acceptedCanonicalProofs:6,parentAuditedProofs:2,kernelUseEdges:4,proofsWithKernelUse:2,
    differentAuthorLabelKernelUseEdges:2,proofsWithDifferentAuthorLabelUse:1,
    differentAuthorLabelReuseShareOfParentAuditedProofs:.5,editorialCitationEdges:2,distinctPublishedSubmissionAuthorLabels:3,
  });
  const before=(await discoveryMetrics(binding)).publishedGraph;
  sqlite.exec('BEGIN IMMEDIATE');
  record(sqlite,'rolled-back','E',{verification:audited});
  edge(sqlite,'rolled-back','kernel_uses','p2');
  sqlite.exec('ROLLBACK');
  assert.deepEqual((await discoveryMetrics(binding)).publishedGraph,before);
  const dir=mkdtempSync(join(tmpdir(),'lemmafield-discovery-test-')), file=join(dir,'old.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const old=new DatabaseSync(file);
  old.exec(read('../drizzle/0000_registry.sql'));
  old.exec("CREATE TABLE local_migrations(name TEXT PRIMARY KEY); INSERT INTO local_migrations VALUES('0000_registry.sql');");
  fixture(old);
  old.close();
  const migrated=openDatabase(file);
  assert.equal(migrated.sqlite.prepare('SELECT count(*) AS n FROM discovery_graph_counts').get().n,0);
  assert.deepEqual((await discoveryMetrics(migrated.binding)).publishedGraph,before);
  migrated.close();
  const restarted=openDatabase(file);
  t.after(()=>restarted.close());
  assert.deepEqual((await discoveryMetrics(restarted.binding)).publishedGraph,before);
});

test('the checked-in hosted publication supplies one measured parent via its audited receipt',async t=>{
  const {sqlite,binding}=database(t);
  const published=JSON.parse(read('../audits/hosted-publication.json'));
  const reference=JSON.parse(read('../verifier/reference-receipt.json'));
  assert.equal(reference.outcome,'accepted');
  const referenceVerdict={tool:reference.tool,status:'accepted',comparatorExit:reference.comparatorExit};
  for (const parent of published.parents) record(sqlite,parent.id,'Lemmafield reference library',{verification:referenceVerdict,origin:'reference'});
  // Only public evidence is replayed. The graph counter never executes a verifier.
  record(sqlite,published.recordId,'test display label',{verification:published.receipt});
  for (const {type,target} of published.edges) edge(sqlite,published.recordId,type,target);
  const graph=(await discoveryMetrics(binding)).publishedGraph;
  assert.equal(graph.parentAuditedProofs,1);
  assert.equal(graph.kernelUseEdges,1);
  assert.equal(graph.proofsWithKernelUse,1);
  assert.equal(graph.editorialCitationEdges,0);
});

test('historical indexing has a bounded page, persists the cursor and uses indexed graph lookups at scale',async t=>{
  const {sqlite,binding}=database(t), seen=[];
  const traced={...binding,prepare(sql){seen.push(sql);return binding.prepare(sql);}};
  const maximum=Number(process.env.LEMMAFIELD_DISCOVERY_HISTORY??10000);
  assert([10000,100000,1000000].includes(maximum),'Use one of the three reproducible catalog sizes');
  const fill=sqlite.prepare(`WITH RECURSIVE n(i) AS (SELECT ? UNION ALL SELECT i+1 FROM n WHERE i<?)
    INSERT INTO catalog(id,kind,field,title,canonical_id,summary,details,published)
    SELECT 'historical-'||i,'theorem','fixture','metadata','historical-'||i,'{}','{}','2000-01-01' FROM n`);
  let previous=0,through=0;
  for (const size of [10000,100000,1000000].filter(n=>n<=maximum)) {
    fill.run(previous+1,size);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM catalog').get().n,size);
    seen.length=0;
    const began=performance.now();
    const graph=(await discoveryMetrics(traced)).publishedGraph;
    const milliseconds=performance.now()-began;
    assert.deepEqual(graph.coverage,{status:'partial',throughCatalogSeq:through+32,latestCatalogSeq:size,maxRecordsPerAdvance:32});
    assert.equal(graph.kernelUseEdges,null);
    assert.equal(graph.acceptedCanonicalProofs,null);
    const aggregate=seen.find(sql=>sql.startsWith('WITH page AS MATERIALIZED'));
    const plan=sqlite.prepare('EXPLAIN QUERY PLAN '+aggregate).all().map(row=>row.detail);
    assert(plan.some(p=>p.includes('SEARCH catalog USING INTEGER PRIMARY KEY (rowid>?)')));
    assert(plan.some(p=>p.includes('SEARCH e USING PRIMARY KEY (source=? AND type=?)')));
    assert(!plan.some(p=>/^SCAN (catalog|edges|t|e)( |$)/.test(p)));
    const states=await Promise.all([advanceDiscoveryGraph(traced),advanceDiscoveryGraph(traced)]);
    through+=96;
    assert.equal(Math.max(...states.map(s=>s.through_seq)),through);
    assert.equal(sqlite.prepare('SELECT through_seq FROM discovery_graph_counts').get().through_seq,through);
    t.diagnostic(`${size.toLocaleString('en-US')} synthetic metadata records, 32-record first page ${milliseconds.toFixed(3)} ms`);
    previous=size;
  }
  record(sqlite,'after-restart','public contributor',{verification:audited});
  const catchupStart=performance.now();
  let pages=0;
  while (through<previous+1) {
    const state=await advanceDiscoveryGraph(binding);
    assert(state.through_seq>through && state.through_seq<=through+32);
    through=state.through_seq;
    pages++;
  }
  t.diagnostic(`Completed remaining ${pages.toLocaleString('en-US')} pages in ${((performance.now()-catchupStart)/1000).toFixed(3)} seconds`);
  const finished=await discoveryMetrics(traced);
  assert.equal(finished.publishedGraph.coverage.status,'complete');
  assert.equal(finished.publishedGraph.acceptedCanonicalProofs,1);
  assert.equal(finished.publishedGraph.distinctPublishedSubmissionAuthorLabels,1);
  seen.length=0;
  await discoveryMetrics(traced);
  await advanceDiscoveryGraph(traced);
  assert(seen.every(sql=>sql.startsWith('SELECT')),'A caught-up busy registry must issue no write statements');
});
