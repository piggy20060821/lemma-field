import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from './local-db.mjs';
import {drainIndexNow,indexNowKeyResponse,indexNowStatus} from '../src/indexnow.js';

const env={PUBLIC_ORIGIN:'https://math.example',INDEXNOW_KEY:'published-fixture-key'};
const origin=env.PUBLIC_ORIGIN;
const id=(kind,n)=>'lf-'+kind+'-'+n.toString(16).padStart(4,'0');
const url=id=>origin+'/records/'+id;
function setup(t) {
  const db=openDatabase();
  t.after(()=>db.close());
  const log=[];
  let now=1000;
  const options={now:()=>now,fetch:async(where,init)=>{
    assert.equal(where,'https://api.indexnow.org/indexnow');
    assert.equal(init.method,'POST');
    assert.equal(init.redirect,'manual');
    assert.ok(init.signal);
    const payload=JSON.parse(init.body);
    assert.equal(payload.host,'math.example');
    assert.equal(payload.keyLocation,origin+'/indexnow-key.txt');
    assert.ok(payload.urlList.length>0 && payload.urlList.length<=10000);
    assert.equal(new Set(payload.urlList).size,payload.urlList.length);
    for (const target of payload.urlList) assert.equal(new URL(target).origin,origin);
    log.push(payload);
    return new Response(null,{status:200});
  }};
  const insert=db.sqlite.prepare('INSERT INTO catalog(id,kind,field,title,canonical_id,is_alias,summary,details,published) VALUES(?,?,?,?,?,?,?,?,?)');
  const journal=db.sqlite.prepare('INSERT INTO events(event,record_id,at,body) VALUES(?,?,?,?)');
  const add=(key,{kind='theorem',canonical=key,claims=[],verified=true,event=true}={})=>{
    insert.run(key,kind,'field','title',canonical,Number(key!==canonical),'{}',JSON.stringify(
      {claims,verification:verified?{status:'accepted'}:undefined}),'2026-12-01');
    if (event) journal.run('published',key,'2026-12-01','{}');
  };
  const edge=(a,b,type)=>db.sqlite.prepare('INSERT INTO edges VALUES(?,?,?)').run(a,b,type);
  const run=(overrides={})=>drainIndexNow(db.binding,env,{...options,...overrides});
  return {db,log,options,add,edge,journal,run,tick:dt=>{now+=dt}};
}

test('a provider redirect stays unacknowledged and never contacts its destination',async t=>{
  const h=setup(t); h.add(id('t',1));
  let attempts=0;
  const result=await h.run({fetch:async (where,init)=>{
    attempts++;
    assert.equal(where,'https://api.indexnow.org/indexnow');
    assert.equal(init.redirect,'manual');
    return new Response(null,{status:307,headers:{Location:'https://other.example/'}});
  }});
  assert.equal(attempts,1);assert.equal(result.httpStatus,307);
  assert.equal(result.acceptedUrls,0);assert.equal(result.catalogCursor,0);
  assert.ok(result.nextAttemptAt>1000);
});

test('the ownership file is root-scoped, UTF-8, host-bound and never embeds the key in its path',async()=>{
  const keyUrl=origin+'/indexnow-key.txt';
  const reply=indexNowKeyResponse(new Request(keyUrl),env);
  assert.equal(await reply.text(),env.INDEXNOW_KEY);
  assert.match(reply.headers.get('content-type'),/^text\/plain; charset=utf-8/);
  assert.equal(await indexNowKeyResponse(new Request(keyUrl,{method:'HEAD'}),env).text(),'');
  assert.equal(indexNowKeyResponse(new Request(keyUrl,{method:'POST'}),env),null);
  assert.equal(indexNowKeyResponse(new Request('https://other.example/indexnow-key.txt'),env),null);
  assert.equal(indexNowKeyResponse(new Request(origin+'/wrong'),env),null);
  assert.equal(indexNowKeyResponse(new Request(keyUrl),{...env,INDEXNOW_KEY:'bad\nkey'}),null);
});

