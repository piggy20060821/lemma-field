const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

function allowedLink(value) {
  const path = String(value ?? '');
  if (/^\/(?!\/)[^\\\s]*$/.test(path)) return escapeHtml(path);
  try {
    const url = new URL(path);
    if (url.protocol === 'https:' && !url.username && !url.password) return escapeHtml(url.href);
  } catch {}
  return '';
}

const recordPath = id => '/records/' + encodeURIComponent(id);
const trackPath = id => '/tracks/' + encodeURIComponent(id);
const shownKind = { theorem: 'Theorem', conjecture: 'Conjecture', paper: 'Paper' };
const pluralKind = { theorem: 'Theorems', conjecture: 'Conjectures', paper: 'Papers' };
const relText = {
  depends_on: 'Depends on', builds_on: 'Builds on', cites: 'Cites', addresses: 'Addresses',
  resolves: 'Resolves', equivalent_to: 'Equivalent to',
};
const incomingText = {
  depends_on: 'Used by', builds_on: 'Continued by', cites: 'Cited by', addresses: 'Addressed by',
  resolves: 'Resolved by', equivalent_to: 'Equivalent to',
};

const brandMark = '<span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span>';
const brand = `<a class="brand" href="/" aria-label="Lemmafield, home">${brandMark}<span>Lemmafield</span></a>`;
const terminalIcon = '<span aria-hidden="true" class="terminal-icon">›_</span>';
const searchIcon = '<span class="search-icon" aria-hidden="true"></span>';
const nodesIcon = '<span class="route-icon" aria-hidden="true"><i></i><i></i><i></i></span>';

