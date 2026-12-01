/** Measure release Worker reads through its unmodified HTTP adapter on loopback. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createReadStream,readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {cpus,totalmem,release,platform} from 'node:os';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

const [projectArg,privateArg,output]=process.argv.slice(2);
if (!output) throw new Error('Usage: node run.mjs PROJECT PRIVATE_DIRECTORY results.json');
const project=resolve(projectArg),scratch=resolve(privateArg);
const imported=path=>import(pathToFileURL(join(project,path)).href);
const {default:worker}=await imported('dist/server/index.js');
const {openDatabase}=await imported('tools/local-db.mjs');
const {searchable}=await imported('src/http.js');
const sha=value=>createHash('sha256').update(value).digest('hex');
const source=JSON.parse(readFileSync(join(scratch,'provenance.json')));
const runtimeHashes=Object.fromEntries(['dist/server/index.js','tools/server.mjs','tools/local-db.mjs','src/http.js','drizzle/0000_registry.sql','drizzle/0001_versions_and_delivery.sql','drizzle/0002_verification.sql'].map(p=>[p,sha(readFileSync(join(project,p)))]));
const os=platform()==='darwin'?execFileSync('sw_vers',['-productVersion'],{encoding:'utf8'}).trim():release();
const results={schemaVersion:1,startedUtc:new Date().toISOString(),source,runtimeHashes,environment:{os:platform(),version:os,arch:process.arch,node:process.version,cpu:cpus()[0].model,logicalCpu:cpus().length,totalMemoryGiB:totalmem()/2**30},runs:[]};
const iso='2000-01-01T00:00:00Z',warm=48,count=512,mixed=1024;
const metadata=path=>'/api/v1/'+path;
function stats(ms,elapsed,concurrency){
  const ordered=[...ms].sort((a,b)=>a-b),q=x=>Number(ordered[Math.ceil(x*ms.length)-1].toFixed(4));
  return {requests:ms.length,concurrency,wallMs:Number(elapsed.toFixed(4)),requestsPerSecond:Number((ms.length*1000/elapsed).toFixed(2)),p50Ms:q(.5),p95Ms:q(.95),p99Ms:q(.99),maxMs:q(1)};
}
async function build(filename,tier){
  const db=openDatabase(filename),s=db.sqlite;
  try{
    const first=await worker.fetch(new Request('https://benchmark.invalid/api/v1/records'),{DB:db.binding});
    assert.equal(first.status,200);assert.equal(s.prepare('select count(*) n from catalog').get().n,6);
    const insert=s.prepare('INSERT INTO catalog(id,kind,field,title,canonical_id,is_alias,summary,details,published) VALUES(?,?,?,?,?,0,?,?,?)');
    const fts=s.prepare('INSERT INTO search(rowid,terms) VALUES(?,?)'),names=s.prepare('INSERT INTO declarations VALUES(?,?)'),event=s.prepare('INSERT INTO events(event,record_id,at,body) VALUES(?,?,?,?)');
    const ids=[],qualified=[],checksum=createHash('sha256');
    const lines=createInterface({input:createReadStream(join(scratch,'rows-'+tier.total+'.jsonl')),crlfDelay:Infinity});
    s.exec('PRAGMA cache_size=-65536;BEGIN');
    for await (const line of lines){
      checksum.update(line+'\n');
      const [name,path,kind,code]=JSON.parse(line),id='lf-t-'+sha(name).slice(0,20);
      const summary={id,kind:'theorem',status:'metadata-only',field:'Mathlib',title:name,name,abstract:code.slice(0,220),published:iso,origin:'LeanDojo Benchmark 4 v2'};
      const details={...summary,edges:[],tags:[path],statement:code,module:path,command:kind};
      const row=insert.run(id,'theorem','Mathlib',name,id,JSON.stringify(summary),JSON.stringify(details),iso);
      fts.run(Number(row.lastInsertRowid),searchable(details)+' '+id);names.run(name,id);event.run('published',id,iso,'{"metadataOnly":true}');
      ids.push(id);qualified.push(name);
      if(ids.length%5000===0)s.exec('COMMIT; BEGIN');
    }
    s.exec('COMMIT;ANALYZE;PRAGMA wal_checkpoint(TRUNCATE)');
    assert.equal(checksum.digest('hex'),tier.selectedSha256);
    assert.equal(s.prepare('SELECT count(*) n FROM catalog').get().n,tier.total);
    return {ids,qualified,sqlite:s.prepare('select sqlite_version() v').get().v};
  }finally{db.close();}
}
function probes(input){
 const n=input.ids.length;
 function pick(i){return createHash('sha256').update('mathlib-http-probe-v1:'+i).digest().readUInt32BE()%n;}
 return [
   ['id',i=>metadata('records/'+input.ids[pick(i)]),(v,i)=>assert.equal(v.id,input.ids[pick(i)])],
   ['exact_declaration',i=>metadata('declarations?name='+encodeURIComponent(input.qualified[pick(i)])),(v,i)=>assert(v.items.some(x=>x.id===input.ids[pick(i)]))],
   ['fts_group',()=>metadata('records?q=group&limit=24'),v=>assert(v.items.length>0)],
   ['fts_miss',i=>metadata('records?q=lemmafieldzzmissing'+i),v=>assert.equal(v.items.length,0)],
   ['keyset_page',i=>metadata('records?limit=24&cursor='+(30+pick(i)%(n-30))),v=>assert.equal(v.items.length,24)],
   ['change_page',i=>metadata('changes?limit=24&after='+(5+pick(i)%(n-24))),v=>assert.equal(v.items.length,24)]
 ];
}
async function runTier(tier){
  const temp=mkdtempSync(join(scratch,'http-')),filename=join(temp,'qa.sqlite');
  let child,done;
  try{
    const input=await build(filename,tier),cases=probes(input),server=createServer();
    server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;
    await new Promise(resolve=>server.close(resolve));
    const origin='http://127.0.0.1:'+port,rss=join(temp,'rss.json');
    const memory=join(temp,'observe.mjs');writeFileSync(memory,"import {writeFileSync} from 'node:fs';process.once('exit',()=>writeFileSync(process.env.OUTPUT_RSS,JSON.stringify(process.resourceUsage().maxRSS/1024)));");
    child=spawn(process.execPath,['--import',pathToFileURL(memory).href,join(project,'tools/server.mjs')],{cwd:project,env:{PATH:process.env.PATH,PORT:String(port),LEMMAFIELD_DATABASE:filename,OUTPUT_RSS:rss},stdio:['ignore','pipe','inherit']});
    done=once(child,'exit');
    await Promise.race([once(child.stdout,'data'),done.then(()=>{throw Error('HTTP adapter did not start');})]);
    async function fetchOne(test,i,times){
      const path=test[1](i),before=performance.now();
      const response=await fetch(origin+path,{redirect:'error',signal:AbortSignal.timeout(15000)});
      assert.equal(response.status,200,path); const data=await response.json();
      if(times)times.push(performance.now()-before);test[2](data,i);
    }
    const byEndpoint={};
    for(const test of cases){
      for(let i=0;i<warm;i++)await fetchOne(test,i+count);
      const lat=[],start=performance.now();
      for(let i=0;i<count;i++)await fetchOne(test,i,lat);
      byEndpoint[test[0]]=stats(lat,performance.now()-start,1);
    }
    const lat=[];let next=0;
    const start=performance.now();
    await Promise.all(Array.from({length:8},async()=>{while(next<mixed){const i=next++;await fetchOne(cases[i%cases.length],i,lat);}}));
    const aggregate=stats(lat,performance.now()-start,8);
    child.kill('SIGTERM');await done;child=null;
    return {totalRows:tier.total,metadataRows:input.ids.length,referenceRows:6,sqlite:input.sqlite,serialWarmupsPerEndpoint:warm,byEndpoint,mixed:aggregate,peakServerRssMiB:Number(JSON.parse(readFileSync(rss)).toFixed(2))};
  }finally{if(child){child.kill('SIGTERM');await done;}rmSync(temp,{recursive:true,force:true});}
}
for(const tier of source.tiers){const result=await runTier(tier);results.runs.push(result);console.log(tier.total,result.mixed,result.peakServerRssMiB);}
results.finishedUtc=new Date().toISOString();
writeFileSync(output,JSON.stringify(results,null,2)+'\n');
