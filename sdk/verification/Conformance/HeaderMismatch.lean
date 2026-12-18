import Conformance.Verdict
import Conformance.Table

/-!
# `modern-protocol-version-header-mismatch`: a rule awaiting a ruling

**Sources.** Core spec at `8c5d07c80`,
`docs/specification/2026-07-28/basic/transports/streamable-http.mdx`:

lines 257–261
> The header value **MUST** match the `io.modelcontextprotocol/protocolVersion`
> field carried in the request body's `_meta`. If the values do not match, the
> server **MUST** reject the request with `400 Bad Request` and a
> `HeaderMismatch` JSON-RPC error

lines 263–267
> If the server does not implement the requested protocol version (whether the
> version is unknown to the server, or is a known version the server has chosen
> not to support), it **MUST** respond with `400 Bad Request` and an
> `UnsupportedProtocolVersionError` listing its supported versions.

**Ruling PVH-A1 (Marcelo, 18 Dec): either code.** The probe sends a
2026-07-28 envelope with an `MCP-Protocol-Version: 2025-11-25` header. A
server that implements only 2026-07-28 meets both sentences at once, and the
spec (including "Server Validation", lines 586 on) does not say which error
wins, so HTTP 400 with `-32020` or `-32022` passes (`Reading.eitherCode`).
Before the ruling the check passed only `-32020` (`Reading.mismatchFirst`);
`contested_iff_readings_differ` still names the one fixture the two readings
grade differently.
-/

namespace Conformance.HeaderMismatch

def headerMismatch : Int := -32020
def unsupportedVersion : Int := -32022

inductive Reading where
  /-- Only `HeaderMismatch` (-32020) passes. -/
  | mismatchFirst
  /-- `HeaderMismatch` or `UnsupportedProtocolVersionError` (-32022) passes. -/
  | eitherCode
  deriving DecidableEq, Repr

/-- The reading the SDK grades by: Marcelo's ruling on PVH-A1, 18 Dec. -/
def current : Reading := .eitherCode

def Reading.wire : Reading → String
  | .mismatchFirst => "mismatch-first"
  | .eitherCode => "either-code"

inductive Answer where
  /-- The server refused with a JSON-RPC error. -/
  | serverError (status : Nat) (code : Int)
  /-- The server served the request. -/
  | served (status : Nat)
  /-- A bare 400: the status the rule names, with no JSON-RPC error. -/
  | bare400
  /-- A login wall or a gateway answered instead of the server. -/
  | inFront (status : Nat)
  deriving DecidableEq, Repr

def accepts (r : Reading) (code : Int) : Bool :=
  code == headerMismatch || (r == .eitherCode && code == unsupportedVersion)

def grade (r : Reading) : Answer → Verdict
  | .serverError status code => if status == 400 && accepts r code then .passed else .failed
  | .served _ => .failed
  | .bare400 => .failed
  | .inFront _ => .couldNotRun

/-- Under either reading, a pass needs HTTP 400. -/
theorem pass_needs_400 (r : Reading) (status : Nat) (code : Int) (h : status ≠ 400) :
    grade r (.serverError status code) = .failed := by
  simp [grade, h]

/-- The readings differ only on a 400 carrying `-32022`. -/
theorem readings_differ_only_on_unsupported (a : Answer) :
    grade .mismatchFirst a ≠ grade .eitherCode a ↔ a = .serverError 400 unsupportedVersion := by
  cases a with
  | serverError status code =>
    by_cases hs : status = 400 <;> by_cases hc : code = unsupportedVersion <;>
      simp_all [grade, accepts, headerMismatch, unsupportedVersion] <;> omega
  | _ => simp [grade]

/-! ## Fixtures: a fetch stub answers the mismatched probe -/

structure Fixture where
  id : String
  revision : Revision := .v2026_07_28
  answer : Answer
  /-- The verdict under the current reading, written down by hand. -/
  expected : Verdict
  /-- Written down by hand: the two readings PVH-A1 chose between grade it differently. -/
  contested : Bool := false
  deriving Repr

def applies : Revision → Bool
  | .v2026_07_28 => true
  | _ => false

def Fixture.verdictUnder (f : Fixture) (r : Reading) : Verdict :=
  if applies f.revision then grade r f.answer else .notApplicable

def fixtures : List Fixture := [
  { id := "rejects-400-header-mismatch", answer := .serverError 400 headerMismatch,
    expected := .passed },
  { id := "rejects-400-unsupported-version", answer := .serverError 400 unsupportedVersion,
    expected := .passed, contested := true },
  { id := "header-mismatch-over-http-200", answer := .serverError 200 headerMismatch,
    expected := .failed },
  { id := "rejects-400-invalid-request", answer := .serverError 400 (-32600),
    expected := .failed },
  { id := "rejects-400-invalid-params", answer := .serverError 400 (-32602),
    expected := .failed },
  { id := "serves-the-request", answer := .served 200, expected := .failed },
  { id := "bare-400", answer := .bare400, expected := .failed },
  { id := "login-wall-401", answer := .inFront 401, expected := .couldNotRun },
  { id := "gateway-502", answer := .inFront 502, expected := .couldNotRun },
  { id := "revision-2025-11-25", revision := .v2025_11_25,
    answer := .serverError 400 headerMismatch, expected := .notApplicable }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = f.verdictUnder current := by
  decide

/-- The hand-written `contested` marks are exactly the fixtures a ruling changes. -/
theorem contested_iff_readings_differ :
    ∀ f ∈ fixtures,
      f.contested = (f.verdictUnder .mismatchFirst != f.verdictUnder .eitherCode) := by
  decide

/-! ## Export: the table `sdk/tests/verification/header-mismatch.test.ts` replays -/

def sources : List SpecSource := [
  coreSpec "docs/specification/2026-07-28/basic/transports/streamable-http.mdx" "257-261"
    "07d5a50c7da9dc10f59df1b42873b7e9c53deb0f7b16e72b0b7a2759458371d0",
  coreSpec "docs/specification/2026-07-28/basic/transports/streamable-http.mdx" "263-267"
    "17ef77f7b9dd0f890514b21ba678e2ddcd0e45b88c81d2eb3634577559ad338a"
]

def Answer.json : Answer → String
  | .serverError status code => jsonObject 6 [("kind", jsonString "serverError"),
      ("status", toString status), ("code", jsonInt code)]
  | .served status => jsonObject 6 [("kind", jsonString "served"), ("status", toString status)]
  | .bare400 => jsonObject 6 [("kind", jsonString "bare400"), ("status", "400")]
  | .inFront status => jsonObject 6 [("kind", jsonString "inFront"),
      ("status", toString status)]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("protocolVersion", jsonString f.revision.wire),
    ("answer", f.answer.json),
    ("expected", jsonString f.expected.wire),
    ("contested", jsonBool f.contested),
    ("ifMismatchFirst", jsonString (f.verdictUnder .mismatchFirst).wire)
  ]

def table : RuleTable :=
  { file := "header-mismatch.json",
    json := tableJson "modern-protocol-version-header-mismatch" sources
      [("ruling", jsonObject 2 [
        ("id", jsonString "PVH-A1"),
        ("decidedOn", jsonString "2026-12-18"),
        ("reading", jsonString current.wire),
        ("alternative", jsonString Reading.mismatchFirst.wire)
      ])]
      (fixtures.map Fixture.json) }

end Conformance.HeaderMismatch
