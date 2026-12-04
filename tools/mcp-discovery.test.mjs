import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {openDatabase} from './local-db.mjs';
import service from '../dist/server/index.js';
import {handleMcp} from '../src/mcp.js';

const origin='https://registry.test',version='2026-07-28',ns='io.modelcontextprotocol/';
const manifest=JSON.parse(readFileSync(new URL('../server.json',import.meta.url)));
const client={name:'contract-client',version:'1'};
const headers={'content-type':'application/json',accept:'application/json, text/event-stream'};
const names=['search_theorems','find_equivalent_theorems','get_formal_proof','get_dependencies','get_verification_receipt','find_open_problems','submit_theorem','get_research_updates'];
const meta={[ns+'protocolVersion']:version,[ns+'clientCapabilities']:{},[ns+'clientInfo']:client};
function harness(t) {
  const db=openDatabase(),calls=[],events=[];
  t.after(db.close);
  const env={PUBLIC_ORIGIN:origin,DB:db.binding,recordMcpTool:(name,req)=>events.push([name,req.url])};
  const api=(req,actualEnv)=>{calls.push(req);return service.fetch(req,actualEnv);};
  const send=(message,extra={},method='POST',base=origin,fn=api)=>{
    const httpHeaders=new Headers(headers);
    for (const [key,value] of Object.entries(extra)) httpHeaders.set(key,value);
    return handleMcp(new Request(base+'/mcp',{
      method,headers:httpHeaders,...(method==='POST'?{body:typeof message==='string'?message:JSON.stringify(message)}:{}),
    }),env,fn);
  };
  const rpc=(method,params={},extra={},fn=api)=>send({jsonrpc:'2.0',id:7,method,params:{_meta:meta,...params}},
    {'mcp-method':method,'mcp-protocol-version':version,...(method==='tools/call'?{'mcp-name':params.name}:{}),...extra},'POST',origin,fn);
  async function tool(name,args={},extra={},fn=api) {
    const res=await rpc('tools/call',{name,arguments:args},extra,fn),data=await res.json();
    assert.equal(res.status,200,JSON.stringify(data));
    assert.equal(data.result.resultType,'complete');
    assert.deepEqual(JSON.parse(data.result.content[0].text),data.result.structuredContent);
    return data.result;
  }
  return {env,send,rpc,tool,db,calls,events,api};
}
test('modern discovery and legacy stateless handshake interoperate on one transport',async t=>{
  const h=harness(t),discovery=await h.rpc('server/discover'),d=(await discovery.json()).result;
  assert.deepEqual(d.supportedVersions,[version,'2025-11-25','2025-06-18']);
  assert.equal(d.resultType,'complete');assert.equal(d._meta[ns+'serverInfo'].version,manifest.version);assert.deepEqual(d.capabilities,{tools:{}});
  assert.equal(discovery.headers.get('Mcp-Session-Id'),null);
  const list=(await (await h.rpc('tools/list')).json()).result;
  assert.deepEqual(list.tools.map(r=>r.name),names);assert.equal(list.cacheScope,'public');
  for(const entry of list.tools) {
    function checkDescriptions(schema,path) {
      for (const [key,child] of Object.entries(schema.properties??{})) {
        assert.ok(child.description?.trim(),path+'.'+key);
        checkDescriptions(child,path+'.'+key);
      }
      if (schema.items) checkDescriptions(schema.items,path+'[]');
    }
    checkDescriptions(entry.inputSchema,entry.name);
    assert.equal(entry.inputSchema.type,'object');
    assert.equal(entry.annotations.readOnlyHint,entry.name!=='submit_theorem');
  }
  for (const v of ['2025-11-25','2025-06-18']) {
    const init=await h.send({jsonrpc:'2.0',id:'initialize',method:'initialize',params:{protocolVersion:v,capabilities:{},clientInfo:client}});
    assert.equal((await init.json()).result.protocolVersion,v);assert.equal(init.headers.get('Mcp-Session-Id'),null);
    const notification=await h.send({jsonrpc:'2.0',method:'notifications/initialized'},{'mcp-protocol-version':v});
    assert.equal(notification.status,202);assert.equal(await notification.text(),'');
    const result=await h.send({jsonrpc:'2.0',id:8,method:'tools/list'},{'mcp-protocol-version':v});
    assert.deepEqual((await result.json()).result.tools.map(t=>t.name),names);
  }
  assert.deepEqual(h.calls,[]);assert.deepEqual(h.events,[]);
});
test('invalid origins, routing metadata, methods and malformed messages stop at the boundary',async t=>{
  const h=harness(t),id='lf-t-0004';
  for(const [reply,status,code] of [
    [h.rpc('tools/list',{}, {Origin:'https://other.test'}),403,-32600],
    [h.rpc('tools/list',{}, {Accept:'application/json'}),406,-32600],
    [h.rpc('tools/list',{}, {'Mcp-Method':'tools/call'}),400,-32020],
    [h.rpc('tools/call',{name:'get_formal_proof',arguments:{id}},{'Mcp-Name':'submit_theorem'}),400,-32020],
    [h.rpc('tools/list',{_meta:{[ns+'protocolVersion']:version}}),400,-32602],
    [h.rpc('tools/list',{_meta:{...meta,[ns+'protocolVersion']:'2099-01-01'}},{'mcp-protocol-version':'2099-01-01'}),400,-32022],
    [h.rpc('resources/list'),404,-32601],
    [h.rpc('tools/call',{name:'nonexistent',arguments:{}}),400,-32602],
    [h.send({jsonrpc:'2.0',method:'tools/call',params:{name:'submit_theorem'}}),400,-32600],
    [h.send('[]'),400,-32600],[h.send('{'),400,-32700],[h.send(' '.repeat(206000)),413,-32600],
    [h.send({}, {},'GET'),405,-32600],
  ]) {
    const res=await reply,body=await res.json();
    assert.equal(res.status,status,JSON.stringify(body));assert.equal(body.error.code,code);
    if(code===-32022) assert.ok(body.error.data.supported.includes(version));
  }
  const denied=await h.rpc('tools/list',{}, {Origin:'null'});assert.equal(denied.status,403);
  assert.equal((await h.send({}, {},'OPTIONS')).status,204);
  const valid=await h.rpc('tools/call',{name:'get_formal_proof',arguments:{id}},{'Mcp-Name':'=?base64?'+Buffer.from('get_formal_proof').toString('base64')+'?='});
  assert.equal(valid.status,200);
  assert.equal(h.events.length,1);
});
test('read tools use published data, preserve certified aliases, and distinguish untrusted candidates',async t=>{
  const h=harness(t);
  const search=(await h.tool('search_theorems',{q:'Euclidean'})).structuredContent;
  assert.deepEqual(new Set(search.items.map(r=>r.id)),new Set(['lf-t-0004','lf-t-0005']));
  assert.ok(search.items.every(r=>r.status==='verified'&&r.kind==='theorem'));
  const eq=(await h.tool('find_equivalent_theorems',{id:'lf-t-0005'})).structuredContent;
  assert.equal(eq.certified,true);assert.equal(eq.canonical,'lf-t-0004');assert.ok(eq.certificate);
  assert.ok(eq.items.some(r=>r.id==='lf-t-0005'));
  const signature=eq.signatures.find(s=>s.version==='lf-struct-v2');
  const cand=(await h.tool('find_equivalent_theorems',{candidate:{version:signature.version,hash:signature.hash}})).structuredContent;
  assert.equal(cand.relation,'candidate');assert.equal(cand.certified,false);assert.ok(cand.items.length>=2);
  const open=(await h.tool('find_equivalent_theorems',{id:'lf-c-0001'})).structuredContent;
  assert.equal(open.certified,false);assert.equal(open.relation,'unindexed');
  const proof=(await h.tool('get_formal_proof',{id:'lf-t-0005'})).structuredContent;
  assert.equal(createHash('sha256').update(proof.source).digest('hex'),proof.sha256);
  assert.match(proof.source,/gcd_reduction_reverse/);
  const deps=(await h.tool('get_dependencies',{id:'lf-t-0003'})).structuredContent;
  assert.equal(deps.mode,'proof');assert.ok(deps.edges.some(e=>e.type==='depends_on'));
  assert.notEqual(deps.edgeEvidence.depends_on,deps.edgeEvidence.kernel_uses);
  const audit=(await h.tool('get_verification_receipt',{id:'lf-t-0005'})).structuredContent.receipt;
  assert.equal(audit.outcome,'accepted');assert.equal(audit.proofHash,proof.sha256);assert.ok(audit.axiomAudit);
  const frontier=(await h.tool('find_open_problems')).structuredContent;
  assert.ok(frontier.items.some(row=>row.id==='lf-c-0001'));assert.ok(frontier.items.every(row=>row.state==='open'));
  const page=(await h.tool('get_research_updates',{after:0,limit:2})).structuredContent;
  assert.equal(page.items.length,2);assert.equal(page.hasMore,true);
  const next=(await h.tool('get_research_updates',{after:page.cursor,limit:2})).structuredContent;
  assert.ok(next.items.every(r=>r.seq>page.cursor));
  assert.equal(h.events.length,10);assert.ok(h.events.every(([,url])=>url===origin+'/mcp'));
  const before=h.calls.length;
  assert.equal((await h.tool('get_formal_proof',{id:'lf-c-0001'})).structuredContent.code,'no_verified_proof');
  assert.equal(h.calls.length,before+1);
  assert.equal((await h.tool('find_equivalent_theorems',{id:'lf-t-0005',candidate:{version:signature.version,hash:signature.hash}})).isError,true);
  assert.equal((await h.tool('get_dependencies',{id:'https://other.test/private'})).isError,true);
  assert.equal(h.events.length,10);
  const corrupt=(req,env)=>new URL(req.url).pathname.endsWith('/proof.lean')?new Response('wrong bytes'):h.api(req,env);
  assert.equal((await h.tool('get_formal_proof',{id:'lf-t-0004'}, {},corrupt)).structuredContent.code,'integrity_error');
  assert.equal(h.events.length,10);
  for(const [changed,code] of [
    [{status:'rejected'},'no_verified_proof'],[{outcome:'retry'},'no_verified_proof'],
    [{status:null,outcome:null},'no_verified_proof'],[{comparatorExit:1},'no_verified_proof'],
    [{proofHash:'0'.repeat(64)},'integrity_error'],
  ]) {
    const inconsistent=async(req,env)=>{
      assert.ok(req.url.endsWith('/records/lf-t-0004'));
      const row=await (await h.api(req,env)).json();
      return Response.json({...row,verification:{...row.verification,...changed}});
    };
    assert.equal((await h.tool('get_formal_proof',{id:'lf-t-0004'},{},inconsistent)).structuredContent.code,code);
  }
  assert.equal(h.events.length,10);
});
test('submit requires authorization and license, preserves private quota and retry, and forwards only server-selected inputs',async t=>{
  const h=harness(t),key=randomBytes(32).toString('hex');
  const args={idempotencyKey:key,authorConsent:true,licenseAccepted:true,field:'Logic',title:'Identity of conjunction',author:'Fixture author',
    abstract:'A local intake test.',statement:'True and True are equivalent to True.',significance:'Checks the local intake and idempotency contract.',
    proof:'theorem Fixture.local_only : (True ∧ True) ↔ True := ⟨And.left, fun t => ⟨t,t⟩⟩',claims:['Fixture.local_only']};
  const arbitrary={Authorization:'Bearer private',Cookie:'private=value','CF-Connecting-IP':'1.2.3.4','X-Forwarded-Host':'other.test','Idempotency-Key':'untrusted'};
  for (const override of [{authorConsent:false},{licenseAccepted:false},{idempotencyKey:'short'},{url:'https://other.test'}])
    assert.equal((await h.tool('submit_theorem',{...args,...override},arbitrary)).isError,true);
  assert.equal(h.calls.length,0);
  h.env.MCP_CLIENT_ADDRESS='127.0.0.1';
  const first=(await h.tool('submit_theorem',args,arbitrary)).structuredContent;
  const second=(await h.tool('submit_theorem',args,arbitrary)).structuredContent;
  assert.ok(first.id&&first.receipt);assert.equal(second.receipt,first.receipt);assert.equal(second.replayed,true);
  const conflict=(await h.tool('submit_theorem',{...args,title:'Different body'},arbitrary)).structuredContent;
  assert.equal(conflict.status,409);
  assert.equal(h.db.sqlite.prepare('SELECT status FROM submissions WHERE id=?').get(first.id).status,'queued');
  assert.equal(h.db.sqlite.prepare('SELECT COUNT(*) AS count FROM catalog WHERE id=?').get(first.id).count,0);
  assert.equal(h.db.sqlite.prepare("SELECT sum(count) AS n FROM limits WHERE bucket LIKE 'submission:%'").get().n,2);
  for (const req of h.calls) {
    assert.equal(req.url,origin+'/api/v1/submissions');assert.equal(req.headers.get('Idempotency-Key'),key);
    assert.equal(req.headers.get('CF-Connecting-IP'),'127.0.0.1');
    for(const forbidden of ['authorization','cookie','x-forwarded-host','mcp-method']) assert.equal(req.headers.get(forbidden),null);
  }
  assert.deepEqual(h.events,[]);
});

