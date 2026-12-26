import Conformance.EventsRedirect

/-!
# events-16 · a delivery does not follow a redirect

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 605:

> Webhook delivery requests MUST NOT follow HTTP redirects, because a redirect
> can target an internal address that bypasses the blocklist.

**What is proved here.** One followed code is enough to fail (`failed_iff`), and
a pass needs a delivery that was answered with each code tried (`passed_iff`).
-/

namespace Conformance.Events16

open EventsWebhookProbe EventsRedirect

/-- One event delivery that got a redirect as its answer. -/
structure Leg where
  code : Code
  followed : Bool
  deriving DecidableEq, Repr

def grade (legs : List Leg) : Verdict :=
  gradeAll (legs.map (gradeRedirect ·.followed))

theorem failed_iff (legs : List Leg) :
    grade legs = .failed ↔ ∃ leg ∈ legs, leg.followed = true := by
  simp [grade, gradeAll_failed_iff, redirect_failed_iff]

theorem passed_iff (legs : List Leg) :
    grade legs = .passed ↔ legs ≠ [] ∧ ∀ leg ∈ legs, leg.followed = false := by
  simp [grade, gradeAll_passed_iff, gradeRedirect]

/-! ## Fixtures -/

structure Fixture where
  id : String
  legs : List Leg
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "follows-neither", legs := [⟨.found, false⟩, ⟨.temporaryRedirect, false⟩],
    expected := .passed },
  { id := "follows-both", legs := [⟨.found, true⟩, ⟨.temporaryRedirect, true⟩],
    expected := .failed },
  { id := "follows-only-302", legs := [⟨.found, true⟩, ⟨.temporaryRedirect, false⟩],
    expected := .failed },
  { id := "follows-only-307", legs := [⟨.found, false⟩, ⟨.temporaryRedirect, true⟩],
    expected := .failed },
  { id := "nothing-delivered", legs := [], expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule : ∀ f ∈ fixtures, f.expected = grade f.legs := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-16.test.ts` replays -/

def Leg.json (leg : Leg) : String :=
  jsonObject 8 [("code", jsonInt leg.code.wire), ("followed", jsonBool leg.followed)]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [("legs", jsonArray 6 (f.legs.map Leg.json))]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-16.json",
    json := tableJson "events-16" [
        eventsSpec "605" "a547dcd692169dcb2bb379229acb6042247da767fd32f1dd345cad3c2a0c1005"
      ] [] (fixtures.map Fixture.json) }

end Conformance.Events16
