import {many, one, missing, response} from './http.js';
import {escapeHtml} from './views.js';

const production = 'https://lemma-field.moistswan1.chatgpt.site';
const xmlType = 'application/xml; charset=utf-8';
const xmlHeader = '<?xml version="1.0" encoding="UTF-8"?>\n';
const namespace = 'http://www.sitemaps.org/schemas/sitemap/0.9';
// A publication has at most 24 claims. Even a shard of all papers fits both sitemap limits.
export const shardSize = 512;
const shardGroupSize = 50000;
const xmlEntry = (tag, loc) => '<'+tag+'><loc>'+escapeHtml(loc)+'</loc></'+tag+'>';
const indexBounds = n => Number.isSafeInteger(n) && n > 0 && Number.isSafeInteger(n * shardSize);

export function publicOrigin(env) {
  if (!env.PUBLIC_ORIGIN) return production;
  const url = new URL(env.PUBLIC_ORIGIN);
  const local = ['127.0.0.1','localhost','[::1]'].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== 'https:' && !(local && url.protocol === 'http:')))
    throw new Error('Invalid registry public origin');
  return url.origin;
}
export const claimPath = (id,name) => '/records/'+id+'/claims/'+encodeURIComponent(name);
const pagePath = item => '/records/'+(item.aliasOf ?? item.id);

export function entity(origin,item,claim) {
  const url = origin+(claim ? claimPath(item.id,claim) : '/records/'+item.id);
  const genre = claim ? 'Verified theorem' : item.kind === 'conjecture' ?
    (item.status === 'resolved' ? 'Resolved conjecture' : 'Open conjecture') :
    item.kind === 'paper' ? 'Paper with verified Lean claims' : 'Verified theorem';
  const ids = claim ? [claim] : (item.claims ?? []);
  const data = {
    '@context':'https://schema.org', '@type':item.kind === 'paper' && !claim ? 'ScholarlyArticle' : 'CreativeWork',
    '@id':url, url, name:claim || item.title, genre, identifier:[claim ? item.id+'#'+claim : item.id,...ids],
    about:{'@type':'Thing',name:item.field}, datePublished:item.published,
    author:{'@type':'Thing',name:item.author}, keywords:item.tags ?? [],
    description:claim ? 'Lean declaration '+claim+' in '+item.title : item.abstract,
    encoding:[],
  };
  if (!claim) data.text=item.statement;
  if (item.aliasOf) data.exampleOfWork={'@id':origin+pagePath(item)};
  if (claim) {
    data.isPartOf={'@id':origin+pagePath(item)};
    const type=item.verification?.claimTypes?.[claim];
    if (type) data.text=type.text+(type.truncated?' …':'');
    data.abstract=item.abstract;
    const axioms=item.verification?.usedAxioms?.[claim];
    if (Array.isArray(axioms)) data.additionalProperty={'@type':'PropertyValue',name:'Lean axioms used',value:JSON.stringify(axioms)};
  }
  if (item.kind === 'paper' && !claim)
    data.hasPart=ids.map(name=>({'@id':origin+claimPath(item.id,name),name}));
  if (item.license?.text === 'CC-BY-4.0') data.license='https://creativecommons.org/licenses/by/4.0/';
  if (item.verification && item.artifacts) {
    data.encoding.push({'@type':'MediaObject',name:'Verified Lean source',contentUrl:origin+item.artifacts.lean,
      encodingFormat:'text/plain',sha256:item.proofHash,license:'https://www.apache.org/licenses/LICENSE-2.0'});
    data.subjectOf={'@type':'DigitalDocument',name:'Comparator verification receipt and axiom audit',url:origin+item.artifacts.receipt};
  }
  if (item.paper) data.encoding.push({'@type':'MediaObject',name:'Manuscript',contentUrl:origin+item.paper,encodingFormat:'text/markdown'});
  if (!data.encoding.length) delete data.encoding;
  const citations=[...new Set((item.edges ?? []).filter(e=>['cites','kernel_uses'].includes(e.type)).map(e=>e.target))];
  if (citations.length) data.citation=citations.map(id=>({'@id':origin+'/records/'+id}));
  return data;
}

