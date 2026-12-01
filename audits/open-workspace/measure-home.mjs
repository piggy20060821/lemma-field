// Run with a synthetic SQLite fixture produced by tools/benchmark.mjs --keep.
// Only the independent temporary copy is changed.
import assert from 'node:assert/strict';
import {constants,copyFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {cpus,tmpdir,release,totalmem} from 'node:os';
import {resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {openDatabase} from '../../tools/local-db.mjs';
import worker from '../../dist/server/index.js';

const [fixture,output]=process.argv.slice(2);
if(!fixture || !output) throw Error('Usage: node measure-home.mjs SYNTHETIC_DATABASE OUTPUT_JSON');
const root=fileURLToPath(new URL('../../',import.meta.url)), scratch=mkdtempSync(join(tmpdir(),'lemmafield-home-'));
const filename=join(scratch,'registry.sqlite'), rss=join(scratch,'rss.json'), probe=join(scratch,'probe.mjs');
const report={scope:'Warm loopback HTTP on an isolated synthetic catalog',node:process.version,cpu:cpus()[0].model,
  os:process.platform+' '+release(),memoryGiB:totalmem()/2**30,started:new Date().toISOString(),
  workerSha256:createHash('sha256').update(readFileSync(join(root,'dist/server/index.js'))).digest('hex'),runs:[]};
let server,exited;
try {
  copyFileSync(resolve(fixture),filename,constants.COPYFILE_FICLONE);
  const started=performance.now(), db=openDatabase(filename), sql=db.sqlite;
  try {
    report.openAndMigrateMs=Number((performance.now()-started).toFixed(3));
    assert(sql.prepare("SELECT 1 FROM catalog WHERE json_extract(summary,'$.origin')='benchmark-only' LIMIT 1").get(),'Supply a synthetic benchmark fixture');
    report.rows=sql.prepare('SELECT count(*) n FROM catalog').get().n;
    // Restore only the preexisting record-kind totals skipped by the offline fixture loader.
    sql.exec('BEGIN; DELETE FROM counts; INSERT INTO counts SELECT kind,count(*) FROM catalog WHERE is_alias=0 GROUP BY kind; COMMIT; PRAGMA wal_checkpoint(TRUNCATE)');
    report.canonicalRows=sql.prepare('SELECT count(*) n FROM catalog WHERE is_alias=0').get().n;
    let namesQuery;
    const binding={batch:db.binding.batch,prepare(query){
      if(query.includes('WITH RECURSIVE names(field)')) namesQuery=query;
      return db.binding.prepare(query);
    }};
    const request=path=>worker.fetch(new Request('http://benchmark.invalid/api/v1/'+path),{DB:binding});
    assert.equal((await request('records?limit=1')).status,200);
    const cold=performance.now(), directory=await (await request('fields?limit=100')).json();
    report.firstDirectoryMs=Number((performance.now()-cold).toFixed(3));
    assert.equal(directory.nextAfter,null);
    assert.equal(directory.items.reduce((sum,x)=>sum+x.records,0),report.canonicalRows);
    report.fields=directory.items.length;
    report.directoryPlan=sql.prepare('EXPLAIN QUERY PLAN '+namesQuery).all('',9).map(r=>r.detail);
  } finally { db.close(); }
  const reservation=createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');
  const port=reservation.address().port;await new Promise(ok=>reservation.close(ok));
  writeFileSync(probe,"import {writeFileSync} from 'node:fs'; process.on('exit',()=>writeFileSync(process.env.HOME_BENCH_RSS,String(process.resourceUsage().maxRSS/1024)));");
  server=spawn(process.execPath,['--import',pathToFileURL(probe).href,'tools/server.mjs'],{cwd:root,env:{PATH:process.env.PATH,PORT:String(port),LEMMAFIELD_DATABASE:filename,HOME_BENCH_RSS:rss},stdio:['ignore','pipe','inherit']});
  exited=once(server,'exit');
  await Promise.race([once(server.stdout,'data'),exited.then(()=>{throw Error('Server exited during startup');})]);
  const origin='http://127.0.0.1:'+port,requests=512,concurrency=8;
  for(const path of ['/','/api/v1/fields?limit=8']) {
    const times=[];
    async function get() {
      const start=performance.now(),response=await fetch(origin+path),body=await response.text();
      const ms=performance.now()-start;
      assert.equal(response.status,200);
      if(path==='/') {assert(body.includes('Latest contributions'));assert(body.includes('Synthetic '));}
      else assert(JSON.parse(body).items.length>0);
      return ms;
    }
    for(let i=0;i<40;i++) await get();
    const start=performance.now();
    await Promise.all(Array.from({length:concurrency},async()=>{
      for(let i=0;i<requests/concurrency;i++) times.push(await get());
    }));
    const seconds=(performance.now()-start)/1000;times.sort((a,b)=>a-b);
    const quantile=q=>Number(times[Math.ceil(q*times.length)-1].toFixed(3));
    report.runs.push({path,requests,concurrency,p50Ms:quantile(.5),p95Ms:quantile(.95),p99Ms:quantile(.99),requestsPerSecond:Number((requests/seconds).toFixed(1))});
  }
} finally {
  if(server) {server.kill('SIGTERM');await exited;}
  if(report.runs.length===2) {
    report.serverPeakRssMiB=Number(Number(readFileSync(rss,'utf8')).toFixed(2));
    writeFileSync(resolve(output),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify(report));
  }
  rmSync(scratch,{recursive:true,force:true});
}