test('cold start covers canonical papers and their named claims, skips aliases and private drafts',async t=>{
  const h=setup(t);
  const theorem=id('t',1), paper=id('p',1), alias=id('t',2), draft=id('p',2);
  h.add(theorem,{claims:['Old.single']});
  h.add(alias,{canonical:theorem});
  h.add(paper,{kind:'paper',claims:["Paper.one'","Paper.two"]});
  h.db.sqlite.prepare("INSERT INTO submissions(id,kind,status,created,body,receipt_hash,updated) VALUES(?,'paper','queued','now','{}','secret','now')").run(draft);
  const first=await h.run();
  assert.equal(first.state,'sent');assert.equal(first.phase,'events');
  assert.deepEqual(h.log[0].urlList,[origin+'/',origin+'/fields',origin+'/docs',url(theorem),url(paper),
    url(paper)+"/claims/Paper.one'",url(paper)+'/claims/Paper.two']);
  assert.equal((await h.run()).state,'idle');assert.equal(h.log.length,1);
  assert.ok(!JSON.stringify(await indexNowStatus(h.db.binding,env)).includes(env.INDEXNOW_KEY));
  assert.ok(!JSON.stringify(h.db.sqlite.prepare('SELECT * FROM indexnow_delivery').get()).includes(env.INDEXNOW_KEY));
});

test('public graph changes include resolved questions and backlinks, authored aliases never supply their own URL',async t=>{
  const h=setup(t), question=id('c',1), source=id('p',1), alias=id('t',2), target=id('t',1);
  h.add(question,{kind:'conjecture'});h.add(target);await h.run();
  h.add(source,{kind:'paper',claims:['New.result']});
  h.edge(source,question,'resolves');h.edge(source,target,'cites');
  h.add(alias,{canonical:target});h.edge(alias,target,'equivalent_to');
  const out=await h.run();
  assert.equal(out.sent,6);
  assert.deepEqual(new Set(h.log[1].urlList),new Set([origin+'/',origin+'/fields',url(source),
    url(source)+'/claims/New.result',url(question),url(target)]));
  h.journal.run('checkpoint',question,'now','{"private":"raw note"}');
  const noOp=await h.run();
  assert.equal(noOp.state,'idle');assert.equal(noOp.eventCursor,5);assert.equal(h.log.length,2);
  const again=id('t',3);
  h.add(again,{canonical:target});h.edge(again,target,'equivalent_to');
  await h.run();
  assert.deepEqual(h.log.at(-1).urlList,[url(target)]);
});

test('catalog and event watermarks come from one snapshot, including publication during the first POST',async t=>{
  const h=setup(t);
  for (let i=0;i<270;i++) h.add(id('t',i));
  const initial=h.options.fetch;
  const last=id('t',500);
  await h.run({fetch:async(...args)=>{h.add(last);return initial(...args)}});
  const middle=await h.run();
  assert.equal(middle.phase,'events');assert.equal(middle.eventCursor,270);
  const tail=await h.run();
  assert.equal(tail.eventCursor,271);assert.ok(h.log.at(-1).urlList.includes(url(last)));
  const records=h.log.flatMap(row=>row.urlList).filter(row=>row.includes('/records/'));
  assert.equal(new Set(records).size,271);assert.equal(records.length,271);
});

test('a wide publication event resumes its frozen window without truncation or duplicating roots',async t=>{
  const h=setup(t), news=id('p',900), later=id('t',950);
  for(let i=0;i<303;i++) h.add(id('t',i));
  await h.run();await h.run();h.log.length=0;
  h.add(news,{kind:'paper',claims:['News.all']});
  for(let i=0;i<303;i++) h.edge(news,id('t',i),'cites');
  let first=await h.run();
  assert.equal(first.eventCursor,303);assert.equal(first.eventWindowEnd,304);
  h.add(later);
  let second=await h.run();
  assert.equal(second.eventCursor,304);assert.equal(second.eventWindowEnd,null);
  assert.equal(h.log.flatMap(row=>row.urlList).filter(path=>path===origin+'/').length,1);
  const expected=[url(news),url(news)+'/claims/News.all',...Array.from({length:303},(_,i)=>url(id('t',i)))];
  const got=h.log.flatMap(row=>row.urlList).filter(path=>path.includes('/records/'));
  assert.equal(got.length,expected.length);assert.deepEqual(new Set(got),new Set(expected));
  assert.equal((await h.run()).eventCursor,305);assert.ok(h.log.at(-1).urlList.includes(url(later)));
});

test('rolled-back records, relationships and publication events never reach the endpoint',async t=>{
  const h=setup(t);h.add(id('t',1));await h.run();
  h.db.sqlite.exec('BEGIN');
  h.add(id('p',10),{kind:'paper',claims:['Never.public']});h.edge(id('p',10),id('t',1),'cites');
  h.db.sqlite.exec('ROLLBACK');
  assert.equal((await h.run()).state,'idle');assert.equal(h.log.length,1);
});