export function discoveryPage(markup,canonical,{metadata,document,noindex,verification}={}) {
  let head='<link rel="canonical" href="'+escapeHtml(canonical)+'">';
  const links=['<'+canonical+'>; rel="canonical"'];
  if (metadata) {
    head+='<link rel="alternate" type="application/ld+json" href="'+escapeHtml(metadata)+'">';
    links.push('<'+metadata+'>; rel="alternate"; type="application/ld+json"');
  }
  if (document) {
    const safe=JSON.stringify(document).replace(/[<>&\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
    head+='<script type="application/ld+json">'+safe+'</script>';
  }
  if (verification && /^[A-Za-z0-9_-]{8,200}$/.test(verification))
    head+='<meta name="google-site-verification" content="'+verification+'">';
  if (noindex) head+='<meta name="robots" content="noindex,follow">';
  return response(markup.replace('</head>',()=>head+'</head>'),'text/html; charset=utf-8',200,
    {Link:links.join(', '),...(noindex?{'X-Robots-Tag':'noindex, follow'}:{})});
}

export function metadataResponse(origin,item,claim) {
  const data=entity(origin,item,claim);
  return response(JSON.stringify(data),'application/ld+json; charset=utf-8',200,
    {'Access-Control-Allow-Origin':'*',Link:'<'+(item.aliasOf ? origin+pagePath(item) : data.url)+'>; rel="canonical"'});
}
function sitemap(tag,body) {
  return response(xmlHeader+'<'+tag+' xmlns="'+namespace+'">'+body+'</'+tag+'>',xmlType,200,
    {'Cache-Control':'public, max-age=0, must-revalidate'});
}
export async function serveSitemap(db,origin,path) {
  if (path === '/sitemaps/pages.xml')
    return sitemap('urlset',['/','/fields','/docs'].map(p=>xmlEntry('url',origin+p)).join(''));
  const shard=path.match(/^\/sitemaps\/records-([1-9]\d{0,12})\.xml$/);
  if (shard) {
    const index=Number(shard[1]);
    if (!indexBounds(index)) missing();
    const rows=await many(db,`SELECT id, kind, CASE WHEN kind='paper' THEN json_extract(details,'$.claims') END AS claims
      FROM catalog WHERE is_alias=0 AND seq BETWEEN ? AND ? ORDER BY seq`,(index-1)*shardSize+1,index*shardSize);
    if (!rows.length) {
      const max=await one(db,'SELECT MAX(seq) AS n FROM catalog');
      if (!max.n || index>Math.ceil(max.n/shardSize)) missing();
    }
    const entries=[];
    for (const row of rows) {
      entries.push(xmlEntry('url',origin+'/records/'+row.id));
      for (const name of JSON.parse(row.claims ?? '[]')) entries.push(xmlEntry('url',origin+claimPath(row.id,name)));
    }
    return sitemap('urlset',entries.join(''));
  }
  // robots.txt advertises each root index separately if there are over 49,999 shards.
  const group=path === '/sitemap.xml' ? 1 : Number(path.match(/^\/sitemaps\/index-([1-9]\d{0,9})\.xml$/)?.[1]);
  if (!group || (group===1 && path!=='/sitemap.xml')) missing();
  const max=await one(db,'SELECT MAX(seq) AS n FROM catalog');
  const total=Math.ceil((max.n ?? 0)/shardSize), start=(group-1)*(shardGroupSize-1)+1;
  if (group>1 && start>total) missing();
  let links=group===1?xmlEntry('sitemap',origin+'/sitemaps/pages.xml'):'';
  for(let n=start;n<=Math.min(total,start+shardGroupSize-2);n++) links+=xmlEntry('sitemap',origin+'/sitemaps/records-'+n+'.xml');
  return sitemap('sitemapindex',links);
}
export async function robots(db,origin) {
  const max=await one(db,'SELECT MAX(seq) AS n FROM catalog');
  const groups=Math.max(1,Math.ceil((max.n ?? 0)/(shardSize*(shardGroupSize-1))));
  const lines=['User-agent: *','Allow: /','Disallow: /api/v1/ops/','Disallow: /api/v1/submissions','Disallow: /submission-status'];
  for(let n=1;n<=groups;n++) lines.push('Sitemap: '+origin+(n===1?'/sitemap.xml':'/sitemaps/index-'+n+'.xml'));
  return lines.join('\n')+'\n';
}
