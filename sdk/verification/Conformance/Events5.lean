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

For webhook it is a field of the `events/subscribe` response (line 697). And
line 676: replay is optional per event type, and a type without it answers with
`cursor: null`.

**The check.** The user says how many missed events the server replays at most.
In poll and in webhook the check takes a cursor, makes the server publish one
event more than that limit, then starts again from that first cursor with no
`maxAgeMs`, and notes which of those events come back.

**What is proved here.** Without a limit or a trigger nothing is judged
(`not_judged_without_setup`). A failure needs the oldest events left out,
everything after them returned, and no `truncated: true` (`leg_failed_iff`); a
replay that returns everything is not judged, whatever it says
(`full_replay_is_not_judged`); an event missing from the middle is not a limit
(`hole_is_not_a_limit`).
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

structure Observation where
  /-- How many missed events the server replays at most, when the user says. -/
  limit : Option Nat := some 2
  /-- The run can make the server publish events. -/
  trigger : Bool := true
  legs : List ReplayLeg
  deriving DecidableEq, Repr

/-- Some of the oldest events are missing, and nothing after them is. -/
def leftOutOldest (returned : List Bool) : Bool :=
  !returned.all id && (returned.dropWhile (!·)).all id

/-- Too few events to go past the limit. -/
def withinLimit (limit : Nat) (returned : List Bool) : Bool :=
  decide (returned.length ≤ limit)

def gradeLeg (limit : Nat) (leg : ReplayLeg) : Verdict :=
  if !leg.replay then .notApplicable
  else if !leg.answered || leg.returned.isEmpty then .couldNotRun
  else if leg.returned.all id then
    if withinLimit limit leg.returned then .couldNotRun else .notApplicable
  else if !leftOutOldest leg.returned then .couldNotRun
  else if leg.truncated = some true then .passed
  else .failed

def grade (o : Observation) : Verdict :=
  match o.limit with
  | none => .notApplicable
  | some limit =>
    if !o.trigger then .notApplicable
    else Verdict.combine (o.legs.map (gradeLeg limit))

theorem leg_failed_iff (limit : Nat) (leg : ReplayLeg) :
    gradeLeg limit leg = .failed ↔
      leg.replay = true ∧ leg.answered = true ∧
        leftOutOldest leg.returned = true ∧ leg.truncated ≠ some true := by
  rcases leg with ⟨mode, replay, answered, returned, truncated⟩
  unfold gradeLeg leftOutOldest
  cases returned with
  | nil => cases replay <;> cases answered <;> simp
  | cons first rest =>
    generalize withinLimit limit (first :: rest) = few
    generalize (first :: rest).all id = everything
    generalize ((first :: rest).dropWhile (!·)).all id = tail
    cases replay <;> cases answered <;> cases everything <;> cases tail <;> cases few <;>
      by_cases said : truncated = some true <;> simp [said]

theorem full_replay_is_not_judged (limit : Nat) (leg : ReplayLeg)
    (h : leg.returned.all id = true) :
    gradeLeg limit leg ≠ .failed ∧ gradeLeg limit leg ≠ .passed := by
  unfold gradeLeg
  rw [h]
  cases leg.replay <;> cases (!leg.answered || leg.returned.isEmpty) <;>
    cases withinLimit limit leg.returned <;> simp

theorem hole_is_not_a_limit :
    leftOutOldest [true, false, true] = false ∧ leftOutOldest [false, true, false] = false := by
  decide

theorem not_judged_without_setup (o : Observation)
    (h : o.limit = none ∨ o.trigger = false) : grade o = .notApplicable := by
  rcases o with ⟨limit, trigger, legs⟩
  cases limit <;> cases trigger <;> simp_all [grade]

theorem failed_iff (limit : Nat) (legs : List ReplayLeg) :
    grade { limit := some limit, legs := legs } = .failed ↔
      ∃ leg ∈ legs, gradeLeg limit leg = .failed := by
  simp [grade, Verdict.combine_failed_iff]

