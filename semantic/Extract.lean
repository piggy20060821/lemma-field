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
private def certify (ci : ConstantInfo) (w : Witness) : MetaM Json := do
  let (canonical, proof) ← forallTelescope ci.type fun xs body => do
    let leaves := (leavesOf body).toArray
    unless permutation w.order xs.size && permutation (w.leaves.map (·.source)) leaves.size do
      throwError "witness is not a permutation"
    let ys := w.order.map fun idx => xs[idx]!
    let targetLeaves ← w.leaves.mapM fun item => do
      let leaf := leaves[item.source]!
      if item.flip then reversedEq leaf else pure leaf
    let targetBody := mkAndN targetLeaves.toList
    let target ← mkForallFVars ys targetBody
    let fwd ← withLocalDeclD `given ci.type fun h => do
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
  let proof ← instantiateMVars proof
  let canonical ← instantiateMVars canonical
  if proof.hasFVar || proof.hasMVar || proof.getUsedConstants.contains ci.name ||
      proof.getUsedConstants.contains ``sorryAx then throwError "certificate is not independent"
  let d : Declaration := .thmDecl {
    name := ci.name ++ `_lemmafield_transport, levelParams := ci.levelParams,
    type := mkIff ci.type canonical, value := proof
  }
  -- Synchronous kernel check. Do not use asynchronous evaluation or the unchecked insertion API.
  match (← getEnv).addDeclCore 100000000 1024 d none (doCheck := true) with
  | .error _ => throwError "Lean kernel rejected transport"
  | .ok _ => pure ()
  return Json.mkObj [("name",toJson w.name),("canonicalExpr",← encoded ci.levelParams canonical)]

/-- Bind every non-system referent to its compiled kernel type and body, recursively.
For unfamiliar kinds of local declarations, withhold a structural index. -/
private def localDefinitions (mod : Name) (e : Expr) : MetaM (Array Json) := do
  let env ← getEnv
  let mut queue := e.getUsedConstants.toList
  let mut visited : NameSet := {}
  let mut definitions : Array (String × Json) := #[]
  while let n :: more := queue do
    queue := more
    if visited.contains n then continue
    visited := visited.insert n
    let some idx := env.getModuleIdxFor? n | throwError "unknown constant origin"
    let owner := env.header.moduleNames[idx.toNat]!
    if (`Init).isPrefixOf owner then
      continue
    unless owner == mod do throwError "unversioned module"
    unless definitions.size < 64 do throwError "local environment budget exhausted"
    let ci ← getConstInfo n
    let .defnInfo info := ci | throwError "uncaptured local declaration kind"
    unless info.safety matches .safe do throwError "unsafe local declaration"
    let t ← encoded info.levelParams info.type
    let v ← encoded info.levelParams info.value
    let item := Json.arr #[toJson n.toString, toJson info.levelParams.length, t, v]
    definitions := definitions.push (n.toString, item)
    queue := info.type.getUsedConstants.toList ++ info.value.getUsedConstants.toList ++ queue
  return (definitions.qsort fun a b => a.1 < b.1).map Prod.snd

private def inspectType (mod : Name) (ci : ConstantInfo) : MetaM Json := do
  if !(← isProp ci.type) then throwError "not a proposition"
  let definitions ← localDefinitions mod ci.type
  return Json.mkObj [
    ("name", toJson ci.name.toString), ("expr", ← encoded ci.levelParams ci.type),
    ("universes", toJson ci.levelParams.length), ("coreOnly", toJson definitions.isEmpty),
    ("localDefinitions", .arr definitions)
  ]

private def run (mode : String) (mod : Name) (ns : List String) (ws : Array Witness) : MetaM Json := do
  let mut rows := #[]
  if mode == "inspect" then
    for n in ns do
      let row ← try inspectType mod (← getConstInfo n.toName) catch _ => pure Json.null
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
  initSearchPath (← findSysroot)
  let env ← importModules #[{module := moduleName.toName}] {}
  let (j,_,_) ← (Lemmafield.Structural.run mode moduleName.toName ns witnesses).toIO
    {fileName := "<lemmafield-index>", fileMap := default} {env}
  IO.println j.compress
  return 0
