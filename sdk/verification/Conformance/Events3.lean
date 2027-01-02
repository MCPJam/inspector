import Conformance.EventsCursorProbe

/-!
# events-3 · no `cursor` means the same as `cursor: null`

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 680:

> An absent `cursor` field MUST be treated identically to an explicit
> `cursor: null`.

What `null` means, line 678:
> Passing `cursor: null` in any mode means "start from now". [...] No
> historical events are replayed.

And line 676: replay is optional per event type, and a type without it answers
with `cursor: null`. Such a type has no old events a missing `cursor` could
bring back.

**The check.** Once at least one event exists, it sends each call the event
type offers twice: with `cursor: null` (the control) and with no `cursor` (the
probe, `EventsCursorProbe.lean`), and reads where each one started.

**What is proved here.** A mode is judged only when its control started from
now (`leg_failed_iff`, `leg_passed_iff`), and the rule does not apply to one
with no replay (`leg_not_applicable_iff`); one mode that treats the two requests
differently fails the server, whatever the other modes did (`failed_iff`); and
an old event is never read as "now" (`old_event_is_not_now`).
-/

namespace Conformance.Events3

open EventsCursorProbe

/-! ## Where a call started -/

/-- One event the call delivered, next to the events seen before the call. -/
inductive Seen where
  /-- The same `eventId` as an event seen before the call. -/
  | known
  /-- Another event, with an earlier `timestamp` than one seen before the call. -/
  | older
  | fresh
  deriving DecidableEq, Repr

def Seen.wire : Seen → String
  | .known => "known"
  | .older => "older"
  | .fresh => "fresh"

inductive Start where
  | now
  | replayed
  /-- A JSON-RPC error, twice, while the control kept working. -/
  | refused
  | unclear
  /-- Accepted with no cursor in the answer, so the event type has no replay. -/
  | noReplay
  deriving DecidableEq, Repr

def Start.wire : Start → String
  | .now => "now"
  | .replayed => "replayed"
  | .refused => "refused"
  | .unclear => "unclear"
  | .noReplay => "no-replay"

/-- Where a call started, from the first events it delivered. A poll from now
returns no events at all (line 283). A stream or a webhook goes on to deliver
fresh ones, and shows nothing until the first event arrives. An older event
that was not seen before can also be one the server learned of late. -/
def start (mode : Mode) (events : List Seen) : Start :=
  if .known ∈ events then .replayed
  else if mode = .poll then (if events = [] then .now else .replayed)
  else if .older ∈ events then .unclear
  else if .fresh ∈ events then .now
  else .unclear

theorem old_event_is_not_now (mode : Mode) (events : List Seen)
    (h : .known ∈ events ∨ .older ∈ events) : start mode events ≠ .now := by
  unfold start
  rcases h with h | h
  · simp [h]
  · by_cases k : Seen.known ∈ events
    · simp [k]
    · have ne : events ≠ [] := List.ne_nil_of_mem h
      cases mode <;> simp [k, ne, h]

/-! ## The verdict -/

def gradeLeg (leg : Leg Start) : Verdict :=
  match leg.control, leg.probe with
  | .now, .now => .passed
  | .now, .replayed => .failed
  | .now, .refused => .failed
  | .noReplay, _ => .notApplicable
  | _, _ => .couldNotRun

def grade (legs : List (Leg Start)) : Verdict :=
  Verdict.combine (legs.map gradeLeg)

theorem leg_passed_iff (leg : Leg Start) :
    gradeLeg leg = .passed ↔ leg.control = .now ∧ leg.probe = .now := by
  rcases leg with ⟨mode, control, probe⟩
  cases control <;> cases probe <;> simp [gradeLeg]

theorem leg_failed_iff (leg : Leg Start) :
    gradeLeg leg = .failed ↔
      leg.control = .now ∧ (leg.probe = .replayed ∨ leg.probe = .refused) := by
  rcases leg with ⟨mode, control, probe⟩
  cases control <;> cases probe <;> simp [gradeLeg]

theorem leg_not_applicable_iff (leg : Leg Start) :
    gradeLeg leg = .notApplicable ↔ leg.control = .noReplay := by
  rcases leg with ⟨mode, control, probe⟩
  cases control <;> cases probe <;> simp [gradeLeg]

theorem failed_iff (legs : List (Leg Start)) :
    grade legs = .failed ↔ ∃ leg ∈ legs, gradeLeg leg = .failed := by
  simp [grade, Verdict.combine_failed_iff]

theorem no_leg_gives_no_verdict : grade [] = .couldNotRun := rfl

/-! ## Fixtures -/

