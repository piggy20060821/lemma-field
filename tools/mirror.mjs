import {DatabaseSync} from 'node:sqlite';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const validId=/^lf-[tpc]-(?:[a-f0-9]{4}|[a-f0-9]{20})$/;
const activities=new Set(['other','formalization','proof_attempt','counterexample_search','computation','literature_review']);
function projectTask(task) {
  const checkpoints=[];
  for(const c of task.checkpoints??[]) {
    if(!Number.isSafeInteger(c?.seq)||c.seq<1) continue;
    checkpoints.push({seq:c.seq,created:/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(c.created)?c.created:null,
      activity:activities.has(c.activity)?c.activity:'other',
      records:Array.isArray(c.records)?c.records.filter(id=>typeof id==='string'&&validId.test(id)).slice(0,8):[],
      trust:'unreviewed_research_note',raw:'/api/v1/frontier/'+task.id+'/checkpoints/'+c.seq+'/raw'});
  }
  return {...task,checkpoints};
}
function upgradeCachedTasks(db) {
  db.exec('CREATE TABLE IF NOT EXISTS mirror_schema(version INTEGER PRIMARY KEY)');
  if(db.prepare('SELECT 1 FROM mirror_schema WHERE version=2').get()) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const page=db.prepare('SELECT id,payload FROM tasks WHERE id>? ORDER BY id LIMIT 64');
    const save=db.prepare('UPDATE tasks SET payload=? WHERE id=?');
    let cursor='';
    for(;;) {
      const rows=page.all(cursor);
      if(!rows.length) break;
      for(const row of rows) save.run(JSON.stringify(projectTask(JSON.parse(row.payload))),row.id);
      cursor=rows.at(-1).id;
    }
    db.exec('INSERT OR IGNORE INTO mirror_schema VALUES(2); COMMIT');
  } catch(error) {db.exec('ROLLBACK');throw error;}
}
export function openMirror(file,origin) {
  const db=new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS progress(origin TEXT PRIMARY KEY,cursor INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,payload TEXT NOT NULL);");
  db.prepare('INSERT INTO progress SELECT ?,0 WHERE NOT EXISTS(SELECT 1 FROM progress)').run(origin);
  if (!db.prepare('SELECT 1 FROM progress WHERE origin=?').get(origin)) {db.close();throw Error('This mirror is bound to another origin');}
  upgradeCachedTasks(db);
  return db;
}
async function getDocument(origin,path,fetcher) {
  const r=await fetcher(origin+path,{redirect:'error',signal:AbortSignal.timeout(15000)});
  if (!r.ok) throw Error('HTTP '+r.status+' while reading '+path);
  return r.json();
}
export async function syncPage(db,origin,fetcher=fetch) {
  const progress=db.prepare('SELECT cursor FROM progress WHERE origin=?').get(origin);
  const delta=await getDocument(origin,'/api/v1/changes?limit=64&after='+progress.cursor,fetcher);
  const records=new Set(), tasks=new Set();
  let last=progress.cursor;
  for (const change of delta.items) {
    if (!Number.isSafeInteger(change.seq) || change.seq<=last || !validId.test(change.id)) throw Error('Invalid event order or ID');
    if (change.event==='published') {
      records.add(change.id);
      if (change.kind==='conjecture') tasks.add(change.id);
      for (const edge of change.edges??[]) if (validId.test(edge.target)) {
        if (edge.type==='resolves') records.add(edge.target);
        if (edge.type==='resolves' || edge.type==='addresses') tasks.add(edge.target);
      }
    } else if (change.event==='checkpoint') tasks.add(change.id);
    else throw Error('Unknown event kind. Update the mirror before advancing.');
    last=change.seq;
  }
  if (last!==delta.cursor || delta.schemaVersion!==1) throw Error('Incompatible event sequence');
  const docs=[];
  for (const [table,ids] of [['records',records],['tasks',tasks]]) {
    const route=table==='records'?'records':'frontier';
    const work=[...ids];
    while (work.length) {
      const part=await Promise.all(work.splice(0,8).map(async id=>{
        const value=await getDocument(origin,'/api/v1/'+route+'/'+id,fetcher);
        if (value.id!==id) throw Error('Mismatched record ID');
        return [table,id,JSON.stringify(table==='tasks'?projectTask(value):value)];
      }));
      docs.push(...part);
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const swapped=db.prepare('UPDATE progress SET cursor=? WHERE origin=? AND cursor=?').run(last,origin,progress.cursor);
    if (!swapped.changes) throw Error('Another mirror writer advanced the cursor. Retry.');
    for (const [table,id,payload] of docs)
      db.prepare('INSERT INTO '+table+'(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(id,payload);
    db.exec('COMMIT');
  } catch(error){db.exec('ROLLBACK');throw error;}
  return {cursor:last,processed:delta.items.length,fetched:docs.length,hasMore:delta.hasMore};
}
export async function follow(db,origin,watch) {
  let retryMs=1000;
  for (;;) {
    let page;
    try {
      do {page=await syncPage(db,origin);if(page.processed) console.log(JSON.stringify(page));} while(page.hasMore);
      retryMs=1000;
    } catch(error) {
      if (!watch) throw error;
      console.error('Mirror update paused:',error.message);
      await new Promise(done=>setTimeout(done,retryMs)); retryMs=Math.min(30000,retryMs*2); continue;
    }
    if (!watch) return page.cursor;
    // SSE is only the wake-up. Durable fetch + transactional cursor ensure crash recovery.
    const control=new AbortController();
    try {
      const r=await fetch(origin+'/api/v1/stream?after='+page.cursor,{redirect:'error',signal:control.signal});
      if (r.ok && r.body) {
        let tail='';
        const decoder=new TextDecoder();
        for await (const bytes of r.body) {
          tail+=decoder.decode(bytes,{stream:true});
          if (tail.includes('\nevent: ')) break;
          tail=tail.slice(-32);
        }
      }
    } catch { /* Reconnect from the durable cursor, including after a network interruption. */ }
    finally {control.abort();}
    await new Promise(done=>setTimeout(done,1500));
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const [origin,file,mode]=process.argv.slice(2);
  if (!origin||!file || new URL(origin).origin!==origin) throw Error('Usage: node tools/mirror.mjs ORIGIN FILE.sqlite [--watch]');
  const db=openMirror(file,origin);
  try {const cursor=await follow(db,origin,mode==='--watch');console.log('Current at event '+cursor);}
  finally {db.close();}
}

