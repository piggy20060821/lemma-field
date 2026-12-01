import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { searchable } from '../src/http.js';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const ownPath = fileURLToPath(import.meta.url);
const workerPath = join(projectRoot, 'dist/server/index.js');
const apiRoot = '/api/v1';
const rounds = 512;
const warmup = 48;
const mixedSamples = 1024;
const referenceSize = 6;
const defaultScales = [10_000, 100_000, 1_000_000];
const seedIndex = JSON.parse(readFileSync(join(projectRoot,'semantic/seed-index.json'),'utf8')).declarations;
const digest = value => createHash('sha256').update(value).digest('hex');
const kib = 1024;
const mib = kib ** 2;

function argument(key, fallback) {
  const prefixed = process.argv.find(value=>value.startsWith('--'+key+'='));
  return prefixed ? prefixed.slice(key.length+3) : fallback;
}
function percentiles(samples) {
  const sorted=[...samples].sort((a,b)=>a-b);
  const value = p => Number(sorted[Math.ceil(p*sorted.length)-1].toFixed(4));
  return {p50:value(.50),p95:value(.95),p99:value(.99),max:value(1)};
}
function serializable(object) { return JSON.stringify(object,null,2)+'\n'; }

const leanExporter = `import Lean
import Std
open Lean Meta

private def exportPublic (out : IO.FS.Handle) : MetaM Unit := do
  let env ← getEnv
  for (name, ci) in env.constants.toList do
    if name.isInternal || isPrivateName name then continue
    let .thmInfo info := ci | continue
    let some idx := env.getModuleIdxFor? name | continue
    let owner := env.header.moduleNames[idx.toNat]!
    unless (Name.mkSimple "Init").isPrefixOf owner || (Name.mkSimple "Std").isPrefixOf owner do continue
    let statement := (← ppExpr info.type).pretty 120
    let row := Json.mkObj [("name",toJson name.toString),("module",toJson owner.toString),
      ("statement",toJson statement)]
    out.putStrLn row.compress

def main (args : List String) : IO UInt32 := do
  let dest :: _ := args | throw (IO.userError "expected output path")
  initSearchPath (← findSysroot)
  let env ← importModules #[{module := Name.mkSimple "Std"}] {}
  let handle ← IO.FS.Handle.mk dest .write
  let (_,_,_) ← (exportPublic handle).toIO
    {fileName := "<lemmafield-benchmark>",fileMap := default} {env}
  return 0
`;

// Separate processes give each scale its own resident-memory high-water mark.
function launch(command,args,opt={}) {
  return new Promise((ok,failed)=>{
    const child=spawn(command,args,{cwd:projectRoot,stdio:'inherit',...opt});
    child.on('error',failed);
    child.on('exit',(code,signal)=>code===0 ? ok() : failed(new Error(command+' exited with '+(signal||code))));
  });
}
async function realCorpus(work) {
  const supplied=argument('corpus',undefined);
  if (supplied) return resolve(supplied);
  const script=join(work,'Catalog.lean'),output=join(work,'stdlib.ndjson');
  writeFileSync(script,leanExporter);
  await launch('lean',['+leanprover/lean4:v4.35.0','--run',script,output]);
  return output;
}

function fixtureId(i) { return 'lf-t-'+i.toString(16).padStart(20,'0'); }
function probeToken(i) { return 'probe'+i.toString(36).padStart(6,'0')+'z'; }
function synthClass(i) { return i % 16 === 0 ? i-1 : i; }
function formFor(i) {
  // These markers deliberately do not encode Lean or stand for proof witnesses.
  const canonical = JSON.stringify(['local-benchmark-key',synthClass(i)]);
  return {version:'lf-struct-v1',hash:digest(canonical),canonical};
}
const fixtureTime='2000-01-01T00:00:00.000Z';
const topics=['automata','algebra','logic','geometry','analysis','probability','arithmetic','combinatorics'];

