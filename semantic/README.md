# Certified structural classes

Lemmafield indexes the elaborated types of approved Lean declarations. It uses the paper’s separation of candidate retrieval from independent proof certification. The implemented fragment covers alpha renaming, legal dependent binder permutations, equality symmetry at conclusion leaves, and reassociation and permutation of conjunctions in the conclusion. [Leßmann et al., 2026](https://arxiv.org/abs/2611.29603)

## Run and replay

Run these commands from the project root using Node 22 and the pinned Lean 4.35.0 release. The source input for the operator is a frozen, separately reviewed challenge compiled in an isolated worker.

```sh
node semantic/compute.mjs seed/Challenge.lean Lemmafield.Euclid.gcd_reduction
node --test semantic/tests/index.test.mjs
```

Each result has a SHA-256 lookup key, the complete canonical serialization, the Lean declaration name, a witness for the two directions of the equivalence, and a certificate identifying the source and compiler. The replay command reads one complete index row from standard input and checks its witness and normal form against the pinned challenge.

```sh
node -p 'JSON.stringify(require("./semantic/seed-index.json").declarations["Lemmafield.Euclid.gcd_reduction"])' |
  node semantic/compute.mjs --replay seed/Challenge.lean
```

## Algorithm

1. In a fresh compilation directory, Lean reads the declaration’s closed type. Bound variables use de Bruijn indices. Universe parameters retain their positions. The expression encoding preserves constant names, universe applications, literals, let-bindings and projections.
2. Build a dependency DAG for the outer telescope. Refine binder classes by distinguishing each vertex against an unordered serialization of domain and conclusion occurrences. Traverse only topological orderings. Break remaining ties by lexical minimization over a bounded backtracking search. Canonicalize equality orientations and flatten and sort conjunction leaves while retaining repetitions.
3. Lean constructs a term of type `Original ↔ Normal`. Forward transport applies a hypothesis at its original telescope positions, projects conjunctions, uses equality symmetry where required, then reassembles the canonical conclusion. Reverse transport reconstructs the original tree. The synchronous Lean kernel checks the constructed term. The implementation reads the original declaration’s type throughout this step. Synthetic tests use axioms as inputs to make independence from their proofs testable.
4. Serialize the resulting **kernel-checked canonical type**. Store a B-tree index over its profile version and SHA-256. Compare the complete serialized types inside a hash bucket. If both checked types match, their two witnesses compose through the common normal form using `Iff.trans` and `Iff.symm`. Each source keeps its own citation.
5. Names from `Init` bind to the pinned Lean revision. A locally defined function additionally binds to the frozen source and the closure of compiled, safe local definitions used by the type. The closure includes each definition’s name, universe arity, type and body. Unknown declaration kinds and foreign libraries currently leave the record outside this structural index.

Candidate lookup takes logarithmic index search plus exact comparison within the matching bucket. Certificate construction is an offline publication cost. In the worst case, the search explores permutations of indistinguishable binders. The cap is 4,096 search states and four million expression-visit units per declaration. The implementation also bounds the telescope, leaf count, serialized AST and canonical size. Budget exhaustion returns a null index for that declaration, preserving its independent citation. A missing match leaves equivalence undecided. In particular, this fragment does not implement the paper’s full rewrite set or a general logical-equivalence oracle.

The two frozen Euclidean-reduction declarations in `seed-index.json` have identical canonical types and independently replayable witnesses. The automata declarations have three distinct types. Tests also cover a forced hash collision, misplaced dependent binders, textually different conjunction trees, shadowed variables, changed hypotheses and a change in the meaning of a same-named local definition.
