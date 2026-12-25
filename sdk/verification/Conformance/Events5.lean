import Conformance.EventsCursorProbe

/-!
# events-5 · a server's own replay limit is announced with `truncated: true`

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 688:

> Servers MAY also apply their own replay ceiling independent of `maxAgeMs`,
> and MUST signal it with `truncated: true` when they do.

What that looks like, line 691:
> `truncated: true` is the single signal that the server started delivery from
> a position later than the cursor the client supplied, which means events were
> skipped.

And line 676: replay is optional per event type, and a type without it answers
with `cursor: null`.

**The check.** In each of poll and push it takes a cursor, sees a few events
arrive after it, then starts again from that first cursor with no `maxAgeMs`,
and notes which of those events come back.

**What is proved here.** A failure needs the oldest events left out, everything
after them returned, and no `truncated: true` (`leg_failed_iff`); a replay that
returns everything is not judged, whatever it says (`full_replay_is_not_judged`);
an event missing from the middle is not a limit (`hole_is_not_a_limit`).
-/

namespace Conformance.Events5

open EventsCursorProbe

structure ReplayLeg where
  mode : Mode
  /-- The server answered with a cursor, so the event type supports replay. -/
  replay : Bool := true
  /-- The replay was answered and read to its end. -/
  answered : Bool := true
  /-- For each event seen after the cursor, oldest first: did it come back? -/
  returned : List Bool
  /-- `truncated` on the replay's first response, when it is there. -/
  truncated : Option Bool
  deriving DecidableEq, Repr

/-- Some of the oldest events are missing, and nothing after them is. -/
def leftOutOldest (returned : List Bool) : Bool :=
  !returned.all id && (returned.dropWhile (!·)).all id

def gradeLeg (leg : ReplayLeg) : Verdict :=
  if !leg.replay then .notApplicable
  else if !leg.answered || leg.returned.isEmpty then .couldNotRun
  else if leg.returned.all id then .notApplicable
  else if !leftOutOldest leg.returned then .couldNotRun
  else if leg.truncated = some true then .passed
  else .failed

def grade (legs : List ReplayLeg) : Verdict :=
  Verdict.combine (legs.map gradeLeg)

theorem leg_failed_iff (leg : ReplayLeg) :
    gradeLeg leg = .failed ↔
      leg.replay = true ∧ leg.answered = true ∧
        leftOutOldest leg.returned = true ∧ leg.truncated ≠ some true := by
  rcases leg with ⟨mode, replay, answered, returned, truncated⟩
  unfold gradeLeg leftOutOldest
  cases returned with
  | nil => cases replay <;> cases answered <;> simp
  | cons first rest =>
    generalize (first :: rest).all id = everything
    generalize ((first :: rest).dropWhile (!·)).all id = tail
    cases replay <;> cases answered <;> cases everything <;> cases tail <;>
      by_cases said : truncated = some true <;> simp [said]

theorem full_replay_is_not_judged (leg : ReplayLeg) (h : leg.returned.all id = true) :
    gradeLeg leg ≠ .failed ∧ gradeLeg leg ≠ .passed := by
  unfold gradeLeg
  rw [h]
  cases leg.replay <;> cases (!leg.answered || leg.returned.isEmpty) <;> simp

theorem hole_is_not_a_limit :
    leftOutOldest [true, false, true] = false ∧ leftOutOldest [false, true, false] = false := by
  decide

theorem failed_iff (legs : List ReplayLeg) :
    grade legs = .failed ↔ ∃ leg ∈ legs, gradeLeg leg = .failed := by
  simp [grade, Verdict.combine_failed_iff]

/-! ## Fixtures -/

structure Fixture where
  id : String
  legs : List ReplayLeg
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "limited-and-announced",
    legs := [{ mode := .poll, returned := [false, true, true], truncated := some true },
      { mode := .push, returned := [false, true, true], truncated := some true }],
    expected := .passed },
  { id := "limited-and-says-false",
    legs := [{ mode := .poll, returned := [false, true, true], truncated := some false }],
    expected := .failed },
  { id := "limited-and-says-nothing",
    legs := [{ mode := .push, returned := [false, true, true], truncated := none }],
    expected := .failed },
  { id := "limited-to-nothing-and-says-false",
    legs := [{ mode := .poll, returned := [false, false], truncated := some false }],
    expected := .failed },
  { id := "limited-to-nothing-and-announced",
    legs := [{ mode := .poll, returned := [false, false], truncated := some true }],
    expected := .passed },
  { id := "only-the-stream-is-silent-about-it",
    legs := [{ mode := .poll, returned := [false, true], truncated := some true },
      { mode := .push, returned := [false, true], truncated := none }],
    expected := .failed },
  { id := "every-event-came-back",
    legs := [{ mode := .poll, returned := [true, true, true], truncated := some false }],
    expected := .notApplicable },
  { id := "no-replay-for-this-type",
    legs := [{ mode := .poll, replay := false, returned := [], truncated := some false }],
    expected := .notApplicable },
  { id := "one-event-missing-from-the-middle",
    legs := [{ mode := .poll, returned := [true, false, true], truncated := some false }],
    expected := .couldNotRun },
  { id := "no-event-to-replay",
    legs := [{ mode := .poll, returned := [], truncated := some false }],
    expected := .couldNotRun },
  { id := "replay-not-answered",
    legs := [{ mode := .poll, answered := false, returned := [false], truncated := none }],
    expected := .couldNotRun },
  { id := "no-mode-could-be-tried", legs := [], expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule : ∀ f ∈ fixtures, f.expected = grade f.legs := by
  decide

theorem every_verdict_exercised :
    ∀ v ∈ [Verdict.passed, .failed, .couldNotRun, .notApplicable],
      ∃ f ∈ fixtures, f.expected = v := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-5.test.ts` replays -/

def ReplayLeg.json (leg : ReplayLeg) : String :=
  jsonObject 8 [
    ("mode", jsonString leg.mode.wire),
    ("replay", jsonBool leg.replay),
    ("answered", jsonBool leg.answered),
    ("returned", jsonArray 10 (leg.returned.map jsonBool)),
    ("truncated", jsonOption jsonBool leg.truncated)
  ]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [("legs", jsonArray 6 (f.legs.map ReplayLeg.json))]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-5.json",
    json := tableJson "events-5" [
        eventsSpec "688" "7c059e2169485891637d0a90480c08893976a5a63b4d5e99f5aee4719560f957",
        eventsSpec "691" "9045892043cecfcccaf2f5a09c685d696f217133104ea47351122e4d2e181d2c",
        eventsSpec "676" "ce14290777c3ccf3a76203c5976f5da2b569b24cce2b28c05c5483ac63ee95d7"
      ] [] (fixtures.map Fixture.json) }

end Conformance.Events5
