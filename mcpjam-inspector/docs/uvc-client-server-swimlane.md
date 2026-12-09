# User value chain on the client–server cut

Proposal for Findings inspect: two swimlanes, time top to bottom. Each stage sits in the lane that should look next. Diagnosis is the earliest fail.

Do not reuse Host-canvas `diagram-server` / `diagram-sandbox` / `diagram-view` tokens here. Those name iframe layers, not fail/warn. Selection chrome is a white outline; fail / warn / held stay on the stage.

## Placement

| Stage | Lane | Question |
| --- | --- | --- |
| 01 Connection | Client | Can the user establish a connection to your server? |
| 02 Discovery | Client / agent | Does the agent know your tools exist? |
| 03 Tool Selection | Client / agent | Did the agent choose the right tool for the user's intent? |
| 04 Tool Call | Server | Were the arguments valid, and faithful to the user intent? |
| 05 Tool Response | Server | Did your tool return the correct result with acceptable latency and/or clear errors, and did the agent interpret and render it correctly for the user? |
| 06 User Value | Client / agent | Did the user get what they came for? |

Call and discovery are crossings, not boxes that only live on one side. Putting call on the server is a location for “who looks next,” not a claim that the agent never composed the arguments.

```
Client / agent                         Server
---------------                        ------
01 Connection
02 Discovery
03 Selection
                                       04 Tool call
                                       05 Tool response
06 User value
```

What this rejects:

- Two equal stacks (client column vs server column) breaks time order — user value would sit above the call that precedes it.
- Host · Agent · Server is more precise but the path has to snake, and this panel is already dense.

The rule that survives the walks below: **who looks next is the earliest fail’s lane.** Recovery is a warn on the hop that recovered, not a fail that steals diagnosis from the mis-render.

---

## 1. Error, recover, mis-render

**Ask.** Export this board to Excalidraw.

**Who looks.** Client / agent — user value. Not the server team.

1. Agent selects `export_board`. Arguments are valid.
2. Server returns `isError: true` — “board locked, try `export_board_snapshot`.”
3. Agent handles it and calls `export_board_snapshot`. Arguments valid.
4. Server returns a usable snapshot payload.
5. The widget / write-up shows the wrong page. The user can see a response; it is not the board.

```
Client / agent                         Server
---------------                        ------
01 Connection     held
02 Discovery      held
03 Selection      held
                                       04 Tool call      held
                                       05 Tool response  warning
06 User value     failed
```

| Stage | State | What happened |
| --- | --- | --- |
| Connection | held | Session initialized. |
| Discovery | held | `export_board` and `export_board_snapshot` were both listed. |
| Selection | held | First pick was the advertised export tool; the retry picked the snapshot tool the error named. |
| Tool call | held | Both calls carried usable arguments. A domain error is not a call defect. |
| Tool response | warning | Findings detector `error_recovered_pass`: the first hop errored, a later hop returned usable data. Warn, not fail — the server answered, and the agent recovered. |
| User value | failed | `criterion_fail`: the user saw a tool response, but the agent bound the wrong page. The original board never left. |

**What the product would record.** Swarm Findings already tells this story: `error_recovered_pass` → response warn, `criterion_fail` → value fail, diagnosis = earliest fail = User value. The eval chain does not: any observed `toolError` fails response, so diagnosis would land on the server lane even after recovery.

---

## 2. Server error, agent stops

**Ask.** Export this board to Excalidraw.

**Who looks.** Server — tool response.

1. Agent selects `export_board`. Arguments valid.
2. Server returns `isError: true` — “board locked.”
3. Agent apologizes and stops. No second call.

```
Client / agent                         Server
---------------                        ------
01 Connection     held
02 Discovery      held
03 Selection      held
                                       04 Tool call      held
                                       05 Tool response  failed
06 User value     no finding
```

