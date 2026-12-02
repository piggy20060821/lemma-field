const api = '/api/v1';
const kinds = ['theorem','conjecture','paper'];
const idPattern = /^lf-[tcp]-(?:[a-f0-9]{4}|[a-f0-9]{20})$/;
const namePattern = /^[A-Za-z_][A-Za-z_0-9']*(?:\.[A-Za-z_][A-Za-z_0-9']*)*$/;
const hashPattern = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();

class RequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
function problem(status, code, message) { throw new RequestError(status,code,message); }
const missing = () => problem(404,'not_found','No matching record exists.');
const stamp = () => new Date().toISOString();
const seconds = () => Math.floor(Date.now()/1000);
const hex = bytes => Array.from(bytes, b=>b.toString(16).padStart(2,'0')).join('');
const sha = async text => hex(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(text))));
const random = size => hex(crypto.getRandomValues(new Uint8Array(size)));
const fold = text => text.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();
const caps = {title:180, abstract:2400, author:90, statement:16000, significance:3000, nextStep:2400, proof:90000, paper:50000, equation:260};

function content(value, label, max, required = true) {
  if (typeof value !== 'string' && (required || value != null)) problem(422,'invalid_field',label+' must be text.');
  const text = (value ?? '').trim();
  if ((required && !text) || text.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))
    problem(422,'invalid_field',label+' must contain '+(required ? '1–' : 'at most ')+max+' characters.');
  return text;
}
function list(value, label, max = 12) {
  if (!Array.isArray(value) || value.length > max) problem(422,'invalid_field',label+' must be a list of at most '+max+' items.');
  return value;
}
function distinct(items) {
  return new Set(items).size === items.length;
}
async function readJson(request, max = 195000) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') ?? ''))
    problem(415,'content_type','Send a JSON object as application/json.');
  if (!request.body || Number(request.headers.get('content-length')) > max)
    problem(request.body?413:400,'request_body','Provide a JSON body within the byte limit.');
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let count = 0, raw = '';
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      count += value.length;
      if (count > max) {
        await reader.cancel();
        problem(413,'body_limit','JSON body exceeds the byte limit.');
      }
      raw += decoder.decode(value,{stream:true});
    }
    const result = JSON.parse(raw + decoder.decode());
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('object');
    return result;
  } catch(error) {
    if (error instanceof RequestError) throw error;
    problem(400,'invalid_json','The body must be a valid UTF-8 JSON object.');
  }
}
function response(payload, type, status=200, headers={}) {
  return new Response(payload,{status,headers:{
    'Content-Type':type, 'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer',
    'X-Frame-Options':'DENY','Permissions-Policy':'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'Cache-Control':'no-store', ...headers,
  }});
}
const json = (data, status=200, headers={}) => response(JSON.stringify(data,null,2),'application/json; charset=utf-8',status,{'Access-Control-Allow-Origin':'*',...headers});
const html = (data,status=200) => response(data,'text/html; charset=utf-8',status);
const text = (data,headers={},status=200) => response(data,'text/plain; charset=utf-8',status,headers);
function dbOf(env) {
  if (!env.DB) problem(503,'storage_unavailable','The publication registry is temporarily unavailable.');
  return env.DB;
}
const one = (db,sql,...args) => db.prepare(sql).bind(...args).first();
const many = async (db,sql,...args) => (await db.prepare(sql).bind(...args).all()).results;
const write = (db,sql,...args) => db.prepare(sql).bind(...args).run();
const changed = result => Number(result.meta.changes) > 0;
function tokenFrom(request) {
  return (request.headers.get('authorization') ?? '').match(/^Bearer ([a-f0-9]{40,128})$/i)?.[1] ?? '';
}
async function checkToken(actual, expectedHash) {
  const trial = await sha(actual);
  if (!actual || !expectedHash) return false;
  let diff = 0;
  for (let i=0;i<64;i++) diff |= trial.charCodeAt(i)^expectedHash.charCodeAt(i);
  return diff === 0;
}
export async function submissionQuota(request,env) {
  const db=dbOf(env),day=Math.floor(seconds()/86400),expires=(day+1)*86400;
  const address=await sha((env.RATE_KEY??'')+':'+day+':'+(request.headers.get('CF-Connecting-IP')??'unknown'));
  const local='submission:'+day+':'+address,global='submission:'+day;
  const increment=key=>db.prepare('INSERT INTO limits(bucket,count,expires) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=count+1').bind(key,expires);
  const overBudget='SELECT 1 FROM limits WHERE (bucket=? AND count>?) OR (bucket=? AND count>?)';
  return [increment(local),increment(global),db.prepare('INSERT INTO quota_guard SELECT 0 WHERE EXISTS('+overBudget+')').bind(local,24,global,256),
    db.prepare('DELETE FROM limits WHERE bucket IN (SELECT bucket FROM limits WHERE expires<? LIMIT 4)').bind(seconds())];
}
async function limitWrite(request, env, type, perAddress, globalLimit) {
  const db = dbOf(env);
  const day = Math.floor(seconds()/86400);
  const key = await sha((env.RATE_KEY ?? '') + ':' + day + ':' + (request.headers.get('CF-Connecting-IP') ?? 'unknown'));
  const sql = 'INSERT INTO limits(bucket,count,expires) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=count+1 WHERE count<? RETURNING count';
  if (!await one(db,sql,type+':'+day+':'+key,(day+1)*86400,perAddress)) problem(429,'rate_limit','Daily write limit reached. Retry tomorrow UTC.');
  if (!await one(db,sql,type+':'+day,(day+1)*86400,globalLimit)) problem(429,'rate_limit','Daily registry limit reached. Retry tomorrow UTC.');
  if (Math.random()<0.02) await write(db,'DELETE FROM limits WHERE bucket IN (SELECT bucket FROM limits WHERE expires<? LIMIT 256)',seconds());
}
function boundedInt(params,key,def,min,max) {
  if (!params.has(key)) return def;
  const raw=params.get(key), n=Number(raw);
  if (!/^\d{1,12}$/.test(raw) || !Number.isSafeInteger(n) || n<min || n>max)
    problem(422,'invalid_parameter',key+' must be between '+min+' and '+max+'.');
  return n;
}
function searchable(item) {
  return fold([item.title,item.name,item.author,item.field,item.statement,item.abstract,...(item.claims??[]),...Object.values(item.verification?.claimTypes??{}).map(t=>t.text),...(item.tags??[])].join(' '));
}

export { api, kinds, idPattern, namePattern, hashPattern, caps, sha, random, hex, stamp, seconds, fold, RequestError, problem, missing, content, list, distinct, readJson, response, json, html, text, dbOf, one, many, write, changed, tokenFrom, checkToken, limitWrite, boundedInt, searchable };
