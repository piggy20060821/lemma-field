import {idPattern,namePattern,many,one,random,sha,text,write} from './http.js';
import {claimPath} from './discovery.js';

const endpoint='https://api.indexnow.org/indexnow';
const keyFile='/indexnow-key.txt';
const homePaths=['/','/fields','/docs'];
const pageSize=256;
const eventWindow=32;
const leaseSeconds=90;
const requestTimeoutMs=8000;

function configuration(env) {
  const key=env.INDEXNOW_KEY;
  if (typeof key!=='string' || !/^[A-Za-z0-9-]{8,128}$/.test(key)) return null;
  try {
    const url=new URL(env.PUBLIC_ORIGIN);
    if (url.protocol!=='https:' || url.username || url.password || url.search || url.hash ||
        url.pathname!=='/' || ![url.origin,url.origin+'/'].includes(env.PUBLIC_ORIGIN)) return null;
    return {origin:url.origin,host:url.host,key};
  } catch {return null;}
}

export function indexNowKeyResponse(request,env) {
  if (!['GET','HEAD'].includes(request.method)) return null;
  const url=new URL(request.url);
  if (url.pathname!==keyFile) return null;
  const config=configuration(env);
  if (!config || config.origin!==url.origin) return null;
  return text(request.method==='HEAD'?null:config.key,{'Cache-Control':'no-store','X-Robots-Tag':'noindex'});
}

const currentTime=options=>Math.floor(typeof options.now==='function'?options.now():options.now??Date.now()/1000);
const projection=`*, EXISTS(SELECT 1 FROM events INDEXED BY indexnow_public_events
  WHERE event='published' AND seq>indexnow_delivery.event_cursor) AS published_pending`;
const load=(db,origin)=>one(db,`SELECT ${projection} FROM indexnow_delivery WHERE origin=?`,origin);

function status(row,now,state,sent=0) {
  if (!state) {
    if (row?.lease_until>now) state='busy';
    else if (row?.next_attempt>now) state=row.last_error==='request_rejected'?'failed':'backoff';
    else state='idle';
  }
  return {state,sent,hasMore:state!=='disabled' && (!row || row.phase==='backfill' || !!row.published_pending),
    httpStatus:row?.last_http??null,nextAttemptAt:row?.next_attempt||null,
    phase:row?.phase??'backfill',catalogCursor:row?.catalog_cursor??0,eventCursor:row?.event_cursor??0,
    eventWindowEnd:row?.event_end||null,consecutiveFailures:row?.failures??0,
    lastError:row?.last_error??null,lastSuccessAt:row?.last_success??null,acceptedUrls:row?.accepted_urls??0};
}

export async function indexNowStatus(db,env,options={}) {
  const config=configuration(env),now=currentTime(options);
  return config?status(await load(db,config.origin),now):status(null,now,'disabled');
}

// Capture both high-water marks in one database snapshot. Rows published after
// it are represented by a committed event, even while an old catalog is being backfilled.
async function claim(db,config,now) {
  const keyHash=await sha(config.key),token=random(16);
  await write(db,`INSERT INTO indexnow_delivery(origin,key_hash,catalog_end,event_cursor)
    VALUES(?,?,(SELECT coalesce(max(seq),0) FROM catalog),(SELECT coalesce(max(seq),0) FROM events))
    ON CONFLICT(origin) DO NOTHING`,config.origin,keyHash);
  return one(db,`UPDATE indexnow_delivery SET lease=?, lease_until=?,
    next_attempt=CASE WHEN key_hash<>? THEN 0 ELSE next_attempt END,
    failures=CASE WHEN key_hash<>? THEN 0 ELSE failures END,key_hash=?
    WHERE origin=? AND lease_until<=? AND (next_attempt<=? OR key_hash<>?) RETURNING ${projection}`,
    token,now+leaseSeconds,keyHash,keyHash,keyHash,config.origin,now,now,keyHash);
}

// The validated public intake limits papers to 24 claims. A 256-record page
// therefore fits within the protocol's 10,000 URL cap, including the three entry pages.
const paperClaims=alias=>`CASE WHEN ${alias}.kind='paper' AND
  json_extract(${alias}.details,'$.verification.status')='accepted'
  THEN json_extract(${alias}.details,'$.claims') END AS claims`;
function appendPages(paths,row) {
  if (!idPattern.test(row.id)) return;
  const path='/records/'+row.id;
  paths.push(path);
  const claims=row.claims?JSON.parse(row.claims):[];
  if (!Array.isArray(claims) || claims.length>24) throw Error('Invalid published paper claims');
  for (const name of new Set(claims)) {
    if (typeof name==='string' && name.length<=255 && namePattern.test(name))
      paths.push(claimPath(row.id,name));
  }
}

async function backfill(db,row) {
  const rows=await many(db,`SELECT seq,id,${paperClaims('catalog')} FROM catalog WHERE is_alias=0 AND seq>? AND seq<=?
    AND canonical_id=id ORDER BY seq LIMIT ?`,row.catalog_cursor,row.catalog_end,pageSize+1);
  const more=rows.length>pageSize, page=rows.slice(0,pageSize);
  const paths=row.catalog_cursor===0?[...homePaths]:[];
  for (const entry of page) appendPages(paths,entry);
  return {paths,phase:more?'backfill':'events',catalog:more?page.at(-1).seq:row.catalog_end,
    event:row.event_cursor,end:0,after:''};
}

const published=`SELECT e.record_id FROM events e INDEXED BY indexnow_public_events
  WHERE e.seq>? AND e.seq<=? AND e.event='published'`;

