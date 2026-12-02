import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const manifest=JSON.parse(await readFile(new URL('../server.json',import.meta.url),'utf8'));
const endpoint=manifest.remotes[0].url;
assert.equal(endpoint,'https://lemma-field.moistswan1.chatgpt.site/api/mcp');
async function rpc(id,method,params={}) {
  const result=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{Accept:'application/json, text/event-stream','Content-Type':'application/json','MCP-Protocol-Version':'2025-11-25'},
    body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
  assert.equal(result.status,200);
  const reply=await result.json();
  assert.equal(reply.id,id);
  assert.ok(reply.result,JSON.stringify(reply.error));
  return reply.result;
}
const hello=await rpc(1,'initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'registry-publication',version:'1'}});
assert.equal(hello.serverInfo.version,manifest.version);
const list=await rpc(2,'tools/list');
const expected=['search_theorems','find_equivalent_theorems','get_formal_proof','get_dependencies','get_verification_receipt','find_open_problems','submit_theorem','get_research_updates'];
assert.deepEqual(list.tools.map(t=>t.name).sort(),expected.sort());
console.log('Public anonymous MCP negotiated '+hello.protocolVersion+' and advertised all '+list.tools.length+' tools.');
