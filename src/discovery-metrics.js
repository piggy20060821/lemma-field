const weekSeconds = 7 * 86400;
const mondayEpoch = 4 * 86400; // 1970-01-05 00:00:00 UTC
const retainedWeeks = 12;
const sampleOneIn = 8;
const minimumSamples = 5;
const operations = [
  'http_search','http_proof','http_context','http_other_public',
  'mcp_search','mcp_proof','mcp_context','mcp_other_public',
  'web_search','web_search_referral','web_assistant_referral',
];
const recordPath = /^(\/api\/v1)?\/records\/lf-[tcp]-(?:[a-f0-9]{4}|[a-f0-9]{20})(?:\/([a-z.]+))?$/;
const claimPath = /^(\/api\/v1)?\/records\/lf-p-(?:[a-f0-9]{4}|[a-f0-9]{20})\/claims\/[^/]{1,640}$/;
const publicParts = new Set(['metadata','receipt','forms','versions','citation.bib','challenge.lean','comparator.log','paper.md']);
const publicLists = new Set(['/api/v1','/api/v1/','/api/v1/fields','/api/v1/tracks','/api/v1/frontier','/api/v1/changes','/api/v1/equivalence']);
const searchHosts = new Set([
  'google.com','www.google.com','www.google.co.uk','www.google.de','www.google.fr','www.google.ca',
  'www.google.co.jp','www.google.com.au','www.google.com.hk','www.google.com.tw','scholar.google.com',
  'bing.com','www.bing.com','duckduckgo.com','www.duckduckgo.com','search.brave.com','search.yahoo.com',
  'www.baidu.com','search.yahoo.co.jp','www.ecosia.org','www.startpage.com',
]);
const assistantHosts = new Set(['chatgpt.com','www.perplexity.ai','perplexity.ai','claude.ai','gemini.google.com','copilot.microsoft.com']);
const mcpOps = new Map([
  ['search_theorems','mcp_search'],['find_equivalent_theorems','mcp_search'],
  ['get_formal_proof','mcp_proof'],['get_dependencies','mcp_context'],
  ['get_verification_receipt','mcp_other_public'],['find_open_problems','mcp_other_public'],
  ['get_research_updates','mcp_other_public'],
]);

function excluded(request) {
  return !request || request.headers.get('Sec-GPC')==='1' || request.headers.get('DNT')==='1' ||
    request.headers.has('Authorization');
}

function referral(request, destination) {
  const supplied=request.headers.get('Referer');
  if (!supplied || supplied.length>4096) return null;
  try {
    const source=new URL(supplied);
    if (source.protocol!=='https:' || source.origin===destination.origin || source.port || source.username || source.password) return null;
    if (searchHosts.has(source.hostname)) return 'web_search_referral';
    if (assistantHosts.has(source.hostname)) return 'web_assistant_referral';
  } catch { /* Requests can supply an arbitrary Referer. */ }
  return null;
}

function httpOperation(request, response) {
  if (response.status!==200 || excluded(request)) return null;
  const url=new URL(request.url), path=url.pathname;
  if (request.method==='POST' && path==='/api/v1/candidates') return 'http_other_public';
  if (request.method!=='GET') return null;
  if (path==='/' || path==='/library' || path==='/api/v1/records' || path==='/api/v1/declarations') {
    const machine=path.startsWith('/api/');
    if (url.searchParams.get('q')?.trim() || url.searchParams.get('name')?.trim()) return machine?'http_search':'web_search';
    return machine?'http_other_public':null;
  }
  const claim=claimPath.exec(path);
  if (claim) {
    if (claim[1]) return 'http_other_public';
    return response.headers.get('Content-Type')?.startsWith('text/html') ? referral(request,url) : null;
  }
  const match=recordPath.exec(path);
  if (match) {
    const [,machine,part]=match;
    if (!machine) return !part && response.headers.get('Content-Type')?.startsWith('text/html') ? referral(request,url) : null;
    if (!part || publicParts.has(part)) return 'http_other_public';
    if (part==='proof.lean') return 'http_proof';
    if (part==='context') return 'http_context';
    return null;
  }
  if (publicLists.has(path) || /^\/api\/v1\/tracks\/[a-z0-9-]+$/.test(path) ||
      /^\/api\/v1\/frontier\/lf-c-(?:[a-f0-9]{4}|[a-f0-9]{20})$/.test(path)) return 'http_other_public';
  return null;
}