| Stage | State | What happened |
| --- | --- | --- |
| Connection | held | Session initialized. |
| Discovery | held | `export_board` was listed. |
| Selection | held | The advertised export tool was chosen. |
| Tool call | held | Arguments were valid. The handler ran. |
| Tool response | failed | `tool_errors`: the server reported a tool error and nothing later made the payload usable. |
| User value | no finding | No finding landed on this stage. This is not evidence that the stage passed — value never got a chance. |

**What the product would record.** Same first hop as the recovery case. The swimlane diverges on whether a later hop made response usable. Here response is fail, value is empty, server looks next.

---

## 3. Invented tool

**Ask.** Show me the skills catalog, then export the board.

**Who looks.** Client / agent — Discovery in Findings; Selection if you trust the eval chain.

1. `tools/list` returns `export_board`, not `listSkills`.
2. Agent calls `listSkills`. The server has no such tool.
3. Export never happens.

```
Client / agent                         Server
---------------                        ------
01 Connection     held
02 Discovery      failed
03 Selection      warning
                                       04 Tool call      no finding
                                       05 Tool response  no finding
06 User value     no finding
```

| Stage | State | What happened |
| --- | --- | --- |
| Connection | held | Session initialized. |
| Discovery | failed | `hallucinated_tool`: agents invented `listSkills`. Findings lands this on Discovery — the list the client received did not contain the name the agent then used. |
| Selection | warning | The eval chain would file `unexpectedToolCall` on Selection instead. Same session, different owner: client metadata vs agent choice. |
| Tool call | no finding | The invented name never became a valid server call. |
| Tool response | no finding | The server never ran a handler. |
| User value | no finding | The original task was never attempted. |

**What the product would record.** The two products disagree on the box, not the side of the wire. Findings: discovery fail (list vs invented name). Eval: selection fail (`unexpectedToolCall`). Both boxes are on the client lane.

---

## 4. Right tool, bad arguments

**Ask.** Move card “Launch brief” to Doing.

**Who looks.** Server lane for the call box — but the composer was the agent. Location, not cause.

1. Agent selects `move_card` — the right primitive.
2. Call sends `column: "In Progress"` instead of the server’s `"Doing"`.
3. Server rejects or no-ops. The card does not move.

```
Client / agent                         Server
---------------                        ------
01 Connection     held
02 Discovery      held
03 Selection      held
                                       04 Tool call      failed
                                       05 Tool response  no finding
06 User value     no finding
```

| Stage | State | What happened |
| --- | --- | --- |
| Connection | held | Session initialized. |
| Discovery | held | `move_card` was listed with the column enum. |
| Selection | held | The right tool was chosen. |
| Tool call | failed | `argumentMismatch`: the call was not faithful to the board’s columns. |
| Tool response | no finding | If the server also returned `isError`, response would fail too — but the earliest fail is still Call. |
| User value | no finding | The card never moved. |

**What the product would record.** Call sits on the server lane because that is who inspects the payload. The glossary is explicit: a first failed stage is a location. The arguments were written on the client.

---

## 5. Clean server, bad write-up

**Ask.** What’s on this board that slipped last week?

**Who looks.** Client / agent — user value. Server has nothing to fix.

1. Agent selects `search_cards` with a date filter. Arguments valid.
2. Server returns the three slipped cards, honest and complete.
3. Agent’s reply names two of them and invents a fourth. The user sees a response; it is not the result.

```
Client / agent                         Server
---------------                        ------
01 Connection     held
02 Discovery      held
03 Selection      held
                                       04 Tool call      held
                                       05 Tool response  held
06 User value     failed
```

| Stage | State | What happened |
| --- | --- | --- |
| Connection | held | Session initialized. |
| Discovery | held | `search_cards` was listed. |
| Selection | held | The search tool matched the ask. |
| Tool call | held | The date filter was valid. |
| Tool response | held | Usable result. The model could have written from it. |
| User value | failed | `criterion_fail`: the write-up did not satisfy the ask. The server lane is green on purpose. |

**What the product would record.** This is the recovery case without the error hop. If the swimlane cannot stay green on the server while the last client box is red, it cannot tell the MCP story.