function statements(sqlite) {
  return {
    catalog:sqlite.prepare('INSERT INTO catalog(id,kind,field,title,canonical_id,is_alias,summary,details,published) VALUES(?,?,?,?,?,?,?,?,?)'),
    fts:sqlite.prepare('INSERT INTO search(rowid,terms) VALUES(?,?)'),
    edge:sqlite.prepare("INSERT INTO edges(source,target,type) VALUES(?,?,'depends_on')"),
    form:sqlite.prepare('INSERT INTO forms(version,hash,canonical,record_id,declaration,witness) VALUES(?,?,?,?,?,?)'),
    declaration:sqlite.prepare('INSERT INTO declarations(name,record_id) VALUES(?,?)'),
    event:sqlite.prepare("INSERT INTO events(event,record_id,at,body) VALUES('published',?,?,?)"),
  };
}
function insertSynthetic(i, stmt) {
  const id=fixtureId(i), representative=fixtureId(synthClass(i));
  const field=topics[i%topics.length],name='Bench.row'+i;
  const title='Synthetic '+field+' index entry '+i;
  const marker=(i%2===0?'invariant ':'')+probeToken(i);
  const summary={id,kind:'theorem',status:'fixture',field,title,name,abstract:'Synthetic timing data for '+marker,
    published:fixtureTime,origin:'benchmark-only'};
  const position=(i-1)%256;
  const parents=position ? [{type:'depends_on',target:fixtureId(i-1)}] : [];
  if (position>=5 && position%5===0) parents.push({type:'depends_on',target:fixtureId(i-3)});
  const details={...summary,edges:parents,statement:'Unpublished benchmark fixture.'};
  const row=stmt.catalog.run(id,summary.kind,field,title,representative,Number(id!==representative),JSON.stringify(summary),JSON.stringify(details),fixtureTime);
  stmt.fts.run(Number(row.lastInsertRowid),searchable(details)+' '+id);
  stmt.declaration.run(name,id);
  for (const edge of parents) stmt.edge.run(id,edge.target);
  const form=formFor(i);
  stmt.form.run(form.version,form.hash,form.canonical,id,name,'{"benchmarkOnly":true}');
  stmt.event.run(id,fixtureTime,'{"benchmarkOnly":true}');
}
async function insertCore(input,sqlite,stmt) {
  const declarations=[];
  for await (const line of createInterface({input:createReadStream(input),crlfDelay:Infinity})) {
    if (line.trim()) declarations.push(JSON.parse(line));
  }
  declarations.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  const ids=[],names=[];
  let moduleInit=0;
  const inputHash=createHash('sha256');
  let i=0;
  for (const row of declarations) {
    i++;
    const id='lf-t-'+digest(row.name).slice(0,20);
    const summary={id,kind:'theorem',status:'metadata-only',field:row.module.split('.')[0],
      title:row.name,name:row.name,abstract:row.statement.slice(0,220),published:fixtureTime,origin:'lean-toolchain-metadata'};
    const details={...summary,edges:[],statement:row.statement,module:row.module,tags:[row.module]};
    if (summary.field==='Init') moduleInit++;
    const seq=stmt.catalog.run(id,'theorem',summary.field,row.name,id,0,JSON.stringify(summary),JSON.stringify(details),fixtureTime).lastInsertRowid;
    stmt.fts.run(Number(seq),searchable(details)+' '+id);
    stmt.declaration.run(row.name,id);
    stmt.event.run(id,fixtureTime,'{"metadataOnly":true}');
    inputHash.update(JSON.stringify([row.name,row.module,row.statement])+'\n');
    ids.push(id); names.push(row.name);
    if (i%5000===0) sqlite.exec('COMMIT; BEGIN');
  }
  return {ids,names,source:{count:i,init:moduleInit,std:i-moduleInit,sortedSourceSha256:inputHash.digest('hex')}};
}