test('new theorem and paper publications expose their verified Lean bytes through the public tools',async t=>{
  const h=harness(t),file=name=>readFileSync(new URL(name,import.meta.url),'utf8');
  const reviewer=randomBytes(32).toString('hex'),verifier=randomBytes(32).toString('hex');
  h.env.REVIEWER_IDENTITIES=JSON.stringify([{id:'local-reviewer',sha256:createHash('sha256').update(reviewer).digest('hex'),scopes:['decide']}]);
  h.env.localVerifier=token=>token===verifier;
  async function post(path,body,token,status=200) {
    const req=new Request(new URL('/api/v1/'+path,origin),{method:'POST',headers:{'content-type':'application/json',
      ...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
    const res=await service.fetch(req,h.env),answer=await res.json();
    assert.equal(res.status,status,JSON.stringify(answer));return answer;
  }
  for(const kind of ['theorem','paper']) {
    const paper=kind==='paper';
    const verdict=JSON.parse(file(paper?'../verifier/reference-receipt.json':'fixtures/merge-three.receipt.json'));
    const challenge=file(paper?'../seed/Challenge.lean':'three-state-challenge.lean');
    const proof=paper?file('../seed/Solution.lean'):file('reuse-proof.lean').replace('import Inherited','');
    const fresh=await post('submissions',{kind,...(paper?{}:{extends:'lf-t-0003'}),field:'Automata theory',author:'Local verifier test',
      title:paper?'A compendium of audited declarations':'Three states can be merged',abstract:'Examples with independently checked proofs.',
      statement:paper?'Six claims about automata and arithmetic.':'Pairwise mergeability yields a common word for three states.',
      significance:'Collects verified results for reuse.',claims:verdict.claims,proof,licenseAccepted:true,
      ...(kind==='paper'?{paper:'# Three states\nA single word brings the three states together.'}:{})},null,202);
    await post('ops/review/'+fresh.id,{decision:'approve',reason:'All stated claims match the frozen challenge.',
      significanceChecked:true,statementChecked:true,allClaimsCovered:true,challenge},reviewer);
    const job=(await post('ops/jobs',{},verifier)).jobs[0];
    assert.equal(job.id,fresh.id);
    await post('ops/verification/'+fresh.id,{...verdict,lease:job.lease},verifier);
    const receipt=(await h.tool('get_verification_receipt',{id:fresh.id})).structuredContent.receipt;
    assert.equal(receipt.status,'accepted');assert.equal(receipt.outcome,undefined);
    const result=await h.tool('get_formal_proof',{id:fresh.id});
    assert.equal(result.isError,false,JSON.stringify(result.structuredContent));
    assert.equal(result.structuredContent.source,job.proof);
    assert.equal(result.structuredContent.sha256,verdict.proofHash);
    assert.equal(result.structuredContent.sha256,receipt.proofHash);
    const deps=(await h.tool('get_dependencies',{id:fresh.id})).structuredContent;
    assert.ok(deps.nodes.some(r=>r.id===fresh.id));
    const last=verdict.claims.at(-1);
    const exact=(await h.tool('search_theorems',{name:last})).structuredContent.items.find(r=>r.id===fresh.id);
    assert.equal(exact.matchedDeclaration.name,last);
    if(paper) {
      const keyword=(await h.tool('search_theorems',{q:'compendium'})).structuredContent.items.find(r=>r.id===fresh.id);
      assert.equal(keyword.matchedDeclaration,null);
      assert.equal(keyword.kind,'paper');
      assert.deepEqual(keyword.declarations.map(d=>d.name),verdict.claims);
      for (const declaration of keyword.declarations) {
        const path='/records/'+fresh.id+'/claims/'+encodeURIComponent(declaration.name);
        assert.equal(declaration.url,origin+path);assert.equal(declaration.api,origin+'/api/v1'+path);
        const page=await service.fetch(new Request(declaration.api),h.env);
        assert.equal(page.status,200);assert.match(page.headers.get('Content-Type'),/application\/ld\+json/);
      }
    }
  }
});

test('published skill files and the registry icon serve the release bytes anonymously',async()=>{
  const files=[
    ['/lemmafield-icon.png','public/lemmafield-icon.png','image/png'],
    ...[['SKILL.md','text/markdown'],['scripts/inherit.mjs','text/javascript'],['agents/openai.yaml','text/yaml']].map(([file,type])=>['/skills/lemmafield/'+file,'skills/lemmafield/'+file,type]),
  ];
  for (const [path,local,mime] of files) {
    const req=new Request(origin+path);
    const res=await service.fetch(req,{PUBLIC_ORIGIN:origin});
    const expected=readFileSync(new URL('../'+local,import.meta.url));
    assert.equal(res.status,200);assert.equal(res.headers.get('Content-Type').split(';')[0],mime);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()),expected);
    const tag='"'+createHash('sha256').update(expected).digest('hex')+'"';
    assert.equal(res.headers.get('ETag'),tag);
    assert.equal((await service.fetch(new Request(req,{headers:{'If-None-Match':tag}}),{PUBLIC_ORIGIN:origin})).status,304);
    if (mime==='image/png') {
      assert.equal(new URL(manifest.icons[0].src).pathname,path);
      assert.equal(expected.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
      assert.equal(expected.readUInt32BE(16),256);assert.equal(expected.readUInt32BE(20),256);
    }
  }
  assert.equal((await service.fetch(new Request(origin+'/skills/lemmafield/constructor'),{PUBLIC_ORIGIN:origin})).status,404);
});
