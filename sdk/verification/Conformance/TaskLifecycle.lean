import Conformance.Verdict
import Conformance.Table

/-!
# Task status lifecycle: a state machine with no check yet

**Sources.**
- Core spec at `8c5d07c80`, `docs/specification/2025-11-25/basic/utilities/tasks.mdx`,
  lines 402–407:
  > Tasks **MUST** begin in the `working` status when created. Receivers
  > **MUST** only transition tasks through the following valid paths: From
  > `working`: … `input_required`, `completed`, `failed`, or `cancelled`. From
  > `input_required`: … `working`, `completed`, `failed`, or `cancelled`.
  > Tasks with a `completed`, `failed`, or `cancelled` status are in a terminal
  > state and **MUST NOT** transition to any other status
- The Tasks extension at `09781e83a`, `specification/2026-07-28/tasks.md`,
  line 298:
  > The initial `status` may have any valid Task Status value, including
  > `"completed"` or `"failed"`.

**Gap.** No SDK check grades transitions or terminal states today:
`tasks-get-status-valid` checks each status value, and polling stops at the
first terminal status, so a change after it is never observed. The model
below states the 2025-11-25 machine and proves its properties, so a future
check has a reviewed rule to replay against.

**Ruling TASK-A1 (Marcelo, 18 Dec): grade transitions on the 2025-11-25 wire
only.** The 2026-07-28 extension draws the same paths as a diagram with no
MUST, and allows any initial status, so a future transitions check is not
applicable there.
-/

namespace Conformance.TaskLifecycle

inductive Status where
  | working
  | inputRequired
  | completed
  | failed
  | cancelled
  deriving DecidableEq, Repr

def Status.wire : Status → String
  | .working => "working"
  | .inputRequired => "input_required"
  | .completed => "completed"
  | .failed => "failed"
  | .cancelled => "cancelled"

def Status.terminal : Status → Bool
  | .completed | .failed | .cancelled => true
  | _ => false

/-- A transition the 2025-11-25 text allows. Staying in a status is not a transition. -/
def step : Status → Status → Bool
  | .working, .inputRequired | .working, .completed | .working, .failed
  | .working, .cancelled => true
  | .inputRequired, .working | .inputRequired, .completed | .inputRequired, .failed
  | .inputRequired, .cancelled => true
  | _, _ => false

/-- Consecutive observations either repeat a status or take an allowed step. -/
def validFrom : Status → List Status → Bool
  | _, [] => true
  | s, t :: rest => (s == t || step s t) && validFrom t rest

/-- A trace of observed statuses that the 2025-11-25 lifecycle allows. -/
def valid2025 : List Status → Bool
  | [] => true
  | s :: rest => s == .working && validFrom s rest

def allStatuses : List Status := [.working, .inputRequired, .completed, .failed, .cancelled]

/-- Nothing leaves a terminal status. -/
theorem terminal_has_no_step : ∀ s ∈ allStatuses, ∀ t ∈ allStatuses,
    s.terminal = true → step s t = false := by decide

/-- Every non-terminal status can still finish. -/
theorem nonterminal_can_finish : ∀ s ∈ allStatuses,
    s.terminal = false → step s .completed = true := by decide

/-- Once a valid trace reaches a terminal status it stays there. -/
theorem terminal_absorbs (s : Status) (h : s.terminal = true) :
    ∀ rest : List Status, validFrom s rest = true → ∀ t ∈ rest, t = s := by
  intro rest
  induction rest with
  | nil => simp
  | cons t rest ih =>
    intro hv u hu
    simp only [validFrom, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq] at hv
    obtain ⟨hst, hrest⟩ := hv
    have hts : t = s := by
      rcases hst with h1 | h1
      · exact h1.symm
      · cases s <;> cases t <;> simp_all [Status.terminal, step]
    subst hts
    rcases List.mem_cons.mp hu with h2 | h2
    · exact h2
    · exact ih hrest u h2

/-! ## The check that exists: `tasks-get-status-valid` -/

/-- One `tasks/get` answer's status, as it arrives. -/
inductive Observed where
  | status (s : Status)
  | unknown (text : String)
  | notAString
  | missing
  deriving DecidableEq, Repr

def Observed.ok : Observed → Bool
  | .status _ => true
  | _ => false

def gradeStatuses (answers : List Observed) : Verdict :=
  if answers.isEmpty then .couldNotRun
  else if answers.all Observed.ok then .passed
  else .failed

/-! ## Fixtures: `tests/support/extension-tasks-fixture.ts` on 2026-07-28 -/

