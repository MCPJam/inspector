import Conformance

/-!
Prints the S237 fixture table as JSON for the SDK to replay
(`sdk/tests/verification/s237-lean-fixtures.test.ts`). The table is written
from the definitions that `Conformance.S237` proves things about, so the
SDK replays exactly what Lean checked.

  lake exe export-fixtures > fixtures/s237.json
  lake exe export-fixtures --check fixtures/s237.json
-/

open Conformance Conformance.S237

/-- Every string here is an ASCII identifier or a path, so quotes and
backslashes are the only characters to escape. -/
def jsonString (s : String) : String :=
  "\"" ++ ((s.replace "\\" "\\\\").replace "\"" "\\\"") ++ "\""

def jsonOption {α : Type} (render : α → String) : Option α → String
  | some value => render value
  | none => "null"

def jsonBool (b : Bool) : String := if b then "true" else "false"

/-- An object with one field per line at `indent` spaces. -/
def jsonObject (indent : Nat) (fields : List (String × String)) : String :=
  let pad := String.ofList (List.replicate (indent + 2) ' ')
  let close := String.ofList (List.replicate indent ' ')
  let lines := fields.map fun (key, value) => pad ++ jsonString key ++ ": " ++ value
  "{\n" ++ ",\n".intercalate lines ++ "\n" ++ close ++ "}"

def fixtureJson (f : Fixture) : String :=
  let applicable := applies f.revision
  let graded := f.graded
  jsonObject 4 [
    ("id", jsonString f.id),
    ("server", jsonObject 6 [
      ("missing", jsonString f.missing.wire),
      ("loginWall", jsonBool f.loginWall),
      ("noTools", jsonBool f.noTools),
      ("protocolVersion", jsonString f.revision.wire)
    ]),
    ("expected", jsonString f.expected.wire),
    ("probes", toString f.probes),
    ("probedMethod", if applicable then jsonString f.probedMethod else "null"),
    ("httpStatus", if applicable then jsonOption toString graded.status? else "null"),
    ("jsonRpcCode", if applicable then jsonOption toString graded.code? else "null")
  ]

def render : String :=
  let shape := probe "tools/list"
  let table := ",\n".intercalate (fixtures.map fun f => "    " ++ fixtureJson f)
  jsonObject 0 [
    ("generatedBy", jsonString "sdk/verification: lake exe export-fixtures"),
    ("check", jsonString "modern-missing-protocol-version-rejected"),
    ("rule", jsonObject 2 [
      ("repo", jsonString "modelcontextprotocol/modelcontextprotocol"),
      ("commit", jsonString "8c5d07c80753556fa05e3f0445da224241a0c094"),
      ("path", jsonString "docs/specification/2026-07-28/basic/index.mdx"),
      ("lines", jsonString "381-383"),
      ("excerptSha256",
        jsonString "779ef97bfc6abe339d7aa0a28ed20ad68c19682a59dc8feaaa87e79a8f5040dc")
    ]),
    ("probe", jsonObject 2 [
      ("method", jsonString shape.method),
      ("headerVersion", jsonOption jsonString shape.headerVersion),
      ("bodyVersion", jsonOption jsonString shape.bodyVersion),
      ("bodyCapabilities", jsonBool shape.bodyCapabilities)
    ]),
    ("fixtures", "[\n" ++ table ++ "\n  ]")
  ] ++ "\n"

def main (args : List String) : IO UInt32 := do
  match args with
  | [] =>
    IO.print render
    return 0
  | ["--check", path] =>
    let current ← IO.FS.readFile path
    if current == render then
      IO.println s!"{path} matches the Lean model"
      return 0
    else
      IO.eprintln s!"{path} is out of date: run `lake exe export-fixtures > {path}`"
      return 1
  | _ =>
    IO.eprintln "usage: export-fixtures [--check <path>]"
    return 2