test('429 respects Retry-After and a rejected transport cannot move the cursor',async t=>{
  const h=setup(t);h.add(id('t',1));await h.run();h.add(id('t',2));
  const rejected=await h.run({fetch:async()=>new Response(null,{status:429,headers:{'retry-after':'600'}})});
  assert.equal(rejected.state,'backoff');assert.equal(rejected.eventCursor,1);
  assert.equal(rejected.httpStatus,429);assert.equal(rejected.nextAttemptAt,1600);
  assert.equal((await indexNowStatus(h.db.binding,env,h.options)).lastError,'rate_limited');
  let attempted=false;h.tick(599);
  assert.equal((await h.run({fetch:async()=>{attempted=true}})).state,'backoff');assert.equal(attempted,false);
  h.tick(1);
  const offline=await h.run({fetch:async()=>{throw Error('sensitive remote diagnostic')}});
  assert.equal(offline.lastError,'transport_failed');assert.equal(offline.eventCursor,1);
  assert.equal(offline.nextAttemptAt,1720);assert.ok(!JSON.stringify(offline).includes('sensitive'));
  h.tick(120);const accepted=await h.run({fetch:async()=>new Response(null,{status:202})});
  assert.equal(accepted.httpStatus,202);assert.equal(accepted.eventCursor,2);assert.equal(accepted.lastError,null);
});

test('a long HTTP-date is honored, invalid ownership cools down and key rotation retries promptly',async t=>{
  const h=setup(t);h.add(id('t',1));
  let failed=await h.run({fetch:async()=>new Response(null,{status:503,headers:{'retry-after':new Date(10000000).toUTCString()}})});
  assert.equal(failed.nextAttemptAt,10000);h.tick(9000);
  failed=await h.run({fetch:async()=>new Response(null,{status:403})});
  assert.equal(failed.state,'failed');
  assert.equal((await h.run()).state,'failed');
  const rotated=await drainIndexNow(h.db.binding,{...env,INDEXNOW_KEY:'rotated-fixture-key'},h.options);
  assert.equal(rotated.state,'sent');assert.equal(h.log[0].key,'rotated-fixture-key');
});

test('overlapping workers share a lease and stale completions cannot erase a newer receipt',async t=>{
  const h=setup(t);h.add(id('t',1));
  let begin,finish;const started=new Promise(r=>{begin=r}),gate=new Promise(r=>{finish=r});
  const slow=h.run({fetch:async()=>{begin();await gate;return new Response(null,{status:429})}});
  await started;
  assert.equal((await h.run()).state,'busy');assert.equal(h.log.length,0);
  h.tick(95);
  const successor=await h.run();
  assert.equal(successor.state,'sent');
  finish();const stale=await slow;
  assert.equal(stale.state,'busy');
  const state=await indexNowStatus(h.db.binding,env,h.options);
  assert.equal(state.acceptedUrls,successor.sent);assert.equal(state.lastError,null);assert.equal(state.httpStatus,200);
});

test('invalid configurations leave the database untouched and do not issue requests',async t=>{
  const h=setup(t);
  for (const settings of [{}, {...env,INDEXNOW_KEY:'short'},{...env,PUBLIC_ORIGIN:'http://other.example'},
    {...env,PUBLIC_ORIGIN:'https://site.example/private'},{...env,PUBLIC_ORIGIN:'https://user@site.example'}]) {
    assert.equal((await drainIndexNow(h.db.binding,settings,h.options)).state,'disabled');
  }
  assert.equal(h.log.length,0);assert.equal(h.db.sqlite.prepare('SELECT count(*) AS n FROM indexnow_delivery').get().n,0);
});

test('durable cooldown and watermarks survive closing and reopening a SQLite file',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lemmafield-indexnow-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'registry.sqlite');
  let connection=openDatabase(file);
  try {
    const result=await drainIndexNow(connection.binding,env,{now:2000,fetch:async()=>new Response(null,{status:429})});
    assert.equal(result.nextAttemptAt,2060);
  } finally {connection.close();}
  connection=openDatabase(file);
  try {
    let posts=0;
    const opts={now:2059,fetch:async()=>{posts++;return new Response(null,{status:200})}};
    assert.equal((await drainIndexNow(connection.binding,env,opts)).state,'backoff');
    assert.equal(posts,0);
    assert.equal((await drainIndexNow(connection.binding,env,{...opts,now:2060})).sent,3);
    assert.equal(posts,1);
  } finally {connection.close();}
});