/-- What the fixture serves. `misbehave` overrides the `tasks/get` answers:
every one, except `statusNumber`, which changes only the first. -/
inductive Misbehave where
  | none
  | statusText (text : String)
  | omitStatus
  | statusNumber
  deriving DecidableEq, Repr

structure Fixture where
  id : String
  /-- The statuses the task moves through, one phase each. -/
  phases : List Status
  misbehave : Misbehave := .none
  /-- The tool answers with a plain result and makes no task. -/
  syncTool : Bool := false
  expected : Verdict
  /-- Written down by hand: whether the observed trace is a valid 2025-11-25 lifecycle. -/
  valid2025 : Bool
  deriving Repr

/-- The answers the check reads: one per phase, until the first terminal one. -/
def Fixture.observed (f : Fixture) : List Observed :=
  let seen := (f.phases.takeWhile (fun s => !s.terminal)) ++
    ((f.phases.dropWhile (fun s => !s.terminal)).take 1)
  match f.misbehave, seen with
  | .none, _ => seen.map .status
  | .statusText text, _ => seen.map fun _ => .unknown text
  | .omitStatus, _ => seen.map fun _ => .missing
  -- Only the first answer carries the number, as in the existing S249 test.
  | .statusNumber, [] => []
  | .statusNumber, _ :: rest => .notAString :: rest.map .status

def Fixture.verdict (f : Fixture) : Verdict :=
  if f.syncTool then .notApplicable else gradeStatuses f.observed

def Fixture.lifecycle2025 (f : Fixture) : Bool := TaskLifecycle.valid2025 f.phases

def fixtures : List Fixture := [
  { id := "works-then-completes", phases := [.working, .completed], expected := .passed,
    valid2025 := true },
  { id := "asks-for-input-first", phases := [.inputRequired, .working, .completed],
    expected := .passed, valid2025 := false },
  { id := "unknown-status", phases := [.working, .completed], misbehave := .statusText "paused",
    expected := .failed, valid2025 := true },
  { id := "no-status", phases := [.working, .completed], misbehave := .omitStatus,
    expected := .failed, valid2025 := true },
  { id := "numeric-status", phases := [.working, .completed], misbehave := .statusNumber,
    expected := .failed, valid2025 := true },
  { id := "plain-result-no-task", phases := [.working, .completed], syncTool := true,
    expected := .notApplicable, valid2025 := true }
]

/-- Change any `expected` or `valid2025` above and this proof fails. -/
theorem expectations_follow_from_rules :
    ∀ f ∈ fixtures, f.expected = f.verdict ∧ f.valid2025 = f.lifecycle2025 := by
  decide

/-! ## Export: the table `sdk/tests/verification/task-lifecycle.test.ts` replays -/

def sources : List SpecSource := [
  coreSpec "docs/specification/2025-11-25/basic/utilities/tasks.mdx" "402-407" "9ad5397e53226bddb14c5979d6d51c42b5c98cbedc4f76a0f663d90d8eec23d5",
  { repo := "modelcontextprotocol/ext-tasks",
    commit := "09781e83a0ff0367b7df591ceb21ad9562d0e229",
    path := "specification/2026-07-28/tasks.md", lines := "298-298",
    excerptSha256 := "db57f953833f1643dea34a00ea014453ecea88da3021318e1c1e41674b9c26b4" }
]

def Misbehave.json : Misbehave → String
  | .none => "null"
  | .statusText text => jsonObject 6 [("status", jsonString text)]
  | .omitStatus => jsonObject 6 [("omitTaskFields", "[\"status\"]")]
  | .statusNumber => jsonObject 6 [("statusNumber", "42")]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("phases", "[" ++ ", ".intercalate (f.phases.map (jsonString ·.wire)) ++ "]"),
    ("misbehave", f.misbehave.json),
    ("syncTool", jsonBool f.syncTool),
    ("expected", jsonString f.expected.wire),
    ("validLifecycle2025", jsonBool f.valid2025)
  ]

def table : RuleTable :=
  { file := "task-lifecycle.json",
    json := tableJson "tasks-get-status-valid" sources
      [("gap", jsonString "No check grades status transitions or terminal states."),
       ("ruling", jsonObject 2 [
         ("id", jsonString "TASK-A1"),
         ("decidedOn", jsonString "2026-12-18"),
         ("reading", jsonString "2025-11-25-only")
       ])]
      (fixtures.map Fixture.json) }

end Conformance.TaskLifecycle
