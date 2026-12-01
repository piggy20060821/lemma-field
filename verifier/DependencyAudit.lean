import Lake.Check.Compare
import Lake.Check.Util
import Lean.Data.Json

/-! Kernel dependency witnesses from the exact NDJSON replayed by Comparator. -/

open Lean

private abbrev Parents := Std.HashMap Name String

private def tracePath (previous : Std.HashMap Name Name) (root target : Name) :
    Except String (Array String) := do
  let mut path := #[target.toString]
  let mut cur := target
  while cur != root do
    if path.size >= 128 then throw "dependency path budget"
    let some parent := previous[cur]? | throw "incomplete predecessor tree"
    cur := parent
    if parent.toString.utf8ByteSize > 512 then throw "dependency name budget"
    path := path.push parent.toString
  return path.reverse

private def neighborsOf (info : ConstantInfo) : Array Name := Id.run do
  let collect : StateM (Std.HashSet Name) Unit := Lake.Check.runForUsedConsts info fun n =>
    modify fun names => if n == info.name then names else names.insert n
  return ((collect.run {}).2).toArray

/-- One reverse pass prunes core declarations that cannot lead to a registered parent.
Every claim then searches only the retained subgraph for its own shortest witnesses. -/
private def ancestors (env : LeanExport.ExportedEnv) (parents : Parents) :
    Except String (Std.HashSet Name) := do
  if env.constMap.size > 250000 then throw "export vertex budget"
  let mut reverse : Std.HashMap Name (Array Name) := {}
  let mut edges := 0
  for (name, info) in env.constMap do
    let neighbors := neighborsOf info
    edges := edges + neighbors.size
    if edges > 2000000 then throw "export edge budget"
    for n in neighbors do
      reverse := reverse.alter n fun ns => some <| (ns.getD #[]).push name
  let mut useful := Std.HashSet.ofArray parents.keysArray
  let mut queue := parents.keysArray
  let mut pos := 0
  while pos < queue.size do
    let n := queue[pos]!
    pos := pos + 1
    for user in reverse.getD n #[] do
      unless useful.contains user do
        useful := useful.insert user
        queue := queue.push user
  return useful

private def findPaths (env : LeanExport.ExportedEnv) (parents : Parents) (useful : Std.HashSet Name)
    (root : Name) :
    Except String (Array (String × Name × Array String)) := do
  let some (.thmInfo _) := env.constMap[root]? | throw "child target is not a theorem"
  unless useful.contains root do return #[]
  let mut previous : Std.HashMap Name Name := ({} : Std.HashMap Name Name).insert root root
  let mut queue := #[root]
  let mut pos := 0
  let mut witnesses := #[]
  while pos < queue.size do
    let name := queue[pos]!
    pos := pos + 1
    let some decl := env.constMap[name]? | throw "incomplete exported constant graph"
    if let some owner := parents[name]? then
      let .thmInfo _ := decl | throw "used parent is not a theorem"
      witnesses := witnesses.push (owner, name, ← tracePath previous root name)
    let neighbors := (neighborsOf decl).filter useful.contains
    for next in neighbors.qsort (fun l r => l.toString < r.toString) do
      unless previous.contains next do
        if previous.size >= 100000 then throw "dependency graph budget"
        previous := previous.insert next name
        queue := queue.push next
  return witnesses.qsort fun l r =>
    l.1 < r.1 || (l.1 == r.1 && l.2.1.toString < r.2.1.toString)

private structure Owner where
  declaration : String
  module : String
  deriving FromJson

def main (args : List String) : IO Unit := do
  let actualFile :: refFile :: ownerFile :: names := args | throw <| IO.userError "expected exports"
  let actual ← LeanExport.parseStream <| .ofHandle (← IO.FS.Handle.mk actualFile .read)
  let ref ← LeanExport.parseStream <| .ofHandle (← IO.FS.Handle.mk refFile .read)
  let j ← IO.ofExcept <| Json.parse (← IO.FS.readFile ownerFile)
  let owners ← IO.ofExcept <| fromJson? (α := Array Owner) j
  let mut parents : Parents := {}
  for o in owners do
    let n := o.declaration.toName
    unless ref.constMap[n]? matches some (.thmInfo _) do
      throw <| IO.userError "reference parent is not a theorem"
    parents := parents.insert n o.module
  let useful ← IO.ofExcept <| ancestors actual parents
  let mut rows := #[]
  let mut used : Std.HashSet Name := {}
  for name in names do
    let found ← IO.ofExcept <| findPaths actual parents useful name.toName
    let mut row := #[]
    for (owner, decl, path) in found do
      used := used.insert decl
      row := row.push <| Json.mkObj [
        ("module", toJson owner), ("declaration", toJson decl.toString), ("path", toJson path)]
    rows := rows.push (name, .arr row)
  -- Primitive mode checks declaration kind, proof body, type and the whole
  -- referenced environment for equality against an independent parents-only export.
  IO.ofExcept <| Lake.Check.compareAt ref actual #[] #[] used.toArray
  IO.println (Json.mkObj rows.toList).compress
