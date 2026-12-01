import Lean

/-! Read module provenance only from reviewed, independently compiled challenge sources. -/

open Lean

def main (args : List String) : IO Unit := do
  let aggregate :: names := args | throw <| IO.userError "expected module and declarations"
  initSearchPath (← findSysroot)
  let env ← importModules #[{ module := aggregate.toName }] {}
  let mut rows := #[]
  for name in names do
    let n := name.toName
    let some (.thmInfo _) := env.find? n | throw <| IO.userError "not a reviewed theorem"
    let some idx := env.getModuleIdxFor? n | throw <| IO.userError "no declaration owner"
    rows := rows.push (name, toJson env.header.moduleNames[idx.toNat]!.toString)
  IO.println (Json.mkObj rows.toList).compress