/-! ## Fixtures -/

structure Fixture where
  id : String
  observation : Observation
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "limited-and-announced",
    observation := {
      legs := [{ mode := .poll, returned := [false, true, true], truncated := some true },
        { mode := .webhook, returned := [false, true, true], truncated := some true }] },
    expected := .passed },
  { id := "limited-and-says-false",
    observation := {
      legs := [{ mode := .poll, returned := [false, true, true], truncated := some false }] },
    expected := .failed },
  { id := "limited-and-says-nothing",
    observation := {
      legs := [{ mode := .webhook, returned := [false, true, true], truncated := none }] },
    expected := .failed },
  { id := "limited-to-nothing-and-says-false",
    observation := {
      legs := [{ mode := .poll, returned := [false, false, false], truncated := some false }] },
    expected := .failed },
  { id := "limited-to-nothing-and-announced",
    observation := {
      legs := [{ mode := .poll, returned := [false, false, false], truncated := some true }] },
    expected := .passed },
  { id := "only-the-webhook-is-silent-about-it",
    observation := {
      legs := [{ mode := .poll, returned := [false, true, true], truncated := some true },
        { mode := .webhook, returned := [false, true, true], truncated := none }] },
    expected := .failed },
  { id := "every-event-came-back",
    observation := {
      legs := [{ mode := .poll, returned := [true, true, true], truncated := some false }] },
    expected := .notApplicable },
  { id := "too-few-events-to-reach-the-limit",
    observation := {
      legs := [{ mode := .poll, returned := [true, true], truncated := some false }] },
    expected := .couldNotRun },
  { id := "too-few-events-but-a-lower-limit-shows",
    observation := {
      limit := some 100,
      legs := [{ mode := .poll, returned := [false, true], truncated := some false }] },
    expected := .failed },
  { id := "no-limit-given",
    observation := { limit := none, legs := [] },
    expected := .notApplicable },
  { id := "no-trigger-picked",
    observation := { trigger := false, legs := [] },
    expected := .notApplicable },
  { id := "no-replay-for-this-type",
    observation := {
      legs := [{ mode := .poll, replay := false, returned := [], truncated := none }] },
    expected := .notApplicable },
  { id := "one-event-missing-from-the-middle",
    observation := {
      legs := [{ mode := .poll, returned := [true, false, true], truncated := some false }] },
    expected := .couldNotRun },
  { id := "no-event-to-replay",
    observation := {
      legs := [{ mode := .poll, returned := [], truncated := none }] },
    expected := .couldNotRun },
  { id := "replay-not-answered",
    observation := {
      legs := [{ mode := .poll, answered := false, returned := [false], truncated := none }] },
    expected := .couldNotRun },
  { id := "no-mode-could-be-tried",
    observation := { legs := [] },
    expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = grade f.observation := by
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

def Observation.json (o : Observation) : String :=
  jsonObject 6 [
    ("limit", jsonOption (fun limit : Nat => toString limit) o.limit),
    ("trigger", jsonBool o.trigger),
    ("legs", jsonArray 6 (o.legs.map ReplayLeg.json))
  ]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", f.observation.json),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-5.json",
    json := tableJson "events-5" [
        eventsSpec "688" "7c059e2169485891637d0a90480c08893976a5a63b4d5e99f5aee4719560f957",
        eventsSpec "691" "9045892043cecfcccaf2f5a09c685d696f217133104ea47351122e4d2e181d2c",
        eventsSpec "697" "9575f1211efdf622a032e95e626d54ce073347d532e4c045f07c1f938e6a9fd2",
        eventsSpec "676" "ce14290777c3ccf3a76203c5976f5da2b569b24cce2b28c05c5483ac63ee95d7"
      ] [] (fixtures.map Fixture.json) }

end Conformance.Events5