async function sample(db, operation, draw) {
  if (!operation || draw()>=1/sampleOneIn) return;
  // Use database time even for a delayed waitUntil. A completed week cannot change.
  await db.prepare(`INSERT INTO discovery_weekly_samples(week,operation,samples)
    VALUES (CAST((unixepoch()-345600)/604800 AS INTEGER),?,1)
    ON CONFLICT(week,operation) DO UPDATE SET samples=samples+1`).bind(operation).run();
}

// Route only external responses here. Internal requests made by an MCP tool bypass this hook.
export async function recordDiscoveryRequest(db,request,response,draw=Math.random) {
  return sample(db,httpOperation(request,response),draw);
}

// Call after one successful, externally invoked tools/call. Intake and handshake calls are excluded.
export async function recordMcpTool(db,name,request,draw=Math.random) {
  if (excluded(request) || request.method!=='POST') return;
  const path=new URL(request.url).pathname;
  if (path==='/mcp' || path==='/api/mcp') return sample(db,mcpOps.get(name),draw);
}

const weekIndex=seconds=>Math.floor((seconds-mondayEpoch)/weekSeconds);
const mondayString=week=>new Date((mondayEpoch+week*weekSeconds)*1000).toISOString().slice(0,10);

const pageSize=32;
const latest="coalesce((SELECT max(seq) FROM catalog),0)";
const cursor="(SELECT through_seq FROM discovery_graph_counts WHERE singleton=1)";
const page=`SELECT seq,id FROM catalog WHERE seq>${cursor} ORDER BY seq LIMIT ${pageSize}`;

function pageStatements(db) {
  // The registry inserts a public record and all its edges in the same transaction.
  // The catalog and proof edges are append-only. Competing workers take successive
  // pages because all reads of through_seq occur inside the same write transaction.
  return [
    db.prepare('INSERT INTO discovery_graph_counts(singleton) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM discovery_graph_counts WHERE singleton=1)'),
    db.prepare(`INSERT INTO discovery_public_authors(label)
      SELECT json_extract(c.summary,'$.author') FROM (${page}) b CROSS JOIN catalog c ON c.id=b.id
      WHERE c.canonical_id=c.id AND json_extract(c.summary,'$.origin')='submission'
        AND json_extract(c.summary,'$.author')<>'' ON CONFLICT DO NOTHING`),
    db.prepare(`WITH page AS MATERIALIZED (${page}),
      accepted AS MATERIALIZED (SELECT p.id,p.parent_audited FROM page b CROSS JOIN discovery_accepted_sources p ON p.id=b.id),
      per_proof AS MATERIALIZED (
        SELECT a.id,count(*) FILTER (WHERE e.type='kernel_uses') AS used,
          count(*) FILTER (WHERE e.type='kernel_uses' AND e.different_labels) AS cross_label,
          count(*) FILTER (WHERE e.type='cites') AS cited
        FROM accepted a CROSS JOIN discovery_published_edges e ON e.source=a.id AND e.type IN ('cites','kernel_uses')
        GROUP BY a.id
      )
      UPDATE discovery_graph_counts SET
        through_seq=(SELECT max(seq) FROM page),
        accepted_proofs=accepted_proofs+(SELECT count(*) FROM accepted),
        parent_audited_proofs=parent_audited_proofs+(SELECT coalesce(sum(parent_audited),0) FROM accepted),
        (kernel_use_edges,reusing_proofs,cross_label_edges,cross_label_proofs,citation_edges)=(
          SELECT kernel_use_edges+coalesce(sum(used),0), reusing_proofs+count(*) FILTER (WHERE used>0),
            cross_label_edges+coalesce(sum(cross_label),0), cross_label_proofs+count(*) FILTER (WHERE cross_label>0),
            citation_edges+coalesce(sum(cited),0) FROM per_proof)
      WHERE singleton=1 AND through_seq<${latest}`),
  ];
}

