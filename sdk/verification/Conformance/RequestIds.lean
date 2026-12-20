import Conformance.Verdict
import Conformance.Table

/-!
# C022: every request MCPJam sends has a string or integer id

A client rule: the obligation is on MCPJam's own probes, not on the server.

**Sources.** Core spec at `8c5d07c80`, `basic/index.mdx` line 46 in both
2025-11-25 and 2026-07-28 (the same words in 2025-06-18; line 43 in
2025-03-26):

> Requests **MUST** include a string or integer ID.

**What is proved here.** Only strings and integers are allowed; every other
JSON value is refused. The table pairs JSON samples with their kind, so the
SDK test's classifier is checked against this one before it is trusted on a
whole run's requests.
-/

namespace Conformance.RequestIds

inductive IdKind where
  | string
  | integer
  | fractional
  | null
  | boolean
  | object
  | array
  deriving DecidableEq, Repr

def IdKind.wire : IdKind → String
  | .string => "string"
  | .integer => "integer"
  | .fractional => "fractional"
  | .null => "null"
  | .boolean => "boolean"
  | .object => "object"
  | .array => "array"

def allowed : IdKind → Bool
  | .string => true
  | .integer => true
  | _ => false

def allKinds : List IdKind := [.string, .integer, .fractional, .null, .boolean, .object, .array]

theorem allKinds_complete (k : IdKind) : k ∈ allKinds := by cases k <;> decide

theorem only_strings_and_integers :
    allKinds.filter allowed = [.string, .integer] := by decide

/-- A JSON id as text, and the kind the rule sees in it. -/
structure Sample where
  json : String
  kind : IdKind
  deriving Repr

def samples : List Sample := [
  { json := "\"probe-1\"", kind := .string },
  { json := "\"\"", kind := .string },
  { json := "7324", kind := .integer },
  { json := "0", kind := .integer },
  { json := "-3", kind := .integer },
  { json := "1.5", kind := .fractional },
  { json := "null", kind := .null },
  { json := "true", kind := .boolean },
  { json := "{}", kind := .object },
  { json := "[1]", kind := .array }
]

/-- The samples reach every kind, so the classifier is checked on each. -/
theorem samples_cover_every_kind : ∀ k ∈ allKinds, ∃ s ∈ samples, s.kind = k := by decide

/-! ## Export: the table `sdk/tests/verification/request-ids.test.ts` replays -/

def sources : List SpecSource := [
  coreSpec "docs/specification/2025-11-25/basic/index.mdx" "46-46" "18eb2eac5567c34983a3efe19cd3f21d9e49b6f49ef590789740f67f73372310",
  coreSpec "docs/specification/2026-07-28/basic/index.mdx" "46-46" "18eb2eac5567c34983a3efe19cd3f21d9e49b6f49ef590789740f67f73372310"
]

def Sample.toJson (s : Sample) : String :=
  jsonObject 4 [
    ("json", jsonString s.json),
    ("kind", jsonString s.kind.wire),
    ("allowed", jsonBool (allowed s.kind))
  ]

def table : RuleTable :=
  { file := "request-ids.json",
    json := tableJson "C022" sources
      [("allowedKinds", "[" ++ ", ".intercalate
        ((allKinds.filter allowed).map (jsonString ·.wire)) ++ "]")]
      (samples.map Sample.toJson) }

end Conformance.RequestIds
