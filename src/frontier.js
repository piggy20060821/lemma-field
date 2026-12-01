import {api,problem,missing,one,many,random,sha,stamp,seconds,checkToken,tokenFrom,limitWrite,content,readJson,json,boundedInt} from './http.js';
import {event,assertion} from './storage.js';

function task(row) {
  return {id:row.id,title:row.title,field:row.field,state:row.state,priority:row.priority,
    available:row.state==='open' && row.available_at<=seconds(),leasedUntil:row.available_at||null,
    context:api+'/records/'+row.id+'/context',work:api+'/frontier/'+row.id};
}
export async function frontier(db,params) {
  const limit=boundedInt(params,'limit',20,1,60);
  const field=params.get('field');
  const args=field?[field,limit]:[limit];
  const rows=await many(db,"SELECT c.id,c.title,c.field,f.state,f.priority,f.available_at FROM frontier f JOIN catalog c ON c.id=f.record_id WHERE f.state='open' "+(field?' AND c.field=? ':'')+
    'ORDER BY f.priority DESC,f.last_activity,f.record_id LIMIT ?',...args);
  return {items:rows.map(task)};
}
export async function taskDetail(db,id) {
  const row=await one(db,"SELECT c.id,c.title,c.field,f.state,f.priority,f.available_at,json_extract(c.details,'$.nextStep') AS next_step FROM frontier f JOIN catalog c ON c.id=f.record_id WHERE c.id=?",id);
  if (!row) missing();
  const checkpoints=await many(db,'SELECT seq,agent,note,next_step,created FROM checkpoints WHERE record_id=? ORDER BY seq DESC LIMIT 20',id);
  return {...task(row),nextStep:row.next_step,checkpoints:checkpoints.map(c=>({...c,trust:'unreviewed_research_note'}))};
}
export async function leaseTask(request,env) {
  const input=await readJson(request,3000);
  const agent=content(input.agent,'agent',90),id=input.id??null,db=env.DB;
  if (id!==null) content(id,'id',28);
  await limitWrite(request,env,'leases',12,500);
  const token=random(32),now=seconds(),expires=now+1800;
  // Oldest activity first prevents an actively claimed theme from starving untouched problems.
  const row=await one(db,"UPDATE frontier SET lease_hash=?,agent=?,available_at=?,last_activity=? WHERE record_id=(SELECT record_id FROM frontier WHERE state='open' AND available_at<=? "+
    (id?'AND record_id=? ':'')+'ORDER BY last_activity,priority DESC,record_id LIMIT 1) RETURNING record_id',await sha(token),agent,expires,now,now,...(id?[id]:[]));
  if (!row) return json({task:null,retryAfter:1800},200);
  return json({lease:token,expires,task:await taskDetail(db,row.record_id)},201);
}
export async function checkpoint(request,env,id) {
  const db=env.DB,row=await one(db,'SELECT state,available_at,agent,lease_hash FROM frontier WHERE record_id=?',id);
  if (!row) missing();
  if (row.state!=='open'||row.available_at<=seconds()||!await checkToken(tokenFrom(request),row.lease_hash))
    problem(403,'expired_lease','A current lease for this problem is required.');
  const input=await readJson(request,12000), note=content(input.note,'note',3500),next=content(input.nextStep,'nextStep',2000),at=stamp();
  await db.batch([
    assertion(db,"EXISTS(SELECT 1 FROM frontier WHERE record_id=? AND state='open' AND lease_hash=? AND available_at>?)",id,row.lease_hash,seconds()),
    db.prepare('INSERT INTO checkpoints(record_id,agent,note,next_step,created) VALUES(?,?,?,?,?)').bind(id,row.agent,note,next,at),
    db.prepare('UPDATE frontier SET lease_hash=NULL,agent=NULL,available_at=0,last_activity=? WHERE record_id=?').bind(seconds(),id),
    event(db,'checkpoint',id,at,{trust:'unreviewed_research_note',work:api+'/frontier/'+id})]);
  return json({record:id,saved:true,leaseReleased:true},201);
}