function observedBinding(binding,statementsSeen) {
  return {
    batch:batch=>binding.batch(batch),
    prepare(sql) {
      const unbound=binding.prepare(sql);
      return {
        bind(...values) { if (statementsSeen.enabled) statementsSeen.values.push({sql,values}); return unbound.bind(...values); },
        first() { if (statementsSeen.enabled) statementsSeen.values.push({sql,values:[]}); return unbound.first(); },
        all() { if (statementsSeen.enabled) statementsSeen.values.push({sql,values:[]}); return unbound.all(); },
        run() { if (statementsSeen.enabled) statementsSeen.values.push({sql,values:[]}); return unbound.run(); },
      };
    },
  };
}
function probabilityIndex(sample,count,salt=0) {
  // Reproducible scattered probes within each scale. imul avoids loss of integer precision.
  let value=(sample+salt+93891)>>>0;
  value=Math.imul(value^(value>>>16),0x45d9f3b);
  value=Math.imul(value^(value>>>16),0x45d9f3b);
  return ((value^(value>>>16))>>>0)%count;
}
const query=(path, params)=>apiRoot+path+'?'+new URLSearchParams(params);
const get=path=>({path});
const post=(path,body)=>({path,method:'POST',body});
const anyItems=result=>assert(Array.isArray(result.items)&&result.items.length>0);
const realCanonical=seedIndex['Lemmafield.Euclid.gcd_reduction'];
const signatureRequest=form=>post(apiRoot+'/candidates',{version:form.version,hash:form.hash,canonical:form.canonical});
const realId=i=>['lf-t-0001','lf-t-0002','lf-t-0003','lf-t-0004','lf-t-0005','lf-c-0001'][i%6];

function createCases(tier,size,leanRows) {
  const fixture=tier==='synthetic';
  const core=tier==='lean';
  const recordNumber=(s,salt=0)=>1+probabilityIndex(s,size,salt);
  const id=s=>fixture?fixtureId(recordNumber(s)):core?leanRows.ids[recordNumber(s)-1]:realId(s);
  const anchor=s=>tier==='reference'?5:referenceSize+Math.floor(size*(.25+.5*probabilityIndex(s,10000,100)/10000));
  const coreName=s=>leanRows.names[recordNumber(s)-1];
  const seedDeclarations=Object.keys(seedIndex);
  const name=s=>fixture?'Bench.row'+recordNumber(s):core?coreName(s):seedDeclarations[s%seedDeclarations.length];
  const tests=[
    {name:'record_by_id',req:s=>get(apiRoot+'/records/'+id(s)),check:(v,s)=>assert.equal(v.id,id(s))},
    {name:'exact_declaration',req:s=>get(query('/declarations',{name:name(s)})),
      check:(v,s)=>assert(v.items.some(item=>item.name===name(s)))},
    {name:'common_fts',req:()=>get(query('/records',{q:fixture?'invariant':core?'Nat':'word',limit:24})),check:anyItems},
    {name:'rare_fts',req:s=>get(query('/records',{q:fixture?probeToken(recordNumber(s)):core?'axiomOfChoice':'mergeability',aliases:1,limit:24})),check:(v,s)=>{
      anyItems(v);if(fixture){assert.equal(v.items.length,1);assert.equal(v.items[0].id,fixtureId(recordNumber(s)));}
    }},
    {name:'fts_miss',req:s=>get(query('/records',{q:'absentlemmafieldprobe'+s,limit:24})),check:v=>assert.deepEqual(v.items,[])},
    {name:'deep_keyset_page',req:s=>get(query('/records',{cursor:anchor(s),limit:24})),check:anyItems},
    {name:'incremental_changes',req:s=>get(query('/changes',{after:tier==='reference'?0:anchor(s),limit:24})),check:(v,s)=>{
      anyItems(v);const after=tier==='reference'?0:anchor(s);
      assert(v.items[0].seq>after && v.items.length<=24);
    }},
  ];
  if (!core) {
    tests.push({name:'exact_structural_bucket',req:s=>{
      const form=fixture?formFor((probabilityIndex(s,Math.floor(size/16))+1)*16):realCanonical;
      return signatureRequest(form);
    },check:v=>{assert.equal(v.relation,'candidate');assert(v.items.length>=1 && v.items.every(item=>item.encodingMatches===true));}});
    const nodes=fixture?32:3;
    const graphRoot=(s,n)=>fixture?fixtureId(probabilityIndex(s,Math.floor(size/256))*256+n):'lf-t-0003';
    tests.push({name:'dependency_closure_'+nodes,req:s=>get(apiRoot+'/records/'+graphRoot(s,nodes)+'/context?mode=proof'),
      check:(v,s)=>{assert.equal(v.nodes.length,nodes);assert.equal(v.nodes.at(-1).id,graphRoot(s,nodes));}});
    if (fixture) tests.push({name:'dependency_closure_256',req:s=>get(apiRoot+'/records/'+graphRoot(s,256)+'/context?mode=proof'),
      check:(v,s)=>{assert.equal(v.nodes.length,256);assert.equal(v.nodes.at(-1).id,graphRoot(s,256));}});
  }
  return tests;
}

