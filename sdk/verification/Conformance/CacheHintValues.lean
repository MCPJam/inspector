import Conformance.Verdict
import Conformance.Table

/-!
# `modern-cache-hint-values-valid`: a schema rule

**Sources.** Core spec at `8c5d07c80`,
`docs/specification/2026-07-28/server/utilities/caching.mdx`:

lines 43–44
> The Time-to-live (TTL) Field, `ttlMs`, is an integer value in milliseconds …
> The Cache Scope Field, `cacheScope`, indicates the intended scope of the
> cached response, either `"public"` or `"private"`.

line 60
> Servers **MUST** provide a `ttlMs` value that is `>= 0`.

**Reading CACHE-A1, recorded for Marcelo.** Only line 60 is a MUST. The
check also fails a `ttlMs` that is not an integer and a `cacheScope` outside
the two values, on the strength of the field definitions in lines 43–44. The
recommendation is to keep that reading, so this model grades by it and
marks no fixture contested.

A missing field is not graded here (`modern-cache-hint-coverage` does that),
and a result whose `resultType` is not complete is excused from hints.
-/

namespace Conformance.CacheHintValues

/-- A `ttlMs` value as it arrives in JSON. -/
inductive Ttl where
  | absent
  | notANumber
  | integer (n : Int)
  | fractional
  deriving DecidableEq, Repr

/-- A `cacheScope` value as it arrives in JSON. -/
inductive Scope where
  | absent
  | value (s : String)
  deriving DecidableEq, Repr

def Ttl.ok : Ttl → Bool
  | .absent => true
  | .notANumber => false
  | .integer n => decide (0 ≤ n)
  | .fractional => false

def Scope.ok : Scope → Bool
  | .absent => true
  | .value s => s == "public" || s == "private"

/-- The hints on one complete result. -/
structure Hints where
  ttl : Ttl
  scope : Scope
  deriving DecidableEq, Repr

def Hints.ok (h : Hints) : Bool := h.ttl.ok && h.scope.ok

/-- The check inspects every complete cacheable result it obtained. -/
def grade (observed : List Hints) : Verdict :=
  if observed.isEmpty then .couldNotRun
  else if observed.all Hints.ok then .passed
  else .failed

/-- The MUST: a negative `ttlMs` fails whatever else the run shows. -/
theorem negative_ttl_fails (n : Int) (h : n < 0) (scope : Scope) (rest : List Hints) :
    grade ({ ttl := .integer n, scope } :: rest) = .failed := by
  have : ¬ (0 ≤ n) := by omega
  simp [grade, Hints.ok, Ttl.ok, this]

/-- Zero is allowed: the schema's `minimum: 0` and line 60's `>= 0` agree. -/
theorem zero_ttl_allowed : Ttl.ok (.integer 0) = true := by decide

/-! ## Fixtures: a fetch stub serves `server/discover` and `tools/list` -/

/-- What the stub puts on `tools/list`; `server/discover` carries valid hints. -/
structure Fixture where
  id : String
  revision : Revision := .v2026_07_28
  ttl : Ttl := .integer 60000
  scope : Scope := .value "public"
  expected : Verdict
  deriving Repr

def applies : Revision → Bool
  | .v2026_07_28 => true
  | _ => false

def discoverHints : Hints := { ttl := .integer 60000, scope := .value "public" }

def Fixture.verdict (f : Fixture) : Verdict :=
  if applies f.revision then grade [discoverHints, { ttl := f.ttl, scope := f.scope }]
  else .notApplicable

def fixtures : List Fixture := [
  { id := "valid", expected := .passed },
  { id := "zero-ttl", ttl := .integer 0, expected := .passed },
  { id := "private-scope", scope := .value "private", expected := .passed },
  { id := "no-hints-on-tools-list", ttl := .absent, scope := .absent, expected := .passed },
  { id := "negative-ttl", ttl := .integer (-1), expected := .failed },
  { id := "fractional-ttl", ttl := .fractional, expected := .failed },
  { id := "ttl-as-string", ttl := .notANumber, expected := .failed },
  { id := "unknown-scope", scope := .value "shared", expected := .failed },
  { id := "revision-2025-11-25", revision := .v2025_11_25, expected := .notApplicable }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule : ∀ f ∈ fixtures, f.expected = f.verdict := by
  decide

/-! ## Export: the table `sdk/tests/verification/cache-hint-values.test.ts` replays -/

def sources : List SpecSource := [
  coreSpec "docs/specification/2026-07-28/server/utilities/caching.mdx" "43-44" "7ed174232a32e10ccea52197b6bbe86a4a3a51a1234c4f5e1768359347cc4787",
  coreSpec "docs/specification/2026-07-28/server/utilities/caching.mdx" "60-60" "5ddcedda1372a16e2ad8bf721852fd7269d79e807910fcc8675bbccd501fb3ee"
]

/-- The JSON value the stub sends for `ttlMs`, or null to leave it out. -/
def Ttl.json : Ttl → String
  | .absent => "null"
  | .notANumber => jsonObject 6 [("kind", jsonString "string"), ("value", jsonString "60000")]
  | .integer n => jsonObject 6 [("kind", jsonString "number"), ("value", jsonInt n)]
  | .fractional => jsonObject 6 [("kind", jsonString "number"), ("value", "1.5")]

def Scope.json : Scope → String
  | .absent => "null"
  | .value s => jsonString s

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("protocolVersion", jsonString f.revision.wire),
    ("ttlMs", f.ttl.json),
    ("cacheScope", f.scope.json),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "cache-hint-values.json",
    json := tableJson "modern-cache-hint-values-valid" sources [] (fixtures.map Fixture.json) }

end Conformance.CacheHintValues
