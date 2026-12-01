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

Two independently compiled files can also supply a direct proof of equivalence.

```sh
node semantic/compute.mjs --compare \
  semantic/tests/PortableLeft.lean LFBridge.forward \
  semantic/tests/PortableRight.lean LFBridge.reverse
```

This pair has different source hashes, three shared safe definitions and the same v2 key. The command imports the left file in a fresh environment, reconstructs the right proposition from its extracted expression and re-encodes it for an exact round-trip check. It checks both closures and both normal forms in that environment. Lean then checks a fresh theorem of type `Left ↔ Right` built with `Iff.trans` and `Iff.symm`. A response with `matched: false` leaves equivalence undecided.

## Algorithm

1. In a fresh compilation directory, Lean reads the declaration’s closed type. Bound variables use de Bruijn indices. Universe parameters retain their positions. The expression encoding preserves constant names, universe applications, literals, let-bindings and projections.
2. Build a dependency DAG for the outer telescope. Refine binder classes by distinguishing each vertex against an unordered serialization of domain and conclusion occurrences. Traverse only topological orderings. Break remaining ties by lexical minimization over a bounded backtracking search. Canonicalize equality orientations and flatten and sort conjunction leaves while retaining repetitions.
3. Lean constructs a term of type `Original ↔ Normal`. Forward transport applies a hypothesis at its original telescope positions, projects conjunctions, uses equality symmetry where required, then reassembles the canonical conclusion. Reverse transport reconstructs the original tree. The synchronous Lean kernel checks the constructed term. The implementation reads the original declaration’s type throughout this step. Synthetic tests use axioms as inputs to make independence from their proofs testable.
4. Serialize the resulting **kernel-checked canonical type**. Store a B-tree index over its profile version and SHA-256. Compare the complete serialized types inside a hash bucket. If both checked types match, their two witnesses compose through the common normal form using `Iff.trans` and `Iff.symm`. Each source keeps its own citation.
5. In `lf-struct-v2`, traverse the constants and projection structures in the statement, then the type and value of every reachable local definition. Deduplicate visits by the full Lean name and sort the local entries by name. Every entry encodes the name, positional universe arity, safety class, kernel reduction hints, complete type and body. The v2 key contains the full sorted array alongside the pinned compiler, statement universe arity and canonical expression. Both the bucket hash and the display-only scope digest may collide. Exact comparison still distinguishes two different bodies.
6. Provenance uses a separate SHA-256 of all bytes of the source. Compilation may erase comments, pretty-printing, binder names and declaration order while preserving the complete reachable closure. Every matching source keeps its own certificate. Local renames, private compiler-generated names or a different representation of an extensionally equal function can produce distinct keys.

V2 trusts external constants owned by modules under `Init` from the pinned toolchain. It rejects unsafe declarations and unapproved primitive axioms at the boundary. The worker compiles in a fresh directory. For inherited submissions the judge supplies `LEMMAFIELD_REVIEWED_LIB`, the absolute directory containing compiled parents from its independent challenge build. The pinned library has priority over that directory. The indexer constructs its own search path and ignores ambient `LEAN_PATH`. A child whose statement uses only `Init` can receive a certificate even when its proof invokes a parent theorem.

The indexed declaration itself must belong to the frozen challenge module. Local opaque constants, axioms, inductives, recursors and unsafe or partial definitions withhold an index when referenced in a statement. A statement reference owned by another module also withholds an index, including a parent `FieldDeps.D…` declaration reached through a local alias. The tests compile a real parent module and exercise its type, projection, transitive use and proof-only use through the CLI. Logical publication still uses the separate proof comparator and axiom audit.

Candidate lookup takes logarithmic index search plus exact comparison within the matching bucket. Certificate construction is an offline publication cost. In the worst case, the search explores permutations of indistinguishable binders. The cap is 4,096 search states and four million expression-visit units per declaration. V2 additionally permits at most 4,096 distinct referenced constants, 64 local definitions, 12,000 expression nodes per encoding and 48,000 bytes per complete key. Budget exhaustion leaves the declaration independently citable with a null structural index. The implemented rewrite set is the fragment described above.

## Historical certificates

`seed-index-v1.json` preserves the original five seed entries. Replay selects the historical profile from the entry and checks the frozen source, compiler, witness and exact key. The v1 layout uses the source digest for local definitions. `seed-index.json` contains the five independently regenerated v2 entries.

An operator with the frozen challenge and a v1 entry can produce migration evidence in one fresh compilation directory.

```sh
node -p 'JSON.stringify(require("./semantic/seed-index-v1.json").declarations["Lemmafield.Automata.run_append"])' |
  node semantic/compute.mjs --migrate-v1 seed/Challenge.lean
```

The command replays the archived certificate, checks its source digest and constructs a fresh v2 witness. Its output includes `previous` and `current`. Persist the current row alongside the archived row, keyed by profile, record and declaration. A null current row preserves the historical entry as the only available profile. Class lookup is always version-specific. Existing citations retain their record IDs.
