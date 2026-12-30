/-!
# Fixture tables, as the SDK reads them

Each rule module ends with a `RuleTable`: the file name under `fixtures/` and
the JSON that `lake exe export-fixtures --write` puts there. The SDK's
replay tests in `sdk/tests/verification/` read those files. Every table
starts with the same header: the check it is for and where the rule's text
is pinned.

The strings here are ASCII identifiers, paths and short phrases, so quotes
and backslashes are the only characters JSON needs escaped.
-/

namespace Conformance

private def hexDigit (n : Nat) : Char :=
  if n < 10 then Char.ofNat (48 + n) else Char.ofNat (87 + n)

/-- A JSON string literal. The quote, the backslash and every control character
below U+0020 are escaped: a raw tab or newline inside a string is invalid JSON. -/
def jsonString (s : String) : String :=
  let escape (c : Char) : String :=
    if c = '"' then "\\\""
    else if c = '\\' then "\\\\"
    else if c = '\n' then "\\n"
    else if c = '\r' then "\\r"
    else if c = '\t' then "\\t"
    else if c.toNat < 32 then
      "\\u00" ++ String.singleton (hexDigit (c.toNat / 16))
        ++ String.singleton (hexDigit (c.toNat % 16))
    else String.singleton c
  "\"" ++ String.join (s.toList.map escape) ++ "\""

def jsonOption {α : Type} (render : α → String) : Option α → String
  | some value => render value
  | none => "null"

def jsonBool (b : Bool) : String := if b then "true" else "false"

def jsonInt (i : Int) : String := toString i

/-- An object with one field per line at `indent` spaces. -/
def jsonObject (indent : Nat) (fields : List (String × String)) : String :=
  let pad := String.ofList (List.replicate (indent + 2) ' ')
  let close := String.ofList (List.replicate indent ' ')
  let lines := fields.map fun (key, value) => pad ++ jsonString key ++ ": " ++ value
  "{\n" ++ ",\n".intercalate lines ++ "\n" ++ close ++ "}"

/-- An array of already rendered values, one per line at `indent` spaces. -/
def jsonArray (indent : Nat) (items : List String) : String :=
  if items.isEmpty then "[]" else
  let pad := String.ofList (List.replicate (indent + 2) ' ')
  let close := String.ofList (List.replicate indent ' ')
  "[\n" ++ ",\n".intercalate (items.map (pad ++ ·)) ++ "\n" ++ close ++ "]"

/-- Where a rule's text is pinned: the backend's `npm run specs` snapshot. -/
structure SpecSource where
  repo : String
  commit : String
  path : String
  lines : String
  /-- sha256 of the quoted lines, joined with `\n`. -/
  excerptSha256 : String

def SpecSource.json (s : SpecSource) (indent : Nat) : String :=
  jsonObject indent [
    ("repo", jsonString s.repo),
    ("commit", jsonString s.commit),
    ("path", jsonString s.path),
    ("lines", jsonString s.lines),
    ("excerptSha256", jsonString s.excerptSha256)
  ]

/-- The core spec at the commit the backend snapshot pins on 17 Dec 2026. -/
def coreSpec (path lines excerptSha256 : String) : SpecSource :=
  { repo := "modelcontextprotocol/modelcontextprotocol",
    commit := "8c5d07c80753556fa05e3f0445da224241a0c094",
    path, lines, excerptSha256 }

/-- The Events extension spec at the commit `sources.lock.json` pins. -/
def eventsSpec (lines excerptSha256 : String) : SpecSource :=
  { repo := "modelcontextprotocol/ext-events",
    commit := "537c03d0815f422ce2b347651185164d53abbd32",
    path := "specification/beta/events/events.mdx",
    lines, excerptSha256 }

/-- One exported table: its file under `fixtures/` and its JSON. -/
structure RuleTable where
  file : String
  json : String

/-- The JSON of a table: the shared header, then the rule's own fields. -/
def tableJson (check : String) (sources : List SpecSource)
    (fields : List (String × String)) (fixtures : List String) : String :=
  jsonObject 0 ([
    ("generatedBy", jsonString "sdk/verification: lake exe export-fixtures"),
    ("check", jsonString check),
    ("rules", jsonArray 2 (sources.map (·.json 4)))
  ] ++ fields ++ [("fixtures", jsonArray 2 fixtures)]) ++ "\n"

end Conformance
