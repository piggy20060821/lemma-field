import {boundedInt,many,one,response} from './http.js';

const wake=new EventTarget();
let activeStreams=0;
export const wakeStreams=()=>wake.dispatchEvent(new Event('publication'));
const delayOrWake=(ms,signal)=>new Promise(resolve=>{
  let timer;
  const finish=()=>{
    clearTimeout(timer);
    wake.removeEventListener('publication',finish);signal?.removeEventListener('abort',finish);resolve();
  };
  timer=setTimeout(finish,ms);
  wake.addEventListener('publication',finish,{once:true});signal?.addEventListener('abort',finish,{once:true});
  if (signal?.aborted) finish();
});
export async function changes(db,after,limit=100) {
  const rows=await many(db,'SELECT seq,event,record_id,at,body FROM events WHERE seq>? ORDER BY seq LIMIT ?',after,limit+1);
  const items=rows.slice(0,limit).map(row=>({seq:row.seq,event:row.event,id:row.record_id,at:row.at,...JSON.parse(row.body)}));
  return {schemaVersion:1,items,cursor:items.at(-1)?.seq??after,hasMore:rows.length>limit};
}
export async function stream(request,db,params) {
  const since=new URLSearchParams(params);
  if (request.headers.has('last-event-id')) since.set('after',request.headers.get('last-event-id'));
  let cursor=since.has('after')?boundedInt(since,'after',0,0,Number.MAX_SAFE_INTEGER):(await one(db,'SELECT coalesce(max(seq),0) AS seq FROM events')).seq;
  if (activeStreams>=32) return response('Use the paginated change feed.','text/plain',429,{'Retry-After':'3'});
  activeStreams++;
  const enc=new TextEncoder(),abort=new AbortController();
  let remaining=128,closed=false,controller,deadline;
  const close=()=>{
    if (closed) return;
    closed=true;activeStreams--;clearTimeout(deadline);abort.abort();
    request.signal.removeEventListener('abort',close);
    try {controller?.close();} catch {}
  };
  const body=new ReadableStream({
    start(out) {
      controller=out;
      out.enqueue(enc.encode('retry: 1800\nid: '+cursor+'\n: connected\n\n'));
      deadline=setTimeout(close,23000);
      request.signal.addEventListener('abort',close,{once:true});
      if (request.signal.aborted) close();
    },
    async pull(out) {
      try {
        if (closed) return;
        const batch=await changes(db,cursor,Math.min(16,remaining));
        if (closed) return;
        if (batch.items.length) {
          out.enqueue(enc.encode(batch.items.map(item=>'id: '+item.seq+'\nevent: '+item.event+'\ndata: '+JSON.stringify(item)+'\n\n').join('')));
          cursor=batch.cursor;remaining-=batch.items.length;
          if (!remaining) close();
        } else {
          await delayOrWake(2500,abort.signal);
          if (!closed) out.enqueue(enc.encode(': heartbeat\n\n'));
        }
      } catch(error) {if(!closed){out.error(error);close();}}
    },cancel:close,
  },{highWaterMark:1});
  return response(body,'text/event-stream; charset=utf-8',200,{'Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no','Access-Control-Allow-Origin':'*'});
}
