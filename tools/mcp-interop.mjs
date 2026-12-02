// Install the official clients in an isolated directory outside the registry dependencies.
// npm install --prefix /tmp/lf-sdks --ignore-scripts @modelcontextprotocol/client@2.4.0 @modelcontextprotocol/sdk@1.32.2
// MCP_SDK_PREFIX=/tmp/lf-sdks node tools/mcp-interop.mjs [https://your-host/api/mcp]
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {openDatabase} from './local-db.mjs';
import {handleMcp} from '../src/mcp.js';
import service from '../dist/server/index.js';

const require=createRequire(process.env.MCP_SDK_PREFIX?resolve(process.env.MCP_SDK_PREFIX,'package.json'):import.meta.url);
const modern=require('@modelcontextprotocol/client');
const legacy={...require('@modelcontextprotocol/sdk/client/index.js'),...require('@modelcontextprotocol/sdk/client/streamableHttp.js')};
const remote=process.argv[2],endpoint=new URL(remote??'https://registry.test/api/mcp');
if (remote && (endpoint.protocol!=='https:'||endpoint.username||endpoint.password)) throw Error('A public HTTPS endpoint is required.');
const local=remote?null:openDatabase(),env={DB:local?.binding,PUBLIC_ORIGIN:endpoint.origin};
const readNames=new Set(['search_theorems','find_equivalent_theorems','get_formal_proof','get_verification_receipt','find_open_problems']);
async function check(sdk,expectedVersion) {
  const trace=[];
  const sdkFetch=async(input,init)=>{
    const req=new Request(input,init);
    if (req.url!==endpoint.href) throw Error('Unexpected destination.');
    if (req.method==='POST') {
      const msg=await req.clone().json();
      if (msg.method==='tools/call'&&!readNames.has(msg.params.name)) throw Error('This probe permits only public read tools.');
      trace.push({method:msg.method,version:req.headers.get('mcp-protocol-version')});
    }
    return remote?fetch(req,{redirect:'error'}):handleMcp(req,env,(inner,binding)=>service.fetch(inner,binding));
  };
  const client=new sdk.Client({name:'lemmafield-interop',version:'1'},
    {capabilities:{},...(sdk===modern?{versionNegotiation:{mode:{pin:expectedVersion}}}:{})});
  const transport=new sdk.StreamableHTTPClientTransport(endpoint,{fetch:sdkFetch});
  try {
    await client.connect(transport);
    const list=await client.listTools();
    assert.equal(list.tools.length,8);
    const read=async(name,args)=>{const r=await client.callTool({name,arguments:args});assert.ok(!r.isError,name);return r.structuredContent;};
    const searched=await read('search_theorems',{q:'Lemmafield.Euclid.gcd_reduction'});
    assert.ok(searched.items.some(r=>r.id==='lf-t-0004'));
    const equivalence=await read('find_equivalent_theorems',{id:'lf-t-0005'});assert.equal(equivalence.certified,true);
    const source=await read('get_formal_proof',{id:'lf-t-0005'});
    const verification=await read('get_verification_receipt',{id:'lf-t-0005'});assert.equal(source.sha256,verification.receipt.proofHash);
    const frontier=await read('find_open_problems',{});assert.ok(frontier.items.some(r=>r.id==='lf-c-0001'));
    assert.ok(trace.some(r=>r.method==='tools/list'&&r.version===expectedVersion));
    assert.ok(trace.some(r=>r.method===(sdk===modern?'server/discover':'initialize')));
    return {protocol:expectedVersion,toolCount:list.tools.length,readCalls:trace.filter(r=>r.method==='tools/call').length,sourceSha256:source.sha256};
  } finally {await client.close();}
}
try {
  const results=[];
  for(const [sdk,version] of [[modern,'2026-07-28'],[legacy,'2025-11-25']]) results.push(await check(sdk,version));
  console.log(JSON.stringify({transport:'Streamable HTTP',endpoint:remote??'in-process disposable SQLite registry',results},null,2));
} finally {local?.close();}
