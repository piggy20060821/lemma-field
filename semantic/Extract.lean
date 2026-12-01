import Lean

/-! Structural indexing of trusted challenge statement types. The proof body of the indexed
declaration is never used by the transformations. Invoke through `compute.mjs`. -/

open Lean Meta

namespace Lemmafield.Structural

abbrev Encode := StateT Nat (Except String)

private def tick : Encode Unit := do
  let left ← get
  if left == 0 then throw "AST budget exhausted"
  set (left - 1)

/-- Round-trip check permits dotted names while preserving the distinction between Lean Names. -/
private def symbol (n : Name) : Encode Json := do
  let s := n.toString
  if s.toName != n then throw "unsupported Lean name"
  return toJson s

private partial def encodeLevel (params : List Name) (level : Level) : Encode Json := do
  tick
  match level with
  | .zero => return Json.arr #["0"]
  | .succ u => return Json.arr #["+", ← encodeLevel params u]
  | .max u v => return Json.arr #["max", ← encodeLevel params u, ← encodeLevel params v]
  | .imax u v => return Json.arr #["imax", ← encodeLevel params u, ← encodeLevel params v]
  | .param n =>
    let i := params.idxOf n
    if i >= params.length then throw "unbound universe parameter"
    return Json.arr #["u", toJson i]
  | .mvar _ => throw "unresolved universe"

