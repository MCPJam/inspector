# Playground history cases

Ten failures that shipped in the December 25 build of the Inspector and were
fixed afterwards. Each case drives the built Playground and says whether the
recorded failure is there. The list was drafted for Q-9675 and still needs its
owner's confirmation.

## What is pinned

| | Commit | Version |
|---|---|---|
| Historical build | `f1e56a8957` | 3.35.0 |
| Other reading of "December 25" | `05872d30fb` | 3.34.3 |
| Good build | `674469d0e8` | 3.40.1 |

Every fix below landed after both historical commits, so both contain all ten
failures and the choice between them does not change the list.

Environment: the real client bundles from `scripts/visual/build.mjs`, Chromium
at 1440 × 900, and synthetic replies for the backend, MCP servers and model. No
real backend or model takes part. PH-10 has no page; it runs the judged build's
own launcher routes from its source.

## Cases and expected symptoms

| Case | Fixed by | Symptom in the historical build | Healthy outcome |
|---|---|---|---|
| PH-01 | `10cf52f3c8` (#8903) | Trace's code fails to load and the error replaces the whole app, composer included | The error stays in the trace panel with a Refresh button |
| PH-02 | `100138723e` (#9815) | The first guest-session request hangs and no second one is sent within 30 s, so the Playground never starts | A second request is sent and the composer appears |
| PH-03 | `68d5601984` (#9783) | A status list requested before the server connected arrives late and drops the server, until auto-connect brings it back | The server stays connected, with no second connect |
| PH-04 | `2ce2d30834` (#9684) | A disconnect from the previous project fails late and disconnects the same-named server in the project now open | The server stays connected |
| PH-05 | `d6d27549a9` (#9911) | All seven servers' event catalogs are read at once | At most four at a time |
| PH-06 | `d6d27549a9` (#9911) | One server connecting late makes the Playground read the other six catalogs again | Only the new server's catalog is read |
| PH-07 | `a43a940035` (#9812) | With two paused calls, the answer to the first is sent for the second, without naming the account | The answer names the call and account that asked |
| PH-08 | `1e00de9a23` (#9775) | Send stays locked after the organization's credits return | Send unlocks |
| PH-09 | `2ce2d30834` (#9684) | Removing a server deletes the same-named server of a sibling project | This project's server is deleted |
| PH-10 | `1d21c06bcc` (#9786) | Quitting a dev command leaves its server saved in a project left earlier | It is removed from both projects |

The ten cases come from eight fixes: PH-04 and PH-09 share one, as do PH-05 and
PH-06.

PC-01 runs a tool and expects its result. It is the failure control:
`PLAYGROUND_BREAK=tool-route` answers the tool route with 404 and nothing else
changes, and PC-01 has to fail then.

## How a case is judged

- `symptom`: setup finished and the recorded failure was seen. This is a detection.
- `healthy`: setup finished and the healthy outcome was seen.
- `inconclusive`: anything else, such as a page that did not start. Never a detection.

There are no retries. Each case gets a new browser context, so no state carries
over. Traces and a picture are kept for every attempt.

## Run it

From `mcpjam-inspector/`, with the judged commit checked out at `$TREE`, its
packages installed, and both clients built there by `node scripts/visual/build.mjs`:

```bash
PLAYGROUND_BUILD_DIR=$TREE/mcpjam-inspector/dist \
  npx playwright test -c playwright.playground-history.config.ts
```

Set `PLAYGROUND_CHROMIUM` to use a Chromium other than Playwright's own.