// Query actual committed graph edges. Their targets acquire incoming links on
// the public page. An equivalent publication updates its canonical target's page.
// Neither private submissions nor unreviewed checkpoint text are source tables.
async function tail(db,row) {
  let end=row.event_end;
  if (!end) {
    const window=await one(db,`SELECT count(*) AS publications,
      coalesce(max(seq),(SELECT max(seq) FROM events),0) AS last FROM
      (SELECT seq FROM events INDEXED BY indexnow_public_events
        WHERE event='published' AND seq>? ORDER BY seq LIMIT ?)`,row.event_cursor,eventWindow);
    if (!window.publications) {
      return {paths:[],phase:'events',catalog:row.catalog_cursor,event:Math.max(row.event_cursor,window.last),end:0,after:''};
    }
    end=window.last;
  }
  const span=[row.event_cursor,end];
  const records=await many(db,`WITH released(id) AS MATERIALIZED (${published}), changed(id) AS MATERIALIZED (
    SELECT id FROM released UNION ALL SELECT edge.target FROM released CROSS JOIN edges edge ON edge.source=released.id
    ), ids(id) AS MATERIALIZED (
      SELECT DISTINCT c.canonical_id FROM changed CROSS JOIN catalog c ON c.id=changed.id
      CROSS JOIN catalog target ON target.id=c.canonical_id WHERE target.is_alias=0 AND target.id=target.canonical_id
        AND c.canonical_id>? ORDER BY c.canonical_id LIMIT ?
    ) SELECT ids.id,${paperClaims('page')} FROM ids CROSS JOIN catalog page ON page.id=ids.id ORDER BY ids.id`,
    ...span,row.after_id,pageSize+1);
  const paths=[];
  if (!row.after_id) {
    const summary=await one(db,`WITH released(id) AS (${published}) SELECT
      EXISTS(SELECT 1 FROM released JOIN catalog c ON c.id=released.id WHERE c.is_alias=0 AND c.canonical_id=c.id) AS visible,
      EXISTS(SELECT 1 FROM released JOIN edges e ON e.source=released.id AND e.type='resolves') AS resolved`,...span);
    if (summary.visible || summary.resolved) paths.push('/');
    if (summary.visible) paths.push('/fields');
  }
  const more=records.length>pageSize,page=records.slice(0,pageSize);
  for (const entry of page) appendPages(paths,entry);
  return {paths,phase:'events',catalog:row.catalog_cursor,event:more?row.event_cursor:end,
    end:more?end:0,after:more?page.at(-1).id:''};
}

function retryDelay(header,now) {
  if (!header) return 0;
  if (/^\s*\d+\s*$/.test(header)) {
    const seconds=Number(header);
    return Number.isSafeInteger(seconds)?Math.min(seconds,2147483647):2147483647;
  }
  const time=Date.parse(header);
  return Number.isFinite(time)?Math.max(0,Math.ceil(time/1000)-now):0;
}

async function failed(db,row,now,code,retry,reason) {
  const permanent=code>=400 && code<500 && ![408,425,429].includes(code);
  const failures=Math.min(row.failures+1,20);
  const delay=Math.max(retry,permanent?86400:Math.min(86400,60*2**(failures-1)));
  const state=await one(db,`UPDATE indexnow_delivery SET lease=NULL,lease_until=0,next_attempt=?,
    failures=?,last_http=?,last_error=? WHERE origin=? AND lease=? RETURNING ${projection}`,
    now+delay,failures,code,permanent?'request_rejected':reason,row.origin,row.lease);
  return state?status(state,now):status(await load(db,row.origin),now,'busy');
}

export async function drainIndexNow(db,env,options={}) {
  const config=configuration(env),now=currentTime(options);
  if (!config) return status(null,now,'disabled');
  const row=await claim(db,config,now);
  if (!row) return status(await load(db,config.origin),now);
  let plan;
  try {plan=row.phase==='backfill'?await backfill(db,row):await tail(db,row);}
  catch {return failed(db,row,currentTime(options),null,0,'read_failed');}
  let code=null;
  if (plan.paths.length) {
    let reply;
    try {
      // Manual mode also disallows forwarding the key on Workers with older compatibility dates.
      reply=await (options.fetch??fetch)(endpoint,{method:'POST',redirect:'manual',
        signal:AbortSignal.timeout(requestTimeoutMs),headers:{'Content-Type':'application/json; charset=utf-8'},
        body:JSON.stringify({host:config.host,key:config.key,keyLocation:config.origin+keyFile,
          urlList:plan.paths.map(path=>config.origin+path)})});
      code=reply.status;
      if (reply.body) void reply.body.cancel().catch(()=>{});
    } catch {return failed(db,row,currentTime(options),null,0,'transport_failed');}
    if (code!==200 && code!==202) {
      const at=currentTime(options);
      return failed(db,row,at,code,retryDelay(reply.headers.get('retry-after'),at),
        code===429?'rate_limited':'remote_failure');
    }
  }
  const at=currentTime(options), sent=plan.paths.length;
  // A late completion from an expired lease cannot advance its successor's cursor.
  // A crash after acceptance can redeliver a batch, which is safe for IndexNow.
  let state;
  try {
    state=await one(db,`UPDATE indexnow_delivery SET phase=?,catalog_cursor=?,event_cursor=?,event_end=?,after_id=?,
    lease=NULL,lease_until=0,next_attempt=0,failures=0,last_error=NULL,
    last_http=coalesce(?,last_http),last_success=CASE WHEN ?>0 THEN ? ELSE last_success END,
    accepted_urls=accepted_urls+? WHERE origin=? AND lease=? RETURNING ${projection}`,
    plan.phase,plan.catalog,plan.event,plan.end,plan.after,code,sent,at,sent,row.origin,row.lease);
  } catch {return failed(db,row,at,null,0,'commit_failed');}
  return state?status(state,at,sent?'sent':'idle',sent):status(await load(db,row.origin),at,'busy');
}
