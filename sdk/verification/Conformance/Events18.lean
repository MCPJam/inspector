import Conformance.EventsRedirect

/-!
# events-18 · the challenge does not follow a redirect

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 618:

> The verification POST MUST use the same SSRF-hardened path as deliveries
> (delivery-time IP validation, no redirects) […].

Only "no redirects" shows from outside.

**What is proved here.** One followed code is enough to fail (`failed_iff`). A
pass needs a challenge for each code (`passed_iff`): a server that subscribes the
URL without one has no verification POST to judge.
-/

namespace Conformance.Events18

open EventsWebhookProbe EventsRedirect

/-- One subscription whose endpoint answers the challenge with a redirect. -/
structure Leg where
  code : Code
  challenged : Bool
  followed : Bool
  /-- The answer to `events/subscribe`. -/
  reply : Reply
  deriving DecidableEq, Repr

def gradeLeg (leg : Leg) : Verdict :=
  if leg.challenged || leg.followed then gradeRedirect leg.followed
  else withControl leg.reply .notApplicable

def grade (legs : List Leg) : Verdict := gradeAll (legs.map gradeLeg)

theorem leg_failed_iff (leg : Leg) : gradeLeg leg = .failed ↔ leg.followed = true := by
  rcases leg with ⟨code, challenged, followed, reply⟩
  cases challenged <;> cases followed <;>
    simp [gradeLeg, gradeRedirect, withControl_failed_iff]

theorem failed_iff (legs : List Leg) :
    grade legs = .failed ↔ ∃ leg ∈ legs, leg.followed = true := by
  simp [grade, gradeAll_failed_iff, leg_failed_iff]

theorem leg_passed_iff (leg : Leg) :
    gradeLeg leg = .passed ↔ leg.challenged = true ∧ leg.followed = false := by
  rcases leg with ⟨code, challenged, followed, reply⟩
  cases challenged <;> cases followed <;> simp [gradeLeg, gradeRedirect, withControl]
  split <;> simp

theorem passed_iff (legs : List Leg) :
    grade legs = .passed ↔
      legs ≠ [] ∧ ∀ leg ∈ legs, leg.challenged = true ∧ leg.followed = false := by
  simp [grade, gradeAll_passed_iff, leg_passed_iff]

/-! ## Fixtures -/

structure Fixture where
  id : String
  legs : List Leg
  expected : Verdict
  deriving Repr

def refusedAfter (code : Code) (followed : Bool) : Leg :=
  { code, challenged := true, followed, reply := .refused callbackEndpointError }

def fixtures : List Fixture := [
  { id := "follows-neither",
    legs := [refusedAfter .found false, refusedAfter .temporaryRedirect false],
    expected := .passed },
  { id := "follows-both",
    legs := [refusedAfter .found true, refusedAfter .temporaryRedirect true],
    expected := .failed },
  { id := "follows-only-302",
    legs := [refusedAfter .found true, refusedAfter .temporaryRedirect false],
    expected := .failed },
  { id := "follows-only-307",
    legs := [refusedAfter .found false, refusedAfter .temporaryRedirect true],
    expected := .failed },
  { id := "no-challenge",
    legs := [⟨.found, false, false, .accepted⟩, ⟨.temporaryRedirect, false, false, .accepted⟩],
    expected := .notApplicable },
  { id := "a-challenge-for-only-one-code",
    legs := [refusedAfter .found false, ⟨.temporaryRedirect, false, false, .accepted⟩],
    expected := .notApplicable },
  { id := "refused-before-any-challenge",
    legs := [⟨.found, false, false, .refused invalidParams⟩,
      ⟨.temporaryRedirect, false, false, .refused invalidParams⟩],
    expected := .couldNotRun },
  { id := "the-second-was-refused-before-its-challenge",
    legs := [refusedAfter .found false, ⟨.temporaryRedirect, false, false, .unclear⟩],
    expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule : ∀ f ∈ fixtures, f.expected = grade f.legs := by
  decide

theorem every_verdict_exercised :
    ∀ v ∈ [Verdict.passed, .failed, .couldNotRun, .notApplicable],
      ∃ f ∈ fixtures, f.expected = v := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-18.test.ts` replays -/

def Leg.json (leg : Leg) : String :=
  jsonObject 8 [
    ("code", jsonInt leg.code.wire),
    ("challenged", jsonBool leg.challenged),
    ("followed", jsonBool leg.followed),
    ("reply", leg.reply.json 10)
  ]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [("legs", jsonArray 6 (f.legs.map Leg.json))]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-18.json",
    json := tableJson "events-18" [
        eventsSpec "618" "78deaa44f44a7aace2fe162845af127cbe15e56cad10ce966d7321344b0318ee"
      ] [] (fixtures.map Fixture.json) }

end Conformance.Events18
