const automata = 'Automata theory';
const number = 'Number theory';
const graph = 'Automata and reset words';
const arxiv = 'https://arxiv.org/abs/2508.15655';
const survey = [{ title: 'Volkov · Synchronization of finite automata', url: 'https://doi.org/10.4213/rm10005e' }];
const mathSource = [{ title: 'Lean core · Nat.gcd_rec', url: 'https://github.com/leanprover/lean4/blob/v4.35.0/src/Init/Data/Nat/Gcd.lean' }];

export const fields = [automata, number, 'Algebra', 'Analysis', 'Combinatorics', 'Geometry', 'Logic & foundations', 'Probability', 'Other'];

const founding = {
  author: 'Lemmafield reference library', origin: 'reference', published: '2026-12-01T00:00:00Z',
  license: { lean: 'Apache-2.0', text: 'CC-BY-4.0' },
};

export const base = [
  {
    id: 'lf-t-0001', kind: 'theorem', title: 'Concatenating words composes their actions',
    field: automata, name: 'Lemmafield.Automata.run_append', abstract: 'Running two words back to back is equivalent to composing their state transitions.',
    statement: 'For a transition function step, state q and words u and v, the action of u ++ v on q equals the action of v on the state reached after u.',
    significance: 'Use this lemma to replace a long reset program with smaller pieces and reason about each piece independently.',
    sources: survey, edges: [], tags: ['word action', 'finite automata', 'concatenation'],
  },
  {
    id: 'lf-t-0002', kind: 'theorem', title: 'A merging word can absorb another state',
    field: automata, name: 'Lemmafield.Automata.extend_merge', abstract: 'Extend a partial reset word by merging the next state with the current common image.',
    statement: 'If all states in a list merge with an anchor after u, and v merges the image of a new state with the image of that anchor, then u ++ v merges the enlarged list.',
    significance: 'This turns global synchronization into a sequence of smaller merge steps and isolates where word lengths must be accounted for.',
    sources: survey, edges: [{ type: 'depends_on', target: 'lf-t-0001' }], tags: ['reset word', 'merging', 'rank reduction'],
  },
  {
    id: 'lf-t-0003', kind: 'theorem', title: 'Pairwise mergeability implies synchronization',
    field: automata, name: 'Lemmafield.Automata.synchronize_list', abstract: 'If every pair can be merged, a common word merges any finite list of states.',
    statement: 'If for every pair p, r there exists a word sending p and r to the same state, then for any finite list of states there is one word sending its members to the image of an anchor.',
    significance: 'The proof constructs a reset word and reduces the existence question to pairwise reachability. Its induction does not supply a sharp upper bound on word length.',
    sources: survey, edges: [{ type: 'depends_on', target: 'lf-t-0002' }], tags: ['pair automaton', 'synchronizing', 'reset word'],
  },
  {
    id: 'lf-t-0004', kind: 'theorem', title: 'Euclidean reduction preserves the GCD',
    field: number, name: 'Lemmafield.Euclid.gcd_reduction', abstract: 'Taking a remainder preserves the greatest common divisor of the pair.',
    statement: 'Nat.gcd m n = Nat.gcd (n % m) m', equation: 'Nat.gcd m n = Nat.gcd (n % m) m',
    significance: 'This is the invariant behind Euclid’s algorithm. It allows a GCD goal to be rewritten as a smaller one when the divisor is positive.',
    sources: mathSource, edges: [], tags: ['arithmetic', 'remainder', 'invariant'],
  },
  {
    id: 'lf-t-0005', kind: 'theorem', title: 'Euclidean reduction, reverse orientation',
    field: number, name: 'Lemmafield.Euclid.gcd_reduction_reverse', abstract: 'A certified alternate signature of the Euclidean reduction lemma.',
    statement: 'Nat.gcd (n % m) m = Nat.gcd m n', equation: 'Nat.gcd (n % m) m = Nat.gcd m n',
    significance: 'An alternate orientation for proof search and a reference example of certified semantic deduplication.',
    sources: mathSource, aliasOf: 'lf-t-0004', edges: [
      { type: 'depends_on', target: 'lf-t-0004' },
      { type: 'equivalent_to', target: 'lf-t-0004', certificate: 'Lemmafield.Euclid.gcd_orientations' },
    ], tags: ['arithmetic', 'equivalence', 'remainder'],
  },
  {
    id: 'lf-c-0001', kind: 'conjecture', title: 'Černý conjecture',
    field: automata, abstract: 'Can every synchronizing n-state automaton be reset in at most (n − 1)² steps?',
    statement: 'Let A be a complete deterministic finite automaton with n ≥ 1 states. If A admits a reset word, then it admits a reset word of length at most (n − 1)².',
    significance: 'The existence criterion is understood. The remaining general question is a sharp quantitative bound on the shortest reset sequence.',
    nextStep: 'Start from the pairwise-merging construction and track the cost of each appended word. Try a bound for a named subclass and test it on slowly synchronizing examples before proposing a general result.',
    sources: [...survey,{ title: 'Volkov · Results on the Černý conjecture', url: arxiv }],
    edges: [{ type: 'builds_on', target: 'lf-t-0003' }], tags: ['cerny', 'černý', 'reset threshold', 'open problem'],
  },
].map(item => ({...founding, ...item}));

export const tracks = [
  {
    id: 'reset-words', title: graph, field: automata,
    description: 'Start with word actions, build a reset sequence, then investigate how short it can be.',
    nodes: ['lf-t-0001', 'lf-t-0002', 'lf-t-0003', 'lf-c-0001'],
    captions: ['Compose word actions', 'Merge one more state', 'Synchronize any finite set', 'Bound the reset length'],
  },
  {
    id: 'euclidean-reduction', title: 'Euclidean reduction', field: number,
    description: 'Follow an algorithmic invariant and its certified alternate orientation.',
    nodes: ['lf-t-0004', 'lf-t-0005'], captions: ['Reduce a GCD', 'Compare both orientations'],
  },
];

export const equivalencePaper = {
  title: 'Hashing Theorems Modulo Rewrites and Binder Permutation Enables Equivalence Search over 200k Mathlib Theorems',
  url: 'https://arxiv.org/abs/2611.29603',
  authors: 'Samuel Leßmann, Simon Henniger, Gabriel Poesia, Nada Amin',
};

export const axioms = ['propext', 'Quot.sound', 'Classical.choice'];
export const leanVersion = 'leanprover/lean4:v4.35.0';
export const edgeTypes = ['depends_on','builds_on','cites','addresses','resolves','equivalent_to'];