structure Fixture where
  id : String
  legs : List (Leg Start)
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "every-mode-starts-from-now",
    legs := [⟨.poll, .now, .now⟩, ⟨.push, .now, .now⟩, ⟨.webhook, .now, .now⟩],
    expected := .passed },
  { id := "poll-with-no-cursor-replays",
    legs := [⟨.poll, .now, .replayed⟩, ⟨.push, .now, .now⟩], expected := .failed },
  { id := "stream-with-no-cursor-replays",
    legs := [⟨.poll, .now, .now⟩, ⟨.push, .now, .replayed⟩], expected := .failed },
  { id := "subscribe-with-no-cursor-replays",
    legs := [⟨.webhook, .now, .replayed⟩], expected := .failed },
  { id := "only-the-request-with-no-cursor-is-refused",
    legs := [⟨.poll, .now, .refused⟩], expected := .failed },
  { id := "webhook-refuses-both-poll-starts-from-now",
    legs := [⟨.poll, .now, .now⟩, ⟨.webhook, .refused, .unclear⟩], expected := .passed },
  { id := "null-replays-too", legs := [⟨.poll, .replayed, .replayed⟩],
    expected := .couldNotRun },
  { id := "no-event-arrived", legs := [⟨.push, .unclear, .unclear⟩],
    expected := .couldNotRun },
  { id := "control-from-now-probe-unclear", legs := [⟨.push, .now, .unclear⟩],
    expected := .couldNotRun },
  { id := "no-mode-could-be-tried", legs := [], expected := .couldNotRun },
  { id := "no-mode-has-replay",
    legs := [⟨.poll, .noReplay, .unclear⟩, ⟨.push, .noReplay, .unclear⟩,
      ⟨.webhook, .noReplay, .unclear⟩],
    expected := .notApplicable },
  { id := "no-replay-and-no-cursor-is-refused", legs := [⟨.poll, .noReplay, .refused⟩],
    expected := .notApplicable },
  { id := "poll-has-no-replay-stream-starts-from-now",
    legs := [⟨.poll, .noReplay, .unclear⟩, ⟨.push, .now, .now⟩], expected := .passed }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule : ∀ f ∈ fixtures, f.expected = grade f.legs := by
  decide

theorem every_verdict_exercised :
    ∀ v ∈ [Verdict.passed, .failed, .couldNotRun, .notApplicable],
      ∃ f ∈ fixtures, f.expected = v := by
  decide

structure StartFixture where
  id : String
  mode : Mode
  events : List Seen
  expected : Start
  deriving Repr

def startFixtures : List StartFixture := [
  { id := "poll-returns-nothing", mode := .poll, events := [], expected := .now },
  { id := "poll-returns-a-known-event", mode := .poll, events := [.known],
    expected := .replayed },
  { id := "poll-returns-only-older-events", mode := .poll, events := [.older, .older],
    expected := .replayed },
  { id := "stream-delivers-a-fresh-event", mode := .push, events := [.fresh],
    expected := .now },
  { id := "stream-replays-then-goes-on", mode := .push,
    events := [.older, .known, .fresh], expected := .replayed },
  { id := "stream-delivers-an-older-unseen-event", mode := .push,
    events := [.older, .fresh], expected := .unclear },
  { id := "stream-delivers-nothing", mode := .push, events := [], expected := .unclear },
  { id := "webhook-delivers-a-fresh-event", mode := .webhook, events := [.fresh],
    expected := .now },
  { id := "webhook-delivers-a-known-event-late", mode := .webhook,
    events := [.fresh, .known], expected := .replayed }
]

theorem starts_follow_from_definition :
    ∀ f ∈ startFixtures, f.expected = start f.mode f.events := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-3.test.ts` replays -/

def StartFixture.json (f : StartFixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("mode", jsonString f.mode.wire),
    ("events", jsonArray 6 (f.events.map fun seen => jsonString seen.wire)),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-3.json",
    json := tableJson "events-3"
      (sources ++ [eventsSpec "678" "ae7d93ea25a5261df5ea430fbe30f377f39e31bf844793f24d98118f5592c06f", eventsSpec "283" "d5ca784521feb49b6a77e1aa42a838b1801c3760923f2f6883ccc1daf2931566", eventsSpec "676" "ce14290777c3ccf3a76203c5976f5da2b569b24cce2b28c05c5483ac63ee95d7"])
      [probesField, ("starts", jsonArray 2 (startFixtures.map StartFixture.json))]
      (fixtures.map fun f => legsRow Start.wire f.id f.legs f.expected) }

end Conformance.Events3