test('the event index seeks beyond 100,000 checkpoint events and resolves real backlinks by key',async t=>{
  const h=setup(t);
  h.add(id('c',1),{kind:'conjecture'});
  const plans=[];
  const traced={prepare(sql){
    const stmt=h.db.binding.prepare(sql);
    return {bind(...params) {
      assert.ok(params.length<=100);
      if (/SELECT seq,id,CASE|FROM events INDEXED BY|WITH released\(id\)/.test(sql) && !sql.startsWith('UPDATE')) {
        plans.push(...h.db.sqlite.prepare('EXPLAIN QUERY PLAN '+sql).all(...params).map(x=>x.detail));
      }
      return stmt.bind(...params);
    }};
  }};
  await drainIndexNow(traced,env,h.options);
  h.db.sqlite.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100000)
    INSERT INTO events(event,record_id,at,body) SELECT 'checkpoint',?,'now','{}' FROM n`).run(id('c',1));
  h.add(id('t',2));h.edge(id('t',2),id('c',1),'resolves');
  const result=await drainIndexNow(traced,env,h.options);
  assert.equal(result.eventCursor,100002);assert.equal(result.hasMore,false);
  assert.deepEqual(new Set(h.log.at(-1).urlList),new Set([origin+'/',origin+'/fields',url(id('t',2)),url(id('c',1))]));
  assert.ok(plans.some(x=>x.includes('catalog_newest')),plans);
  assert.ok(plans.some(x=>/SEARCH .*indexnow_public_events.*seq>/.test(x)),plans);
  assert.ok(plans.some(x=>/SEARCH edge USING PRIMARY KEY \(source=/.test(x)),plans);
});

test('a full paper batch sends every one of 6,144 named propositions within the external cap',async t=>{
  const h=setup(t);
  const claims=Array.from({length:24},(_,i)=>'Proof.claim'+i);
  for(let n=0;n<257;n++) h.add(id('p',n),{kind:'paper',claims});
  const a=await h.run(),b=await h.run();
  assert.equal(a.sent,6403);assert.equal(a.hasMore,true);
  assert.equal(b.sent,25);assert.equal(b.hasMore,false);
  assert.equal(new Set(h.log.flatMap(call=>call.urlList)).size,6428);
});

test('a lost database acknowledgement after remote acceptance cannot skip a URL batch',async t=>{
  const h=setup(t);h.add(id('p',70),{kind:'paper',claims:['Recover.named']});
  let fail=true;
  const faulty={prepare(sql) {
    if (fail && sql.startsWith('UPDATE indexnow_delivery SET phase=')) {
      fail=false;return {bind:()=>({first:async()=>{throw Error('temporary commit failure')}})};
    }
    return h.db.binding.prepare(sql);
  }};
  const first=await drainIndexNow(faulty,env,h.options);
  assert.equal(first.lastError,'commit_failed');assert.equal(first.catalogCursor,0);
  h.tick(60);const retried=await h.run();
  assert.equal(retried.state,'sent');assert.equal(retried.acceptedUrls,retried.sent);
  assert.deepEqual(h.log[0].urlList,h.log[1].urlList);
});

test('200,000 synthetic public records complete the cold sweep with no missing or repeated URLs',async t=>{
  const db=openDatabase();t.after(()=>db.close());
  const n=200000;
  db.sqlite.exec(`WITH RECURSIVE nums(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM nums WHERE i<200000),
    names(name) AS (SELECT printf('lf-t-%020x',i) FROM nums)
    INSERT INTO catalog(id,kind,field,title,canonical_id,is_alias,summary,details,published)
      SELECT name,'theorem','Synthetic','fixture',name,0,'{}','{}','today' FROM names;
    INSERT INTO events(event,record_id,at,body) SELECT 'published',id,'today','{}' FROM catalog;`);
  const reached=new Uint8Array(n+1),preamble=[];
  let batches=0,scanned=0;
  const mock={now:1000,fetch:async(_url,params)=>{
    batches++;
    for (const link of JSON.parse(params.body).urlList) {
      if (!link.startsWith(origin+'/records/')) {preamble.push(link);continue;}
      const num=Number.parseInt(link.slice(-20),16);
      if (num<1 || num>n || reached[num]) throw Error('Repeated or invalid exported record');
      reached[num]=1;scanned++;
    }
    return new Response(null,{status:200});
  }};
  const start=performance.now();
  let result;
  do {
    result=await drainIndexNow(db.binding,env,mock);
    assert.equal(result.state,'sent');
  } while(result.hasMore);
  assert.deepEqual(preamble,[origin+'/',origin+'/fields',origin+'/docs']);
  assert.equal(scanned,n);assert.equal(batches,782);assert.equal(result.catalogCursor,n);assert.equal(result.eventCursor,n);
  t.diagnostic('Local in-memory SQLite sweep and mocked POSTs '+Math.round(performance.now()-start)+' ms');
});
