import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {registerHooks} from 'node:module';
import {readFileSync,writeFileSync,mkdtempSync,statSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {cpus,totalmem,release} from 'node:os';
import {execFileSync} from 'node:child_process';
const [projectPath,privatePath,manifestPath,output]=process.argv.slice(2);
if(!output)throw Error('Usage: node run.mjs PROJECT PRIVATE_DIRECTORY MANIFEST OUTPUT');
const root=resolve(projectPath),priv=resolve(privatePath);
const path=name=>pathToFileURL(join(root,name)).href;
const sha=buf=>createHash('sha256').update(buf).digest('hex');
const manifest=JSON.parse(readFileSync(manifestPath));
const objects=new Map();
for(const row of manifest.records){
 for(const [type,key,size] of [['module',row.moduleSha256,row.moduleBytes],['proof',row.proofSha256,row.proofBytes]]){
   assert(/^[a-f0-9]{64}$/.test(key));
   if(objects.has(key)){assert.equal(objects.get(key).size,size);continue;}
   objects.set(key,{key,size,type});
 }
}
// storage.js expects a virtual assets module in its web bundle. The imported
// functions operate exclusively on their supplied D1-compatible database.
registerHooks({resolve(specifier,context,next){return specifier==='lemmafield:assets'?{shortCircuit:true,url:'data:text/javascript,export const assets = {}'}:next(specifier,context);}});
const {openDatabase}=await import(path('tools/local-db.mjs'));
const {putObject,readObject}=await import(path('src/storage.js'));
const file=join(mkdtempSync(join(priv,'objects-run-')),'objects.sqlite');
const source=o=>readFileSync(join(priv,'bodies',o.key));
const order=salt=>[...objects.values()].sort((a,b)=>Buffer.compare(Buffer.from(sha(salt+a.key),'hex'),Buffer.from(sha(salt+b.key),'hex')));
const qs=x=>Number(x.toFixed(4));
function dist(a){const s=[...a].sort((l,r)=>l-r);const q=p=>qs(s[Math.ceil(s.length*p)-1]);return {n:s.length,p50Ms:q(.5),p95Ms:q(.95),p99Ms:q(.99),maxMs:q(1)};}
async function measure(sequence,op){
 const times={module:[],proof:[]},start=performance.now();let totalBytes=0;
 for(const o of sequence){const dt=await op(o);times[o.type].push(dt);totalBytes+=o.size;}
 const wall=performance.now()-start;
 return {all:dist([...times.module,...times.proof]),module:dist(times.module),proof:dist(times.proof),wallMs:qs(wall),
         endToEndObjectsPerSecond:qs(sequence.length*1000/wall),endToEndMiBPerSecond:qs(totalBytes/1048576*1000/wall)};
}
const started=new Date().toISOString(),rssBefore=process.memoryUsage().rss;
let db=openDatabase(file);
const count=()=>db.sqlite.prepare('SELECT count(*) AS n,coalesce(sum(length(cast(content as BLOB))),0) AS bytes FROM objects').get();
const initial=count();assert.equal(initial.n,0);
db.sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)');const emptyBytes=statSync(file).size;
const write=async o=>{const bytes=source(o);assert.equal(bytes.length,o.size);assert.equal(sha(bytes),o.key);
 const str=bytes.toString('utf8');assert(Buffer.from(str).equals(bytes));const t=performance.now();
 await db.binding.batch([putObject(db.binding,o.key,str)]);return performance.now()-t;};
const firstWrite=await measure(order('write-'),write),distinct=count();
assert.equal(distinct.n,objects.size);
const replayWrite=await measure(order('reinsert-'),write);assert.deepEqual(count(),distinct);
db.sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)');db.close();const storedBytes=statSync(file).size;
db=openDatabase(file);const version=db.sqlite.prepare('select sqlite_version() AS v').get().v;
const read=async o=>{const t=performance.now();const content=await readObject(db.binding,o.key);const bytes=Buffer.from(content,'utf8');assert.equal(sha(bytes),o.key);
 const measure=performance.now()-t;assert(bytes.equals(source(o)));return measure;};
// A new SQLite connection discards the previous connection cache, not the OS file cache.
const reopen=await measure(order('read-reopen-'),read);
const warm=await measure(order('read-warm-'),read);
assert.equal(await readObject(db.binding,'f'.repeat(64)),undefined);
const catalog=db.sqlite.prepare('SELECT count(*) n FROM catalog').get().n;assert.equal(catalog,0);db.close();
const finished=new Date().toISOString();const records=manifest.records;
const total=k=>records.reduce((s,r)=>s+r[k],0);
const result={schema:1,startedUtc:started,finishedUtc:finished,projectCommit:execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),
 implementationSha256:Object.fromEntries(['src/storage.js','tools/local-db.mjs','drizzle/0000_registry.sql'].map(n=>[n,sha(readFileSync(join(root,n)))])),
 manifestSha256:sha(readFileSync(manifestPath)),mathlibCommit:manifest.commit,archiveSha256:manifest.archiveSha256,
 host:{platform:process.platform,release:release(),cpu:cpus()[0].model,arch:process.arch,node:process.version,ramGiB:totalmem()/2**30,sqlite:version},
 counts:{completeModulePaths:records.length,tracedCompleteDeclarations:records.length,distinctModuleSha256:new Set(records.map(x=>x.moduleSha256)).size,distinctProofSha256:new Set(records.map(x=>x.proofSha256)).size,objectRowsAfterWriteAndReinsert:distinct.n,publishedCatalogRows:catalog},
 sizes:{moduleSourceBytes:total('moduleBytes'),declarationSourceBytes:total('proofBytes'),uniqueStoredSourceBytes:distinct.bytes,emptySchemaBytes:emptyBytes,checkpointedDatabaseBytes:storedBytes,databaseGrowthBytes:storedBytes-emptyBytes},
 firstWrite,replayWrite,readAfterReopen:reopen,warmRead:warm,processRssBeforeDbMiB:qs(rssBefore/1048576),processHighWaterRssMiB:qs(process.resourceUsage().maxRSS/1024)};
writeFileSync(output,JSON.stringify(result,null,2)+'\n');console.log(result.counts,result.sizes,result.warmRead.all,result.processHighWaterRssMiB);
