import Conformance.Verdict
import Conformance.Table

/-!
# Which protocol checks apply at which revision

**Source.** Core spec at `8c5d07c80`, `docs/specification/2026-07-28/changelog.mdx`,
lines 12–16: 2026-07-28 removes protocol-level sessions and the
`initialize` handshake, carries the version and capabilities in every
request's `_meta`, and adds `server/discover`. So the checks split into a
legacy era (2025-03-26, 2025-06-18, 2025-11-25) and a modern era
(2026-07-28), and a few legacy rules first appear in 2025-06-18.

**What is proved here.** No modern-only check runs on a 2025 revision and no
legacy-only check on 2026-07-28; within an era, a check that applies at one
revision applies at every later one; and how many checks each revision runs.
The SDK test replays all 84 × 4 pairs against `checkRunsOnVersion` and the
run-time not-applicable gate, and fails on a check id this table doesn't
list.

The table was seeded on 17 Dec 2026 from the SDK's `CHECK_ERAS` and
`CHECK_FIRST_PROTOCOL_VERSION`; from here on it is the reviewed source, and
the SDK must agree with it.
-/

namespace Conformance.CheckEras

inductive Era where
  | legacy
  | modern
  deriving DecidableEq, Repr

def _root_.Conformance.Revision.era : Revision → Era
  | .v2025_03_26 => .legacy
  | .v2025_06_18 => .legacy
  | .v2025_11_25 => .legacy
  | .v2026_07_28 => .modern

def _root_.Conformance.Revision.rank : Revision → Nat
  | .v2025_03_26 => 0
  | .v2025_06_18 => 1
  | .v2025_11_25 => 2
  | .v2026_07_28 => 3

def allRevisions : List Revision := [.v2025_03_26, .v2025_06_18, .v2025_11_25, .v2026_07_28]

structure CheckEras where
  id : String
  eras : List Era
  firstVersion : Option Revision := none
  deriving Repr

def runsOn (c : CheckEras) (r : Revision) : Bool :=
  c.eras.contains r.era &&
    match c.firstVersion with
    | none => true
    | some first => first.rank ≤ r.rank

def checks : List CheckEras := [
  { id := "server-initialize", eras := [.legacy] },
  { id := "ping", eras := [.legacy] },
  { id := "meta-key-prefix-format", eras := [.legacy, .modern], firstVersion := some .v2025_06_18 },
  { id := "meta-key-prefix-label-edges", eras := [.legacy, .modern], firstVersion := some .v2025_06_18 },
  { id := "meta-key-prefix-label-chars", eras := [.legacy, .modern], firstVersion := some .v2025_06_18 },
  { id := "logging-set-level", eras := [.legacy] },
  { id := "logging-capability-declared", eras := [.legacy, .modern] },
  { id := "completion-complete", eras := [.legacy, .modern] },
  { id := "completions-capability-declared", eras := [.legacy, .modern] },
  { id := "capabilities-consistent", eras := [.legacy, .modern] },
  { id := "messages-utf8-encoded", eras := [.legacy, .modern] },
  { id := "meta-key-name-edges", eras := [.legacy, .modern], firstVersion := some .v2025_06_18 },
  { id := "tools-list", eras := [.legacy, .modern] },
  { id := "tools-input-schemas-valid", eras := [.legacy, .modern] },
  { id := "tools-x-mcp-header-declarations-valid", eras := [.modern] },
  { id := "prompts-list", eras := [.legacy, .modern] },
  { id := "prompt-embedded-resource-uri-valid", eras := [.legacy, .modern] },
  { id := "prompt-embedded-resource-mime-type", eras := [.legacy, .modern] },
  { id := "prompt-embedded-resource-text-or-blob", eras := [.legacy, .modern] },
  { id := "prompt-image-data-base64", eras := [.legacy, .modern] },
  { id := "prompt-audio-data-base64", eras := [.legacy, .modern] },
  { id := "prompt-image-mime-type-valid", eras := [.legacy, .modern] },
  { id := "prompt-audio-mime-type-valid", eras := [.legacy, .modern] },
  { id := "resources-list", eras := [.legacy, .modern] },
  { id := "resource-uri-valid", eras := [.legacy, .modern] },
  { id := "resource-custom-uri-scheme-rfc3986", eras := [.legacy, .modern], firstVersion := some .v2025_06_18 },
  { id := "protocol-invalid-method-error", eras := [.legacy, .modern] },
  { id := "error-response-echoes-request-id", eras := [.legacy, .modern] },
  { id := "late-cancellation-tolerated", eras := [.legacy] },
  { id := "localhost-host-rebinding-rejected", eras := [.legacy, .modern] },
  { id := "server-sse-polling-session", eras := [.legacy] },
  { id := "server-sse-streams-functional", eras := [.legacy] },
  { id := "notification-post-accepted", eras := [.legacy] },
  { id := "get-stream-or-405", eras := [.legacy] },
  { id := "session-id-visible-ascii", eras := [.legacy] },
  { id := "post-response-content-type", eras := [.legacy, .modern] },
  { id := "modern-client-handshake", eras := [.modern] },
  { id := "modern-server-discover", eras := [.modern] },
  { id := "modern-declared-list-answered", eras := [.modern] },
  { id := "modern-result-type-present", eras := [.modern] },
  { id := "modern-result-type-known", eras := [.modern] },
  { id := "modern-input-required-only-on-mrtr-methods", eras := [.modern] },
  { id := "modern-no-server-requests-on-stream", eras := [.modern] },
  { id := "modern-cacheable-result-hints", eras := [.modern] },
  { id := "modern-cache-hint-coverage", eras := [.modern] },
  { id := "modern-cache-hint-values-valid", eras := [.modern] },
  { id := "modern-cache-scope-stable-across-pages", eras := [.modern] },
  { id := "modern-protocol-version-header-mismatch", eras := [.modern] },
  { id := "modern-method-header-mismatch", eras := [.modern] },
  { id := "modern-name-header-mismatch", eras := [.modern] },
  { id := "modern-param-header-mismatch", eras := [.modern] },
  { id := "modern-param-header-base64-decoded", eras := [.modern] },
  { id := "modern-param-header-missing-rejected", eras := [.modern] },
  { id := "modern-missing-name-header-error-code", eras := [.modern] },
  { id := "modern-param-header-not-expected-when-absent", eras := [.modern] },
  { id := "progress-values-increase", eras := [.legacy, .modern] },
  { id := "progress-token-from-active-request", eras := [.legacy, .modern] },
  { id := "progress-only-while-in-progress", eras := [.legacy, .modern] },
  { id := "modern-param-header-mismatch-rejected", eras := [.modern] },
  { id := "modern-unsupported-version-error", eras := [.modern] },
  { id := "modern-missing-method-header-rejected", eras := [.modern] },
  { id := "modern-missing-name-header-status", eras := [.modern] },
  { id := "modern-missing-version-header-rejected", eras := [.modern] },
  { id := "modern-header-names-case-insensitive", eras := [.modern] },
  { id := "modern-undeclared-capability-error", eras := [.modern] },
  { id := "modern-input-requests-known-kinds", eras := [.modern] },
  { id := "modern-server-requests-use-mrtr", eras := [.modern] },
  { id := "modern-input-request-keys-unique", eras := [.modern] },
  { id := "modern-removed-methods-not-found", eras := [.modern] },
  { id := "modern-resource-not-found-invalid-params", eras := [.modern] },
  { id := "modern-resource-read-no-empty-contents", eras := [.modern] },
  { id := "modern-tool-output-schema-conformant", eras := [.legacy, .modern], firstVersion := some .v2025_06_18 },
  { id := "modern-logs-require-log-level", eras := [.modern] },
  { id := "modern-stream-notifications-relate-to-request", eras := [.modern] },
  { id := "modern-subscription-ack-precedes-notifications", eras := [.modern] },
  { id := "modern-subscription-filter-and-tagging", eras := [.modern] },
  { id := "modern-no-requests-on-listen-stream", eras := [.modern] },
  { id := "wire-schema-valid", eras := [.legacy, .modern] },
  { id := "modern-missing-client-capabilities-rejected", eras := [.modern] },
  { id := "modern-missing-envelope-status-400", eras := [.modern] },
  { id := "modern-missing-meta-rejected", eras := [.modern] },
  { id := "modern-missing-protocol-version-rejected", eras := [.modern] },
  { id := "notification-refusal-http-error", eras := [.legacy, .modern] },
  { id := "protocol-version-header-invalid-rejected", eras := [.legacy], firstVersion := some .v2025_06_18 }
]