function nodeRequest(desc,origin) {
  const init=desc.method==='POST'?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(desc.body)}:undefined;
  return new Request(origin+desc.path,init);
}
async function readResult(response) {
  const data=await response.json();
  if (response.status!==200) throw new Error('HTTP '+response.status+' '+JSON.stringify(data).slice(0,420));
  return data;
}
function planFor(sqlite,seen) {
  const unique=new Set(),plans=[];
  for (const {sql,values} of seen) {
    if (unique.has(sql) || !/^\s*(SELECT|WITH)\b/i.test(sql)) continue;
    unique.add(sql);
    const steps=sqlite.prepare('EXPLAIN QUERY PLAN '+sql).all(...values).map(step=>step.detail);
    plans.push({sql,steps});
  }
  return plans;
}
async function samples(test,run) {
  for (let i=0;i<warmup;i++) test.check(await run(test.req(i+rounds)),i+rounds);
  const times=[],wallStart=performance.now();
  for (let i=0;i<rounds;i++) {
    const request=test.req(i),start=performance.now();
    const value=await run(request);
    times.push(performance.now()-start);
    test.check(value,i);
  }
  const wall=performance.now()-wallStart;
  return {...percentiles(times),n:times.length,serialOpsPerSecond:Number((times.length*1000/wall).toFixed(1))};
}
async function nameCoverage(leanRows,run) {
  let exact=0,qualified=0;
  const start=performance.now();
  for (let i=0;i<leanRows.names.length;i++) {
    const name=leanRows.names[i],id=leanRows.ids[i];
    const byName=await run(get(query('/declarations',{name})));
    assert(byName.items.some(row=>row.id===id),'Exact declaration lookup missed '+name);
    exact++;
    if(name.includes('.')) {
      const firstPage=await run(get(query('/records',{q:name})));
      assert(firstPage.items[0]?.id===id,'Qualified-name search missed '+name);
      qualified++;
    }
  }
  return {exact,qualifiedFirst:qualified,seconds:Number(((performance.now()-start)/1000).toFixed(2))};
}

async function mixed(tests,run,concurrency=8,count=mixedSamples) {
  let next=0;
  const times=[],start=performance.now();
  await Promise.all(Array.from({length:concurrency},async()=>{
    for (;;) {
      const i=next++; if(i>=count)return;
      const test=tests[i%tests.length], req=test.req(i),begin=performance.now();
      const value=await run(req);
      times.push(performance.now()-begin);
      test.check(value,i);
    }
  }));
  const wall=performance.now()-start;
  return {concurrency,n:count,wallMs:Number(wall.toFixed(2)),requestsPerSecond:Number((count*1000/wall).toFixed(1)),...percentiles(times)};
}

