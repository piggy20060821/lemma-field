import {assets} from 'lemmafield:assets';
import {tracks} from './catalog.js';
import {viewExplore,viewFields,viewSubmit,viewSubmissionStatus,viewTrack,viewRecord,viewDocs,viewError} from './views.js';
import {api,dbOf,one,many,json,text,html,response,readJson,problem,missing,RequestError,hashPattern,boundedInt} from './http.js';
import {initialize,listing,stats,fieldDirectory,getRecord,readObject,neighbors,context,equivalence} from './storage.js';
import {submit,submissionStatus,reviewQueue,reviewSource,review,claimVerifierJob,finishVerification} from './submissions.js';
import {frontier,taskDetail,leaseTask,checkpoint,rawCheckpoint} from './frontier.js';
import {changes,stream,wakeStreams} from './sync.js';
import {agentGuide,openapi} from './protocol.js';

const cleanBib=s=>String(s).replace(/[{}\\%#\r\n]/g,' ');
function assetReply(req,body,mime,tag) {
  const headers={'Cache-Control':'public, max-age=0, must-revalidate',ETag:'"'+tag+'"'};
  if (req.headers.get('if-none-match')===headers.ETag) return new Response(null,{status:304,headers});
  return response(body,mime,200,headers);
}
async function route(request,env) {
  const url=new URL(request.url),p=url.pathname,params=url.searchParams,method=request.method;
  const read=method==='GET'||method==='HEAD',origin=env.PUBLIC_ORIGIN??url.origin;
  if (p.startsWith(api+'/') && method==='OPTIONS') return new Response(null,{status:204,headers:{
    'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers':'Content-Type, Authorization, Idempotency-Key, Last-Event-ID'}});
  if (read) {
    if (p==='/site.css') return assetReply(request,assets.css,'text/css; charset=utf-8',assets.cssTag);
    if (p==='/site.js') return assetReply(request,assets.client,'application/javascript; charset=utf-8',assets.clientTag);
    if (p==='/reset-model.js') return assetReply(request,assets.model,'application/javascript; charset=utf-8',assets.modelTag);
    if (p==='/openapi.json') return json(openapi(origin));
    if (p==='/llms.txt') return text(agentGuide(origin));
    if (p==='/docs') return html(viewDocs(origin));
    if (p==='/submission-status') return html(viewSubmissionStatus());
    if (p==='/submit') return html(viewSubmit(params.get('kind')??''));
    if (p==='/robots.txt') return text('User-agent: *\nAllow: /\nDisallow: /api/v1/ops/\nDisallow: /api/v1/submissions/\n');
    if (p==='/favicon.ico') return new Response(null,{status:204});
    if (p===api+'/tracks') return json({items:tracks});
  }
  const db=dbOf(env);
  await initialize(db);
  if (read) {
    if (p===api || p===api+'/') return json({name:'Lemmafield',version:1,openapi:'/openapi.json',guide:'/llms.txt',fields:api+'/fields',tracks:api+'/tracks',frontier:api+'/frontier',records:api+'/records',changes:api+'/changes'});
    if (p===api+'/fields') return json(await fieldDirectory(db,params));
    if (p==='/fields') return html(viewFields(await fieldDirectory(db,params)));
    if (p==='/' || p==='/library') {
      const [page,totals,directory]=await Promise.all([listing(db,params),stats(db),fieldDirectory(db,new URLSearchParams('limit=8'))]);
      return html(viewExplore({page,totals,directory,params}));
    }
    if (p===api+'/records' || p===api+'/declarations') {
      if (p.endsWith('/declarations') && !params.get('name')) problem(422,'name','Provide a full Lean declaration name.');
      return json(await listing(db,params));
    }
    if (p===api+'/frontier') return json(await frontier(db,params));
    if (p===api+'/changes') return json(await changes(db,boundedInt(params,'after',0,0,Number.MAX_SAFE_INTEGER),boundedInt(params,'limit',100,1,256)));
    if (p===api+'/stream') return method==='HEAD'?new Response(null,{status:200}):stream(request,db,params);
    if (p===api+'/equivalence') return json(await equivalence(db,params.get('id')??'',params)??missing());
    if (p===api+'/ops/review') return reviewQueue(request,env);
    const trackMatch=p.match(/^(\/api\/v1)?\/tracks\/([a-z0-9-]+)$/);
    if (trackMatch) {
      const track=tracks.find(t=>t.id===trackMatch[2])??missing();
      const records=await Promise.all(track.nodes.map(id=>getRecord(db,id)));
      return trackMatch[1]?json({...track,records}):html(viewTrack(track,records));
    }
    const itemMatch=p.match(/^(\/api\/v1)?\/records\/(lf-[tcp]-[a-f0-9]+)(?:\/([a-z.]+))?$/);
    if (itemMatch) {
      const [,machine,id,part]=itemMatch;
      const record=await getRecord(db,id)??missing();
      if (!machine) {
        if (part) missing();
        const [closure,incoming]=await Promise.all([context(db,id).catch(error=>{
          if (error instanceof RequestError && error.code==='large_context') return {truncated:true};
          throw error;
        }),neighbors(db,id)]);
        return html(viewRecord(record,closure,incoming));
      }
      switch (part) {
        case undefined:return json(record);
        case 'context':return json(await context(db,id,params.get('mode')??'research'));
        case 'forms': {
          const rows=await many(db,'SELECT version,hash,canonical,declaration AS name,witness FROM certified_forms WHERE record_id=? ORDER BY version DESC,declaration',id);
          return json({id,forms:rows.map(row=>({...row,...JSON.parse(row.witness)}))});
        }
        case 'versions': {
          const after=boundedInt(params,'after',0,0,Number.MAX_SAFE_INTEGER),limit=boundedInt(params,'limit',48,1,100);
          const rows=await many(db,'SELECT c.seq,v.record_id,v.root_id,v.parent_id,v.generation FROM versions v JOIN catalog c ON c.id=v.record_id WHERE v.root_id=(SELECT root_id FROM versions WHERE record_id=?) AND c.seq>? ORDER BY c.seq LIMIT ?',id,after,limit+1);
          return json({items:rows.slice(0,limit),nextAfter:rows.length>limit?rows[limit-1].seq:null});
        }
        case 'receipt':
          if (!record.verification) missing();
          return json({...record.verification,proofHash:record.proofHash,challengeHash:record.challengeHash,review:record.review});
        case 'citation.bib':
          return text('@misc{'+id+',\n  author = {'+cleanBib(record.author)+'},\n  title = {'+cleanBib(record.title)+'},\n  year = {'+record.published.slice(0,4)+'},\n  url = {'+origin+'/records/'+id+'}\n}\n');
        default: {
          const digest={'proof.lean':record.proofHash,'challenge.lean':record.challengeHash,'paper.md':record.paperHash,'comparator.log':record.verification?.logDigest}[part];
          if (!digest || typeof digest!=='string') missing();
          const blob=await readObject(db,digest);
          if (blob==null) problem(503,'missing_artifact','The artifact is unavailable.');
          return assetReply(request,blob,'text/plain; charset=utf-8',digest);
        }
      }
    }
    const raw=p.match(/^\/api\/v1\/frontier\/(lf-c-[a-f0-9]+)\/checkpoints\/(\d{1,15})\/raw$/);
    if(raw) return rawCheckpoint(db,raw[1],Number(raw[2]));
    const privateItem=p.match(/^\/api\/v1\/(submissions|frontier|ops\/source)\/(lf-[tcp]-[a-f0-9]+)$/);
    if (privateItem) {
      const [,type,id]=privateItem;
      if (type==='submissions') return submissionStatus(request,env,id);
      if (type==='ops/source') return reviewSource(request,env,id);
      return json(await taskDetail(db,id));
    }
  } else if (method==='POST') {
    if (p===api+'/submissions') return submit(request,env);
    if (p===api+'/leases') return leaseTask(request,env);
    if (p===api+'/ops/jobs') return claimVerifierJob(request,env);
    if (p===api+'/candidates') {
      const input=await readJson(request,95000);
      if (!['lf-struct-v1','lf-struct-v2'].includes(input.version)||!hashPattern.test(input.hash??'') || (input.canonical!=null && typeof input.canonical!=='string'))
        problem(422,'signature','Supply a versioned structural SHA-256 fingerprint.');
      const rows=await many(db,'SELECT record_id,declaration,canonical FROM certified_forms WHERE version=? AND hash=? ORDER BY record_id LIMIT 101',input.version,input.hash);
      return json({relation:'candidate',items:rows.slice(0,100).map(r=>({id:r.record_id,name:r.declaration,encodingMatches:input.canonical!=null && r.canonical===input.canonical})),truncated:rows.length>100});
    }
    const mutation=p.match(/^\/api\/v1\/ops\/(review|verification)\/(lf-[tcp]-[a-f0-9]+)$/);
    if (mutation) {
      const result=await (mutation[1]==='review'?review:finishVerification)(request,env,mutation[2]);
      wakeStreams();
      return result;
    }
    const note=p.match(/^\/api\/v1\/frontier\/(lf-c-[a-f0-9]+)\/checkpoints$/);
    if (note) {const result=await checkpoint(request,env,note[1]);wakeStreams();return result;}
  } else problem(405,'method_not_allowed','Unsupported request method.');
  missing();
}
export default {async fetch(request,env) {
  try {
    const result=await route(request,env);
    if (request.method==='HEAD') return new Response(null,{status:result.status,headers:result.headers});
    return result;
  } catch(error) {
    let status=error instanceof RequestError?error.status:500,code=error instanceof RequestError?error.code:'internal_error';
    if (/CHECK constraint failed.*ok.?=.?1/i.test(String(error.message))) {status=409;code='state_conflict';}
    const message=error instanceof RequestError?error.message:status===409?'A concurrent operation changed this record.':'The registry could not complete the request.';
    if (status===500) console.error('Registry request failed',error.name,String(error.message).slice(0,220));
    if (new URL(request.url).pathname.startsWith('/api')) return json({error:{code,message}},status);
    return html(viewError(status,message),status);
  }
}};