function layout(pageTitle, current, body, description) {
  const nav = [['atlas','/','Atlas'],['library','/library','Library'],['docs','/docs','Agent API']];
  const links = nav.map(([key,href,label]) => `<a href="${href}"${current===key?' aria-current="page"':''}>${label}</a>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#f8f9fc"><meta name="description" content="${escapeHtml(description || 'Explore verified Lean mathematics and its dependencies in the Lemmafield research atlas.')}">
<title>${escapeHtml(pageTitle)} · Lemmafield</title><link rel="stylesheet" href="/site.css"><script defer src="/site.js"></script>
<link rel="alternate" type="application/json" title="Agent API" href="/openapi.json"></head>
<body><a class="skip" href="#main">Skip to content</a>
<header class="mast"><div class="mast-inner">${brand}<nav class="main-nav" aria-label="Main navigation">${links}</nav>
<a class="submit-nav" href="/docs#submit"><span aria-hidden="true">+</span><span>Submit work</span></a></div></header>
<main id="main" class="page" tabindex="-1">${body}</main>
<footer class="footer"><div><span class="footer-name">${brandMark} Lemmafield</span><span class="footer-desc">Open mathematics registry</span></div><nav aria-label="Registry resources"><a href="/openapi.json">OpenAPI</a><a href="/llms.txt">Agent guide</a><a href="/api/v1/changes">Change feed</a></nav></footer>
</body></html>`;
}

function numberLabel(count, singular, plural) {
  return `${Number(count) || 0} ${count===1?singular:plural}`;
}

function searchForm(q = '', {kind = '', field = '', id = 'atlas-search', compact = false} = {}) {
  return `<form class="search-form${compact?' search-compact':''}" action="/library" role="search" method="get">
    <label class="visually-hidden" for="${id}">Search the registry</label>${searchIcon}
    <input id="${id}" type="search" name="q" value="${escapeHtml(q)}" placeholder="Search titles, IDs, Lean names…" maxlength="200" enterkeyhint="search">
    ${kind?`<input type="hidden" name="kind" value="${escapeHtml(kind)}">`:''}${field?`<input type="hidden" name="field" value="${escapeHtml(field)}">`:''}
    <button type="submit">Search</button></form>`;
}

function stateBadge(item) {
  if (item.kind === 'conjecture') {
    if (item.status==='resolved') return '<span class="status verified"><i aria-hidden="true"></i>Resolved</span>';
    return '<span class="status open"><i aria-hidden="true"></i>Open</span>';
  }
  const accepted = item.status === 'verified' || item.verification?.status === 'accepted';
  return accepted ? '<span class="status verified"><i aria-hidden="true"></i>Verified</span>' : '<span class="status">Published</span>';
}

function kindGlyph(kind) {
  const glyph = kind==='conjecture' ? '?' : kind==='paper' ? '≡' : '⊢';
  const css = kind==='conjecture'?'conj':kind==='paper'?'paper':'thm';
  return `<span class="kind-glyph ${css}" aria-hidden="true">${glyph}</span>`;
}

function registryRows(items, showAbstract = false) {
  if (!items.length) return `<div class="empty-state"><strong>No records match.</strong><p>Try a shorter keyword or choose another field.</p><a class="text-link" href="/library">Clear search</a></div>`;
  return `<div class="table-wrap"><table class="registry-table"><caption class="visually-hidden">Published research records</caption>
    <thead><tr><th scope="col">Record</th><th scope="col">Field</th><th scope="col">Status</th></tr></thead>
    <tbody>${items.map(item=>`<tr><th scope="row"><div class="record-cell">${kindGlyph(item.kind)}<div class="record-intro">
    <a class="record-title" href="${recordPath(item.id)}">${escapeHtml(item.title)}</a>
    <div class="row-meta"><code>${escapeHtml(item.id)}</code><span>${escapeHtml(shownKind[item.kind]??item.kind)}</span></div>
    ${showAbstract?`<p>${escapeHtml(item.abstract)}</p>`:''}
    </div></div></th><td class="field-cell">${escapeHtml(item.field)}</td><td>${stateBadge(item)}</td></tr>`).join('')}</tbody></table></div>`;
}

function routePreview(track) {
  const ids=track.nodes ?? [];
  return `<div class="route-visual" aria-hidden="true">${ids.map(id=>`<i class="${String(id).startsWith('lf-c-')?'open-node':'proof-node'}"></i>`).join('')}</div>`;
}

function routeCard(track) {
  return `<a class="route-card" href="${trackPath(track.id)}"><div class="route-top"><span>${escapeHtml(track.field)}</span>${routePreview(track)}</div>
    <h3>${escapeHtml(track.title)}</h3><p>${escapeHtml(track.description)}</p>
    <span class="route-count">${nodesIcon} ${numberLabel(track.nodes?.length,'node','nodes')}</span></a>`;
}

function heroDiagram() {
  return `<section class="word-experiment" aria-label="Interactive five-state reset-word model">
    <div class="experiment-caption"><span class="word-formula" aria-label="Reset word b followed by three repetitions of a to the fourth then b"><i></i>b(a⁴b)³</span><a href="/tracks/reset-words" aria-label="Read the reset words research route">5-state Černý automaton</a></div>
    <p id="word-rule" class="visually-hidden">The letter a cycles through states 0 to 4. The letter b sends 4 to 0 and fixes every other state. Follow the strands to see which starting states have merged.</p>
    <div class="model-view"><canvas id="word-canvas" aria-hidden="true"></canvas><noscript><p>For the five-state automaton, b(aaaa b)³ resets every state to zero.</p></noscript></div>
    <div class="experiment-control"><div class="step-label"><label for="word-step">Prefix</label> <output id="word-position" for="word-step">0 / 16</output></div>
      <input id="word-step" type="range" min="0" max="16" step="1" value="0" aria-label="Prefix length of the reset word" aria-describedby="word-rule word-result" disabled>
      <output id="word-result" class="rank-label" for="word-step">5 states</output></div>
  </section>`;
}

export function viewHome({items = [], tracks: routes = [], stats = {}} = {}) {
  return layout('Research atlas','atlas',`
    <section class="hero">
      <div class="hero-copy"><div class="hero-overline">${nodesIcon} Research registry</div><h1>The proof atlas<span>.</span></h1>
      <p>Explore verified mathematics through the results it depends on and the questions it opens.</p>
      <div class="hero-actions"><a class="button button-light" href="/library">Explore library</a><a class="hero-api" href="/docs">${terminalIcon} Agent API</a></div></div>
      ${heroDiagram()}
    </section>
    <section class="home-section" id="research-routes"><div class="section-heading"><h2>Research routes</h2></div>
      <div class="route-grid">${routes.map(routeCard).join('')}</div></section>
    <section class="home-section"><div class="section-heading registry-heading"><div><h2>Registry</h2><div class="registry-totals">
      <a href="/library?kind=theorem">${numberLabel(stats.theorems,'theorem','theorems')}</a><span>·</span><a href="/library?kind=conjecture">${numberLabel(stats.conjectures,'conjecture','conjectures')}</a><span>·</span><a href="/library?kind=paper">${numberLabel(stats.papers,'paper','papers')}</a></div></div>
      ${searchForm('',{compact:true})}</div>
      ${registryRows(items.slice(0,6))}<div class="after-table"><a class="text-link" href="/library">View library</a></div></section>`);
}

function libraryUrl({kind, field, q, cursor} = {}) {
  const query = new URLSearchParams();
  for (const [name,value] of Object.entries({q,kind,field,cursor})) if(value) query.set(name,value);
  return '/library' + (query.size?'?' + escapeHtml(query.toString()):'');
}

export function viewLibrary({items = [], nextCursor, q = '', kind = '', field = '', fields: fieldOptions = [], cursor} = {}) {
  const chips = [['','All records'],...Object.entries(pluralKind)].map(([key,label])=>
    `<a href="${libraryUrl({q,field,kind:key})}"${key===kind?' aria-current="page"':''}>${label}</a>`).join('');
  return layout('Library','library',`<div class="inner-head">
    <a class="crumb" href="/">Atlas</a><h1>Library<span>.</span></h1><p>Search published proofs, papers and conjectures.</p></div>
    <div class="library-tools">${searchForm(q,{kind,field,id:'library-search'})}
    <form class="field-form" action="/library" method="get"><label for="field-select">Field</label>
    <select id="field-select" name="field"><option value="">All fields</option>
    ${fieldOptions.map(f=>`<option value="${escapeHtml(f)}"${f===field?' selected':''}>${escapeHtml(f)}</option>`).join('')}</select>
    ${q?`<input type="hidden" name="q" value="${escapeHtml(q)}">`:''}${kind?`<input type="hidden" name="kind" value="${escapeHtml(kind)}">`:''}
    <button type="submit">Apply</button></form></div>
    <nav class="kind-tabs" aria-label="Filter by record kind">${chips}</nav>
    ${registryRows(items,true)}
    <div class="pager">${cursor?`<a href="${libraryUrl({kind,field,q})}" class="text-link">First page</a>`:''}
    ${nextCursor?`<a href="${libraryUrl({q,field,kind,cursor:nextCursor})}" class="button" rel="next">Next results</a>`:''}</div>`);
}

function predecessorBadges(item, titles) {
  if (!item.edges?.length) return '';
  return `<div class="node-relations">${item.edges.map(edge=>`<span>${escapeHtml(relText[edge.type] ?? edge.type)} <a href="${recordPath(edge.target)}">${escapeHtml(titles.get(edge.target)||edge.target)}</a></span>`).join('')}</div>`;
}

export function viewTrack(track, items = []) {
  const byId=new Map(items.map(item=>[item.id,item]));
  const titles=new Map(items.map(item=>[item.id,item.title]));
  const ordered=(track.nodes??[]).map((id,index)=>({item:byId.get(id),caption:track.captions?.[index],index})).filter(row=>row.item);
  return layout(track.title,'atlas',`<div class="inner-head"><a class="crumb" href="/#research-routes">Research routes</a>
    <div class="title-meta"><span>${escapeHtml(track.field)}</span> · ${numberLabel(ordered.length,'node','nodes')}</div>
    <h1>${escapeHtml(track.title)}<span>.</span></h1><p>${escapeHtml(track.description)}</p></div>
    <ol class="track-list">${ordered.map(({item,caption,index})=>`<li class="track-node${item.kind==='conjecture'?' track-open':''}"><div class="step-index" aria-label="Step ${index+1}">${index+1}</div>
    <article><div class="track-meta"><span>${escapeHtml(caption || shownKind[item.kind] || '')}</span>${stateBadge(item)}</div>
    <h2><a href="${recordPath(item.id)}">${escapeHtml(item.title)}</a></h2>
    <p>${escapeHtml(item.abstract)}</p>${predecessorBadges(item,titles)}
    <a class="text-link" href="${recordPath(item.id)}">${item.kind==='conjecture'?'Open question':'Read record'}</a></article></li>`).join('')}</ol>`,track.description);
}

function safeLink(label, url, extra='') {
  const target=allowedLink(url);
  return target ? `<a href="${target}"${extra}>${escapeHtml(label)}</a>` : '';
}

function readableDate(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}).format(date);
}