async function networkTest(snapshot,dbFile,tests) {
  const reservation=createServer();
  await new Promise((ok,no)=>{reservation.once('error',no);reservation.listen(0,'127.0.0.1',ok);});
  const port=reservation.address().port;
  await new Promise(ok=>reservation.close(ok));
  const origin='http://127.0.0.1:'+port;
  const memoryReport=dbFile+'.server-rss.json';
  const child=spawn(process.execPath,['--import',pathToFileURL(join(snapshot,'rss-probe.mjs')).href,join(snapshot,'tools/server.mjs')],{
    cwd:snapshot,env:{PATH:process.env.PATH,PORT:String(port),LEMMAFIELD_DATABASE:dbFile,BENCH_MEMORY_REPORT:memoryReport},
    stdio:['ignore','pipe','pipe'],
  });
  const done=new Promise(ok=>child.once('exit',ok));
  let timing;
  try {
    await new Promise((ok,no)=>{
      const timer=setTimeout(()=>no(new Error('Local HTTP server startup timed out')),10000);
      const finish=fn=>arg=>{clearTimeout(timer);fn(arg);};
      child.once('error',finish(no));
      child.once('exit',finish(code=>no(new Error('Local HTTP server exited '+code))));
      child.stdout.on('data',chunk=>{if(chunk.toString().includes(origin))finish(ok)();});
    });
    const run=async req=>readResult(await fetch(nodeRequest(req,origin)));
    for(let i=0;i<24;i++) {const test=tests[i%tests.length];test.check(await run(test.req(i)),i);}
    timing=await mixed(tests,run);
  } finally {child.kill('SIGTERM');await done;}
  return {...timing,...JSON.parse(readFileSync(memoryReport,'utf8'))};
}

async function tierRun(tier,size,work,corpus) {
  const snapshot=join(work,'snapshot');
  const {default:worker}=await import(pathToFileURL(join(snapshot,'dist/server/index.js')));
  const {openDatabase}=await import(pathToFileURL(join(snapshot,'tools/local-db.mjs')));
  const dbFile=join(work,'bench-'+tier+'-'+size+'.sqlite');
  assert(!existsSync(dbFile),'Refusing to benchmark an existing database.');
  const db=openDatabase(dbFile), {sqlite}=db;
  const capture={enabled:false,values:[]};
  const env={DB:observedBinding(db.binding,capture)};
  const run=async desc=>readResult(await worker.fetch(nodeRequest(desc,'https://benchmark.invalid'),env));
  try {
    await run(get(apiRoot+'/records'));
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM catalog').get().n,referenceSize);
    let leanRows,loadMs=0;
    if(tier!=='reference') {
      // Larger write cache is confined to the offline fixture builder.
      const before=performance.now();
      sqlite.exec('PRAGMA cache_size=-65536; BEGIN');
      const stmt=statements(sqlite);
      if(tier==='lean') leanRows=await insertCore(corpus,sqlite,stmt);
      else {
        for (let i=1;i<=size-referenceSize;i++) {
          insertSynthetic(i,stmt);
          if (i%5000===0) sqlite.exec('COMMIT; BEGIN');
          if (i%250000===0) console.log('Prepared',i,'of',size-referenceSize,'synthetic records');
        }
      }
      sqlite.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE); PRAGMA cache_size=-2000;');
      loadMs=Math.round(performance.now()-before);
    }
    const measuredSize=tier==='lean'?leanRows.ids.length:tier==='synthetic'?size-referenceSize:referenceSize;
    if (tier==='reference') sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    const tableCount=table=>sqlite.prepare('SELECT count(*) AS n FROM '+table).get().n;
    const actual={catalog:tableCount('catalog'),edges:tableCount('edges'),forms:tableCount('certified_forms'),declarations:tableCount('declarations'),events:tableCount('events')};
    assert.equal(actual.catalog,referenceSize+(tier==='reference'?0:measuredSize));
    const tests=createCases(tier,measuredSize,leanRows),timings={},queryPlans={};
    const freshPlans={};
    for (const key of ['common_fts','fts_miss']) {
      const test=tests.find(t=>t.name===key);
      capture.values=[];capture.enabled=true;
      try {test.check(await run(test.req(0)),0);}
      finally {capture.enabled=false;}
      freshPlans[key]=planFor(sqlite,capture.values);
      assert(freshPlans[key].some(p=>p.steps.some(step=>step.includes('search VIRTUAL TABLE'))));
      assert(!freshPlans[key].some(p=>p.steps.some(step=>step.includes('TEMP B-TREE FOR ORDER BY'))),
        'FTS must produce the requested order without sorting the catalog.');
    }
    sqlite.exec('ANALYZE; PRAGMA wal_checkpoint(TRUNCATE);');
    for (const test of tests) {
      capture.values=[];capture.enabled=true;
      try {test.check(await run(test.req(0)),0);}
      catch(error) {throw new Error(tier+' '+test.name+' failed: '+error.message,{cause:error});}
      finally {capture.enabled=false;}
      queryPlans[test.name]=planFor(sqlite,capture.values);
      timings[test.name]=await samples(test,run);
    }
    const localWorker=await mixed(tests,run);
    const http=process.argv.includes('--no-http')?null:await networkTest(snapshot,dbFile,tests);
    const nameChecks=tier==='lean'?await nameCoverage(leanRows,run):null;
    const answer={tier,added:tier==='reference'?0:measuredSize,source:leanRows?.source??null,rows:actual,
      dbMiB:Number((statSync(dbFile).size/mib).toFixed(2)),fixtureLoadSeconds:Number((loadMs/1000).toFixed(2)),
      highWaterRssMiB:Number((process.resourceUsage().maxRSS/kib).toFixed(2)),
      endingRssMiB:Number((process.memoryUsage().rss/mib).toFixed(2)),
      sqliteVersion:sqlite.prepare('SELECT sqlite_version() AS version').get().version,
      pragmas:{cacheSize:sqlite.prepare('PRAGMA cache_size').get().cache_size,
        pageSize:sqlite.prepare('PRAGMA page_size').get().page_size,journalMode:sqlite.prepare('PRAGMA journal_mode').get().journal_mode},
      timings,mixedWorker:localWorker,mixedHttp:http,queryPlans,freshPlans,nameChecks};
    writeFileSync(join(work,'result-'+tier+'-'+size+'.json'),serializable(answer));
    console.log('Completed',tier,actual.catalog,'catalog rows;',answer.dbMiB,'MiB;',localWorker.requestsPerSecond,'mixed local handler requests/s');
    return answer;
  } finally {db.close();}
}

