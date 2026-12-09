# MCP 2026-07-28: three CEO explainer scripts

Source: Kestral project [MCP 2026-07-28 — Launch Content](https://app.kestral.ai/workspace/yhNILB2/project/17IHlOQE), tasks MLC-15, MLC-5, MLC-9.

Standing rules for all three: 2026-07-28 is still a draft, every claim is client-side, and each wire claim needs raw evidence on screen rather than normalized SDK output.

---

## Script 1: Tasks, or what to do when a tool call outlives the request

Task: [MLC-15](https://app.kestral.ai/workspace/yhNILB2/task/17IR9cX9). Target runtime 2:30. Screen recording with voiceover.

**What the viewer learns:** how a tool call that takes twenty minutes gets modeled without holding a connection open.

**Setup before recording:** a task-capable server configured in MCPJam, plus the same server reachable from the CLI. Have a legacy-pinned connection ready for the era gate beat.

**Scope line to say out loud, once:** the Tasks extension carries its own version, separate from 2026-07-28. It does not ride the main 2026 claim.

| Screen | Say |
| --- | --- |
| A tool call spinning, then timing out | Some work does not fit in a request and a response. A build, a long export, a batch job. The old options were to hold a connection open for twenty minutes or invent your own polling scheme and hope the client agrees with it. |
| Call the task-creating tool, show the response | The Tasks extension makes the long job a first-class object. You create it, you observe it, you cancel it. Three steps, and each one is its own exchange you can read. |
| Step through create, poll, cancel manually | MCPJam drives that lifecycle by hand instead of hiding it behind a helper. When a task stalls, you want to see which poll came back with what, not a spinner that a library is managing for you. |
| `notifications/tasks` arriving in Tracing | Progress arrives as notifications, registered through the v2 schema overload. Watch the raw frames here. Server authors tend to get the registration wrong before anything else. |
| Same drive from the CLI | The same manual drive is in the CLI, so this fits a script or a CI job, not only an interactive session. |
| Point at a legacy-pinned connection | Point a task-capable server at a legacy connection and the capability is not there to negotiate. Watch what the client actually does rather than assuming it degrades politely. |
| Run the tasks conformance checks | The conformance suite has checks for this. If you write servers, run them and tell me what breaks. |

**Verify before publishing:** task-filtered notifications (#3536) is not on `mcpjam/main` as of this writing. Check main before filming, and cut the beat rather than demoing it.

---

## Script 2: MRTR, or the tool call that asks you a question

Task: [MLC-5](https://app.kestral.ai/workspace/yhNILB2/task/17ILlvAA). Target runtime 3:00. Screen recording with voiceover.

**What the viewer learns:** how a tool asks for a missing input mid-call, and why decline and cancel are ordinary responses.

**Setup before recording:** a server with one form-mode `input_required` tool and one URL-mode tool. Also a hostile test server that embeds an undeclared sampling leg, for the rejection beat.

| Screen | Say |
| --- | --- |
| A tool call failing on a missing argument | A tool needs one thing the model did not give it. A date, a confirmation, an account to charge. Most tools today return an error and hope the next attempt guesses better. |
| Call the tool, show `input_required` in the response | In 2026, `tools/call` can come back with `input_required` and an elicitation attached instead of a final result. Same for `resources/read` and `prompts/get`. The call is not over. It is waiting on you. |
| Fill the form, show the follow-up round | Form mode. The server describes the field it needs, you answer, the call resumes. Multi-round tool result, which is where MRTR comes from. |
| Trigger the URL-mode tool | URL mode hands you somewhere to go instead. In the modern flow there is no `elicitationId` and no completion notification, so nothing tells the client when you came back. That changes how you build the waiting state. |
| Decline the elicitation, show the response frame | Now decline it. That is a response, not an error. So is cancel. Plenty of clients turn both into failures, and then a user who said no looks identical to a server that broke. |
| Show the manual stepper, not an auto-fulfilled call | MCPJam steps through the rounds by hand. Auto-fulfillment hides the exact rounds you opened the debugger to see, and it does not work for hosted workers. |
| Hostile server: undeclared sampling leg is refused, evidence rendered | Here is a server embedding a leg we never declared support for. It gets refused, and the evidence is on screen. That is the check you want in a client you are trusting with credentials. |
| Side by side with 2025-11-25 `elicitation/create` | If you know the 2025 flow, this is the same instinct with the round attached to the call rather than arriving unsolicited. Worth knowing both, because you will debug servers speaking either one. |

---

## Script 3: Step-up authorization, or asking for one scope instead of all of them

Task: [MLC-9](https://app.kestral.ai/workspace/yhNILB2/task/17INfQYe). Target runtime 3:00. Screen recording with voiceover, using the step-by-step OAuth view.

**What the viewer learns:** what happens when a tool needs a scope the current token does not carry.

**Setup before recording:** a server whose write tool requires a scope the initial grant excludes, so `insufficient_scope` fires on camera.

| Screen | Say |
| --- | --- |
| A tool call returning `insufficient_scope` | The token is valid. It is missing one scope. Historically this ends in a 403, then a full re-authorization where the user approves a screen of permissions and hopes for the best. |
| The step-up prompt showing only the missing scopes | Runtime scope step-up, SEP-2350. The failure triggers re-authorization for the missing scopes, and the user is shown which extra scopes they are granting. Consent stays attached to the thing that needed it. |
| Approve, show the retried call succeeding | Approve, the call retries, done. If you ship an agent, that gives every consent a timestamp and a reason you can point at later. |
| Protected Resource Metadata and the resource indicator in the flow | Second change. Resource indicators plus Protected Resource Metadata scope a token to one resource server. A token minted for your billing server should be useless at your files server. This is the mechanism that makes that true. |
| Per-server path-scoped authorization server toggle | Path-scoped authorization servers are opt-in per server rather than on by default. [ENGINEERING: give me the one-line reason so I can say it accurately.] |
| DCR marked deprecated in the client | Dynamic Client Registration is deprecated, not removed. Deprecated means still there and still working. CIMD is what replaces it. |
| Conformance checks running against the authorization server | These checks test the authorization server's obligations, not only our client. Where the spec says MUST, we say MUST. Where it says SHOULD, we say SHOULD, and we do not upgrade one into the other to make a slide land better. |

**Next step for the viewer:** point the conformance suite at your own authorization server and see which obligations it misses.

---

## Open questions

1. Why path-scoped authorization servers are opt-in. MLC-9 lists it as a point to cover but not the rationale. Needed for script 3.
2. Current state of #3536 on `mcpjam/main`, per the honesty constraint on MLC-15.
3. Runtime targets above are proposals. Tell me if the demo video in MLC-2 sets a house length these should match.