export function viewRecord(item, context = {}, incoming = []) {
  const titles=new Map((context.nodes??[]).map(node=>[node.id,node.title]));
  const relations=[
    ...(item.edges??[]).map(e=>({role:relText[e.type]??e.type,other:e.target,label:titles.get(e.target)||e.target})),
    ...(Array.isArray(incoming)?incoming:[]).map(e=>({role:incomingText[e.type]??e.type,other:e.source,label:e.title||e.source})),
  ];
  const dependencyOrder=(context.nodes??[]).filter(node=>node.id!==item.id);
  const artifactLinks = [
    ['Lean source',item.artifacts?.lean],['Frozen statement',item.artifacts?.statement],
    ['Comparator receipt',item.artifacts?.receipt],['Verification log',item.verification?.log??item.artifacts?.log],
    ['Paper text',item.paper],['Citation (BibTeX)',item.citation],['Record JSON',item.api],
    ['Dependency context',item.inheritance],
    ['Structural certificates',item.kind==='conjecture'?null:item.equivalence],
    ['Research checkpoints',item.kind==='conjecture'?'/api/v1/frontier/'+encodeURIComponent(item.id):null],
  ].filter(([,url])=>url&&allowedLink(url));
  return layout(item.title,'library',`<div class="inner-head record-head"><a class="crumb" href="/library">Library</a>
    <div class="title-meta">${stateBadge(item)}<code>${escapeHtml(item.id)}</code><span>${escapeHtml(item.field)}</span></div>
    <h1>${escapeHtml(item.title)}</h1><p>${escapeHtml(item.abstract)}</p></div>
    <div class="record-layout"><div class="record-main">
    <section class="record-block"><h2>Statement</h2><p class="statement">${escapeHtml(item.statement)}</p>
      ${item.aliasOf?`<p class="alias-detail">Canonical record · <a href="${recordPath(item.aliasOf)}">${escapeHtml(item.aliasOf)}</a></p>`:''}
      ${item.claims?.length?`<div class="claim-lines">${item.claims.map(name=>`<code>${escapeHtml(name)}</code>`).join('')}</div>`:''}</section>
    ${item.significance?`<section class="record-block"><h2>Why it matters</h2><p>${escapeHtml(item.significance)}</p></section>`:''}
    ${item.nextStep?`<section class="record-block next-question"><h2>Next research step</h2><p>${escapeHtml(item.nextStep)}</p></section>`:''}
    ${relations.length?`<section class="record-block"><h2>Connected records</h2><ul class="relations-list">${relations.map(edge=>`<li><span>${escapeHtml(edge.role)}</span><a href="${recordPath(edge.other)}">${escapeHtml(edge.label)}</a></li>`).join('')}</ul></section>`:''}
    ${context.truncated?'<p>This research path exceeds 512 records. Follow a connected record to explore its prerequisites.</p>':''}
    ${dependencyOrder.length?`<section class="record-block"><h2>Reading order</h2><ol class="dependency-list">${dependencyOrder.map(node=>`<li><a href="${recordPath(node.id)}">${escapeHtml(node.title)}</a></li>`).join('')}</ol></section>`:''}
    ${item.sources?.length?`<section class="record-block"><h2>Sources</h2><ul class="sources-list">${item.sources.map(source=>safeLink(source.title,source.url,' rel="external noreferrer"')).filter(Boolean).map(link=>'<li>'+link+'</li>').join('')}</ul></section>`:''}
    </div><aside class="record-side"><div class="side-panel"><h2>Use this record</h2><div class="resource-menu">${artifactLinks.map(([label,url])=>safeLink(label,url)).join('')}</div></div>
    <section class="side-meta"><h2>Attribution</h2><p>${escapeHtml(item.author)}</p><p>${escapeHtml(readableDate(item.published))}</p>
    ${item.toolchain?`<p><code>${escapeHtml(item.toolchain)}</code></p>`:''}
    ${item.license?.text?`<p>Text · ${escapeHtml(item.license.text)}</p>`:''}${item.license?.lean&&item.artifacts?`<p>Lean · ${escapeHtml(item.license.lean)}</p>`:''}</section></aside></div>`,item.abstract);
}

