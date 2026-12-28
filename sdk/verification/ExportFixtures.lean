import Conformance

/-!
Writes or checks the fixture tables the SDK replays
(`sdk/tests/verification/`). Each table is written from the definitions its
rule module proves things about, so the SDK replays exactly what Lean
checked.

  lake exe export-fixtures --write   # regenerate fixtures/*.json
  lake exe export-fixtures --check   # fail on a stale, missing or extra table
-/

open Conformance

def fixturesDir : System.FilePath := "fixtures"

def write : IO UInt32 := do
  IO.FS.createDirAll fixturesDir
  for t in allTables do
    IO.FS.writeFile (fixturesDir / t.file) t.json
    IO.println s!"wrote {fixturesDir / t.file}"
  return 0

def check : IO UInt32 := do
  let mut ok := true
  for t in allTables do
    let path := fixturesDir / t.file
    if !(← path.pathExists) then
      IO.eprintln s!"{path} is missing"
      ok := false
    else if (← IO.FS.readFile path) != t.json then
      IO.eprintln s!"{path} is out of date"
      ok := false
  let written := allTables.map (·.file)
  for entry in ← fixturesDir.readDir do
    if entry.fileName.endsWith ".json" && !written.contains entry.fileName then
      IO.eprintln s!"{entry.path} is not written by any rule"
      ok := false
  if ok then
    IO.println s!"{allTables.length} fixture tables match the Lean models"
    return 0
  IO.eprintln "run `lake exe export-fixtures --write` and commit the result"
  return 1

def main (args : List String) : IO UInt32 := do
  match args with
  | ["--write"] => write
  | ["--check"] => check
  | _ =>
    IO.eprintln "usage: export-fixtures --write | --check"
    return 2
