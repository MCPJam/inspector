import Conformance.Verdict
import Conformance.Table

/-!
# The gate every Events rule check passes before it probes

**Sources.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`:

line 21
> This extension is defined for protocol revision `2026-07-28` and later.

line 78
> A client MUST NOT send them to a server that has not advertised the
> extension, and a server that does not offer it answers any `events/*`
> request with `-32601` (Method not found).

line 165
> `delivery` lists the delivery modes the event type supports. [...] No mode is
> mandatory.

So a rule about a server's Events behavior says nothing about an earlier
revision, a server that never declared Events, or one that offers no event type
the check can use: `notApplicable`. When a server that declares Events cannot
list its event types, the rule applies and the run shows nothing about it:
`couldNotRun`.

**What is proved here.** The gate lets a check probe exactly when all four
facts hold (`probes_iff_ready`), it never passes or fails a server by itself
(`gate_never_judges`), and whatever a check would grade, a closed gate wins
(`closed_gate_wins`). Every rule module grades under `underSetup`.
-/

namespace Conformance.EventsSetup

/-- How `events/list` answered before any check ran. -/
inductive ListOutcome where
  | ok
  | error (code : Option Int)
  /-- The server was never asked, because the gate was already closed. -/
  | notCalled
  deriving DecidableEq, Repr

/-- What every rule check depends on. -/
structure Setup where
  /-- The negotiated revision, or `none` when the connection reported none. -/
  revision : Option Revision := some .v2026_07_28
  /-- The server declared `io.modelcontextprotocol/events`. -/
  declared : Bool := true
  list : ListOutcome := .ok
  /-- An event type offers a delivery mode the check can use. -/
  modeOffered : Bool := true
  deriving DecidableEq, Repr

/-- Line 21: the extension starts at 2026-07-28, the newest revision here. -/
def defined : Option Revision → Bool
  | some .v2026_07_28 => true
  | _ => false

/-- The verdict the setup alone decides, or `none` when the check may probe. -/
def gate (s : Setup) : Option Verdict :=
  if !defined s.revision then some .notApplicable
  else if !s.declared then some .notApplicable
  else match s.list with
    | .error _ => some .couldNotRun
    | _ => if s.modeOffered then none else some .notApplicable

/-- A check's verdict on a run: the gate's, or its own grade. -/
def underSetup (s : Setup) (graded : Verdict) : Verdict :=
  (gate s).getD graded

/-- The setup of a server a check can probe. -/
def ready : Setup := {}

theorem ready_probes (v : Verdict) : underSetup ready v = v := rfl

theorem probes_iff_ready (s : Setup) :
    gate s = none ↔
      s.revision = some .v2026_07_28 ∧ s.declared = true ∧
        (∀ code, s.list ≠ .error code) ∧ s.modeOffered = true := by
  rcases s with ⟨revision, declared, list, modeOffered⟩
  rcases revision with _ | r
  · simp [gate, defined]
  · cases r <;> cases declared <;> cases list <;> cases modeOffered <;>
      simp [gate, defined]

theorem gate_never_judges (s : Setup) :
    gate s ≠ some .passed ∧ gate s ≠ some .failed := by
  rcases s with ⟨revision, declared, list, modeOffered⟩
  rcases revision with _ | r
  · simp [gate, defined]
  · cases r <;> cases declared <;> cases list <;> cases modeOffered <;>
      simp [gate, defined]

theorem closed_gate_wins (s : Setup) (v graded : Verdict) (h : gate s = some v) :
    underSetup s graded = v := by
  simp [underSetup, h]

/-! ## Fixtures -/

structure Fixture where
  id : String
  setup : Setup
  /-- The gate's verdict, written down by hand; `none` when the check probes. -/
  expected : Option Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "ready", setup := {}, expected := none },
  { id := "revision-2025-11-25",
    setup := { revision := some .v2025_11_25, declared := false, list := .notCalled,
               modeOffered := false },
    expected := some .notApplicable },
  { id := "revision-2025-11-25-declaring-events",
    setup := { revision := some .v2025_11_25 }, expected := some .notApplicable },
  { id := "revision-2025-06-18", setup := { revision := some .v2025_06_18 },
    expected := some .notApplicable },
  { id := "revision-2025-03-26", setup := { revision := some .v2025_03_26 },
    expected := some .notApplicable },
  { id := "no-negotiated-revision", setup := { revision := none },
    expected := some .notApplicable },
  { id := "events-not-declared",
    setup := { declared := false, list := .notCalled, modeOffered := false },
    expected := some .notApplicable },
  { id := "list-fails-with-internal-error",
    setup := { list := .error (some (-32603)), modeOffered := false },
    expected := some .couldNotRun },
  { id := "list-fails-with-no-code",
    setup := { list := .error none, modeOffered := false },
    expected := some .couldNotRun },
  { id := "no-event-type-for-the-check", setup := { modeOffered := false },
    expected := some .notApplicable }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_gate :
    ∀ f ∈ fixtures, f.expected = gate f.setup := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-setup.test.ts` replays -/

def sources : List SpecSource := [
  eventsSpec "21" "0aa8e6a4f8213ad5a90922bda34e11aa5cdffeaa4d80e1c9a5fe5c172477b91c",
  eventsSpec "78" "814714f5ffc19833b8fcbddb78f85991ec3c9a64a1e5830cd3e2700d8b124a74",
  eventsSpec "165" "577cd290655d65727c97636359b9db9bd32621d9e78b69638d27d5af85519c69"
]

def ListOutcome.json (indent : Nat) : ListOutcome → String
  | .ok => jsonObject indent [("kind", jsonString "ok")]
  | .error code => jsonObject indent [("kind", jsonString "error"),
      ("code", jsonOption jsonInt code)]
  | .notCalled => jsonObject indent [("kind", jsonString "not-called")]

def Setup.json (s : Setup) (indent : Nat) : String :=
  jsonObject indent [
    ("protocolVersion", jsonOption (fun r => jsonString r.wire) s.revision),
    ("declared", jsonBool s.declared),
    ("list", s.list.json (indent + 2)),
    ("modeOffered", jsonBool s.modeOffered)
  ]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("setup", f.setup.json 6),
    ("expected", jsonOption (fun v => jsonString v.wire) f.expected)
  ]

def table : RuleTable :=
  { file := "events-setup.json",
    json := tableJson "Events rule check setup" sources [] (fixtures.map Fixture.json) }

end Conformance.EventsSetup