function environment() {
  let cpu=cpus()[0]?.model??'unknown',memoryGiB=Math.round(totalmem()/2**30);
  let cores=cpus().length,system=platform()+' '+release();
  if (platform()==='darwin') {
    const data=spawnSync('system_profiler',['SPHardwareDataType','-detailLevel','mini'],{encoding:'utf8'}).stdout??'';
    cpu=data.match(/Chip:\s*(.+)/)?.[1]?.trim()??cpu;
    memoryGiB=Number(data.match(/Memory:\s*(\d+) GB/)?.[1]??memoryGiB);
    cores=Number(data.match(/Total Number of Cores:\s*(\d+)/)?.[1]??cores);
    const version=spawnSync('sw_vers',['-productVersion'],{encoding:'utf8'}).stdout?.trim();
    if (version) system='macOS '+version+' (Darwin '+release()+')';
  }
  return {system,arch:process.arch,cpu,logicalCores:cores,memoryGiB,node:process.version};
}

function snapshotRuntime(work) {
  const folder=join(work,'snapshot');
  const migrations=readdirSync(join(projectRoot,'drizzle')).filter(name=>/^\d+.*\.sql$/.test(name)).sort();
  const files=['package.json',...migrations.map(name=>'drizzle/'+name),'dist/server/index.js','tools/server.mjs','tools/local-db.mjs'];
  const hashes={};
  for (const file of files) {
    const from=join(projectRoot,file),to=join(folder,file);
    mkdirSync(dirname(to),{recursive:true});copyFileSync(from,to);
    hashes[file]=digest(readFileSync(to));
  }
  writeFileSync(join(folder,'rss-probe.mjs'),"import {writeFileSync} from 'node:fs';\nprocess.once('exit',()=>writeFileSync(process.env.BENCH_MEMORY_REPORT,JSON.stringify({serverPeakRssMiB:Number((process.resourceUsage().maxRSS/1024).toFixed(2))})));\n");
  return hashes;
}
function report(all) {
  const label=result=>result.tier==='reference'?'Published reference corpus':result.tier==='lean'?'Lean Init / Std metadata':result.rows.catalog.toLocaleString('en-US')+' total';
  const table=(header,rows)=>[header,header.map(()=>'---'),...rows].map(row=>'| '+row.join(' | ')+' |').join('\n')+'\n';
  const rows=all.runs;
  const host=all.environment;
  const intro=[
    '# Lemmafield registry benchmark','',
    'These measurements cover local retrieval using the release Worker bundle, the project’s SQLite adapter and its normal HTTP server. Every tier uses its own private fixture database.','',
    '## Setup','',
    '- '+host.system+', '+host.cpu+' ('+host.logicalCores+' logical cores, '+host.memoryGiB+' GiB), '+host.arch+', Node '+host.node+', SQLite '+rows[0].sqliteVersion+'.',
    '- The run began '+all.startedAt+'. All tiers use the same deterministic input sequence and a fresh process. Warm serial distributions use '+rounds+' calls per endpoint after '+warmup+' warmups. Times include request creation, Worker dispatch, SQL, response serialization and reading the JSON response.',
    '- Each mixed run rotates through the tested endpoints for '+mixedSamples+' requests at eight in flight. The HTTP column measures cleartext loopback TCP, including the project’s server and the HTTP client. Production ingress, TLS and regional network latency require independent measurement.',
    '- Primary-key, specific-name, signature, closure and deep-cursor requests rotate across deterministic data positions. The common text query reuses one prefix. A distinct absent prefix exercises the empty-result path. Pages contain up to 24 records. Fresh-database FTS plans are captured before ANALYZE and checked for a temporary sort. The timed runs use ANALYZE statistics, a SQLite cache of 2000 KiB and a warm OS file cache.',
    '- The harness RSS peak includes fixture generation and queries. The HTTP server reports its separate process high-water RSS at shutdown. Fixture-load time measures direct SQLite insertion with a 64 MiB write cache. Public submission intake, Lean checks and semantic normalization are separate workloads.','',
    '## Populations','',
    table(['Population','Catalog rows','Fixture rows added','Edges','Structural rows','Events','SQLite MiB','Peak harness RSS MiB','Peak HTTP server RSS MiB','Fixture load s'],rows.map(r=>[label(r),r.rows.catalog,r.added,r.rows.edges,r.rows.forms,r.rows.events,r.dbMiB,r.highWaterRssMiB,r.mixedHttp?.serverPeakRssMiB??'—',r.fixtureLoadSeconds])),
    'All tiers retain the six real reference records (one alternate orientation and one open conjecture). Synthetic rows carry fixture markers and zero Lean proof bodies. Every sixteenth synthetic record shares a structural lookup key with its predecessor. The “invariant” token occurs in half the synthetic records, and a per-row token supplies rare prefix searches. Each 256-row graph block has a chain and a second parent at every fifth position. The hierarchy is a benchmark topology.','',
  ];
  const lean=rows.find(r=>r.tier==='lean');
  if (lean) intro.push('The installed Lean 4.35.0 release supplied '+lean.added.toLocaleString('en-US')+' public theorem names and elaborated types ('+lean.source.init.toLocaleString('en-US')+' Init, '+lean.source.std.toLocaleString('en-US')+' Std). The extractor walks the imported environment and selects theorem declarations by owner module. The sorted corpus digest is `'+lean.source.sortedSourceSha256+'`. These records are metadata-only benchmarking input. Their proof DAG and equivalence certificates were not imported.','');
  if (lean?.nameChecks) intro.push('Every one of the '+lean.nameChecks.exact.toLocaleString('en-US')+' real names returned its own ID through `GET /declarations?name=…`. For all '+lean.nameChecks.qualifiedFirst.toLocaleString('en-US')+' names containing a dot, ordinary `q=…` search placed the matching record first. Coverage checks run outside timed samples.','');
  intro.push('## Warm handler timings','','Each latency is in milliseconds. Serial throughput is total calls divided by elapsed wall time.','',
    table(['Population','Operation','p50','p95','p99','Serial req/s'],rows.flatMap(r=>Object.entries(r.timings).map(([key,v])=>[label(r),key,v.p50,v.p95,v.p99,v.serialOpsPerSecond]))),
    '## Mixed requests','',
    table(['Population','Handler req/s','Handler p95 ms','Loopback HTTP req/s','HTTP p50 ms','HTTP p95 ms','HTTP p99 ms'],rows.map(r=>[label(r),r.mixedWorker.requestsPerSecond,r.mixedWorker.p95,r.mixedHttp?.requestsPerSecond??'—',r.mixedHttp?.p50??'—',r.mixedHttp?.p95??'—',r.mixedHttp?.p99??'—'])),
    '## Query plans','');
  const largest=rows.at(-1);
  intro.push('SQLite reported the following steps for the '+label(largest)+' population. Plan capture uses the exact SQL and parameters observed at the database binding during a real endpoint request. The JSON report contains all plans.','');
  for (const [name,plans] of Object.entries(largest.queryPlans)) {
    intro.push('**'+name+'**','','```text',...plans.flatMap(plan=>plan.steps),'```','');
  }
  intro.push('## Reproduce','','Run from the project directory with Node 22.13+ and the Lean toolchain `leanprover/lean4:v4.35.0` installed. Plan several GiB of free disk for temporary databases. The separate historical results are preserved unless you pass their directory explicitly.','','```sh','npm ci','npm run build','node tools/benchmark.mjs --work-dir=/tmp --report-dir=/tmp/lemmafield-results','```','','`--sizes=10000,100000` selects smaller synthetic tiers. `--no-http` runs the handler measurements when loopback sockets are unavailable. `--skip-lean` omits the independent language-library corpus. Each run freezes the bundle, local adapter, schema and server together before measuring them. Their SHA-256 digests are in [results.json](results.json).','');
  return intro.join('\n');
}

