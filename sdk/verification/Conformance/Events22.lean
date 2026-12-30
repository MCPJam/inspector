import Conformance.EventsWebhookProbe

/-!
# events-22 · a grant is not longer than the client suggested

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 460:

> `refreshBefore` (response) is the grant. It SHOULD be less than or equal to
> the suggestion. […] The one sanctioned exception is a server-side floor: a
> server MAY clamp an impractically short suggestion up to its minimum TTL.

**The check.** It suggests one hour, as the spec's own example does (line 430).
That is not "impractically short": line 463 says that "grants from a few minutes
up to about a day cover most deployments". No expiry is longer than any
suggestion (line 461: "no expiry exceeds every finite suggestion").

**Reading the check makes.** `refreshBefore` is a time on the server's clock.
The check measures it with its own, and forgives a difference of 5 minutes.

**A SHOULD.** `failed` means that the rule is broken. The run reports that as a
warning, never as a failure.

**What is proved here.** A server that grants no more than was suggested passes
whenever the two clocks are at most 5 minutes apart (`good_server_passes`), and
the rule is broken exactly by a longer grant (`failed_iff`).
-/

namespace Conformance.Events22

open EventsWebhookProbe

/-- The `ttlMs` that the check sends: one hour. -/
def suggestedMs : Int := 3600000

/-- How far apart the two clocks may be: 5 minutes. -/
def clockSlackMs : Int := 300000

/-- `refreshBefore`, as time left when the answer arrived. -/
inductive Grant where
  | lasts (ms : Int)
  /-- `null`. -/
  | forever
  /-- Missing, or not a date. That breaks another line of the spec. -/
  | unreadable
  deriving DecidableEq, Repr

structure Observation where
  /-- The answer to `events/subscribe`. -/
  reply : Reply
  grant : Grant
  deriving DecidableEq, Repr

def gradeGrant : Grant → Verdict
  | .lasts ms => if ms ≤ suggestedMs + clockSlackMs then .passed else .failed
  | .forever => .failed
  | .unreadable => .couldNotRun

def grade (o : Observation) : Verdict :=
  withControl o.reply (gradeGrant o.grant)

theorem failed_iff (o : Observation) :
    grade o = .failed ↔
      o.reply = .accepted ∧
        (o.grant = .forever ∨
          ∃ ms, o.grant = .lasts ms ∧ suggestedMs + clockSlackMs < ms) := by
  unfold grade
  rw [withControl_failed_iff]
  refine and_congr_right fun _ => ?_
  cases o.grant with
  | lasts ms => simp [gradeGrant, Int.not_le]
  | forever => simp [gradeGrant]
  | unreadable => simp [gradeGrant]

/-- `ahead` is how far the server's clock is ahead of the check's. -/
theorem good_server_passes (granted ahead : Int)
    (short : granted ≤ suggestedMs) (close : ahead ≤ clockSlackMs) :
    grade ⟨.accepted, .lasts (granted + ahead)⟩ = .passed := by
  have h : granted + ahead ≤ suggestedMs + clockSlackMs := by omega
  simp [grade, withControl, gradeGrant, h]

/-! ## Fixtures -/

structure Fixture where
  id : String
  observation : Observation
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "exactly-an-hour", observation := ⟨.accepted, .lasts suggestedMs⟩,
    expected := .passed },
  { id := "a-minute", observation := ⟨.accepted, .lasts 60000⟩, expected := .passed },
  { id := "already-over", observation := ⟨.accepted, .lasts (-1000)⟩,
    expected := .passed },
  { id := "an-hour-and-the-clocks-five-minutes-apart",
    observation := ⟨.accepted, .lasts 3900000⟩, expected := .passed },
  { id := "a-moment-longer-than-that",
    observation := ⟨.accepted, .lasts 3900001⟩, expected := .failed },
  { id := "a-day", observation := ⟨.accepted, .lasts 86400000⟩, expected := .failed },
  { id := "no-expiry", observation := ⟨.accepted, .forever⟩, expected := .failed },
  { id := "not-a-date", observation := ⟨.accepted, .unreadable⟩,
    expected := .couldNotRun },
  { id := "subscribe-refused",
    observation := ⟨.refused callbackEndpointError, .unreadable⟩,
    expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = grade f.observation := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-22.test.ts` replays -/

def Grant.json : Grant → String
  | .lasts ms => jsonObject 8 [("kind", jsonString "lasts"), ("ms", jsonInt ms)]
  | .forever => jsonObject 8 [("kind", jsonString "forever")]
  | .unreadable => jsonObject 8 [("kind", jsonString "unreadable")]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [
      ("reply", f.observation.reply.json 8),
      ("grant", f.observation.grant.json)]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-22.json",
    json := tableJson "events-22" [
        eventsSpec "460" "f260236b7abad1026d0136115f62da25d6996144496ba1762964e74047633472",
        eventsSpec "461" "7a16b1610d6c9f1ce7caabc37a0499bcc8fa44c6aa809420e35e6f2c37231ead"
      ] [shouldField] (fixtures.map Fixture.json) }

end Conformance.Events22