theorem every_check_has_an_era : ∀ c ∈ checks, c.eras ≠ [] := by decide

theorem modern_only_never_on_2025 :
    ∀ c ∈ checks, c.eras = [.modern] → ∀ r ∈ allRevisions, r.era = .legacy → runsOn c r = false := by
  decide

theorem legacy_only_never_on_2026 :
    ∀ c ∈ checks, c.eras = [.legacy] → runsOn c .v2026_07_28 = false := by
  decide

/-- Within an era, applying at one revision means applying at every later one. -/
theorem later_revisions_keep_a_check :
    ∀ c ∈ checks, ∀ r ∈ allRevisions, ∀ w ∈ allRevisions,
      r.era = w.era → r.rank ≤ w.rank → runsOn c r = true → runsOn c w = true := by
  decide

theorem checks_per_revision :
    (checks.filter (runsOn · .v2025_03_26)).length = 35 ∧
    (checks.filter (runsOn · .v2025_06_18)).length = 42 ∧
    (checks.filter (runsOn · .v2025_11_25)).length = 42 ∧
    (checks.filter (runsOn · .v2026_07_28)).length = 74 := by
  decide

/-! ## Export: the table `sdk/tests/verification/check-eras.test.ts` replays -/

def source : SpecSource :=
  coreSpec "docs/specification/2026-07-28/changelog.mdx" "12-16" "38d9edf16cc24f9dccb4026b152cf2d86f52e2154edfb871e54c932b2472307f"

def Era.wire : Era → String
  | .legacy => "legacy"
  | .modern => "modern"

def CheckEras.json (c : CheckEras) : String :=
  jsonObject 4 [
    ("id", jsonString c.id),
    ("eras", "[" ++ ", ".intercalate (c.eras.map (jsonString ·.wire)) ++ "]"),
    ("appliesAt", "[" ++ ", ".intercalate
      ((allRevisions.filter (runsOn c)).map (jsonString ·.wire)) ++ "]")
  ]

def table : RuleTable :=
  { file := "check-eras.json",
    json := tableJson "protocol check applicability" [source] [] (checks.map CheckEras.json) }

end Conformance.CheckEras