async function main() {
  if (argument('tier',undefined)) {
    await tierRun(argument('tier'),Number(argument('size','0')),argument('session'),argument('corpus'));
    return;
  }
  if (!existsSync(workerPath)) throw new Error('Build the Worker first with npm run build.');
  const scales=argument('sizes',defaultScales.join(',')).split(',').map(Number);
  if (scales.some(n=>!Number.isSafeInteger(n)||n<262||n>5_000_000)) throw new Error('Each scale must be between 262 and 5,000,000 including the six reference records.');
  const tmpBase=resolve(argument('work-dir',tmpdir()));
  mkdirSync(tmpBase,{recursive:true});
  const work=mkdtempSync(join(tmpBase,'lemmafield-scale-'));
  const output=resolve(argument('report-dir',join(tmpBase,'lemmafield-results')));
  const startedAt=new Date().toISOString();
  const hashes=snapshotRuntime(work);
  const results=[];
  try {
    const jobs=[['reference',0]];
    let corpus;
    if (!process.argv.includes('--skip-lean')) {
      corpus=await realCorpus(work);jobs.push(['lean',0]);
    }
    jobs.push(...scales.map(size=>['synthetic',size]));
    for (const [tier,size] of jobs) {
      const args=[ownPath,'--tier='+tier,'--size='+size,'--session='+work];
      if (corpus) args.push('--corpus='+corpus);
      if (process.argv.includes('--no-http')) args.push('--no-http');
      await launch(process.execPath,args);
      results.push(JSON.parse(readFileSync(join(work,'result-'+tier+'-'+size+'.json'),'utf8')));
      if (!process.argv.includes('--keep')) rmSync(join(work,'bench-'+tier+'-'+size+'.sqlite'),{force:true});
    }
    const all={format:'lemmafield-benchmark/1',startedAt,finishedAt:new Date().toISOString(),environment:environment(),
      runtimeSha256:hashes,samplesPerWorkload:rounds,warmupsPerWorkload:warmup,runs:results};
    mkdirSync(output,{recursive:true});
    writeFileSync(join(output,'results.json'),serializable(all));
    writeFileSync(join(output,'RESULTS.md'),report(all));
    console.log('Reports:',output);
    if (!process.argv.includes('--keep')) rmSync(work,{recursive:true});
  } catch (error) {
    console.error('Exclusive temporary workspace retained for diagnosis:',work);
    throw error;
  }
}
await main();


