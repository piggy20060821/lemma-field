import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import {mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openDatabase} from './local-db.mjs';
import worker from '../dist/server/index.js';
const root=dirname(dirname(fileURLToPath(import.meta.url)));
const file=process.env.LEMMAFIELD_DATABASE??resolve(root,'data/registry.sqlite');
if (file!==':memory:') mkdirSync(dirname(file),{recursive:true});
const db=openDatabase(file),port=Number(process.env.PORT??4317);
const origin='http://127.0.0.1:'+port;
const env={DB:db.binding,PUBLIC_ORIGIN:origin,REVIEWER_IDENTITIES:process.env.REVIEWER_IDENTITIES,RATE_KEY:process.env.RATE_KEY};
const server=createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:20000},async(req,res)=>{
  const abort=new AbortController();
  res.on('close',()=>abort.abort());
  try {
    const headers=new Headers();
    for (const [key,value] of Object.entries(req.headers)) {
      if (value!==undefined && !['host','cf-connecting-ip','transfer-encoding','connection'].includes(key)) headers.set(key,Array.isArray(value)?value.join(', '):value);
    }
    headers.set('CF-Connecting-IP',req.socket.remoteAddress??'loopback');
    const u=new URL(origin);
    const incoming=new URL(req.url,origin);
    u.pathname=incoming.pathname;u.search=incoming.search;
    const init={method:req.method,headers,signal:abort.signal};
    if (!['GET','HEAD'].includes(req.method)) Object.assign(init,{body:Readable.toWeb(req),duplex:'half'});
    const result=await worker.fetch(new Request(u,init),{...env,MCP_CLIENT_ADDRESS:req.socket.remoteAddress??'loopback'});
    res.writeHead(result.status,Object.fromEntries(result.headers));
    if (!result.body) {res.end();return;}
    Readable.fromWeb(result.body).on('error',()=>res.destroy()).pipe(res);
  } catch {if (!res.headersSent) res.writeHead(400);res.end();}
});
server.listen(port,'127.0.0.1',()=>console.log('Lemmafield '+origin));
const finish=()=>{server.close(()=>{db.close();process.exit(0)});server.closeAllConnections();};
process.on('SIGTERM',finish);process.on('SIGINT',finish);

