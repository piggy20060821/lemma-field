// The only accepted canonical expression comes back from the kernel-checked transport in Extract.lean.
import {createHash} from 'node:crypto';

export const legacyVersion = 'lf-struct-v1';
export const version = 'lf-struct-v2';
export const compiler = 'lean4:4.35.0:eb6cafb7290e8bd5f2937522d8d804f58f02bafc';
const LIMIT = Object.freeze({binders:32, leaves:128, states:4096, work:4_000_000, canonicalBytes:48000});
const sha256 = text => createHash('sha256').update(text).digest('hex');
const string = JSON.stringify;
const compare = (a,b) => a < b ? -1 : a > b ? 1 : 0;

class LimitReached extends Error {}

function isHead(term, name, arity) {
  return term[0] === 'a' && term[1]?.[0] === 'c' && term[1][1] === name && term.length === arity + 2;
}

// Resolve only free references into the outer telescope. Nested locals retain de Bruijn indices.
function resolve(term, visible, depth, refs, tick) {
  tick();
  const visit = (expression, d = depth) => resolve(expression, visible, d, refs, tick);
  switch (term[0]) {
    case 'b': {
      const i = term[1];
      if (i < depth) return term;
      const idx = visible - 1 - (i - depth);
      if (!Number.isInteger(idx) || idx < 0) throw new TypeError('open expression');
      refs.add(idx);
      return ['ref', idx];
    }
    case 'a': return ['a', ...term.slice(1).map(node => visit(node))];
    case 'f': case 'l': return [term[0], visit(term[1]), visit(term[2], depth + 1)];
    case 'let': return ['let', visit(term[1]), visit(term[2]), visit(term[3], depth + 1)];
    case 'p': return ['p', term[1], term[2], visit(term[3])];
    case 's': case 'c': case 'nat': case 'str': return term;
    default: throw new TypeError('unknown Lean expression tag');
  }
}

function splitAnd(term, leaves) {
  if (isHead(term, 'And', 2)) {
    splitAnd(term[2], leaves);
    splitAnd(term[3], leaves);
  } else {
    if (leaves.length >= LIMIT.leaves) throw new LimitReached();
    leaves.push(term);
  }
}

function bindersOf(expr, tick) {
  const domains = [], needs = [], leaves = [];
  while (expr[0] === 'f') {
    if (domains.length >= LIMIT.binders) throw new LimitReached();
    const refs = new Set();
    domains.push(resolve(expr[1], domains.length, 0, refs, tick));
    needs.push(refs);
    expr = expr[2];
  }
  splitAnd(resolve(expr, domains.length, 0, new Set(), tick), leaves);
  return {domains, needs, leaves};
}

function colored(term, labels, tick) {
  tick();
  if (!Array.isArray(term)) return term;
  if (term[0] === 'ref') return ['ref',labels[term[1]]];
  return term.map(value => colored(value, labels, tick));
}

function normalizedLeaves(leaves, labels, tick) {
  return leaves.map((leaf, source) => {
    let data = colored(leaf, labels, tick), flip = false;
    if (isHead(data,'Eq',3) && compare(string(data[3]),string(data[4])) > 0) {
      [data[3],data[4]] = [data[4],data[3]];
      flip = true;
    }
    return {encoding:string(data), source, flip};
  }).sort((a,b) => compare(a.encoding,b.encoding));
}

function distinguish(domains, leaves, tick) {
  let colors = Array(domains.length).fill(0);
  // Color each vertex by placing one distinguished mark in an otherwise invariant serialization.
  // Previous colors refine the partition monotonically. Full signatures decide ties.
  for (let round=0; round<domains.length; round++) {
    const signatures = colors.map((previous, vertex) => {
      const labels = colors.map((c,i) => i===vertex ? -1 : c);
      const types = domains.map((domain,i) => string([labels[i],colored(domain,labels,tick)])).sort();
      const conclusions = normalizedLeaves(leaves,labels,tick).map(x => x.encoding);
      return string([previous,types,conclusions]);
    });
    const classes = [...new Set(signatures)].sort();
    const ranks = new Map(classes.map((signature,i) => [signature,i]));
    const updated = signatures.map(s => ranks.get(s));
    if (new Set(colors).size === classes.length) return updated;
    colors = updated;
  }
  return colors;
}

