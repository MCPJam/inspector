import Conformance.Verdict
import Conformance.Table

/-!
# `readiness-tool-order-deterministic`: a SHOULD, graded as advice

**Source.** Core spec at `8c5d07c80`,
`docs/specification/2026-07-28/server/tools.mdx`, lines 71–72:

> Servers **SHOULD** return tools in a deterministic order (i.e., the same
> ordering across requests when the underlying set of tools has not changed).

A SHOULD never fails a check: the run reports the advice as met, warns, or
says nothing when the advice did not apply. **Readings the check makes:**
"deterministic" is judged from two consecutive listings, and when the set of
tools changed between them the rule says nothing about order (not checked).
-/

namespace Conformance.ToolOrder

inductive Advice where
  /-- Checked, and the server already does it (`passedAdvice`). -/
  | met
  /-- Checked, and the server doesn't (a `readiness` warning). -/
  | warning
  /-- The advice did not apply to this run. -/
  | notChecked
  deriving DecidableEq, Repr

def Advice.wire : Advice → String
  | .met => "met"
  | .warning => "warning"
  | .notChecked => "not-checked"

/-- The same tools, counting repeats, in any order. -/
def sameSet (a b : List String) : Bool :=
  a.length == b.length && a.all (fun name => a.count name == b.count name)

def advice (first second : List String) : Advice :=
  if first.isEmpty then .notChecked
  else if first == second then .met
  else if sameSet first second then .warning
  else .notChecked

/-- A warning means the same tools came back in a different order. -/
theorem warning_means_reordered (first second : List String)
    (h : advice first second = .warning) :
    first ≠ second ∧ sameSet first second = true := by
  unfold advice at h
  split at h
  · cases h
  · split at h
    · cases h
    · split at h
      · rename_i hEq hSame
        exact ⟨by simpa using hEq, by simpa using hSame⟩
      · cases h

/-- An identical repeat listing always meets the advice, unless it is empty. -/
theorem identical_listing_met (tools : List String) (h : tools ≠ []) :
    advice tools tools = .met := by
  simp [advice, h]

/-! ## Fixtures: `tests/support/tool-order-fixture.ts` serves the two listings -/

structure Fixture where
  id : String
  revision : Revision := .v2026_07_28
  first : List String
  second : List String
  expected : Advice
  deriving Repr

/-- The advice exists from 2026-07-28; earlier tools pages say nothing about order. -/
def applies : Revision → Bool
  | .v2026_07_28 => true
  | _ => false

def Fixture.outcome (f : Fixture) : Advice :=
  if applies f.revision then ToolOrder.advice f.first f.second else .notChecked

def fixtures : List Fixture := [
  { id := "same-order", first := ["alpha", "beta", "gamma"],
    second := ["alpha", "beta", "gamma"], expected := .met },
  { id := "reversed", first := ["alpha", "beta", "gamma"],
    second := ["gamma", "beta", "alpha"], expected := .warning },
  { id := "rotated", first := ["alpha", "beta", "gamma"],
    second := ["beta", "gamma", "alpha"], expected := .warning },
  { id := "grew-a-tool", first := ["alpha", "beta", "gamma"],
    second := ["gamma", "beta", "alpha", "delta"], expected := .notChecked },
  { id := "lost-a-tool", first := ["alpha", "beta", "gamma"],
    second := ["alpha", "beta"], expected := .notChecked },
  { id := "no-tools", first := [], second := [], expected := .notChecked },
  { id := "revision-2025-11-25", revision := .v2025_11_25, first := ["alpha", "beta"],
    second := ["beta", "alpha"], expected := .notChecked }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule : ∀ f ∈ fixtures, f.expected = f.outcome := by
  decide

/-! ## Export: the table `sdk/tests/verification/tool-order.test.ts` replays -/

def source : SpecSource :=
  coreSpec "docs/specification/2026-07-28/server/tools.mdx" "71-72" "3a28297e7beea9b31f7f4bf7419005263a360fea9b5d3ffca50ea6072b8c3dc6"

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("protocolVersion", jsonString f.revision.wire),
    ("first", "[" ++ ", ".intercalate (f.first.map jsonString) ++ "]"),
    ("second", "[" ++ ", ".intercalate (f.second.map jsonString) ++ "]"),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "tool-order.json",
    json := tableJson "readiness-tool-order-deterministic" [source] [] (fixtures.map Fixture.json) }

end Conformance.ToolOrder
