import Conformance.EventsWebhookProbe

/-!
# What events-16 and events-18 share: an endpoint that answers with a redirect

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 605 for deliveries and line 618
for the verification POST. No redirect code is exempt, and HTTP clients treat a
POST differently with each: `302` makes it a `GET`, `307` keeps it a `POST`. So
the checks try both, each with a callback URL and a second URL of its own.
`sdk/src/events-conformance/rules/redirects.ts` is the code.
-/

namespace Conformance.EventsRedirect

inductive Code where
  | found
  | temporaryRedirect
  deriving DecidableEq, Repr

def Code.wire : Code → Int
  | .found => 302
  | .temporaryRedirect => 307

/-- `followed`: the second URL got a request. -/
def gradeRedirect (followed : Bool) : Verdict :=
  if followed then .failed else .passed

theorem redirect_failed_iff (followed : Bool) :
    gradeRedirect followed = .failed ↔ followed = true := by
  cases followed <;> simp [gradeRedirect]

end Conformance.EventsRedirect