private partial def encodeExpr (params : List Name) (e : Expr) : Encode Json := do
  tick
  match e with
  | .bvar i => return Json.arr #["b", toJson i]
  | .sort u => return Json.arr #["s", ← encodeLevel params u]
  | .const n us => return Json.arr #["c", ← symbol n, .arr (← us.toArray.mapM (encodeLevel params))]
  | .app .. =>
    return Json.arr ((#["a", ← encodeExpr params e.getAppFn] : Array Json) ++ (← e.getAppArgs.mapM (encodeExpr params)))
  | .forallE _ t b _ => return Json.arr #["f", ← encodeExpr params t, ← encodeExpr params b]
  | .lam _ t b _ => return Json.arr #["l", ← encodeExpr params t, ← encodeExpr params b]
  | .letE _ t v b _ => return Json.arr #["let", ← encodeExpr params t, ← encodeExpr params v, ← encodeExpr params b]
  | .lit (.natVal n) => return Json.arr #["nat", toJson (toString n)]
  | .lit (.strVal s) => return Json.arr #["str", toJson s]
  | .mdata _ b => encodeExpr params b
  | .proj n i b => return Json.arr #["p", ← symbol n, toJson i, ← encodeExpr params b]
  | .mvar _ | .fvar _ => throw "unresolved local in closed expression"

private def encoded (params : List Name) (e : Expr) : MetaM Json := do
  match (encodeExpr params e).run' 12000 with
  | .ok j => pure j
  | .error message => throwError "{message}"

private def readNat (j : Json) : Encode Nat := do
  let .ok n := j.getNat? | throw "expected a natural number"
  return n

private def readName (s : String) : Encode Name := do
  let n := s.toName
  unless n.toString == s do throw "ambiguous Lean name"
  return n

private partial def readLevel (params : List Name) (j : Json) : Encode Level := do
  tick
  match j with
  | .arr #[.str "0"] => return .zero
  | .arr #[.str "+", u] => return .succ (← readLevel params u)
  | .arr #[.str "max", u, v] => return .max (← readLevel params u) (← readLevel params v)
  | .arr #[.str "imax", u, v] => return .imax (← readLevel params u) (← readLevel params v)
  | .arr #[.str "u", i] =>
    let some n := params[← readNat i]? | throw "unknown universe parameter"
    return .param n
  | _ => throw "unsupported universe expression"

/-- Reconstruct the right-hand statement inside the shared compiled environment.
Binder names, binder presentation, metadata and let-dependency hints have no effect on the kernel type. -/
private partial def readExpr (params : List Name) (j : Json) : Encode Expr := do
  tick
  let read := readExpr params
  match j with
  | .arr #[.str "b", i] => return .bvar (← readNat i)
  | .arr #[.str "s", u] => return .sort (← readLevel params u)
  | .arr #[.str "c", .str s, .arr us] =>
    return .const (← readName s) (← us.mapM (readLevel params)).toList
  | .arr #[.str "f", t, b] => return .forallE .anonymous (← read t) (← read b) .default
  | .arr #[.str "l", t, b] => return .lam .anonymous (← read t) (← read b) .default
  | .arr #[.str "let", t, v, b] => return .letE .anonymous (← read t) (← read v) (← read b) false
  | .arr #[.str "nat", .str s] =>
    let some n := s.toNat? | throw "invalid natural literal"
    return .lit (.natVal n)
  | .arr #[.str "str", .str s] => return .lit (.strVal s)
  | .arr #[.str "p", .str s, i, b] => return .proj (← readName s) (← readNat i) (← read b)
  | .arr parts =>
    unless parts.size ≥ 3 && parts[0]? == some (.str "a") do throw "invalid application"
    let fn ← read parts[1]!
    return mkAppN fn (← (parts.extract 2 parts.size).mapM read)
  | _ => throw "unsupported expression"

structure LeafPlan where
  source : Nat
  flip : Bool
  deriving ToJson, FromJson, Inhabited

structure Witness where
  name : String
  order : Array Nat
  leaves : Array LeafPlan
  deriving ToJson, FromJson

private partial def leavesOf (e : Expr) : List Expr :=
  if e.isAppOfArity ``And 2 then leavesOf e.appFn!.appArg! ++ leavesOf e.appArg!
  else [e]

private partial def projectLeaves (e h : Expr) : MetaM (Array Expr) := do
  if !e.isAppOfArity ``And 2 then return #[h]
  let lhs ← projectLeaves e.appFn!.appArg! (← mkAppM ``And.left #[h])
  let rhs ← projectLeaves e.appArg! (← mkAppM ``And.right #[h])
  return lhs ++ rhs

private partial def rebuild (tree : Expr) (proofs : Array Expr) (i : Nat) : MetaM (Expr × Nat) := do
  if tree.isAppOfArity ``And 2 then
    let (left, j) ← rebuild tree.appFn!.appArg! proofs i
    let (right, k) ← rebuild tree.appArg! proofs j
    return (← mkAppM ``And.intro #[left, right], k)
  let some h := proofs[i]? | throwError "invalid leaf index"
  return (h, i + 1)

private def permutation (indices : Array Nat) (size : Nat) : Bool :=
  indices.size == size && indices.qsort (· < ·) == Array.range size

private def reversedEq (e : Expr) : MetaM Expr := do
  if !e.isAppOfArity ``Eq 3 then throwError "witness reversed a non-equality"
  return mkApp2 e.appFn!.appFn! e.appArg! e.appFn!.appArg!

/-- Construct both transports from telescope abstraction/application, projections, and symmetry. -/
private def buildTransport (original : Expr) (w : Witness) : MetaM (Expr × Expr) := do
  let (canonical, proof) ← forallTelescope original fun xs body => do
    let leaves := (leavesOf body).toArray
    unless permutation w.order xs.size && permutation (w.leaves.map (·.source)) leaves.size do
      throwError "witness is not a permutation"
    let ys := w.order.map fun idx => xs[idx]!
    let targetLeaves ← w.leaves.mapM fun item => do
      let leaf := leaves[item.source]!
      if item.flip then reversedEq leaf else pure leaf
    let targetBody := mkAndN targetLeaves.toList
    let target ← mkForallFVars ys targetBody
    let fwd ← withLocalDeclD `given original fun h => do
      let parts ← projectLeaves body (mkAppN h xs)
      let moved ← w.leaves.mapM fun item => do
        let part := parts[item.source]!
        if item.flip then mkAppM ``Eq.symm #[part] else pure part
      let out ← rebuild targetBody moved 0
      mkLambdaFVars #[h] (← mkLambdaFVars ys out.1)
    let bwd ← withLocalDeclD `given target fun h => do
      let parts ← projectLeaves targetBody (mkAppN h ys)
      let mut restored := Array.replicate parts.size h
      for item in w.leaves, hpart in parts do
        let part ← if item.flip then mkAppM ``Eq.symm #[hpart] else pure hpart
        restored := restored.set! item.source part
      let out ← rebuild body restored 0
      mkLambdaFVars #[h] (← mkLambdaFVars xs out.1)
    return (target, ← mkAppM ``Iff.intro #[fwd,bwd])
  return (← instantiateMVars canonical, ← instantiateMVars proof)

private def kernelCheck (declName : Name) (params : List Name) (type proof : Expr)
    (forbidden : Array Name) : MetaM Unit := do
  let used := proof.getUsedConstants
  if proof.hasFVar || proof.hasMVar || used.contains ``sorryAx || forbidden.any used.contains then
    throwError "certificate is not independent"
  let d : Declaration := .thmDecl {
    name := declName, levelParams := params, type, value := proof
  }
  -- Synchronous kernel check. Do not use asynchronous evaluation or the unchecked insertion API.
  match (← getEnv).addDeclCore 100000000 1024 d none (doCheck := true) with
  | .error _ => throwError "Lean kernel rejected transport"
  | .ok _ => pure ()

private def certify (ci : ConstantInfo) (w : Witness) : MetaM Json := do
  let (canonical, proof) ← buildTransport ci.type w
  kernelCheck (ci.name ++ `_lemmafield_transport) ci.levelParams (mkIff ci.type canonical) proof #[ci.name]
  return Json.mkObj [("name",toJson w.name),("canonicalExpr",← encoded ci.levelParams canonical)]

/-- Bind every non-system referent to its compiled kernel type and body, recursively.
For unfamiliar kinds of local declarations, withhold a structural index. -/
private def localDefinitions (mod : Name) (e : Expr) (portable : Bool) : MetaM (Array Json) := do
  let env ← getEnv
  let mut queue := e.getUsedConstants.toList
  let mut visited : NameSet := {}
  let mut definitions : Array (String × Json) := #[]
  let mut bytes := 0
  let mut referents := 0
  while let n :: more := queue do
    queue := more
    if visited.contains n then continue
    visited := visited.insert n
    if portable then
      referents := referents + 1
      unless referents ≤ 4096 do throwError "constant reference budget exhausted"
    let some idx := env.getModuleIdxFor? n | throwError "unknown constant origin"
    let owner := env.header.moduleNames[idx.toNat]!
    if (`Init).isPrefixOf owner then
      if portable then
        let ci ← getConstInfo n
        if ci.isUnsafe then throwError "unsafe pinned declaration"
        if ci matches .axiomInfo _ then
          unless #[``propext, ``Classical.choice, ``Quot.sound].contains n do
            throwError "unsupported primitive axiom"
      continue
    unless owner == mod do throwError "unversioned module"
    unless definitions.size < 64 do throwError "local environment budget exhausted"
    let ci ← getConstInfo n
    let .defnInfo info := ci | throwError "uncaptured local declaration kind"
    unless info.safety matches .safe do throwError "unsafe local declaration"
    let t ← encoded info.levelParams info.type
    let v ← encoded info.levelParams info.value
    let mut item := Json.arr #[toJson n.toString, toJson info.levelParams.length, t, v]
    if portable then
      let .ok name := (symbol n).run' 1 | throwError "unsupported definition name"
      let hint : Json := match info.hints with
        | .opaque => .arr #["opaque"]
        | .abbrev => .arr #["abbrev"]
        | .regular h => .arr #["regular", toJson h.toNat]
      item := .arr #["safe-def", name, toJson info.levelParams.length, hint, t, v]
      bytes := bytes + item.compress.utf8ByteSize
      unless bytes ≤ 48000 do throwError "local closure exceeds the exact-key byte budget"
    definitions := definitions.push (n.toString, item)
    queue := info.type.getUsedConstants.toList ++ info.value.getUsedConstants.toList ++ queue
  return (definitions.qsort fun a b => a.1 < b.1).map Prod.snd

private def inspectType (mod : Name) (ci : ConstantInfo) (portable : Bool) : MetaM Json := do
  if portable then
    let env ← getEnv
    let some idx := env.getModuleIdxFor? ci.name | throwError "unknown declaration owner"
    unless env.header.moduleNames[idx.toNat]! == mod do throwError "declaration belongs to another source"
  if !(← isProp ci.type) then throwError "not a proposition"
  let definitions ← localDefinitions mod ci.type portable
  return Json.mkObj [
    ("name", toJson ci.name.toString), ("expr", ← encoded ci.levelParams ci.type),
    ("universes", toJson ci.levelParams.length), ("coreOnly", toJson definitions.isEmpty),
    ("localDefinitions", .arr definitions)
  ]

structure Bridge where
  left : Witness
  right : Witness
  rightExpr : Json
  universeArity : Nat
  normal : Json
  closure : Array Json
  deriving FromJson

private def bridge (mod : Name) (pair : Bridge) : MetaM Json := do
  let ci ← getConstInfo pair.left.name.toName
  unless ci.levelParams.length == pair.universeArity do throwError "universe arity changed"
  let .ok right := (readExpr ci.levelParams pair.rightExpr).run' 12000
    | throwError "right statement could not be reconstructed"
  unless (← encoded ci.levelParams right) == pair.rightExpr do throwError "right statement round trip failed"
  unless (← localDefinitions mod ci.type true) == pair.closure &&
      (← localDefinitions mod right true) == pair.closure do throwError "actual definition closure differs"
  let (leftNormal, leftProof) ← buildTransport ci.type pair.left
  let (rightNormal, rightProof) ← buildTransport right pair.right
  unless (← encoded ci.levelParams leftNormal) == pair.normal &&
      (← encoded ci.levelParams rightNormal) == pair.normal do throwError "normalized statements differ"
  let proof ← instantiateMVars (← mkAppM ``Iff.trans #[leftProof, ← mkAppM ``Iff.symm #[rightProof]])
  kernelCheck (ci.name ++ `_lemmafield_cross_file) ci.levelParams (mkIff ci.type right) proof
    #[ci.name, pair.right.name.toName]
  return Json.mkObj [("kernelChecked", true)]

private def run (mode : String) (mod : Name) (ns : List String) (ws : Array Witness) : MetaM Json := do
  let mut rows := #[]
  if mode == "inspect-v2" || mode == "inspect-v1" then
    for n in ns do
      let row ← try inspectType mod (← getConstInfo n.toName) (mode == "inspect-v2") catch _ => pure Json.null
      rows := rows.push row
  else if mode == "certify" then
    for w in ws do
      let row ← try certify (← getConstInfo w.name.toName) w catch _ => pure Json.null
      rows := rows.push row
  else throwError "expected inspect or certify"
  return .arr rows

end Lemmafield.Structural

def main (args : List String) : IO UInt32 := do
  let mode :: moduleName :: ns := args | throw <| IO.userError "expected mode, module and names"
  let mut witnesses := #[]
  if mode == "certify" then
    let j ← IO.ofExcept <| Json.parse (← (← IO.getStdin).readToEnd)
    witnesses ← IO.ofExcept <| fromJson? (α := Array Lemmafield.Structural.Witness) j
  let mut pair : Option Lemmafield.Structural.Bridge := none
  if mode == "bridge-v2" then
    let j ← IO.ofExcept <| Json.parse (← (← IO.getStdin).readToEnd)
    pair := some (← IO.ofExcept <| fromJson? j)
  initSearchPath (← findSysroot)
  let env ← importModules #[{module := moduleName.toName}] {}
  let operation := match pair with
    | some b => Lemmafield.Structural.bridge moduleName.toName b
    | none => Lemmafield.Structural.run mode moduleName.toName ns witnesses
  let (j,_,_) ← operation.toIO
    {fileName := "<lemmafield-index>", fileMap := default} {env}
  IO.println j.compress
  return 0
