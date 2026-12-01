import Lake.Check.Axioms
import Lean.Data.Json

/-! List each standard axiom reachable from each target in the validated kernel export. -/

open Lean

private def allowed : Array Name := #[``propext, ``Quot.sound, ``Classical.choice]

/-- Removing an axiom from the whitelist makes the official dependency walk report it iff
the target actually depends on it. The complete whitelist is checked first. -/
def main (args : List String) : IO Unit := do
  let path :: names := args | throw (IO.userError "export and targets required")
  unless !names.isEmpty do throw (IO.userError "at least one target required")
  let env ← LeanExport.parseStream <| .ofHandle (← IO.FS.Handle.mk path .read)
  let mut rows := #[]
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
  IO.println <| (Json.mkObj rows.toList).compress