const stateSql=`SELECT coalesce(${cursor},0) AS through_seq,${latest} AS latest`;
export async function advanceDiscoveryGraph(db) {
  const state=await db.prepare(stateSql).first();
  if (state.through_seq>=state.latest) return state;
  const batch=await db.batch([...pageStatements(db),db.prepare(stateSql)]);
  return batch.at(-1).results[0];
}

function reportStatements(db) {
  return [
    db.prepare(`SELECT g.*,clock.now,clock.latest FROM (SELECT unixepoch() AS now,${latest} AS latest) clock
      LEFT JOIN discovery_graph_counts g ON g.singleton=1`),
    db.prepare(`SELECT week,operation,samples FROM discovery_weekly_samples
      WHERE week<CAST((unixepoch()-345600)/604800 AS INTEGER)
        AND week>=CAST((unixepoch()-345600)/604800 AS INTEGER)-12 AND samples>=5
      ORDER BY week,operation`),
  ];
}

export async function discoveryMetrics(db) {
  let [header,rows]=await db.batch(reportStatements(db));
  if ((header.results[0].through_seq??0)<header.results[0].latest) {
    const batch=await db.batch([...pageStatements(db),...reportStatements(db)]);
    [header,rows]=batch.slice(-2);
  }
  const graph=header.results[0];
  const current=weekIndex(graph.now);
  // Graph initialization records a week independent of traffic. A sampled request
  // cannot reveal its arrival time or create any externally visible current-week state.
  const first=Math.min(graph.started_week??current,...rows.results.map(row=>row.week));
  const through=graph.through_seq??0, complete=through>=graph.latest;
  const metric=value=>complete?(value??0):null;
  const byWeek=new Map();
  for (let week=Math.max(current-retainedWeeks,first);week<current;week++) {
    byWeek.set(week,{weekStarting:mondayString(week),partial:week===first,
      samples:Object.fromEntries(operations.map(key=>[key,null]))});
  }
  for (const row of rows.results) {
    const item=byWeek.get(row.week);
    if (item) item.samples[row.operation]=row.samples;
  }
  return {
    version:1,
    traffic:{
      coverageStartedWeek:graph.started_week===null && !rows.results.length?null:mondayString(first),
      weekStarts:'Monday UTC',closedWeeksOnly:true,retainedClosedWeeks:retainedWeeks,
      sampleProbability:1/sampleOneIn,minimumReportedSamples:minimumSamples,
      unit:'Each sampled successful request belongs to one category. A null cell covers zero to four samples. Multiply a visible count by eight for a traffic estimate. The first coverage week may be partial.',
      scope:'HTTP search requires a nonempty q or name. MCP search counts theorem and equivalence searches. Proof counts refer to Lean source responses, context to dependency responses. Referrals are arrivals on a record or paper claim page with a recognized search or assistant referrer.',
      exclusions:'Private routes, authenticated requests, DNT or Sec-GPC opt-outs, metrics reads, streams, and unsuccessful calls are excluded.',
      weeks:[...byWeek.values()],
    },
    publishedGraph:{
      coverage:{status:complete?'complete':'partial',throughCatalogSeq:through,latestCatalogSeq:graph.latest,maxRecordsPerAdvance:pageSize},
      acceptedCanonicalProofs:metric(graph.accepted_proofs),parentAuditedProofs:metric(graph.parent_audited_proofs),
      kernelUseEdges:metric(graph.kernel_use_edges),proofsWithKernelUse:metric(graph.reusing_proofs),
      differentAuthorLabelKernelUseEdges:metric(graph.cross_label_edges),proofsWithDifferentAuthorLabelUse:metric(graph.cross_label_proofs),
      differentAuthorLabelReuseShareOfParentAuditedProofs:complete && graph.parent_audited_proofs?graph.cross_label_proofs/graph.parent_audited_proofs:null,
      editorialCitationEdges:metric(graph.citation_edges),distinctPublishedSubmissionAuthorLabels:metric(graph.contributor_labels),
      scope:'Exact counts for canonical public sources once coverage is complete. A kernel edge links a parent-audited proof to one published proof used in its checked export. The reuse fraction covers proofs with a parent audit. Editorial citations count reviewed cites edges from verified proofs. Author labels are self-declared and compared as published.',
    },
    unobservable:['unique agents','independent discovery','reuse outside the registry','avoided duplicate work'],
  };
}
