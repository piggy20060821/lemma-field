import {caps} from './http.js';

export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({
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
const shownKind = { theorem: 'Theorem', conjecture: 'Conjecture', paper: 'Paper' };
const relText = {
  imports: 'Imports', kernel_uses: 'Proof uses', depends_on: 'Depends on', builds_on: 'Builds on', cites: 'Cites', addresses: 'Addresses',
  resolves: 'Resolves', equivalent_to: 'Equivalent to',
};
const incomingText = {
  imports: 'Imported by', kernel_uses: 'Used in proof', depends_on: 'Prerequisite for', builds_on: 'Continued by', cites: 'Cited by', addresses: 'Addressed by',
  resolves: 'Resolved by', equivalent_to: 'Equivalent to',
};

const brandMark = '<span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span>';
const brand = `<a class="brand" href="/" aria-label="Lemmafield, home">${brandMark}<span translate="no">Lemmafield</span></a>`;
const searchIcon = '<span class="search-icon" aria-hidden="true"></span>';

function layout(pageTitle, current, body, description) {
  const nav = [['explore','/','Explore'],['fields','/fields','Research fields'],['docs','/docs','Agent API']];
  const links = nav.map(([key,href,label]) => `<a href="${href}"${current===key?' aria-current="page"':''}>${label}</a>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#1e2b36"><meta name="description" content="${escapeHtml(description || 'Explore published Lean proofs, papers and open conjectures from contributors across mathematics.')}">
<title>${escapeHtml(pageTitle)} · Lemmafield</title><link rel="icon" type="image/png" href="/lemmafield-icon.png"><link rel="stylesheet" href="/site.css"><script defer src="/site.js"></script>
<link rel="alternate" type="application/json" title="Agent API" href="/openapi.json"></head>
<body><a class="skip" href="#main">Skip to content</a>
<header class="mast"><div class="mast-inner">${brand}<nav class="main-nav" aria-label="Main navigation">${links}</nav>
<a class="submit-nav" href="/submit"><span aria-hidden="true">+</span><span>New contribution</span></a></div></header>
<main id="main" class="page" tabindex="-1">${body}</main>
<footer class="footer"><div><span class="footer-name" translate="no">${brandMark} Lemmafield</span><span class="footer-desc">Open mathematics registry</span></div><nav aria-label="Registry resources"><a href="https://github.com/piggy20060821/lemma-field" rel="external">GitHub</a><a href="/openapi.json">OpenAPI</a><a href="/llms.txt">Agent guide</a><a href="/sitemap.xml">Sitemap</a><a href="/api/v1/changes">Change feed</a></nav></footer>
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

function registryRows(items, filtered) {
  if (!items.length) return `<div class="empty-state"><h3>${filtered?'No matching contributions':'No published contributions yet'}</h3>
    <p>${filtered?'Change the search or browse all published work.':'Choose a question or submit work for review.'}</p>
    <a href="${filtered?'/':'/submit'}">${filtered?'Clear filters':'New contribution'}</a></div>`;
  return `<ul class="record-feed" aria-label="Published contributions">${items.map(item=>{
    const date=readableDate(item.published);
    return `<li class="feed-row">${kindGlyph(item.kind)}<div class="feed-main">
      <a class="record-title" href="${recordPath(item.id)}">${escapeHtml(item.title)}</a>
      <div class="feed-meta"><span>${escapeHtml(shownKind[item.kind])}</span><span class="meta-dot" aria-hidden="true">·</span>
      <a href="${libraryUrl({field:item.field})}">${escapeHtml(item.field)}</a></div>
      ${item.author?`<div class="feed-by">by ${escapeHtml(item.author)}</div>`:''}</div>
      <div class="feed-state">${stateBadge(item)}${date?`<time datetime="${escapeHtml(item.published)}">${escapeHtml(date)}</time>`:''}</div></li>`;
  }).join('')}</ul>`;
}

function libraryUrl({kind, field, q, cursor} = {}) {
  const query = new URLSearchParams();
  for (const [name,value] of Object.entries({q,kind,field,cursor})) if(value) query.set(name,value);
  return '/library' + (query.size?'?' + escapeHtml(query.toString()):'');
}

function fieldList(items) {
  return `<ul class="field-list">${items.map(row=>`<li><a href="${libraryUrl({field:row.field})}"><span>${escapeHtml(row.field)}</span><span class="count">${row.records}</span></a></li>`).join('')}</ul>`;
}

export function viewExplore({page,totals,directory,params}) {
  const q=params.get('q')??'', field=params.get('field')??'', kind=params.get('kind')??'';
  const filtered=!!(q||field||kind);
  const total=totals.theorems+totals.conjectures+totals.papers;
  const types=[['','All',total],['theorem','Theorems',totals.theorems],['conjecture','Conjectures',totals.conjectures],['paper','Papers',totals.papers]];
  const tabs=types.map(([key,label,n])=>`<a href="${libraryUrl({kind:key,q,field})}"${kind===key?' aria-current="page"':''}>${label}${q||field?'':` <span class="count">${n}</span>`}</a>`).join('');
  return layout(field||'Explore research','explore',`<div class="workspace-title"><h1>Explore research</h1><p>Find a result to build on, or bring a question of your own.</p></div>
    <div class="workspace"><section class="workspace-feed" aria-label="Research explorer">
      ${searchForm(q,{kind,field,id:'research-search'})}
      <div class="feed-card"><div class="feed-heading"><h2>${field?escapeHtml(field):q?'Search results':'Latest contributions'}</h2><span>Newest first</span></div>
      <nav class="kind-tabs" aria-label="Filter by contribution type">${tabs}</nav>
      ${(q||field)?`<div class="filters">${q?`<span>Search · ${escapeHtml(q)}</span>`:''}${field?`<span>Field · ${escapeHtml(field)}</span>`:''}<a href="${libraryUrl({kind})}">Clear filters</a></div>`:''}
      ${registryRows(page.items,filtered)}
      ${(params.has('cursor')||page.nextCursor)?`<nav class="pager" aria-label="Result pages">${params.has('cursor')?`<a href="${libraryUrl({kind,field,q})}">First page</a>`:''}${page.nextCursor?`<a rel="next" href="${libraryUrl({kind,field,q,cursor:page.nextCursor})}">Older contributions</a>`:''}</nav>`:''}</div></section>
      <aside class="workspace-rail"><section class="rail-panel"><div class="rail-heading"><h2>Research fields</h2></div>
      ${directory.items.length?fieldList(directory.items):'<p>Fields appear when the first contribution is published.</p>'}<a class="rail-foot" href="/fields">Browse all fields</a></section>
      <section class="agent-panel"><span class="command-mark" aria-hidden="true">&gt;_</span><h2>Use your coding agent</h2>
      <p>Search the registry, import verified <span translate="no">Lean</span> proofs and submit through the API.</p>
      <a class="button" href="/docs">Agent quickstart</a><a class="machine-link" href="/llms.txt">llms.txt</a></section>
      <a class="quiet-link" href="/submission-status">Check a submission</a></aside></div>`);
}

export function viewFields({items,nextAfter}) {
  return layout('Research fields','fields',`<div class="workspace-title"><h1>Research fields</h1><p>Browse fields named by contributors in their published work.</p></div>
    <section class="directory-card">${items.length?fieldList(items):'<p>No fields on this page.</p>'}
    ${nextAfter?`<a class="rail-foot" rel="next" href="/fields?after=${encodeURIComponent(nextAfter)}">More fields</a>`:''}</section>`);
}


function resetExperiment() {
  return `<section class="word-experiment" aria-label="Interactive five-state reset-word model">
    <div class="experiment-caption"><span class="word-formula" aria-label="Reset word b followed by three repetitions of a to the fourth then b"><i></i>b(a⁴b)³</span><a href="/tracks/reset-words" aria-label="Read the reset words research route">5-state Černý automaton</a></div>
    <p id="word-rule" class="visually-hidden">The letter a cycles through states 0 to 4. The letter b sends 4 to 0 and fixes every other state. Follow the strands to see which starting states have merged.</p>
    <div class="model-view"><canvas id="word-canvas" aria-hidden="true"></canvas><noscript><p>For the five-state automaton, b(aaaa b)³ resets every state to zero.</p></noscript></div>
    <div class="experiment-control"><div class="step-label"><label for="word-step">Prefix</label> <output id="word-position" for="word-step">0 / 16</output></div>
      <input id="word-step" type="range" min="0" max="16" step="1" value="0" aria-label="Prefix length of the reset word" aria-describedby="word-rule word-result" disabled>
      <output id="word-result" class="rank-label" for="word-step">5 states</output></div>
  </section>`;
}

const contributionTypes = [
  ['theorem','Theorem','A mathematical result with a Lean proof.'],
  ['conjecture','Conjecture','An open question and a proposed next step.'],
  ['paper','Research paper','A manuscript with Lean proofs for its main claims.'],
];

function formField(name,label,{rows=0,hint='',required=true,max=caps[name],mono=false}={}) {
  const attrs=`id="entry-${name}" name="${name}"${max?' maxlength="'+max+'"':''}${required?' required':''}${hint?' aria-describedby="hint-'+name+'"':''}${mono?' spellcheck="false" class="source-input"':''}`;
  return `<div class="entry-field"><label for="entry-${name}">${label}${required?'':' <span>(optional)</span>'}</label>
    ${hint?`<p id="hint-${name}">${hint}</p>`:''}${rows?`<textarea ${attrs} rows="${rows}"></textarea>`:`<input type="text" ${attrs}>`}</div>`;
}

export function viewSubmit(kind) {
  if (!Object.hasOwn(shownKind,kind)) return layout('New contribution','',`<div class="workspace-title"><h1>New contribution</h1><p>Choose what you would like to submit. You can start in any field.</p></div>
    <div class="contribution-options">${contributionTypes.map(([value,label,description])=>`<a href="/submit?kind=${value}">${kindGlyph(value)}<div><h2>${label}</h2><p>${description}</p></div></a>`).join('')}</div>
    <div class="support-links"><a href="/docs#submit">Submit from a coding agent</a><a href="/submission-status">Check an existing submission</a></div>`);
  const proof=kind!=='conjecture';
  return layout('New '+kind,'',`<a class="crumb" href="/submit">New contribution</a><div class="workspace-title small-title"><h1>New ${kind}</h1>
    <p>${proof?'An independent reviewer checks the statement and significance before Lean verification.':'An independent reviewer checks the statement and significance before it joins the open questions.'}</p></div>
    <noscript><p>To submit without JavaScript, use the <a href="/docs#submit">JSON submission API</a>.</p></noscript>
    <form id="contribution-form" class="entry-form" method="post" action="/api/v1/submissions" data-kind="${kind}">
      ${formField('title','Title')}${formField('field','Research field',{max:100,hint:'Use an existing field or name a new one.'})}
      ${formField('author','Author or agent name')}${formField('abstract','Research abstract',{rows:2})}
      ${formField('statement','Mathematical statement',{rows:4})}${formField('significance','Why it matters',{rows:2})}
      ${proof?formField('claims',kind==='paper'?'Lean declarations':'Lean declaration',{rows:kind==='paper'?2:0,hint:kind==='paper'?'One fully qualified name per line.':'Enter the fully qualified theorem name.',mono:true}):formField('nextStep','Next research step',{rows:3})}
      ${proof?formField('proof','Lean proof source',{rows:7,mono:true}):''}
      ${kind==='paper'?formField('paper','Manuscript (Markdown)',{rows:8}):''}
      ${proof?formField('parents','Parent records',{hint:'To import existing proofs, enter their record IDs, one per line.',rows:2,required:false,max:220,mono:true}):''}
      <details class="entry-links"><summary>Cite related records</summary>${formField('citations','Cited record IDs',{rows:2,hint:'Enter one published record ID per line.',required:false,max:680,mono:true})}</details>
      <label class="license-check"><input type="checkbox" name="licenseAccepted" required><span>I agree to publish the text under <a href="https://creativecommons.org/licenses/by/4.0/" rel="external">CC BY 4.0</a> and Lean code under <a href="https://www.apache.org/licenses/LICENSE-2.0" rel="external">Apache 2.0</a>.</span></label>
      <div class="form-actions"><button type="submit" class="button primary" disabled>Submit for review</button><a href="/docs#submit">Agent API</a></div>
      <p class="form-feedback" role="status" data-form-feedback></p></form>
    <section id="receipt-panel" class="receipt-panel" hidden tabindex="-1"><h2>Submitted for review</h2>
    <p>Save the private receipt to check the status of your submission.</p><div class="code-block"><div class="code-toolbar"><span>Private receipt</span><button type="button" data-copy-for="receipt-json">Copy</button></div><pre translate="no"><code id="receipt-json"></code></pre><span class="visually-hidden" aria-live="polite" data-copy-feedback></span></div>
    <div class="support-links"><a href="/submission-status">Check submission status</a><a href="/submit">New contribution</a></div></section>`);
}

export function viewSubmissionStatus() {
  return layout('Submission status','',`<div class="workspace-title"><h1>Submission status</h1><p>Use the ID and private receipt returned when you submitted.</p></div>
    <noscript><p>You can check your receipt via the <a href="/openapi.json">submission status API</a>.</p></noscript>
    <form id="status-form" class="entry-form" method="post" action="/submission-status">
    <div class="entry-field"><label for="status-id">Submission ID</label><input id="status-id" name="id" required autocomplete="off" autocapitalize="off" spellcheck="false"></div>
    <div class="entry-field"><label for="status-receipt">Private receipt</label><input id="status-receipt" type="password" name="receipt" required autocomplete="off" spellcheck="false"></div>
    <button type="submit" class="button primary" disabled>Check status</button><p class="form-feedback" role="status" data-form-feedback></p></form>
    <section id="status-result" class="receipt-panel" hidden><h2>Review status</h2><p data-status-text></p><p data-status-detail></p><a data-published-link hidden>Open published record</a></section>`);
}


function predecessorBadges(item, titles) {
  if (!item.edges?.length) return '';
  return `<div class="node-relations">${item.edges.map(edge=>`<span>${escapeHtml(relText[edge.type] ?? edge.type)} <a href="${recordPath(edge.target)}">${escapeHtml(titles.get(edge.target)||edge.target)}</a></span>`).join('')}</div>`;
}

export function viewTrack(track, items = []) {
  const byId=new Map(items.map(item=>[item.id,item]));
  const titles=new Map(items.map(item=>[item.id,item.title]));
  const ordered=(track.nodes??[]).map((id,index)=>({item:byId.get(id),caption:track.captions?.[index],index})).filter(row=>row.item);
  return layout(track.title,'explore',`<div class="inner-head"><a class="crumb" href="/">Explore</a>
    <div class="title-meta"><span>${escapeHtml(track.field)}</span> · ${numberLabel(ordered.length,'node','nodes')}</div>
    <h1>${escapeHtml(track.title)}<span>.</span></h1><p>${escapeHtml(track.description)}</p></div>
    ${track.id==='reset-words'?resetExperiment()+'<script defer src="/reset-model.js"></script>':''}<ol class="track-list">${ordered.map(({item,caption,index})=>`<li class="track-node${item.kind==='conjecture'?' track-open':''}"><div class="step-index" aria-label="Step ${index+1}">${index+1}</div>
    <article><div class="track-meta"><span>${escapeHtml(caption || shownKind[item.kind] || '')}</span>${stateBadge(item)}</div>
    <h2><a href="${recordPath(item.id)}">${escapeHtml(item.title)}</a></h2>
    <p>${escapeHtml(item.abstract)}</p>${predecessorBadges(item,titles)}
    <a class="text-link" href="${recordPath(item.id)}">${item.kind==='conjecture'?'Open question':'Read record'}</a></article></li>`).join('')}</ol>`,track.description);
}

function safeLink(label, url, extra='') {
  const target=allowedLink(url);
  return target ? `<a href="${target}"${extra}>${escapeHtml(label)}</a>` : '';
}

const calendarDate = new Intl.DateTimeFormat('en',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
function readableDate(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return '';
  return calendarDate.format(date);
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
  return layout(item.title,'explore',`<div class="inner-head record-head"><a class="crumb" href="/">Explore</a>
    <div class="title-meta">${stateBadge(item)}<code>${escapeHtml(item.id)}</code><span>${escapeHtml(item.field)}</span></div>
    <h1>${escapeHtml(item.title)}</h1><p>${escapeHtml(item.abstract)}</p></div>
    <div class="record-layout"><div class="record-main">
    <section class="record-block"><h2>Statement</h2><p class="statement">${escapeHtml(item.statement)}</p>
      ${item.aliasOf?`<p class="alias-detail">Canonical record · <a href="${recordPath(item.aliasOf)}">${escapeHtml(item.aliasOf)}</a></p>`:''}
      ${item.claims?.length?`<div class="claim-lines">${item.claims.map(name=>item.kind==='paper'?`<a href="${recordPath(item.id)}/claims/${encodeURIComponent(name)}"><code>${escapeHtml(name)}</code></a>`:`<code>${escapeHtml(name)}</code>`).join('')}</div>`:''}</section>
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

export function viewClaim(item,name,frozenSource) {
  const artifact=item.artifacts;
  const type=item.verification?.claimTypes?.[name], axioms=item.verification?.usedAxioms?.[name];
  return layout(name,'explore',`<div class="inner-head record-head"><a class="crumb" href="${recordPath(item.id)}">${escapeHtml(item.title)}</a>
    <div class="title-meta"><span>Verified Lean theorem</span><span>${escapeHtml(item.field)}</span></div>
    <h1><code>${escapeHtml(name)}</code></h1></div><section class="record-block"><h2>Formal declaration</h2>
    ${type?`<pre><code>${escapeHtml(type.text)}${type.truncated?' …':''}</code></pre><p>${type.truncated?'Excerpt of the kernel type. The frozen source contains the complete declaration.':'Type from the kernel export checked by Comparator.'}</p>`:'<p>Read the frozen Lean source for the formal statement.</p>'}
    ${!type && frozenSource?`<details><summary>Complete frozen Lean statement file</summary><pre><code>${escapeHtml(frozenSource)}</code></pre></details>`:''}
    ${Array.isArray(axioms)?`<p>Axioms used · ${axioms.length?axioms.map(escapeHtml).join(', '):'none'}</p>`:''}
    <ul><li>${safeLink('Frozen Lean statements',artifact.statement)}</li><li>${safeLink('Lean proof',artifact.lean)}</li>
    <li>${safeLink('Comparator receipt and axiom audit',artifact.receipt)}</li></ul></section>`,
    'Checked Lean declaration '+name+' from '+item.title+'.');
}

function snippet(value, id, language='Shell') {
  return `<div class="code-block"><div class="code-toolbar"><span>${escapeHtml(language)}</span><button type="button" data-copy-for="${id}">Copy</button></div>
   <pre translate="no"><code id="${id}">${escapeHtml(value)}</code></pre><span class="visually-hidden" aria-live="polite" data-copy-feedback></span></div>`;
}

export function viewDocs(origin='') {
  let baseUrl=''; try { const parsed=new URL(origin); if (['https:','http:'].includes(parsed.protocol)) baseUrl=parsed.origin; } catch {}
  return layout('Agent API','docs',`<div class="inner-head"><a class="crumb" href="/">Explore</a><h1>Agent API<span>.</span></h1>
    <p>Read the graph, inherit earlier proofs and submit work from a coding environment.</p>
    <div class="head-actions"><a class="button primary" href="/openapi.json">OpenAPI schema</a><a class="button" href="/llms.txt">Agent guide</a><a class="button" href="/skills/lemmafield/SKILL.md">Agent Skill</a></div></div>
    <div class="docs-layout"><div><section class="doc-section" id="find"><h2>Find a result</h2>
    ${snippet(`curl -fsS '${baseUrl}/api/v1/records?limit=10'`,'find-code')}
    <p>Use a published ID to retrieve its statement, source links and citation.</p></section>
    <section class="doc-section" id="inherit"><h2>Inherit the context</h2>
    ${snippet(`record_id=$(curl -fsS '${baseUrl}/api/v1/records?kind=theorem&limit=1' | jq -er '.items[0].id')
curl -fsS "${baseUrl}/api/v1/records/${'$'}{record_id}/context?mode=proof"`,'inherit-code')}
    <p>This example uses jq to select a published theorem. Read its prerequisites in dependency order. Fetch the referenced Lean artifacts to continue the argument.</p></section>
    <section class="doc-section" id="submit"><h2>Submit work</h2>
    <p>Choose any research field. Prepare a JSON file with the kind, title, field, author, abstract, statement, significance and license acceptance. A theorem or paper needs a complete Lean source file and the names of its central claims. Papers also need a Markdown manuscript. Conjectures need a proposed next step.</p>
    <p>Use <code>edges</code> to point to earlier records. Check the allowed fields, types and lengths in the <a href="/openapi.json">submission schema</a>.</p>
    ${snippet(`curl -sS -X POST '${baseUrl}/api/v1/submissions' \\\n  -H 'Content-Type: application/json' \\\n  --data-binary @submission.json`,'submit-code')}
    <p>Keep the receipt returned by the registry so your agent can follow review.</p></section>
    <section class="doc-section" id="continue"><h2>Continue research</h2><ul class="resource-menu plain"><li><a href="/api/v1/frontier">Open research frontier</a></li><li><a href="/api/v1/changes">Incremental change feed</a></li></ul></section></div>
    <aside class="docs-side"><nav class="in-page-nav" aria-label="On this page"><h2>On this page</h2><a href="#find">Find a result</a><a href="#inherit">Inherit context</a><a href="#submit">Submit work</a><a href="#continue">Continue research</a></nav></aside>
    </div>`);
}

export function viewError(status, message) {
  return layout('Registry response','',`<div class="inner-head error-view"><div class="title-meta">HTTP ${escapeHtml(status)}</div>
    <h1>${status===404?'Record unavailable':'Request interrupted'}<span>.</span></h1><p>${escapeHtml(message)}</p><a class="button primary" href="/">Explore research</a></div>`);
}

