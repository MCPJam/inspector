import Conformance.Verdict
import Conformance.Table

/-!
# events-2 · a quiet push stream carries heartbeats

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 367:

> The server MUST send periodic keepalive messages on the push stream, so that
> the client can tell "nothing to send" from "the connection is dead". The
> heartbeat is `{"jsonrpc":"2.0","method":"notifications/events/heartbeat",...}`.
> [...] The SSE comment form (`: keepalive`) is not used

How long is too long, line 368:
> A client that has received no message on the stream for three times the
> granted `heartbeatMs`, counted from `notifications/events/active`, SHOULD
> treat the stream as dead

**The check.** It opens a stream, reads the granted interval off
`notifications/events/active`, and watches until a heartbeat arrives or the
stream has carried no JSON-RPC message for three intervals. An SSE comment is
not a message, so a stream that sends only comments is silent here.

**What is proved here.** One heartbeat is enough to pass (`heartbeat_passes`);
a failure needs a known interval and three of them in silence (`failed_iff`),
so a busy stream or a stream with no stated interval is never failed.
-/

namespace Conformance.Events2

structure Observation where
  /-- The stream was confirmed with `notifications/events/active`. -/
  opened : Bool := true
  /-- `heartbeatMs` on that message, when it is a whole number of ms. -/
  grantMs : Option Nat := some 1000
  heartbeat : Bool := false
  /-- The longest time the open stream carried no message. -/
  silentMs : Nat := 0
  deriving DecidableEq, Repr

/-- The silence after which a client treats the stream as dead. -/
def deadAfter (grantMs : Nat) : Nat := 3 * grantMs

def grade (o : Observation) : Verdict :=
  if !o.opened then .couldNotRun
  else if o.heartbeat then .passed
  else match o.grantMs with
    | none => .couldNotRun
    | some grant =>
      if 0 < grant ∧ deadAfter grant ≤ o.silentMs then .failed else .couldNotRun

theorem heartbeat_passes (o : Observation) (open_ : o.opened = true)
    (h : o.heartbeat = true) : grade o = .passed := by
  simp [grade, open_, h]

theorem failed_iff (o : Observation) :
    grade o = .failed ↔
      o.opened = true ∧ o.heartbeat = false ∧
        ∃ grant, o.grantMs = some grant ∧ 0 < grant ∧ deadAfter grant ≤ o.silentMs := by
  rcases o with ⟨opened, grantMs, heartbeat, silentMs⟩
  cases opened <;> cases heartbeat <;> cases grantMs <;> simp [grade]

/-- A stream that never fell silent long enough is not failed. -/
theorem busy_stream_is_not_failed (o : Observation) (grant : Nat)
    (h : o.grantMs = some grant) (busy : o.silentMs < deadAfter grant) :
    grade o ≠ .failed := by
  intro failed
  obtain ⟨_, _, g, hg, _, dead⟩ := (failed_iff o).mp failed
  rw [h] at hg
  cases hg
  omega

/-! ## Fixtures -/

structure Fixture where
  id : String
  observation : Observation
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "heartbeat-on-a-quiet-stream",
    observation := { heartbeat := true, silentMs := 1000 }, expected := .passed },
  { id := "late-heartbeat", observation := { heartbeat := true, silentMs := 2900 },
    expected := .passed },
  { id := "heartbeat-with-no-stated-interval",
    observation := { grantMs := none, heartbeat := true, silentMs := 500 },
    expected := .passed },
  { id := "silent-for-three-intervals", observation := { silentMs := 3000 },
    expected := .failed },
  { id := "silent-for-longer", observation := { grantMs := some 250, silentMs := 800 },
    expected := .failed },
  { id := "silent-for-just-under-three-intervals", observation := { silentMs := 2999 },
    expected := .couldNotRun },
  { id := "silent-with-no-stated-interval",
    observation := { grantMs := none, silentMs := 60000 }, expected := .couldNotRun },
  { id := "interval-of-zero", observation := { grantMs := some 0, silentMs := 5000 },
    expected := .couldNotRun },
  { id := "stream-never-opened",
    observation := { opened := false, grantMs := none }, expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = grade f.observation := by
  decide

theorem every_verdict_exercised :
    ∀ v ∈ [Verdict.passed, .failed, .couldNotRun],
      ∃ f ∈ fixtures, f.expected = v := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-2.test.ts` replays -/

def sources : List SpecSource := [
  eventsSpec "367-368" "7dc00b6d399c9f842e087565ab5d77d1062bff7d38bd98bd041bb7619c2f4be5"
]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [
      ("opened", jsonBool f.observation.opened),
      ("grantMs", jsonOption toString f.observation.grantMs),
      ("heartbeat", jsonBool f.observation.heartbeat),
      ("silentMs", toString f.observation.silentMs)
    ]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-2.json",
    json := tableJson "events-2" sources [] (fixtures.map Fixture.json) }

end Conformance.Events2