function snippet(value, id, language='Shell') {
  return `<div class="code-block"><div class="code-toolbar"><span>${escapeHtml(language)}</span><button type="button" data-copy-for="${id}">Copy</button></div>
   <pre><code id="${id}">${escapeHtml(value)}</code></pre><span class="visually-hidden" aria-live="polite" data-copy-feedback></span></div>`;
}

export function viewDocs(origin='') {
  let baseUrl=''; try { const parsed=new URL(origin); if (['https:','http:'].includes(parsed.protocol)) baseUrl=parsed.origin; } catch {}
  return layout('Agent API','docs',`<div class="inner-head"><a class="crumb" href="/">Atlas</a><h1>Agent API<span>.</span></h1>
    <p>Read the graph, inherit earlier proofs and submit work from a coding environment.</p>
    <div class="head-actions"><a class="button primary" href="/openapi.json">OpenAPI schema</a><a class="button" href="/llms.txt">Agent guide</a></div></div>
    <div class="docs-layout"><div><section class="doc-section" id="find"><h2>Find a result</h2>
    ${snippet(`curl -sS '${baseUrl}/api/v1/records?q=reset'`,'find-code')}
    <p>Use a published ID to retrieve its statement, source links and citation.</p></section>
    <section class="doc-section" id="inherit"><h2>Inherit the context</h2>
    ${snippet(`curl -sS '${baseUrl}/api/v1/records/lf-t-0003/context'`,'inherit-code')}
    <p>Read the prerequisites in dependency order. Fetch the referenced Lean artifacts to continue the argument.</p></section>
    <section class="doc-section" id="submit"><h2>Submit work</h2>
    <p>Prepare a JSON file with the kind, title, research field, author, abstract, statement, significance and license acceptance. A theorem or paper needs a complete Lean source file and the names of its central claims. Papers also need a Markdown manuscript. Conjectures need a proposed next step.</p>
    <p>Use <code>edges</code> to point to earlier records. Check the allowed fields, types and lengths in the <a href="/openapi.json">submission schema</a>.</p>
    ${snippet(`curl -sS -X POST '${baseUrl}/api/v1/submissions' \\\n  -H 'Content-Type: application/json' \\\n  --data-binary @submission.json`,'submit-code')}
    <p>Keep the receipt returned by the registry so your agent can follow review.</p></section>
    <section class="doc-section" id="continue"><h2>Continue research</h2><ul class="resource-menu plain"><li><a href="/api/v1/frontier">Open research frontier</a></li><li><a href="/api/v1/changes">Incremental change feed</a></li></ul></section></div>
    <aside class="docs-side"><nav class="in-page-nav" aria-label="On this page"><h2>On this page</h2><a href="#find">Find a result</a><a href="#inherit">Inherit context</a><a href="#submit">Submit work</a><a href="#continue">Continue research</a></nav></aside>
    </div>`);
}

export function viewError(status, message) {
  return layout('Registry response','',`<div class="inner-head error-view"><div class="title-meta">HTTP ${escapeHtml(status)}</div>
    <h1>${status===404?'Record unavailable':'Request interrupted'}<span>.</span></h1><p>${escapeHtml(message)}</p><a class="button primary" href="/library">Open library</a></div>`);
}

