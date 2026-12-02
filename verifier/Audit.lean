import Lake.Check.Axioms
import Lean.Data.Json

/-! List each standard axiom reachable from each target in the validated kernel export. -/

open Lean

private def allowed : Array Name := #[``propext, ``Quot.sound, ``Classical.choice]

/-- Removing an axiom from the whitelist makes the official dependency walk report it iff
the target actually depends on it. The complete whitelist is checked first. -/
def main (args : List String) : IO Unit := do
  let includeTypes := args.head? == some "--with-types"
  let rest := if includeTypes then args.drop 1 else args
  let path :: names := rest | throw (IO.userError "export and targets required")
  unless !names.isEmpty do throw (IO.userError "at least one target required")
  let env ← LeanExport.parseStream <| .ofHandle (← IO.FS.Handle.mk path .read)
  let mut rows := #[]
  let mut types := #[]
  for str in names do
    let target := str.toName
    IO.ofExcept <| Lake.Check.checkAxioms env #[target] #[] allowed
    let mut used : Array String := #[]
    for ax in allowed do
      match Lake.Check.checkAxioms env #[target] #[] (allowed.filter (· != ax)) with
      | .ok () => pure ()
      | .error err =>
        unless err == s!"Illegal axiom detected: '{ax}'" do throw (IO.userError err)
        used := used.push ax.toString
    rows := rows.push (str, toJson used)
    if includeTypes then
      let some info := env.constMap[target]? | throw (IO.userError "target missing from export")
      let rendered := toString info.type
      types := types.push (str, Json.mkObj [("text", toJson (rendered.take 2400).toString),
        ("truncated", toJson (decide (rendered.length > 2400)))])
  let result := if includeTypes then Json.mkObj [("axioms", Json.mkObj rows.toList),
    ("types", Json.mkObj types.toList)] else Json.mkObj rows.toList
  IO.println result.compress