/**
 * Returns a *proposed* witness. No output from this function alone authorizes an equivalence.
 * Input is the JSON projection of a closed Lean Expr from Extract.lean.
 */
export function planDeclaration({name, expr}, limits = LIMIT) {
  let work = 0, states = 0;
  const tick = () => { if (++work > (limits.work ?? LIMIT.work)) throw new LimitReached(); };
  try {
    const {domains,needs,leaves} = bindersOf(expr,tick);
    const colors = distinguish(domains,leaves,tick);
    const used = new Set(), order = [], positions = Array(domains.length);
    let best = null, bestCode;
    const visit = () => {
      if (++states > (limits.states ?? LIMIT.states)) throw new LimitReached();
      if (order.length === domains.length) {
        const normalized = normalizedLeaves(leaves,positions,tick);
        const code = string([order.map(i => colored(domains[i],positions,tick)), normalized.map(x => x.encoding)]);
        if (bestCode===undefined || compare(code,bestCode)<0) {
          bestCode=code;
          best = {name,order:[...order],leaves:normalized.map(({source,flip})=>({source,flip}))};
        }
        return;
      }
      let minimum=Infinity, possible=[];
      for (let i=0; i<domains.length; i++) {
        if (used.has(i) || colors[i]>minimum || [...needs[i]].some(d => !used.has(d))) continue;
        if (colors[i]<minimum) { minimum=colors[i]; possible=[]; }
        possible.push(i);
      }
      for (const i of possible) {
        positions[i]=order.length;
        used.add(i);
        order.push(i);
        visit();
        order.pop();
        used.delete(i);
      }
    };
    visit();
    return best;
  } catch (err) {
    if (err instanceof LimitReached) return null;
    throw err;
  }
}

/**
 * Trusted worker only. canonicalExpr must be returned by synchronous Lean kernel certification.
 * A hash hit is tested against the entire versioned byte string.
 */
export function indexDeclaration({input, witness, canonicalExpr, challengeSha256, profile=version}) {
  if (!input || !witness || !canonicalExpr) return null;
  if (!/^[0-9a-f]{64}$/.test(challengeSha256)) throw new TypeError('challenge SHA-256 required');
  if (!Array.isArray(input.localDefinitions) || input.coreOnly !== (input.localDefinitions.length === 0))
    throw new TypeError('invalid trusted constant closure');
  if (profile !== version && profile !== legacyVersion) throw new TypeError('unknown structural profile');
  const base = compiler + ':Init';
  const closure = input.localDefinitions;
  // Scope is a display hint. V2 compares all compiled entries, even in a forced closure-digest collision.
  let scope = base;
  if (closure.length) {
    const prefix = profile === legacyVersion ? compiler + ':challenge:' + challengeSha256 : base;
    scope = prefix + ':defs:' + sha256(string(closure));
  }
  const canonical = profile === legacyVersion
    ? string([legacyVersion, scope, input.universes, canonicalExpr])
    : string([version, base, input.universes, canonicalExpr, closure]);
  if (Buffer.byteLength(canonical) > LIMIT.canonicalBytes) return null;
  return {
    version:profile, hash:sha256(canonical), canonical, name:input.name, scope,
    witness, certificate:{
      method:'lean-kernel-iff-to-normal-form', challengeSha256,
      sourceTypeSha256:sha256(string(input.expr)),
      // Each witness is independently replayable over the same frozen source.
      verifier:'semantic/compute.mjs', compiler,
    },
  };
}

export function sameClass(left,right) {
  return Boolean(left && right && (left.version===version || left.version===legacyVersion) && left.version===right.version &&
    typeof left.hash==='string' && /^[0-9a-f]{64}$/.test(left.hash) && left.hash===right.hash &&
    typeof left.canonical==='string' && left.canonical.length>0 && left.canonical===right.canonical);
}
