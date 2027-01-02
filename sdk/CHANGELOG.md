# `@mcpjam/sdk` changelog

## 12.14.0

### Minor Changes

- [#9033](https://github.com/MCPJam/inspector/pull/9033) [`7e14811`](https://github.com/MCPJam/inspector/commit/7e14811cbaad05bc0d6ae9e0a08221efd43c6dd9) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - A malformed MCP extension probe row in the host catalog is now dropped instead of failing the whole catalog, and an unknown probe level reads as untested. A probe run link is kept only when it is an https run page on the prober, which `@mcpjam/sdk/host-compat` now checks with `proberRunUrl` and `PROBER_RUN_HOSTS`. On caniuse.dev, a client with its own extension result counts toward the score, and a compare link to one capability (`?capability=`) shows only that row, while typed searches still match every row they name.

### Patch Changes

- [#8574](https://github.com/MCPJam/inspector/pull/8574) [`4022f45`](https://github.com/MCPJam/inspector/commit/4022f45c106c0359eaa63d86bed2f129e3209b0e) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Show Skills over MCP support for interactive Claude Code sessions in the host compatibility catalog.

- [#9894](https://github.com/MCPJam/inspector/pull/9894) [`0c7da12`](https://github.com/MCPJam/inspector/commit/0c7da1240057f33ce33e5fe3fb3be886e4eb0519) Thanks [@mcpjam-jamos](https://github.com/apps/mcpjam-jamos)! - Commands stopped with Ctrl+C or SIGTERM are now counted as interrupted (the same opt-outs apply). Closing the CLI's output early, as `| head` does, no longer crashes it. Each connection attempt has a timeout, including the fallback to SSE. Cancelling a stalled connection releases the timer so the process can exit.

- [#9193](https://github.com/MCPJam/inspector/pull/9193) [`d331d63`](https://github.com/MCPJam/inspector/commit/d331d63393f8899c2b70b7d450a12254cff6e2a0) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Compare measured tool result visibility and output limits by client and mode. Refresh the bundled model preferences for Claude web, ChatGPT web, Grok Bot and OpenCode.

- [#9877](https://github.com/MCPJam/inspector/pull/9877) [`a57a53f`](https://github.com/MCPJam/inspector/commit/a57a53f6d04d15528a3844c73801f9b15f009f4a) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Events conformance checks have shorter names and a description for every check. OAuth check names no longer repeat the suite name.

- [#9899](https://github.com/MCPJam/inspector/pull/9899) [`16dbf77`](https://github.com/MCPJam/inspector/commit/16dbf7743f3370ed19ee92dca28ad68a1f3554c9) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Events checks share the run deadline and ignore legacy delivery waits. Independent checks can run together. Checks that may receive the same event run in sequence, with configured triggers first.

- [#9897](https://github.com/MCPJam/inspector/pull/9897) [`2bddc7b`](https://github.com/MCPJam/inspector/commit/2bddc7ba2f1df9ba17063d53deb78cb4b28cde95) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Events conformance releases push timers when delivery completes and responds to cancellation while a trigger is in flight.

- [#9905](https://github.com/MCPJam/inspector/pull/9905) [`0114629`](https://github.com/MCPJam/inspector/commit/0114629c62365198f05938fed88dc229e1a5a22a) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Inspector keeps completed Events checks when the result stream disconnects and saves runs that time out during connection setup.

- [#9898](https://github.com/MCPJam/inspector/pull/9898) [`993b8c7`](https://github.com/MCPJam/inspector/commit/993b8c7505dc9d168c968a9564f88a3276696d06) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Events conformance uses a total run timeout that defaults to 300 seconds. Set it with `--run-timeout-seconds` in the CLI, `runTimeoutSeconds` in TypeScript, or `run_timeout_seconds` in Python.

- [#9903](https://github.com/MCPJam/inspector/pull/9903) [`8e5a4b7`](https://github.com/MCPJam/inspector/commit/8e5a4b7a1cd54c9bb5e615bc6050e482fbdff001) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Events-13 now detects a copied HTTP 500 status line even when the webhook receiver cannot send a custom reason phrase.

- [#8675](https://github.com/MCPJam/inspector/pull/8675) [`0c80e3a`](https://github.com/MCPJam/inspector/commit/0c80e3a5ee811a2a004978a310e56a51c8858847) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Use Claude Haiku 5.5 as Inspector's managed goal-completion judge. The SDK's built-in goal scorer can also use Haiku 5.5 with recorded screenshots.

- [#9902](https://github.com/MCPJam/inspector/pull/9902) [`9921d2a`](https://github.com/MCPJam/inspector/commit/9921d2abbfc3bfd6d29c4c57a57b8c2eebd10d5a) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - The SDK’s local negotiation callback can now identify cancellation, timeouts and HTTP failures. Inspector honors both telemetry opt-outs when recording this outcome. Eligible diagnostics include a fixed entry point and a bounded cause when available. They exclude server names, error messages and challenge headers.

## 12.13.1

### Patch Changes

- [#9879](https://github.com/MCPJam/inspector/pull/9879) [`1a38a43`](https://github.com/MCPJam/inspector/commit/1a38a43c1ccf82f7ab623fc0b7ccf88e0c3b870b) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The Events check `events-12` no longer shows a `lastError` that is not one of the six listed words. The server wrote that text, so it could hold a secret, such as a login token. The message now says that the value is hidden.

- [#9814](https://github.com/MCPJam/inspector/pull/9814) [`d10e785`](https://github.com/MCPJam/inspector/commit/d10e7854e011aa950c6366e860dc6b3a4c2b4d57) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The setup card of `events-5` says what it still needs. The event, the replay limit and the trigger each show a red text until they are filled in, and the check shows "Needs input". The check makes the events itself, with a tool or a URL, so it no longer offers to wait for a real event. In the Events checks, an event or tool that takes no arguments no longer shows an arguments box.

- [#9871](https://github.com/MCPJam/inspector/pull/9871) [`aed31a8`](https://github.com/MCPJam/inspector/commit/aed31a8cd6396200d7c4e1ff370bc65b6d633104) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The Events rule checks no longer give a wrong verdict in these cases:
  
  - A stream that the server drops with no final answer counts as closed. `events-2` no longer fails the server for the silence after that.
  - An event list of more than 20 pages is a "could not run" when the check found no event in it. Before, the check said that the server offers none.
  - `events-1` also sees a change of a required field that is not among the properties.
  - `events-3` also makes an event when only the subscription with no `cursor` is refused, so it can fail that server.
  - `events-10` compares nested arguments in any order.
  - `events-11` no longer fails a server for an event from before its own subscription.
  
  A webhook subscription is renewed again after a renewal that failed. A run that is already cancelled opens no connection and no stream. A check's message never shows a webhook secret that the server quotes. `probeServerEvents` keeps the `_meta` that the caller gives.

- [#9865](https://github.com/MCPJam/inspector/pull/9865) [`416d454`](https://github.com/MCPJam/inspector/commit/416d4542993a86d6839f7dd440f35ac7549e81f1) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Events conformance checks work better behind your own proxy or tunnel. The Inspector keeps the Custom URL on screen after a run, so you can change it. It also sees a server that follows a 302 through a tunnel, and the checks that read an event larger than 256 KiB can run. With `--public-url`, `events-13` no longer says that it checked the status line, because a proxy may change it. When a server can't reach your webhook URL, the result now says so.

- [#9864](https://github.com/MCPJam/inspector/pull/9864) [`dac013e`](https://github.com/MCPJam/inspector/commit/dac013e6a846dddffd7e518f712be80c372d5462) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The Events checks for webhooks no longer fail or cost points when the server refuses the run's own webhook URL because it starts with `http://`. The spec tells a server to do that. Such a check now shows "Needs setup" and asks for an HTTPS receiver, as in a run with no receiver. The checks that `mcpjam events conformance` runs did this only when the server's error text named HTTPS. A server that accepts the URL, or refuses it with another code than `-32602`, is judged as before.

- [#9869](https://github.com/MCPJam/inspector/pull/9869) [`52ffa22`](https://github.com/MCPJam/inspector/commit/52ffa22f43db9bd0e56679cc67b6a1be8ecbc3f1) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - An Events conformance check that the server refuses because a required event field is missing now shows "Needs input", names the field, and costs no points. An Events run where no check got a result and at least one needs input is now incomplete, not passed.

- [#9864](https://github.com/MCPJam/inspector/pull/9864) [`dac013e`](https://github.com/MCPJam/inspector/commit/dac013e6a846dddffd7e518f712be80c372d5462) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The Events screens say "Webhook URL" for the address that receives the events, instead of "Callback" and "Callback URL". Their help and error texts, the check "A plain HTTP webhook URL is refused" and the results of the Events rule checks use the same words. The CLI shows the same error texts for a wrong URL.

- [#9886](https://github.com/MCPJam/inspector/pull/9886) [`54378a1`](https://github.com/MCPJam/inspector/commit/54378a10610b795168f992b44b2e4b686cb6a5f0) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - The CLI and Node SDK now pass telemetry opt-outs to MCPJam Cloud during commands, eval setup, reporting and model lease requests. Required run starts and usage accounting still work. Upload settings and requests to self-hosted servers stay unchanged.

- [#9880](https://github.com/MCPJam/inspector/pull/9880) [`65a97c7`](https://github.com/MCPJam/inspector/commit/65a97c78528a04dc73a474d1757de3c6d9a6064b) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - The CLI now honors `DO_NOT_TRACK=true` and `MCPJAM_TELEMETRY_DISABLED=true` as well as `1`. If saved telemetry settings are damaged or unreadable, the CLI pauses telemetry until it can read them again or you explicitly reset them with `mcpjam telemetry enable` or `mcpjam telemetry disable`.
  
  The CLI also applies its telemetry settings to SDK diagnostics, including failed eval uploads. Standalone SDK calls keep their own settings.

## 12.13.0

### Minor Changes

- [#9665](https://github.com/MCPJam/inspector/pull/9665) [`499da28`](https://github.com/MCPJam/inspector/commit/499da2833abcfbcf7c48add0edb0b48f51e5e613) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - `events-5` ("Server says when it leaves out missed events") now works with any replay limit. Tell it how many missed events your server sends at most: `--replay-limit <n>` in the CLI, `replayLimit` in the SDK, or the "Replay limit" box in the Inspector. The check makes one event more than that and expects `truncated: true`. It tests polling and webhooks, and no longer push streams.

- [#9686](https://github.com/MCPJam/inspector/pull/9686) [`84fd5b7`](https://github.com/MCPJam/inspector/commit/84fd5b7fd1f688cd6f31883dbb2063a01a9ea2c8) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the `MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS` switch for two kinds of Events rule check: the ones that can only read a push stream (`events-1` and `events-2`) and the ones for a SHOULD rule (`events-22` and `events-23`). It is off by default, so a run with `MCPJAM_CONFORMANCE_EVENTS_ENABLED` on leaves those four out, and naming one in `--checks` or `checkIds` gives an error that names the switch. The other rule checks run as before. `runEventsConformance` takes the same choice as `pushAndShoulds`.

- [#9665](https://github.com/MCPJam/inspector/pull/9665) [`499da28`](https://github.com/MCPJam/inspector/commit/499da2833abcfbcf7c48add0edb0b48f51e5e613) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the first five Events rule checks, which run when `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on: additive schema changes keep subscriptions open (`events-1`), quiet streams get heartbeats (`events-2`), a missing `cursor` means start from now (`events-3`, skipped when the event type has no replay) and is accepted (`events-4`), and a server that leaves out missed events says `truncated: true` (`events-5`, skipped until you give the server's replay limit).

- [#9666](https://github.com/MCPJam/inspector/pull/9666) [`6bc85eb`](https://github.com/MCPJam/inspector/commit/6bc85eb7d65ceac75eae62d4aabee5f3a01cddbc) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add five Events rule checks for `events/subscribe`, which run when `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on: malformed webhook secrets are refused (`events-6`), a subscription expires unless the client asked for no expiry (`events-7`), a caller with no login cannot subscribe or unsubscribe (`events-8`), an `http://` callback URL is refused (`events-9`), and a user cannot subscribe to events they have no permission for (`events-10`). For `events-10`, name an event and arguments that are off limits for the caller in `checkInputs`; without them the check is skipped. It is also skipped, and says what to fix, when that event has no webhook delivery or the arguments break its `inputSchema`, because the server would refuse those to any caller. When it passes, the result shows the server's error, so you can tell a missing permission from a wrong name. When a run has no login or no webhook receiver, the rule checks that need one are skipped too: they say what to set up, and cost no points.

- [#9667](https://github.com/MCPJam/inspector/pull/9667) [`0a65ff3`](https://github.com/MCPJam/inspector/commit/0a65ff378a9518c9ff9cbb9e34c1f67d39f2ba13) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add five Events rule checks for failed webhook deliveries, which run when `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on: a delivery answered with `410` is not sent again and the subscription lives on (`events-11`), `deliveryStatus.lastError` is one of the six listed words (`events-12`) and does not repeat the endpoint's answer (`events-13`), each retry has a new timestamp and signature (`events-14`), and an event answered with `413` is not sent again (`events-15`). The local webhook receiver can now answer deliveries with an error (`answerEvents`), and its observations include `webhookTimestamp` and `signatureValid`.

- [#9668](https://github.com/MCPJam/inspector/pull/9668) [`082fc97`](https://github.com/MCPJam/inspector/commit/082fc97e2b515374966c3564bc60101b6de12cfb) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add three Events rule checks for callback safety, which run when `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on: a delivery does not follow a `302` or `307` redirect (`events-16`), no event is sent to a URL that gave a wrong answer to the challenge (`events-17`), and the challenge does not follow a redirect either (`events-18`). The local webhook receiver can now answer a challenge with a redirect (`answerChallenge`) and hand out a second URL that records who follows (`trapUrl`).

- [#9669](https://github.com/MCPJam/inspector/pull/9669) [`8210498`](https://github.com/MCPJam/inspector/commit/8210498643cad4a41977556701e9be333e906ec0) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add three Events rule checks for the headers of webhook deliveries, which run when `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on: every delivery has `webhook-id`, `webhook-timestamp` and `webhook-signature` (`events-19`), the `webhook-id` is not made from the `eventId` (`events-20`), and `X-MCP-Subscription-Id` holds the subscription's `id` (`events-21`). A rejection listed by a conformance webhook receiver can now name the headers the request had (`headerNames`).

- [#9660](https://github.com/MCPJam/inspector/pull/9660) [`1e78eb2`](https://github.com/MCPJam/inspector/commit/1e78eb26fc7212f3e24de9ca94dedf85d4271be1) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the `MCPJAM_CONFORMANCE_EVENTS_ENABLED` switch for the new Events rule checks (`events-1` and up). It is off by default, so the SDK and CLI keep running the current Events checks. With the switch on, an Events conformance run uses only the rule checks.

- [#9670](https://github.com/MCPJam/inspector/pull/9670) [`c24b619`](https://github.com/MCPJam/inspector/commit/c24b61909c3314f1164e9b1f256fd469c44ae2c1) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add two Events rule checks for SHOULD rules, which run when `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on: a webhook subscription is not granted for longer than the client's `ttlMs` (`events-22`), and the body of a delivery is at most 256 KiB (`events-23`). A server that breaks one of them gets a warning, never a failure.

### Patch Changes

- [#9762](https://github.com/MCPJam/inspector/pull/9762) [`88fe840`](https://github.com/MCPJam/inspector/commit/88fe8406542bc2ef1c37ee13f5875e2c82c03516) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The Events rule checks `events-11` to `events-16` and `events-18` say "could not run" when the webhook receiver answered with another status than the check asked for. Before, a receiver that ignored the request made them judge the server by a normal delivery. `events-11` and `events-15` no longer depend on the clock of a remote receiver, and `events-13` names the status line only when the receiver could mark it.

- [#9665](https://github.com/MCPJam/inspector/pull/9665) [`499da28`](https://github.com/MCPJam/inspector/commit/499da2833abcfbcf7c48add0edb0b48f51e5e613) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - An Events rule check can have a description, which the Inspector shows when you open the check's row. `events-3` has the first one, and its name is now "A request with no cursor delivers only new events".

- [#9857](https://github.com/MCPJam/inspector/pull/9857) [`ed0da8d`](https://github.com/MCPJam/inspector/commit/ed0da8de36fed8e302196daf25d72a5569ce03ab) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - GUI and CLI diagnostics track tunnel startup failures separately from later disconnects. The startup failure rate excludes cancellations and tunnel reuse.

## 12.12.3

### Patch Changes

- [#9854](https://github.com/MCPJam/inspector/pull/9854) [`d939f0e`](https://github.com/MCPJam/inspector/commit/d939f0e7e7649c8f8f047901c4c90baefbb3f821) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Show MCP Events delivery methods in client comparisons and filter support by Poll, Push, or Webhooks. The bundled catalog now includes Claude Code and OpenCode delivery methods.

## 12.12.2

### Patch Changes

- [#9822](https://github.com/MCPJam/inspector/pull/9822) [`09dcfe0`](https://github.com/MCPJam/inspector/commit/09dcfe031f71af32c5bc6135640c64f389b55ebf) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Skip invalid Sentry trace and span IDs in strict telemetry and retain valid spans from the same batch.

- [#9828](https://github.com/MCPJam/inspector/pull/9828) [`a28fd20`](https://github.com/MCPJam/inspector/commit/a28fd202c70239af9a70c1eb114a658f92cbaacb) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Restrict desktop default session permissions, gate OAuth popups to the main frame, and remove allow-popups-to-escape-sandbox from default widget iframe sandboxes.

- [#9806](https://github.com/MCPJam/inspector/pull/9806) [`d3270d5`](https://github.com/MCPJam/inspector/commit/d3270d5fa00a022ff77edbea7b7f04798495d599) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Choose what each client's model can do with MCP resources in the Playground. The MCP Protocol section of a client has four new switches: Lists resources, Lists UI resources, Lists resource templates and Reads resources. The SDK keeps the setting (`mcpProfile.modelResources`) when it saves or exports a client.

- [#9826](https://github.com/MCPJam/inspector/pull/9826) [`145cd68`](https://github.com/MCPJam/inspector/commit/145cd68f661a6fb54bc66b598cde6b3040ce722a) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Update Claude Web, Claude Desktop, Claude Code Desktop and ChatGPT Web templates with measured resource access and widget behavior. The three Claude clients allow widget calls to model-only tools. Claude Desktop keeps widgets inline when they request fullscreen, advertises file downloads and denies microphone and clipboard access. Unconfirmed app tools and WebMCP start off in these four templates. The public comparison still shows those results as untested.

- [#9816](https://github.com/MCPJam/inspector/pull/9816) [`4301f7b`](https://github.com/MCPJam/inspector/commit/4301f7b653eb88710ca69f24dac8c18bca14c62a) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Keep approved trace names, parent links, HTTP status and all supplied child spans in strict Sentry telemetry. Inspector server transactions omit actor identity.

## 12.12.1

### Patch Changes

- [#9805](https://github.com/MCPJam/inspector/pull/9805) [`c2fddd9`](https://github.com/MCPJam/inspector/commit/c2fddd9772b4fb1841d205c9d1c70cc3853649fe) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Let Inspector's Node server label generic fatal errors with an approved event name when no application frames survive filtering. The default SDK reporting policy stays unchanged.

## 12.12.0

### Minor Changes

- [#9560](https://github.com/MCPJam/inspector/pull/9560) [`7e9e694`](https://github.com/MCPJam/inspector/commit/7e9e69433a0261fd994a87b9cdc9ff9ca232504b) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The app's eval engine (`@mcpjam/inspector/eval-engine`) can run a client's real agent (Claude Code, OpenCode, and Codex on Macs with Apple silicon) on the machine that runs it, with no Inspector server and nothing written to MCPJam's backend. The caller names the member the Playground setup authorized and sends the agent's model calls on its own project lease; session state stays in the process. `checkLocalHarness` says, before a run starts, whether the agent can run here and why not. The engine contract gains `localHarness` and its types.

### Patch Changes

- [#9791](https://github.com/MCPJam/inspector/pull/9791) [`ea6e6d6`](https://github.com/MCPJam/inspector/commit/ea6e6d6caf56f6cb53b90a4626ee64496fa7f3ac) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `mcpjam test` and `--host` now connect with the client's saved cancellation and tool-list-change settings. A client that never opens the notification channel, ignores `tools/list_changed`, or doesn't cancel tool calls in one protocol era now behaves that way on the run, as it does in the app.

- [#9794](https://github.com/MCPJam/inspector/pull/9794) [`8ff23ff`](https://github.com/MCPJam/inspector/commit/8ff23ff5526d0167d77e1246e0ff467292001f5c) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Fit large text results from successful widget tool calls into the judge's context window and report each shortened result.

- [#9789](https://github.com/MCPJam/inspector/pull/9789) [`78fa7b9`](https://github.com/MCPJam/inspector/commit/78fa7b9753f2d6c6f58c334ca831051ee6c9af2e) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Keep approved query names and error categories in diagnostic reports. Record connection, chat and manual tool outcomes on installed copies without sending prompts, tool inputs or server addresses in these events. Feedback submitted from the app now includes its platform and version.

## 12.11.0

### Minor Changes

- [#7942](https://github.com/MCPJam/inspector/pull/7942) [`7445451`](https://github.com/MCPJam/inspector/commit/7445451977be0cf5e55a50e35f4f5adeb6d214df) Thanks [@olartgabo](https://github.com/olartgabo)! - Credit refusals now tell agents how to recover, with one action and an exact resume command. When MCPJam credits refuse an `mcpjam cloud eval run` launch, or stop a run partway, and the step is one a person must take (anything but `wait`), the CLI exits `6` (blocked) and `eval status` on the run exits `6` too. Human output prints the one-action `Recovery:` line and a `Resume:` command; JSON carries `resumeCommand` and the same command as `resumeArgv`. The resume command is the same launch with `--resume` (a refused launch, reusing the idempotency key) or `--resume --resume-from <runId>` (a stopped run, which reruns only that run's unfinished cases with the launch's grading flags and the key `resume:<runId>`). A refused launch that ran with nothing attached resumes with the new `--require-no-attachments` flag, which refuses the run if an environment or client has been attached since. Running a resume that is refused again prints `Still blocked:` and exits `6`, never retrying on its own; a run the resume started that later stops gets its own resume command. `eval status` JSON adds `resumeNeedsInput` when the command has placeholders a person must replace, and its resume keeps the accounts chosen for the run. The SDK exports `accountsChosenForRun`, which lists them, and the `resume` call on `get_eval_run` names them too.

- [#9559](https://github.com/MCPJam/inspector/pull/9559) [`ca6d581`](https://github.com/MCPJam/inspector/commit/ca6d5811e0064cd54380d7cfede9990845d21f05) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `mcpjam test` runs a suite file on the project's client, as a hosted run of the file does: the client the file names in `target.hosts`, else the project's default client as saved in the app, edits included. The report and the summary line name the client. A client the file names that the project doesn't have, or one with a custom agent loop, stops the run before it starts. What a local run can't give a client (its computer, browser or saved skills) is left out with a warning, and when the server can't say which client is the default the run uses the default client's starting settings and says so.
  
  The API's client list marks the project's default client (`isDefault`).

## 12.10.0

### Minor Changes

- [#9649](https://github.com/MCPJam/inspector/pull/9649) [`029cafc`](https://github.com/MCPJam/inspector/commit/029cafc6267d9f9c84d6c02db175f2c991ff451c) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Configure Events conformance inputs per check in Python and TypeScript. Delivery checks now honor the configured wait and ignore replayed events. The CLI explains how local HTTP callbacks affect HTTPS grading.

- [#9607](https://github.com/MCPJam/inspector/pull/9607) [`32c1833`](https://github.com/MCPJam/inspector/commit/32c1833cc3d187a0b0928033a921bee226a77a42) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Add per-delivery trigger selection, optional pre-trigger `delayMs`, per-mode `waitForEventMs`, and catalog-resolved trigger preview grouping for Events conformance.

- [#9596](https://github.com/MCPJam/inspector/pull/9596) [`d8501de`](https://github.com/MCPJam/inspector/commit/d8501dea47c01e94b62818879db34167f1b04f40) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Add unified Events conformance verification across webhook, polling, and push delivery modes with shared trigger grouping, isolated local and hosted receivers, composite conformance reporting, and Inspector UI support.

### Patch Changes

- [#9657](https://github.com/MCPJam/inspector/pull/9657) [`38f0f11`](https://github.com/MCPJam/inspector/commit/38f0f11d0635e6528abb1dc3592cf72996a96345) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Keep Events discovery on the selected protocol revision, preserve mixed-run results, and clean up webhook subscriptions when a follow-up probe fails. Saved checkpoints now reflect HTTP callback violations immediately.

## 12.9.1

### Patch Changes

- [#9617](https://github.com/MCPJam/inspector/pull/9617) [`a3887ea`](https://github.com/MCPJam/inspector/commit/a3887eab90c4af8932d4a9db86ba245ee0ed732f) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Filter unactionable AI SDK warnings and deduplicate remaining warnings during SDK model calls without replacing developer-configured `AI_SDK_LOG_WARNINGS` handlers, and share the warning filter with `@mcpjam/cli`.

## 12.9.0

### Minor Changes

- [#9355](https://github.com/MCPJam/inspector/pull/9355) [`b1fe028`](https://github.com/MCPJam/inspector/commit/b1fe0284d1b7f73a4a6c5036542ecaf727af6d2b) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Add opt-in `--upload` and TTY confirmation prompt to `mcpjam test` (bound strictly to the suite file's `suite.id`), and remove internal identifiers and raw JSON dumps from local HTML eval reports.

### Patch Changes

- [#9626](https://github.com/MCPJam/inspector/pull/9626) [`2061596`](https://github.com/MCPJam/inspector/commit/20615961c348d5b621814eec0c8900ebffd45a57) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Choose a saved account by ID or name for one tool call without changing the default. Resuming a stopped suite through the API keeps its one-off account unless you choose another.

## 12.8.0

### Minor Changes

- [#7878](https://github.com/MCPJam/inspector/pull/7878) [`0cfbc81`](https://github.com/MCPJam/inspector/commit/0cfbc815930ff22cd9216c5c95f7b10f2e210f88) Thanks [@olartgabo](https://github.com/olartgabo)! - A run stopped by MCPJam credits now says how to recover. Credit refusals carry a structured `recovery` (what to do, who does it, and the link), and every surface leads with the same one-action sentence built from it, such as "Upgrade to Pro to keep going: <link>": the run's notes, each skipped trial, the decision summary's next action, the error describer's first step, and a new `Recovery:` line in `mcpjam cloud eval status` and `eval run --wait`. Before, the notes and skipped trials said "add credits or upgrade" with no link whatever the plan or role, and the next action pointed at the run notes. `get_eval_run` and the CLI's JSON carry the field as `creditRecovery`; an iteration's `infraError` carries it as `recovery`, and a launch the platform fee refuses as `details.recovery`. A swarm attempt's error no longer reads "keep going: BYOK …" once its link is stripped. The sentence offers no BYOK or reset time; the reset time stays in the `recovery` field. A refusal from a deployment that sends no `recovery` says to upgrade the plan at https://app.mcpjam.com/billing. `parseCreditRecovery`, `formatCreditRecovery`, `creditRecoveryOfRefusal`, `creditRecoveryOfIterations` and `readEvalRunCreditRecovery` are exported from `@mcpjam/sdk`. Exit codes are unchanged.

- [#8215](https://github.com/MCPJam/inspector/pull/8215) [`a9373be`](https://github.com/MCPJam/inspector/commit/a9373be4c40c2703a7307a064c6ab8325ee5e767) Thanks [@olartgabo](https://github.com/olartgabo)! - A credit block now carries the exact call that resumes it. `run_eval_suite` accepts `resumeFromRunId`, which reruns only a credit-stopped run's unfinished cases on that run's own target. `get_eval_run` reads `creditRecovery` from the run record when the backend stores it, falling back to the per-iteration read, and returns `resume` and `incompleteCases` for a credit stop a person must clear. A refused launch, and a fan-out target refused for credits, return `resume`: the same launch replayed under the same idempotency key, which starts only the targets that did not start. `run_eval_suite` mints an idempotency key when the caller gives none, and an `allAttached` replay names the targets the launch resolved to. A replay of a launch that ran with nothing attached sets the new `requireNoAttachments` input, which refuses the launch if an environment or client has been attached since. New exports: `isCreditBlock`, `replayLaunchResumeInstruction`, `stoppedRunResumeInstruction`, `parseResumeSelection`, `incompleteCasesOfRun`, `incompleteCasesOfIterations`, `readEvalRunIncompleteCases` and `INCOMPLETE_CASES_LIMIT`.

- [#7874](https://github.com/MCPJam/inspector/pull/7874) [`00eeba1`](https://github.com/MCPJam/inspector/commit/00eeba15201a5c3be6af0ed1a9f2d070ea460b0b) Thanks [@olartgabo](https://github.com/olartgabo)! - `mcpjam cloud eval validate --project` now checks the servers a suite file targets, not only its deterministic tool calls. A server the project lacks is a `SERVER_UNRESOLVED` finding and a disabled one is `SERVER_DISABLED`, in `projectValidation.findings`, and either makes the file invalid. Before, a prompt-only suite naming a missing server validated clean, and a tool call on a missing server was reported as "not part of the target". `eval run --file` refuses the same targets before it writes or launches anything. Without `--project`, validation stays offline. `@mcpjam/sdk/platform` exports `resolveSuiteHostTargets`, the launch's own resolution of a host selector against a suite's attachments, so the CLI checks the environment a `--host` run actually launches.

- [#9584](https://github.com/MCPJam/inspector/pull/9584) [`658f35f`](https://github.com/MCPJam/inspector/commit/658f35fc81770509eaa3a6d3d6fa5287c7516cdb) Thanks [@leggetter](https://github.com/leggetter)! - Add `--secret-file <path>` to `mcpjam events watch`, with the same rules as `events subscribe`: read a valid `whsec_` secret from the file, or generate one and write it with mode 0600; the secret is never printed. Webhook mode only. Pass the secret of a gateway that verifies deliveries on the receiver's behalf, with the gateway's source URL as `--public-url`, so watch can sit behind it. `MemoryEventInbox` gains a `webhookSecret` option that every slot uses instead of a generated secret; a fixed secret cannot be rotated.

- [#9576](https://github.com/MCPJam/inspector/pull/9576) [`e0883e2`](https://github.com/MCPJam/inspector/commit/e0883e298a1df6003aed8a79376968f73887492b) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Project admins can list held connectors and record whether a message reached the chat.

- [#9553](https://github.com/MCPJam/inspector/pull/9553) [`1a7ba60`](https://github.com/MCPJam/inspector/commit/1a7ba6012a08bd1f4cde93d90edf41fdb657af2b) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - - Poll tasks and reconnect when Inspector reopens, just like the Tasks tab.
  - Keep completed Tasks suite results even if the run times out.

### Patch Changes

- [#9488](https://github.com/MCPJam/inspector/pull/9488) [`3f73fb1`](https://github.com/MCPJam/inspector/commit/3f73fb1bccd39539fd9d84f85a16d085d86b5395) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add the Tasks conformance check `tasks-undeclared-unknown-task-rejected`, graded by MCPJam's spec ruling CQT-185-B of 18 Dec. A client that did not declare the Tasks extension asks `tasks/get`, `tasks/update` or `tasks/cancel` for a task the server does not have, and the server must answer -32021 on HTTP 400. `tasks/get` may answer -32602 instead, because the extension makes both errors a MUST there and does not order them. The check is unscored for now: `mcp-tasks` moves to `2026-12-18.1` with the same scored checks, so no score changes. `CONFORMANCE_RULINGS` records the ruling, and `mcpjam tasks conformance --category lifecycle` runs the check.

- [#9587](https://github.com/MCPJam/inspector/pull/9587) [`521f380`](https://github.com/MCPJam/inspector/commit/521f380ec6a9bb1ccea9a92db5c5e5c63b1c4a7b) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Apply Anthropic and OpenAI tool naming rules to custom providers using the matching API. Chat and evals send compatible aliases and call MCP tools by their original names.

- [#9556](https://github.com/MCPJam/inspector/pull/9556) [`d3b7c40`](https://github.com/MCPJam/inspector/commit/d3b7c4016613955fce21150a921f0e62b12b0c56) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `mcpjam test`: when an iteration's model calls hit a rate limit or a provider outage and never recover, the report labels that iteration `rateLimited` or `unavailable`, as it already did on the SDK's own runner. The app's eval engine now tells the caller which iteration each model is for, and a call that recovers on retry leaves no label.

- [#7873](https://github.com/MCPJam/inspector/pull/7873) [`96b96f3`](https://github.com/MCPJam/inspector/commit/96b96f36e38eedb452d278b6dbe042093686de3a) Thanks [@olartgabo](https://github.com/olartgabo)! - An eval step whose model call, tool call, widget follow-up turn or saved approval failed is now recorded as failed, with the error as its reason, instead of `ok`. Before, a single-prompt case that hit a provider error showed the error on no step at all. When MCPJam's own infrastructure failed a trial, the decision summary's next action now says what broke (provider unavailable, rate limit, capacity, API key, hosted client sign-in, model settings, sandbox or usage limit) instead of telling you to check a server connection that worked. `NEXT_ACTION_BY_INFRA_CLASS` and `DECISION_SUMMARY_PLATFORM_AUTH_NEXT_ACTION` are exported from `@mcpjam/sdk/contract`.

- [#9614](https://github.com/MCPJam/inspector/pull/9614) [`a7cb4bd`](https://github.com/MCPJam/inspector/commit/a7cb4bd91bca022fc892df1c4d1f88756d4c3ac9) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Add internal runtime ID constants for desktop and mobile apps.

- [#9212](https://github.com/MCPJam/inspector/pull/9212) [`dcb2c74`](https://github.com/MCPJam/inspector/commit/dcb2c748fdad9d7e257c4e6f51023ecc403169cd) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Let each client turn off WebMCP, App tools (MCP Apps) and App tools (WebMCP). All three stay on by default, and their settings and caniuse rows stay hidden until a client other than MCPJam has results.

## 12.7.0

### Minor Changes

- [#9505](https://github.com/MCPJam/inspector/pull/9505) [`2d64f5a`](https://github.com/MCPJam/inspector/commit/2d64f5aaa5c052fa88c804e1d6c65698cd92e439) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The Inspector package exports its eval engine as `@mcpjam/inspector/eval-engine`. It runs one suite-file case on this machine with the same runner the app uses, and records nothing to a backend: results stay in the calling process. The SDK exports the engine's contract, `SuiteFileCaseEngine` with its input, iteration and result types, and its version, `SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION`. A case with saved replies (`inputAnswers`) answers its servers' questions with them, as in the app.

- [#9482](https://github.com/MCPJam/inspector/pull/9482) [`74cc7dd`](https://github.com/MCPJam/inspector/commit/74cc7dd6fae627b443063ae57353621c3bd6c443) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add `onEvent` to `EvalTest.run`, `EvalSuite.run` (including `runWithClient`) and `runSuiteFile`. It receives one event as the run, each case and each iteration start and finish, and each attempt's trace as soon as the agent finishes, before grading: `runStart`, `caseStart`, `iterationStart`, `executionFinish`, `iterationFinish`, `caseFinish` and `runFinish` (suite files also send `identity` and `setup`). Every event names its run, and iteration events name their case, iteration and, across saved clients, the client.
  
  The callback only watches: it receives copies, a throw or rejection becomes one warning (`observerErrors`, which `EvalSuiteResult` now has too, or a suite file's `warnings`), and the run waits for it only once the run ends, for 10 seconds at most, then drops and counts what is left. The returned result stays the record; ignore event types you don't recognize.

- [#9465](https://github.com/MCPJam/inspector/pull/9465) [`055fd69`](https://github.com/MCPJam/inspector/commit/055fd69dcdf42f4be3ef7db5eb318586a0e9eb80) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Preview, review and explicitly accept or reject Coverage goals in hosted Evals Preview.

- [#9506](https://github.com/MCPJam/inspector/pull/9506) [`4375b53`](https://github.com/MCPJam/inspector/commit/4375b53b6a4cf4216cfb6207abd6e7737ce5ce80) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `mcpjam test` now runs each case on MCPJam's own eval engine, so a suite file is graded the way the app grades it:
  
  - Each assertion is graded at its step, and a case stops after a failed gating assertion. Before, every assertion was graded against the whole conversation, so a tool call made in a later turn could pass an earlier assertion.
  - A turn may take up to 20 model steps (was 10), and an iteration may run for the app's limit, 10 minutes (was 120 seconds). `--iteration-timeout` still sets it, up to 2 hours; `--max-steps` is ignored, with a warning in the report.
  - With no `--host`, a case runs on the app's default client, as a file suite does in the app: temperature 0.7 unless the file sets one (was the provider's default).
  - A case with saved replies (`inputAnswers`) answers its servers' questions with them.
  
  Results are still never uploaded, and a run still needs an MCPJam login or API key for metering. `runSuiteFile` takes the engine through `createSuiteFileRunner({ caseEngine })`; without one, cases run on the SDK's `EvalTest` as before. A report from the engine names it in `metadata.execution.runner` (`"mcpjam-app"`).

### Patch Changes

- [#9491](https://github.com/MCPJam/inspector/pull/9491) [`676e0e0`](https://github.com/MCPJam/inspector/commit/676e0e011d3dc66d0a3059b5c8c7c6ac7090984e) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Keep compatible hosts in the live catalog when another host requires a harness the SDK does not recognize.

- [#9533](https://github.com/MCPJam/inspector/pull/9533) [`b495fa1`](https://github.com/MCPJam/inspector/commit/b495fa1f3b32494edcce7b034cecfa791435dfe7) Thanks [@chelojimenez](https://github.com/chelojimenez)! - On a case engine (`createSuiteFileRunner({ caseEngine })`, as `mcpjam test` runs), a suite file reports what the SDK's own case path reports:
  
  - A model refusal raises the same run issue: `CREDENTIALS_REJECTED`, `AI_POLICY_REFUSED` or `BILLING_REFUSED`. `mcpjam test` reads those for its exit codes, so a rejected key exits 3 again instead of with the verdict's code.
  - `onEvent` receives each iteration's `iterationStart` and `iterationFinish` events, with the iteration's status, verdict and evaluator results, and the run's totals count them.

- [#9477](https://github.com/MCPJam/inspector/pull/9477) [`9fd9707`](https://github.com/MCPJam/inspector/commit/9fd9707704b196f1dd8ff636b4926a30d1ae5f04) Thanks [@chelojimenez](https://github.com/chelojimenez)! - An eval run's `observerErrors` is final when `run()` resolves. An async `onProgress` or `onFailure` callback that rejects after that is no longer added to a result you already hold.

- [#9483](https://github.com/MCPJam/inspector/pull/9483) [`e6f3063`](https://github.com/MCPJam/inspector/commit/e6f30633ffdaf2b230ade42dd905242768f883b6) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Pass `on_event` in the run options of `EvalTest.run`, `EvalSuite.run`, `EvalSuite.run_with_client` and `run_suite_file` to receive each event of the run, typed as `mcpjam.EvalRunEvent`. A `def` callback runs on a thread of its own and an `async def` one on your event loop; the run waits for it only once the run ends, for 10 seconds at most.
  
  Cancelling the task that runs one of these calls now stops the run in the engine too: it sends `runFinish` with `"aborted"`, and the call raises `CancelledError`.

## 12.6.0

### Minor Changes

- [#9289](https://github.com/MCPJam/inspector/pull/9289) [`4da025e`](https://github.com/MCPJam/inspector/commit/4da025ec3abbe49a493e80e9c89613bc350beaa0) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Lower public API, SDK, and CLI length limits for goal text (4,000 → 1,000 characters) and goal/swarm names (200 → 120 characters) to match what the backend stores. Longer text now returns a validation error naming the field and limit (for example, `goal: must be at most 1000 characters` or `name: must be at most 120 characters`). Before, text past the backend limit was silently cut and saved.

- [#9411](https://github.com/MCPJam/inspector/pull/9411) [`7f4a412`](https://github.com/MCPJam/inspector/commit/7f4a412e335c7709474bc0e942d7bfbc706e107e) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Draft an advisory repeated-call check from an accepted Benchmark finding with `proposeFindingEvaluator`. Preview it with `backtestEvalRun` before a member saves it.
  
  After a member saves the check, pass `outcomeRunId` to `getFindingResolution` to read its recorded result for each iteration. A passing advisory result does not verify a fix.

- [#9415](https://github.com/MCPJam/inspector/pull/9415) [`6ff40db`](https://github.com/MCPJam/inspector/commit/6ff40dbde9abf1d373ad872f4a9cbb5ecf78f098) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Request a Benchmark approval, review the exact plan in Evals Preview and check the member decision without starting a run.

- [#9455](https://github.com/MCPJam/inspector/pull/9455) [`3348b3d`](https://github.com/MCPJam/inspector/commit/3348b3d70f4ee2a69200b14e5ee495acb7710743) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Pass `cacheMode: "bypass"` to verified skill reads to fetch the current file without reusing or storing cached bytes. Supporting files also accept a custom reader so the host can check access on each request.

- [#9405](https://github.com/MCPJam/inspector/pull/9405) [`8ab0b49`](https://github.com/MCPJam/inspector/commit/8ab0b49579cf6590bed3f168d048b4db4b2f82e3) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Apps conformance results now carry a full profile stamp, `mcp-apps@2026-12-17.1`, like the protocol and Tasks results. It scores every shipped Apps check, so no Apps score changes. `CONFORMANCE_PROFILE_IDS` gains `mcp-apps`.

- [#9400](https://github.com/MCPJam/inspector/pull/9400) [`8225be5`](https://github.com/MCPJam/inspector/commit/8225be53a58972f3163344a394ea03586cc02778) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add `CONFORMANCE_RULINGS`, the record of spec questions MCPJam rules on, with each ruling's date, chosen reading and reason. While a ruling is open, an answer it decides is graded by the current reading, marked `awaitingRuling` on the check result and left out of the score. `ConformanceProfile.openRulings` lists the open rulings, and the profile stamp's `awaitingRuling` maps each affected check to its ruling.

- [#9453](https://github.com/MCPJam/inspector/pull/9453) [`59f361e`](https://github.com/MCPJam/inspector/commit/59f361ec11a0f81222b6e815069b1a3abc2eddc1) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Two conformance checks now grade by MCPJam's spec rulings of 18 Dec, under `mcp-protocol@2026-12-18.1`. Protocol Version Header Mismatch passes a refusal with HTTP 400 and -32022 as well as -32020. Subscription Acknowledgement Ordering fails a log or progress message tagged with the subscription before its acknowledgement. Both answers are scored again; neither awaits a ruling.

- [#9404](https://github.com/MCPJam/inspector/pull/9404) [`be47fb3`](https://github.com/MCPJam/inspector/commit/be47fb391c2c3e5527cccff78cb61b65c7a128ec) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add `VERIFIED_CONFORMANCE_CHECKS` and `verifiedConformanceCheck()`: the conformance checks whose expected verdicts follow from a Lean model of the spec text, with each model's fixture count and the spec rules it quotes. The list ships with each release; it doesn't change what is scored.

- [#9313](https://github.com/MCPJam/inspector/pull/9313) [`643061d`](https://github.com/MCPJam/inspector/commit/643061dc8932d7d370c6ae99a1967a9ec22ed3c3) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add saved Journey authoring and reads for organizations with Evals Preview enabled.

- [#9407](https://github.com/MCPJam/inspector/pull/9407) [`d293119`](https://github.com/MCPJam/inspector/commit/d293119ad8bcd081c7e2d11475f1dbbb8c46cb9c) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Search comparable Benchmark sessions and check a finding's current decision without retrieving session notes.

- [#9467](https://github.com/MCPJam/inspector/pull/9467) [`24caa6b`](https://github.com/MCPJam/inspector/commit/24caa6b378a5c5ad6ab56ebe0b5edc69a57ac360) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Read approved persona test accounts and set or clear a server mapping for a Benchmark environment in Evals Preview.

- [#9461](https://github.com/MCPJam/inspector/pull/9461) [`bcc3d93`](https://github.com/MCPJam/inspector/commit/bcc3d9374f51580fab8acc7e4ec40e556c8ae820) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Read goal evidence and compare selected Benchmarks with `getEvalCoverage` in Evals Preview. Hosted MCP callers with multiple memberships select one organization with the `McpJam-Organization-Id` request header.

- [#9458](https://github.com/MCPJam/inspector/pull/9458) [`cc6b630`](https://github.com/MCPJam/inspector/commit/cc6b6306f38c03a49379bd400e85c9cace22a87a) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Review the skills, files and exclusions on eligible hosted Journeys before approving a Benchmark. Recheck live skill metadata when resuming a saved plan or requesting approval.

- [#9409](https://github.com/MCPJam/inspector/pull/9409) [`e11d2bc`](https://github.com/MCPJam/inspector/commit/e11d2bc74e3e07ae6abe46de85aa8a2f39d42ca6) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Plan hosted Benchmarks with pinned Journeys, review exclusions, and resume an approved selection with the original request key.

- [#9384](https://github.com/MCPJam/inspector/pull/9384) [`5a06d0d`](https://github.com/MCPJam/inspector/commit/5a06d0d5b55064712961cf789e67a8b862acf7c8) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Estimate and run a single pinned scripted Journey in Evals Preview after reviewing its target and grading.

- [#9406](https://github.com/MCPJam/inspector/pull/9406) [`946a893`](https://github.com/MCPJam/inspector/commit/946a893f6ee2ff5995644d7e12ac442e23104098) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Hosted Journey saves can specify a simulated user after zero or more fixed prompts. Scripted saves retain their original format.

- [#9298](https://github.com/MCPJam/inspector/pull/9298) [`88dc2f5`](https://github.com/MCPJam/inspector/commit/88dc2f5fb6edd48d6f1e751bd0057d64eeefeba5) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Inside `EvalSuite` and `EvalTest`, `mcpjam/` models now use the eval run's credential in this order: explicit runner `mcpjamAuth`/`apiKey`, explicit run `mcpjam.apiKey`/`mcpjamAuth`, `MCPJAM_API_KEY`, then the saved `mcpjam cloud login`. Runs that set both a run credential and `MCPJAM_API_KEY` now bill the run's credential instead of `MCPJAM_API_KEY`. Standalone `HostRunner` calls remain key-only.

- [#9390](https://github.com/MCPJam/inspector/pull/9390) [`a9f9d54`](https://github.com/MCPJam/inspector/commit/a9f9d5437379a1cc62b76a9dbe5026bc4530d5ee) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Host profiles can now specify which content types a client declares for `ui/message`. The Apps tab and caniuse show these declarations separately from widget tool results.

- [#9408](https://github.com/MCPJam/inspector/pull/9408) [`a99f6f3`](https://github.com/MCPJam/inspector/commit/a99f6f39134d4cd3c130e2900953bd6bc1b909a3) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Support paired Experiment rounds on registered preview builds and pinned mocks behind Preview access.
  
  Expose comparison evidence in the SDK and distinguish member selections from measured improvements in mock handovers.

- [#9392](https://github.com/MCPJam/inspector/pull/9392) [`d74a140`](https://github.com/MCPJam/inspector/commit/d74a140781f84bb374abe0faa21012c82276805b) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Clients can accept widget context updates without passing them to the model. The Clients tab and caniuse.dev show acceptance and delivery separately.

### Patch Changes

- [#9476](https://github.com/MCPJam/inspector/pull/9476) [`949df1e`](https://github.com/MCPJam/inspector/commit/949df1e2585c2f0fa685fff60ea6523e14148949) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Subscription Acknowledgement Ordering now fails a stream that carries a message tagged with the subscription but no acknowledgement, instead of reporting that it could not run: the acknowledgement can no longer be the first such message. The subscription checks also no longer throw on a malformed subscription tag.

- [#9418](https://github.com/MCPJam/inspector/pull/9418) [`b69a8b4`](https://github.com/MCPJam/inspector/commit/b69a8b40b69a8aa8ac46c2a9fe22c8f47266eee8) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Lead post-run human `cloud eval run --wait` output with the verdict and run link (omitting the raw JSON dump), show the pre-run data-handling disclosure once per disclosure digest, and render `Trace:` as a clickable app URL.

- [#9295](https://github.com/MCPJam/inspector/pull/9295) [`8a23b7e`](https://github.com/MCPJam/inspector/commit/8a23b7e8cd24c85b96b5198ab8e1950fe1573c38) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Populate `IterationResult.error` and the `platform:iterationError` score from prompt-level errors in `EvalTest.run` when no iteration timeout fired, matching `promptsToEvalResult` on upload so model/runner errors surface locally and in run verdicts. An iteration with a prompt error now fails even when `test()` returns true, unless an iteration timeout fired or the run sets `failOnToolError: false`.

- [#9359](https://github.com/MCPJam/inspector/pull/9359) [`f7d11d8`](https://github.com/MCPJam/inspector/commit/f7d11d832d250ebacaaf0223a8b5a50561248299) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Record Goose Desktop 1.63.0 text message acceptance and refresh GitHub Copilot Desktop 1.8.0 with its fonts, host context, storage support, and advertised Tasks extension. Align widget previews with the measured CSP, cancellation, and border settings.
  
  Show Tasks as supported for any client that advertises it, unless a completed Tasks probe gives a different result.

- [#9438](https://github.com/MCPJam/inspector/pull/9438) [`d01fa97`](https://github.com/MCPJam/inspector/commit/d01fa973b3d7448a4ebcda6ed1b8a0ebb1d7e3c6) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The built-in host catalog matches the 2026-12-17 probes of ChatGPT, ChatGPT Desktop, Codex, Le Chat, Claude, Claude Code Desktop, GitHub Copilot Desktop, Goose and Gemini. Each row now says whether a widget can list server resources, whether widget context reaches the model, and whether the host blocks widget calls to model-only tools. Le Chat, Goose and Copilot Desktop record the ui/message content types they accept.
  
  Corrections from the same runs: Claude denies both declared widget permissions and keeps a widget inline when it asks for fullscreen. Claude Code Desktop advertises `downloadFile`. Goose advertises resources and logging and honors every declared CSP origin. Gemini advertises server tools and honors `baseUriDomains`. Le Chat sends safe-area insets and grants microphone. Copilot Desktop hides app-only tools from the model. Claude web and Claude Code Desktop use the new neutral greys, and Le Chat sends 70 style tokens in both themes, up from 15, with seven light colors and three dark colors changed.

- [#9412](https://github.com/MCPJam/inspector/pull/9412) [`3e3b576`](https://github.com/MCPJam/inspector/commit/3e3b576372a848e29522f3c8b10ca38b731c16b1) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Expose gated Benchmark, Review and Experiment operations to hosted MCP. Check compound feature requirements within a single organization.

- [#9387](https://github.com/MCPJam/inspector/pull/9387) [`5e8e347`](https://github.com/MCPJam/inspector/commit/5e8e347e28bf048409e8e6c974644e780b7779ed) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Clients can now block widget calls to model-only tools independently of hiding app-only tools from the model. Existing clients keep blocking these calls by default.

- [#9425](https://github.com/MCPJam/inspector/pull/9425) [`320c351`](https://github.com/MCPJam/inspector/commit/320c351155342951c887bcf625265b102e83062d) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Clarify that update_eval_suite cannot switch a legacy suite to per-case grading by pairing repetitions with passThreshold.

- [#9161](https://github.com/MCPJam/inspector/pull/9161) [`1f25f10`](https://github.com/MCPJam/inspector/commit/1f25f103f7f66ad1075e9b5085ef21dd596fbcc4) Thanks [@olartgabo](https://github.com/olartgabo)! - GPT-6.3 Astra (`gpt-6.3-astra`), which OpenAI released on 2026-12-11, is
  selectable on your own or your organization's OpenAI key, with the
  1,050,000-token context OpenAI documents. It leads the OpenAI group.
  
  Token counting maps it to GPT-5, the closest id ai-tokenizer knows, and the SDK
  resolves `openai/gpt-6.3-astra` to the native `gpt-6.3-astra`. The hosted
  `openai/gpt-6.3-astra` row comes from the live catalog, which lists it already.
  Codex does not offer the model until it has a harness qualification run.

- [#9410](https://github.com/MCPJam/inspector/pull/9410) [`7792c8d`](https://github.com/MCPJam/inspector/commit/7792c8da0d318cdffafbd867d7b9489351a7ea97) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Mark run, finding and Climb history as bounded. Build project-scoped links to Preview experiments and findings on Benchmark runs.

- [#9419](https://github.com/MCPJam/inspector/pull/9419) [`bacce52`](https://github.com/MCPJam/inspector/commit/bacce526c89ba9fcc25159d1733e7aab67518329) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Subscribe or resume after a server ends an event subscription without losing its triggers. MCPJam shows Connecting until the new subscription is live and ignores deliveries to the old callback.

- [#9377](https://github.com/MCPJam/inspector/pull/9377) [`79adda3`](https://github.com/MCPJam/inspector/commit/79adda375d08a2adf2e13a3ef28ca9b224a1d2d1) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the “Double iframed” row to caniuse.dev to show whether a widget has an intermediate frame. This observation does not change widget rendering or saved host settings.

- [#9340](https://github.com/MCPJam/inspector/pull/9340) [`ce78878`](https://github.com/MCPJam/inspector/commit/ce78878225a3a3e60cad239deafc57655cf7faf3) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Keep retrying requests refused with a short Retry-After during rate limit bursts within the original request timeout, unless you set a retry count.

- [#9287](https://github.com/MCPJam/inspector/pull/9287) [`b517ead`](https://github.com/MCPJam/inspector/commit/b517eada22055f4d378a4dfe66f0485f4d8d8eb4) Thanks [@olartgabo](https://github.com/olartgabo)! - Changing a swarm's or goal's iterations and max turns no longer turns `setupWrites` off. An update that leaves the field out keeps its current value, and sending `false` turns it off. The `update_swarm`, `update_goal` and `update_journey` tool descriptions now say so.

- [#9391](https://github.com/MCPJam/inspector/pull/9391) [`85e5a37`](https://github.com/MCPJam/inspector/commit/85e5a370d1299d7cfa85c972ca1b958aa171dd40) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Control widget resource listing independently from resource reads in Clients and compare support on caniuse.dev.
- Updated dependencies [[`bdf28b7`](https://github.com/MCPJam/inspector/commit/bdf28b7a62af50b038b9860249a31d9872adcc8a)]:
  - @mcpjam/evaluators@0.12.1

## 12.5.0

### Minor Changes

- [#9162](https://github.com/MCPJam/inspector/pull/9162) [`428cd2f`](https://github.com/MCPJam/inspector/commit/428cd2f34c4431f5262f85349b805fcbf6ce0c5b) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Two new built-in clients from the December probes: ChatGPT iOS and ChatGPT Android. Each has a host template, a client style and a bundled catalog row, and both appear in the caniuse.dev chip row after ChatGPT, and the client picker lists them under Mobile.

- [#9158](https://github.com/MCPJam/inspector/pull/9158) [`88525d5`](https://github.com/MCPJam/inspector/commit/88525d5c823734aab6cb6263f9c7727e2b0ec02f) Thanks [@nachocossio](https://github.com/nachocossio)! - Two new built-in clients from the December probes: Claude iOS and Claude Android. Each has a host template, a client style and a bundled catalog row, and both appear in the caniuse.dev client row. The OpenCode template now records the handshake its first probe measured: clientInfo `opencode` 2.5.1 and full tools/list pagination.

- [#9093](https://github.com/MCPJam/inspector/pull/9093) [`23ea591`](https://github.com/MCPJam/inspector/commit/23ea59132b19ea7cb3ab7551d30843e61ebccc55) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Adds `get_climb_changes` (CLI `cloud climbs changes`). Without a round it hands over what the climb kept: the best round's mock compared with round 0's, as changes to make in the real server's code, each with the real server's value now and the value to change it to, and one prompt for a coding agent with every change, the rounds it came from, the client and models it was measured with, and the command to rerun the suite on the built server (`--format human` prints the prompt, then a line for each round it carries that a member reverted, or that was kept but isn't on the best mock). With `--round` it says what that round changed compared with the round it was measured against, field by field. A change that stands in for code, such as a saved answer, is marked as one. Rounds a member reverted after later rounds were built on them, and kept rounds the best mock does not carry, are listed apart. The SDK's `roundChanges`, `serverChanges`, `handOverRounds` and `handOverPrompt` give the same from mock definitions.
  
  The climb page shows what the selected round changed, with the real server's value before it, and says when a round changed more than one field, so its verdict covers them together, or ran the same mock and tried nothing. Once a change is kept, the page lists the changes to make in the server with a Copy fix prompt button.

- [#9093](https://github.com/MCPJam/inspector/pull/9093) [`23ea591`](https://github.com/MCPJam/inspector/commit/23ea59132b19ea7cb3ab7551d30843e61ebccc55) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A climb says how its client gives the model the server's tools. `get_climb` returns `runContext.progressiveTools` (`off` sends every tool's definition on every step, `on` and `auto` let the model search for tools, `native` is a real client's runtime), and `start_climb` (CLI `cloud climbs start`) returns the climb's `runContext` with a `warning` when the client has Progressive tools off: many clients load tools only as the model looks for them, so a gain measured on that client may not hold for their users. The climb page names the setting next to the client and model, with the same warning.

- [#9275](https://github.com/MCPJam/inspector/pull/9275) [`3eba1be`](https://github.com/MCPJam/inspector/commit/3eba1beae2ca1d85e80c756de156dac5d7abbb5a) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Choose a client, servers and models when creating or running goals and launching swarms. Quick environments now require servers, plugin pins or an explicit no-server selection in SDK and MCP operations.

- [#8825](https://github.com/MCPJam/inspector/pull/8825) [`56d7276`](https://github.com/MCPJam/inspector/commit/56d7276199258ff4c24db36b3858cf9667c6eccc) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `create_eval_case`, `create_eval_cases` and `create_eval_suite` accept a case's source session, `source: {chatSessionId, promptIndex?, contentTransferAcknowledged?}`, as the API's case create and suite create do. The platform checks that the session may be saved as a case and records it on the case's first revision. Inline tests on `POST /eval-runs` still take no source.

- [#9247](https://github.com/MCPJam/inspector/pull/9247) [`7c7442a`](https://github.com/MCPJam/inspector/commit/7c7442a65590803a5fcbd936a9d3149b10d5934f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Expose the verified source session, persona name, and goal for an imported eval iteration in the Evals preview.

- [#9122](https://github.com/MCPJam/inspector/pull/9122) [`7bf72ca`](https://github.com/MCPJam/inspector/commit/7bf72cab3b2b99d93ef7a7bd56d17d8ec16f71d1) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Export a published evaluation report as a PDF from Reports, the SDK, or `mcpjam cloud reports export`. The first export stores the file on the selected version and returns a signed link. Later exports return the same file. Available with the `evaluation-reports` beta.

- [#9097](https://github.com/MCPJam/inspector/pull/9097) [`8ad66ac`](https://github.com/MCPJam/inspector/commit/8ad66ac7bc7ce5f3d81ce6ab3068d1f78bb9db3c) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add evaluation reports behind the `evaluation-reports` flag: the `create_report`, `get_report`, `list_reports` and `continue_report` operations and `mcpjam cloud reports create|get|list|continue`. A report finds a product's features, runs its goals in hosted clients beside a conformance run, and drafts a document that is published after a review. A person approves three checkpoints on the way. `continue_report` names the step it answers, so a repeated or stale call is refused. `@mcpjam/sdk/contract` exports the report document's schema, `evaluationReportSchema`, with its vocabulary and the checks that hold a draft back from publishing.

- [#9086](https://github.com/MCPJam/inspector/pull/9086) [`fbd157f`](https://github.com/MCPJam/inspector/commit/fbd157f32e4c90bc74eea4352b223f53a0588aa2) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Eval iterations (`GET /eval-runs/{runId}/iterations`, `list_eval_run_iterations`) and goal run sessions return `judges.goalCompletion`: where each one stands with the goal judge, as the platform decides it. Its `status` is `scored`, `error`, `running`, `queued`, `not_requested`, `skipped` or `not_applicable`, and says which other fields exist. The SDK exports `goalJudgeResultSchema` and its types, and `PlatformEvalIteration` and the goal run session types carry the field. A value the API can't read is left out, and the field is absent until the platform sends it. A session's `goalScore` stays the judge's stored record.

- [#9137](https://github.com/MCPJam/inspector/pull/9137) [`22337d5`](https://github.com/MCPJam/inspector/commit/22337d53385d71d26f20ba2e71ec5c8ae6f62df6) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Serve the evaluation report workspace through a dedicated local MCP connection.

- [#9142](https://github.com/MCPJam/inspector/pull/9142) [`fab1e4d`](https://github.com/MCPJam/inspector/commit/fab1e4dd07c84c6417ae2e2819d54a2ad3e95ea0) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Review personas, goals, clients and estimated workload before authorizing one swarm and its conformance run from the Reports App.

- [#9147](https://github.com/MCPJam/inspector/pull/9147) [`4eb5be1`](https://github.com/MCPJam/inspector/commit/4eb5be1ebe07c98688e483d3feff09738e0e2306) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add personal report defaults, scoped composer mentions, versioned finding attachments and packaged setup guidance to both Reports installs.

- [#9145](https://github.com/MCPJam/inspector/pull/9145) [`2e9a969`](https://github.com/MCPJam/inspector/commit/2e9a96976bc2ea07c0819546579cb2e2033e067d) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Review and publish a named evaluation report version from the Reports App, and download its published PDF.

- [#9139](https://github.com/MCPJam/inspector/pull/9139) [`9e57487`](https://github.com/MCPJam/inspector/commit/9e57487881cb60166b284c56f4842479b3ec15b8) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Plan coverage research in the Reports App, save sourced inventory edits and approve the reviewed planning revision.

- [#9148](https://github.com/MCPJam/inspector/pull/9148) [`2394bd7`](https://github.com/MCPJam/inspector/commit/2394bd73bbb125bd35804da25e214c336b2e3011) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Subscribe to evaluation report reviews and publication through verified webhooks.

- [#8886](https://github.com/MCPJam/inspector/pull/8886) [`03a791a`](https://github.com/MCPJam/inspector/commit/03a791aa70a5b3ec4e2a8be8c22595d232848b97) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The SDK-layer sign-in faults in a mock's `auth.faults` now change what the mock sends: its 401 and 403 challenges (`no-challenge-header`, `bare-challenge`, `no-scope-in-challenge`, `insufficient-scope-as-401`, `no-scope-in-403`, `one-scope-at-a-time`, `no-implied-scopes`), its tool-result challenge (`challenge-as-string`, `no-error-description`), its `tools/list` (`no-tool-schemes`) and its discovery documents (`metadata-only-in-header`, `no-resource-metadata`, `wrong-resource-in-metadata`, `wrong-issuer-in-metadata`, `no-pkce-in-metadata`, and the metadata side of `authorization-server-moved`). No fault lets through a request the mock would refuse. `MockHttpChallenge.wwwAuthenticate` is now optional, absent under `no-challenge-header`. New for hosts: `mockResourceMetadataAt`, `activeMockAuthUrls`, `mockChallengeMetadataUrl` and `mockAuthFaultDelayMs`, which gives the Inspector's token route the `slow-token` wait.

- [#9159](https://github.com/MCPJam/inspector/pull/9159) [`7660ef0`](https://github.com/MCPJam/inspector/commit/7660ef0c38e7cef602a45a9a60eba864b35843c9) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The newer conformance checks (6 Protocol, 8 Tasks, 1 Apps and 1 OAuth) now run for everyone and are no longer behind a flag. Apps runs accept `fixtures`: in the CLI through `--fixture-tool` or a `fixtures` block in an `apps conformance-suite` config, and in Python. On a server with 2025-11-25 tasks, `tasks-listen-no-progress-or-log` now skips without making a task. In the Inspector, each Tasks check's own tool is saved with the server, a cleared pick stays cleared, and picks kept in the browser move to the server without being lost when a save fails. Runs started from saved settings now pass the saved UI tool to `ui-tool-result-content-present`.

- [#8998](https://github.com/MCPJam/inspector/pull/8998) [`84a4140`](https://github.com/MCPJam/inspector/commit/84a414069cb0caa062aaee606807cf9cc8fad523) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add an OAuth conformance check that detects repeated authorization code parameters in the callback.

- [#9008](https://github.com/MCPJam/inspector/pull/9008) [`855c894`](https://github.com/MCPJam/inspector/commit/855c8941b08b593a52d2f273eaf59cb6e95b2113) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add an OAuth conformance check that detects repeated state parameters in the authorization callback.

- [#9171](https://github.com/MCPJam/inspector/pull/9171) [`07d92d4`](https://github.com/MCPJam/inspector/commit/07d92d46d06a23ce91b2ad2f20a7e9876241bf1c) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - OAuth conformance now reports HTTP resource URLs in a separate check and continues sign-in when the scheme is the only issue.

- [#8999](https://github.com/MCPJam/inspector/pull/8999) [`2e0006c`](https://github.com/MCPJam/inspector/commit/2e0006c89802f3dfe93ee6c81abae3c235cedee7) Thanks [@ZeHuari](https://github.com/ZeHuari)! - OAuth conformance adds `oauth_token_audience_rejected`: it asks for a token issued for another server, sends it to the server under test, and checks that the server rejects it, as the MCP authorization spec requires from 2025-06-18. The other server is never contacted.

- [#9007](https://github.com/MCPJam/inspector/pull/9007) [`c8e5ad5`](https://github.com/MCPJam/inspector/commit/c8e5ad54bc0e0e21e9318b83748f253903b331c9) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add an OAuth conformance check for the Cache-Control: no-store directive on successful token responses.

- [#9191](https://github.com/MCPJam/inspector/pull/9191) [`5a6f0ed`](https://github.com/MCPJam/inspector/commit/5a6f0ed3c0ac09247418ea2805c1b6a5737ed2bf) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Every conformance check that calls a tool gets its own tool picker. The SDK adds `inputRequestKindsProbe`, `progressTokenFromActiveRequestProbe` and `progressOnlyWhileInProgressProbe`, and a check's own tool can be `null` to mean "no tool" rather than falling back to its group's shared one.

- [#8828](https://github.com/MCPJam/inspector/pull/8828) [`d388e12`](https://github.com/MCPJam/inspector/commit/d388e12ce51522d3a44cd5036f07f9abe2027026) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `propose_eval_cases` proposes a `failing` case for a goal no session passed, when every client of its goal run has a finished session and each one failed. It replays the replayable failure with the fewest tool calls. A goal with a client that has no finished session, or no pass or fail, is skipped as `not_failed_on_every_client` and the message says to regrade with `request_swarm_run_judge`. A goal whose failures can't be replayed is skipped as `no_usable_failure`.

- [#8827](https://github.com/MCPJam/inspector/pull/8827) [`1864f4d`](https://github.com/MCPJam/inspector/commit/1864f4d0f75a06001b53cde918a46ceb8bfd0d03) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `propose_eval_cases` takes a settled swarm run (`swarmRunId`, `--swarm-run`) and proposes a case for each of its goals, oldest goal run first. `limit` (`--limit`) sets the goals per page, 3 by default and 10 at most, and `nextCursor` carries on from one goal run to the next. A swarm run that hasn't settled is refused with `CONFLICT` (reason `run_not_finished`).

- [#8826](https://github.com/MCPJam/inspector/pull/8826) [`ba657bd`](https://github.com/MCPJam/inspector/commit/ba657bd3b6035a2abbfdc9bd86c0500e0863f02b) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `propose_eval_cases` (`cloud sessions propose-cases`) turns a finished goal run, or up to 20 sessions, into proposed eval cases. A goal's case replays its replayable passing session with the fewest tool calls. It expects the goal as the run launched it, then its judge note, and carries the rubric's forbidden-write checks and `failOnToolError: false`. Each case body saves unchanged through `create_eval_cases` and `create_eval_suite`. A page ends after 25 seconds or 20,000 characters and returns `nextCursor`.

- [#8839](https://github.com/MCPJam/inspector/pull/8839) [`9e719f4`](https://github.com/MCPJam/inspector/commit/9e719f4994901001547e3e1126c21d933745f2fc) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `describeMcpCall` takes the call's `arguments` (and optionally the `inputSchema` the model was given) and, on a tool error result or the server's `-32602`, records `invalidArguments`: the top-level argument names that break the schema, with MCPJam's `link_id` account selector left out. The check reads only the root schema: `required`, `additionalProperties: false`, and each argument's `type` and primitive `enum` or `const` (up to 100 candidates). It never runs a general JSON Schema validator on the server's schema, so a schema cannot stall the event loop; nested schemas, combinators, references, `pattern` and `format` are not checked. A root that is not an object schema with `properties`, arguments over 32 KiB of UTF-8, or a schema over 64 KiB records no field. `@mcpjam/sdk/contract` exports the bounded size check, `jsonBytesWithin` and `MAX_CHECKED_SCHEMA_BYTES`, and a proxied eval turn reads each account's tool catalog once per turn and compares no schema over that cap. Eval runs, relayed harness turns and proxied turns of an eval run record it on their tool spans; relayed turns and proxied eval turns also record `errorSource` and `errorType`.

- [#9143](https://github.com/MCPJam/inspector/pull/9143) [`1dd2aca`](https://github.com/MCPJam/inspector/commit/1dd2acabf0f5c4bf740b029977f656368763a56a) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Save an evaluation report’s planning edits from the SDK, CLI or Inspector and review the same revision before approving inventory or launching runs.

- [#9006](https://github.com/MCPJam/inspector/pull/9006) [`88a077a`](https://github.com/MCPJam/inspector/commit/88a077a38b8a46041154a6568f0c32772f3ef4d9) Thanks [@ZeHuari](https://github.com/ZeHuari)! - OAuth conformance checks whether the authorization server returns HTTP 200 with its discovery metadata, starting with MCP 2025-06-18.

- [#9031](https://github.com/MCPJam/inspector/pull/9031) [`6b1b5d9`](https://github.com/MCPJam/inspector/commit/6b1b5d961db9397baf7fe79cb9002a56c8effc6b) Thanks [@ZeHuari](https://github.com/ZeHuari)! - OAuth conformance reports whether the authorization server returns its RFC 8414 metadata with `Content-Type: application/json`, starting with MCP 2025-06-18.

- [#9052](https://github.com/MCPJam/inspector/pull/9052) [`06e2126`](https://github.com/MCPJam/inspector/commit/06e21265c5a93e67415385d6ad8dac1743f2e74c) Thanks [@ZeHuari](https://github.com/ZeHuari)! - OAuth conformance reports whether the authorization server returns its RFC 8414 metadata as a JSON object (not a JSON array, an empty body or text that is not JSON), starting with MCP 2025-06-18.

- [#9054](https://github.com/MCPJam/inspector/pull/9054) [`5bba2e9`](https://github.com/MCPJam/inspector/commit/5bba2e9e3d81f80cf577eaa37fa34ebddd40d34e) Thanks [@ZeHuari](https://github.com/ZeHuari)! - OAuth conformance reports whether the `issuer` in the authorization server's RFC 8414 or OpenID Connect Discovery metadata is exactly the issuer the metadata URL was built from: RFC 8414 §3.3 from MCP 2025-06-18, and OpenID Connect Discovery §4.3 for an OpenID Connect document from 2025-11-25. The strings are compared exactly, so a trailing slash is a mismatch.

- [#8921](https://github.com/MCPJam/inspector/pull/8921) [`99e5ad3`](https://github.com/MCPJam/inspector/commit/99e5ad3a4cc3643b0c2bf39db6b87d7d5b171cd5) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S124 conformance check `modern-param-header-mismatch-rejected` (2026-07-28): a server must compare each `Mcp-Param-*` header with the same argument in the request body. The check sends one `tools/call` whose `Mcp-Param-*` header holds another value than the body. A JSON-RPC error reply to that call, or a bare HTTP 400, passes whatever the error code (the 400 and `-32020` shape is S123's rule). An answer with HTTP 401, 403 or 429 asks for a login, a permission or a wait first, so the check could not run. A JSON-RPC result, or a 2xx answer with no reply to the call, means the tool ran and fails. It calls the new `paramHeaderMismatchRejectedProbe` tool call, else the first `fixtures.toolCalls` entry that sets an `x-mcp-header` argument on a tool with no `number` header argument, and is not applicable without one. In the Inspector the check has its own tool field, saved with the server and never in browser storage; saving it needs the matching backend change to be live. The `mcp-protocol` profile moves to v2026-12-10.1 and scores it.

- [#8922](https://github.com/MCPJam/inspector/pull/8922) [`f7cca29`](https://github.com/MCPJam/inspector/commit/f7cca29057a4b54420e593d45ab47825f4b4b298) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S128 conformance check `modern-missing-name-header-error-code` (2026-07-28): a server must answer a tool call that arrives without the `Mcp-Name` header with JSON-RPC error -32020. Any other error code, or serving the call, is a Fail. The check calls one tool once with the header left out. It has its own tool pick, which falls back to the shared tool-call pick. The pick is saved with the server, never in browser storage; saving it needs the matching backend change to be live. The `mcp-protocol` profile moves to v2026-12-08.1 and scores it.

- [#8926](https://github.com/MCPJam/inspector/pull/8926) [`ff19f31`](https://github.com/MCPJam/inspector/commit/ff19f31052de7f8707ae3b579fbae6b756bfa8d2) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S129 conformance check `modern-missing-name-header-status` (2026-07-28): a server that refuses a `tools/call` with no `Mcp-Name` header must answer HTTP 400 Bad Request. The check sends the tool call a normal client sends, with only `Mcp-Name` left out. It passes when the server refuses with HTTP 400, and fails when the server refuses with the header error `-32020` at another status. It is not applicable when the server runs the call (nothing was refused) or serves no tools; it could not run without a tool, behind a login wall, when the tools listing could not be read to the end, when the answer was cut off, when the refusal has another code and the picked arguments do not fit the tool's schema (at any status, 400 included), or when the refusal has another code at another status (it may be about the tool, not the header). It calls the run's `missingNameHeaderStatusProbe` tool, else the first `fixtures.toolCalls` entry (JS config only, like `streamNotificationsProbe`). In the app the check has its own tool pick, which falls back to the output check's tool. The pick is saved with the server, never in browser storage; saving it needs the matching backend change to be live. The check stays pending outside the `mcp-protocol` profile.

- [#9191](https://github.com/MCPJam/inspector/pull/9191) [`5a6f0ed`](https://github.com/MCPJam/inspector/commit/5a6f0ed3c0ac09247418ea2805c1b6a5737ed2bf) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Every conformance check now counts toward the score and the pass/fail verdict. No check runs unscored anymore. The `mcp-protocol` profile moves to v2026-12-13.1 and scores the 17 checks it left out. The `mcp-tasks` profile moves to v2026-12-13.1 and scores the 8 it left out. The Apps check `ui-tool-result-content-present` is scored too. A failure in one of these checks now fails the run and lowers the score.

- [#8825](https://github.com/MCPJam/inspector/pull/8825) [`56d7276`](https://github.com/MCPJam/inspector/commit/56d7276199258ff4c24db36b3858cf9667c6eccc) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `compileSessionCase` returns `issues` beside `notes`: the same notes, in order, each with a stable code such as `server_unnamed` or `unnamed_secret`. The SDK exports the session reader behind `propose_eval_case` (`readSessionForCase`, `compileSessionRead`), which also reports messages the read cut where a replay needs them whole. `propose_eval_case` returns what it returned before. The goal-run read's `frozenGoal` includes the run's frozen `rubric` when the goal had one.

- [#8825](https://github.com/MCPJam/inspector/pull/8825) [`56d7276`](https://github.com/MCPJam/inspector/commit/56d7276199258ff4c24db36b3858cf9667c6eccc) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Goal-run and swarm-run session rows return `toolCallCount`, the tool results each session stored from every server and from the client's own tools. It is absent on rows that predate the counter and from backends that predate the field. `get_chat_session` returns `goalRunId` and `goalId` for a goal-run session, and `null` for any other. `goalId` is also `null` when the run can't be read, so check `goalRunId` to tell whether a session came from a goal run.

- [#8840](https://github.com/MCPJam/inspector/pull/8840) [`8e90b22`](https://github.com/MCPJam/inspector/commit/8e90b22ed97eb91e6e6c96c860ece3767002c393) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Stage analyzer 13: a failed tool call whose span records a non-empty `invalidArguments` (the arguments broke the tool's input schema) fails the `call` stage with the new reason `invalidArguments` and failure category `arguments`, instead of failing `response` as a tool error. An empty list means checked and clean and changes nothing: a call the server refused with `-32602` stays a `call` failure with `protocolError`, and a domain error stays a `response` failure with `toolError`. An authored argument mismatch is checked first and still gives `argumentMismatch`. Such a call also makes `call` apply on a case that authored nothing about tools. `StageSpanLike` gains `invalidArguments`, and the reason has a label and a remedy.

- [#8835](https://github.com/MCPJam/inspector/pull/8835) [`5044da5`](https://github.com/MCPJam/inspector/commit/5044da5fed483929f381adb9dfe14040a7d2acc5) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A swarm run plan (`POST /v1/projects/{projectId}/swarm-runs/plan`, `plan_swarm_run`, `mcpjam cloud swarms plan`) answers `judgeSpendEstimate`: what the goal-completion judge would spend grading the launch's sessions, with a lower bound and a count of goals it could not price. A plan with no goals has no `judgeSpendEstimate`.

- [#8834](https://github.com/MCPJam/inspector/pull/8834) [`f91a152`](https://github.com/MCPJam/inspector/commit/f91a152695320d2a9c141882ea0abb181150d7af) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A session's `goalScore` documents `limitationExplained`: on a completed grade, whether the session said correctly that the server cannot do what was asked. It sits beside the verdict and never changes it.

- [#8833](https://github.com/MCPJam/inspector/pull/8833) [`5559dfe`](https://github.com/MCPJam/inspector/commit/5559dfeca4d8df65eeb07ef8206161689c100d28) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Grade a swarm run's sessions again with `POST /v1/projects/{projectId}/swarm-runs/{swarmRunId}/judge`, the SDK's `requestSwarmRunJudge`, `mcpjam cloud swarms judge` and the `request_swarm_run_judge` tool. It grades each session without a verdict, or only the sessions named, optionally on another judge model, and returns once the grades are queued. A session's `goalScore` now documents `retry`: the one retry a grade got after its judge failed, or why no retry was made.

- [#8934](https://github.com/MCPJam/inspector/pull/8934) [`f16bb94`](https://github.com/MCPJam/inspector/commit/f16bb9471ec629ba85e44f9d351dd1b2f25b5759) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Keep the 401 challenge on a tokenless sign-in trace without reporting a refresh that never ran. SDK recovery hooks can use `markAuthRefreshDeclined` to surface sign-in without counting it as a failed refresh.

- [#8837](https://github.com/MCPJam/inspector/pull/8837) [`64ebeda`](https://github.com/MCPJam/inspector/commit/64ebeda64d41b9c280361eca8fbd5958da609792) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Read the failed tool calls of a swarm run or an eval run, grouped by client, server, tool, where the call stopped (`stoppedAt`) and its cause, with one redacted example call, the argument paths it broke and the schema the tool advertised for each (left out, and marked `advertisedTruncated`, when longer than 500 characters), and how often the agent recovered. The API adds `GET /projects/{projectId}/tool-errors`; the SDK and the MCP server add `get_tool_errors`, which `mcpjam mcp --evals` also serves, and the SDK exports `mergeToolErrorPages`. One response reads up to 200 sessions or 20 seconds and its counts cover that page; `nextCursor` reads the next. `mcpjam cloud sessions tool-errors --swarm-run <id>` reads every page and merges them, or one with `--single-page`. One page's counts are always exact. Counts merged from several pages are exact unless one of them left groups out past its 200; `countsExact` is then false and they are lower bounds.

### Patch Changes

- [#9039](https://github.com/MCPJam/inspector/pull/9039) [`b57ce5f`](https://github.com/MCPJam/inspector/commit/b57ce5f1a29b45c398b85a2946eaa0af226099d2) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the audit-103 conformance check `protocol-version-header-invalid-rejected` for 2025-06-18 and 2025-11-25. It is unscored. After the normal handshake it sends one `ping` with `MCP-Protocol-Version: 1999-01-01`. HTTP 400 passes. Serving the request, or refusing it with another status like HTTP 200, fails. 2026-07-28 keeps its own check, `modern-unsupported-version-error`.

- [#9050](https://github.com/MCPJam/inspector/pull/9050) [`87b39e1`](https://github.com/MCPJam/inspector/commit/87b39e1fab6d813a46e10d7ecbdfe98b014a5ce9) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the MCP Apps conformance check `ui-tool-result-content-present`: a tool that shows a UI must still return at least one `content` item in its result. It is the first Apps check that calls a tool, so the Apps suite takes `fixtures.toolCalls` (SDK and `apps conformance-suite` config files), `--fixture-tool` on `mcpjam apps conformance`, and its own UI tool pick in the Inspector, saved with the server. It is unscored.

- [#8838](https://github.com/MCPJam/inspector/pull/8838) [`8891baf`](https://github.com/MCPJam/inspector/commit/8891baf3dc5e328b3a739039309295ab0a075ea1) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A harness's own tools named `mcp__<harness id>__…` (Codex's `mcp__codex__…`) are recorded as native, not as MCP server tools, and progressive discovery's `search_mcp_tools` and `load_mcp_tools` carry `_toolOrigin: "builtin"`, so traces no longer count a call to one of them as a call to a tool no server has.

- [#9093](https://github.com/MCPJam/inspector/pull/9093) [`23ea591`](https://github.com/MCPJam/inspector/commit/23ea59132b19ea7cb3ab7551d30843e61ebccc55) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A climb started with no named targets now lists the accepted findings it left out, each with why: in `leftOutFindings` on the climb, and behind a toggle under "Climb for" on the climb page.

- [#9256](https://github.com/MCPJam/inspector/pull/9256) [`7f6b7d8`](https://github.com/MCPJam/inspector/commit/7f6b7d88f6f6011ce3b14167291ac3fdb751d833) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Compare the server skills observed during a climb round with its parent and the unchanged mock. See which skills the server offered, which reached the model and which files the client read.

- [#9093](https://github.com/MCPJam/inspector/pull/9093) [`23ea591`](https://github.com/MCPJam/inspector/commit/23ea59132b19ea7cb3ab7551d30843e61ebccc55) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A request the API turns away with 429 and a short Retry-After (5 seconds or less) is sent again after that wait, up to twice, so a command that makes many calls, such as `climbs round`, no longer fails on the per-key burst limit. A 429 means the API did not act on the request, so this is safe for writes too. `rateLimitRetries: 0` on the client turns it off. `climbs round` waits up to 120 seconds by default, like `eval run`. A climb with no rounds now gives commands that make a mock of its own, named after the climb, so a second climb no longer runs its baseline on a mock an earlier climb changed.

- [#9093](https://github.com/MCPJam/inspector/pull/9093) [`23ea591`](https://github.com/MCPJam/inspector/commit/23ea59132b19ea7cb3ab7551d30843e61ebccc55) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A settled climb round lists the cases whose numbers changed (`cases` in `get_climb` and `cloud climbs get`): each case's passed iterations in the run the round was compared with and in its own run, and whether it got better or worse as a rate. The climb page shows them as Cases that changed, worse first, marks the aimed finding's cases, and marks a case that also moved in the baseline round, where nothing changed, since it may have moved by chance. The baseline round's cases are the noise between the real server and the unchanged mock.

- [#9258](https://github.com/MCPJam/inspector/pull/9258) [`27cb844`](https://github.com/MCPJam/inspector/commit/27cb84466dc88d907b66b79b42fa917b9d3af0c4) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Read paired pass rates and token use for a climb round against its parent and the unchanged mock. See why a comparison lacks evidence and which cases to add or repeat.

- [#9093](https://github.com/MCPJam/inspector/pull/9093) [`23ea591`](https://github.com/MCPJam/inspector/commit/23ea59132b19ea7cb3ab7551d30843e61ebccc55) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `get_climb` and `mcpjam cloud climbs get` return the client and models a climb's rounds run with (`runContext`) and, for each round a member decided, `decisionReason` and `decidedAt`. Climbs and rounds from before the platform recorded them read without them.
  
  `submit_climb_round` refuses a change round once a climb has kept or reverted 10, before it starts a paid run. The climb tools say how a round counts iterations, that goal completion is always watched when the run has goal grades, and that a finding with 2 or fewer failed iterations is refused as a target.

- [#9260](https://github.com/MCPJam/inspector/pull/9260) [`09e9ef8`](https://github.com/MCPJam/inspector/commit/09e9ef8c59ef6a25155503196f25e7955d6af80d) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Preserve normalized connection failure details on reconnect and OAuth error paths so server cards show the specific cause and next steps instead of a generic failure, classify unresolvable hostname egress refusals as `transport/enotfound`, preserve numeric `rawCode` on `auth/http_401` failures, and ensure `server_connect_outcome` always records `error_slug` on failures and timeouts.

- [#9252](https://github.com/MCPJam/inspector/pull/9252) [`cdd2bea`](https://github.com/MCPJam/inspector/commit/cdd2bea378faeb772204f5da69cc4968ded2b57c) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Report GitHub Copilot Desktop support for external scripts, stylesheets, images, fonts, media, fetch, XHR, WebSockets, tool cancellation, border preferences, local storage and same-origin app frames on macOS.

- [#9263](https://github.com/MCPJam/inspector/pull/9263) [`11a2c88`](https://github.com/MCPJam/inspector/commit/11a2c8848c76d4359a1f6133e11f3148f15c71ec) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Refresh the Codex, ChatGPT Desktop and ChatGPT Web profiles. Can I Use now shows which clients declare support for OpenAI user verification.

- [#9244](https://github.com/MCPJam/inspector/pull/9244) [`19fc1cb`](https://github.com/MCPJam/inspector/commit/19fc1cb1594831ee29298af944c3aac01f1ae19d) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Explain how to keep the original session and selected prompt when saving a proposed eval case.

- [#9246](https://github.com/MCPJam/inspector/pull/9246) [`ff50ff0`](https://github.com/MCPJam/inspector/commit/ff50ff051a90e3c87a39fa3cceb217e60eb399cc) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Eval run comparisons include an optional summary of saved environment differences for organizations with the Evals preview enabled. The summary reports the status of each input and redacts account details. Existing comparison decisions and CLI exit codes are preserved.

- [#9245](https://github.com/MCPJam/inspector/pull/9245) [`9f8475a`](https://github.com/MCPJam/inspector/commit/9f8475a6f44fc458ba14f911503f65c1d99bde85) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Recognize Evals preview in the platform feature report.

- [#9108](https://github.com/MCPJam/inspector/pull/9108) [`52d1a61`](https://github.com/MCPJam/inspector/commit/52d1a611764844c1bf367524387da86a4c4afe68) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `create_report`, `get_report`, `list_reports` and `continue_report` link each report to its page in the Reports tab.

- [#9126](https://github.com/MCPJam/inspector/pull/9126) [`218b793`](https://github.com/MCPJam/inspector/commit/218b793682c395476da7df0455a61ae008b75e63) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Type coverage sources, billed reads, pending run work and the latest version in report responses. Checkpoint 2 also accepts project host IDs when choosing clients.

- [#9256](https://github.com/MCPJam/inspector/pull/9256) [`7f6b7d8`](https://github.com/MCPJam/inspector/commit/7f6b7d88f6f6011ce3b14167291ac3fdb751d833) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Climb rounds can opt into live skill discovery on the built-in runner with `--live-skills` in the CLI or `liveSkillsEnabled` in the SDK and MCP tool. Skill removals require the same opt-in on the unchanged mock and each change.

- [#9265](https://github.com/MCPJam/inspector/pull/9265) [`07aa009`](https://github.com/MCPJam/inspector/commit/07aa00910a78497cfc02f9384d6fe72203d0534a) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Keep goal grading available for large traces by skipping widget HTML and shortening successful tool results only when needed. The evidence manifest records each change.

- [#9321](https://github.com/MCPJam/inspector/pull/9321) [`bea0f5e`](https://github.com/MCPJam/inspector/commit/bea0f5eb9ee1e35a53013082a04defee26de2ac1) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Update the Goose Desktop 1.63.0 profile to reflect widget tool calls, live theme changes, same-origin iframes and widget tool results.

- [#9290](https://github.com/MCPJam/inspector/pull/9290) [`d11cc21`](https://github.com/MCPJam/inspector/commit/d11cc21453bbd5465d786cbce85b7fa5cec1384c) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Clarify when a proposed goal case needs a passing judge result. Local SDK grading is unchanged.

- [#9226](https://github.com/MCPJam/inspector/pull/9226) [`3dd6d27`](https://github.com/MCPJam/inspector/commit/3dd6d27ed6a4507269600ee2c4ec638257ba5950) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Allow image-capable goal completion judges, including custom providers, to grade image evidence without an explicit image token count.

- [#9243](https://github.com/MCPJam/inspector/pull/9243) [`69f4a7f`](https://github.com/MCPJam/inspector/commit/69f4a7f186a29ae6338dad6592db601d05ea20eb) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Let `mcpjam mcp --evals` list, get, create and update personas and goals when the Evals preview is enabled.

- [#7438](https://github.com/MCPJam/inspector/pull/7438) [`d3f615a`](https://github.com/MCPJam/inspector/commit/d3f615a7008bbc84b750755ff5051ea360b84012) Thanks [@nachocossio](https://github.com/nachocossio)! - Stop reporting a model with no private provider as an MCPJam failure.
  
  The error catalog gains `provider/no_zdr_endpoint`. The backend `/stream` code `policy_no_zdr_endpoint` (HTTP 422) now maps to it instead of `internal/unknown`. The code is returned when a request needs a provider that keeps no data and doesn't train on it and the model has none. The HTTP 422 and the same refusal as a mid-stream error chunk both map to it, and so does the code when the SDK describes an error that carries it. Neither the chat turn nor the hosted eval turn, harness targets included, pages MCPJam.

- [#9213](https://github.com/MCPJam/inspector/pull/9213) [`5b00784`](https://github.com/MCPJam/inspector/commit/5b00784be3645543969f643de6ff566ffcdabcf4) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Show the original and model-facing tool names in Playground and eval results when MCPJam renames tools for compatibility.

- [#8965](https://github.com/MCPJam/inspector/pull/8965) [`6a65902`](https://github.com/MCPJam/inspector/commit/6a65902f7240bcd27dfe0171fb7278ac28ed43f7) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Preserve the authorization server's error code when OAuth fails in Node apps that replace the global Response constructor.

- [#9173](https://github.com/MCPJam/inspector/pull/9173) [`3682a99`](https://github.com/MCPJam/inspector/commit/3682a999afee118894c9e7ea362c64940523cbf9) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Connect and the OAuth Debugger warn once per tab for HTTP server URLs, resource identifiers and issuers. Each warning links to its OAuth requirement.

- [#9080](https://github.com/MCPJam/inspector/pull/9080) [`bf980f2`](https://github.com/MCPJam/inspector/commit/bf980f2af866adc6375c22aa5d4564e6eff90808) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - OAuth conformance runs post-auth verification (`--verify-tools`) right after sign-in, before the checks that refresh the token. An authorization server that revokes earlier access tokens on refresh no longer fails verification, and verification's result now shows even when a later check fails. The OpenAI profile check's refresh (`verify_profile_stable_after_refresh`) now runs after the other checks, so it can't change their results.

- [#8677](https://github.com/MCPJam/inspector/pull/8677) [`0e873e6`](https://github.com/MCPJam/inspector/commit/0e873e60cbfee14e6f3d58a75662e20aa390311c) Thanks [@nachocossio](https://github.com/nachocossio)! - Report a pinned HTTPS connection that fails immediately as a request error, instead of letting it escape as an uncaught exception that stops the process.

- [#9256](https://github.com/MCPJam/inspector/pull/9256) [`7f6b7d8`](https://github.com/MCPJam/inspector/commit/7f6b7d88f6f6011ce3b14167291ac3fdb751d833) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Require isolated launch support before starting a round. Pin the mock version, retry with a request key and compare changed cases with both the parent and the original run.

- [#9255](https://github.com/MCPJam/inspector/pull/9255) [`366087a`](https://github.com/MCPJam/inspector/commit/366087a46c085c182e8a8d2ef1bdb12324663da7) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Skill catalog callers can bypass cached listings and tell whether any pages arrived before discovery stopped.

- [#8773](https://github.com/MCPJam/inspector/pull/8773) [`9d7cac7`](https://github.com/MCPJam/inspector/commit/9d7cac71c4244d7ba2ce7cd30a7a33329616d8db) Thanks [@nachocossio](https://github.com/nachocossio)! - A connect or request aborted while `onUnauthorized` is refreshing the access token now rejects with the abort error only. The refresh's own failure no longer escapes as an unhandled promise rejection.

- [#9197](https://github.com/MCPJam/inspector/pull/9197) [`4aabcbb`](https://github.com/MCPJam/inspector/commit/4aabcbb2dd4ad6ae85eff9dc4c1d6bd2ea65b889) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Fetch changed MCP skill files on demand, even if the resource cache still holds an older version.

- [#9215](https://github.com/MCPJam/inspector/pull/9215) [`98d2da5`](https://github.com/MCPJam/inspector/commit/98d2da5365adf37978a3d489dfaaaf766fc432d9) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Preserve valid MCP tool names for the selected provider and harness. Explain required renames and hide internal Codex and Copilot prefix changes.

- [#9284](https://github.com/MCPJam/inspector/pull/9284) [`c158b4e`](https://github.com/MCPJam/inspector/commit/c158b4e73c8829c9a9bb70c4809e610982137709) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Retire the ChatGPT Work Web and Desktop presets from Can I Use and new client creation. Existing Work clients keep their settings. New ChatGPT Web and Desktop clients default to MCP Events delivery by webhook.

- [#9282](https://github.com/MCPJam/inspector/pull/9282) [`bf2db0f`](https://github.com/MCPJam/inspector/commit/bf2db0f34260b2a9cd9167f01091f8e29a3840b4) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Raise the hosted `/api/web/chat-v2` POST request body limit from 1 MB to 5 MB (aligned with backend chat ingestion) while keeping the 1 MB cap on ordinary `/api/web/*` routes, classify `request_body_too_large` as `chat/request_too_large` in `@mcpjam/sdk`, and replace Playground's raw `"Request body exceeds 1MB limit"` reset-only banner with a warning `ErrorBox` that preserves the user's draft and offers **Edit message** or **Start new chat**.

- [#9038](https://github.com/MCPJam/inspector/pull/9038) [`ce606e3`](https://github.com/MCPJam/inspector/commit/ce606e3569352da515466de1b60ceea7248198b3) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S037 conformance check `notification-refusal-http-error`. It is unscored. A server that cannot accept a notification must answer with an HTTP error status like 400. Refusing it with HTTP 200 and a JSON-RPC error fails, and a server that accepts the notification is not applicable. On the 2025 versions it reads the handshake's `notifications/initialized` exchange. On 2026-07-28 it sends `notifications/cancelled` for a `server/discover` that already ended.

- [#9090](https://github.com/MCPJam/inspector/pull/9090) [`efdfb75`](https://github.com/MCPJam/inspector/commit/efdfb75b45fbdbcce82c238e65461cb652fd29ff) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Notification POST Accepted no longer fails a notification the server refused with a JSON-RPC error on HTTP 200: the server did not accept it, so the check could not run, and Notification Refusal Uses HTTP Error grades that answer. Notification Refusal Uses HTTP Error now treats a 429, 502, 503 or 504 whose body is JSON but not JSON-RPC as an answer from in front of the server (could not run) instead of a pass.

- [#9043](https://github.com/MCPJam/inspector/pull/9043) [`9356e67`](https://github.com/MCPJam/inspector/commit/9356e678971d6e627f149eb37b2f3cf38d993645) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S232 conformance check `modern-missing-envelope-status-400` (2026-07-28): a request that lacks a required `_meta` field must be refused with HTTP 400. It is unscored.

- [#9040](https://github.com/MCPJam/inspector/pull/9040) [`bc2bbbb`](https://github.com/MCPJam/inspector/commit/bc2bbbb863adf7ba7cdafe8cc568b3b39a7a02a3) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S235 conformance check `modern-missing-client-capabilities-rejected` (2026-07-28): a request with no `io.modelcontextprotocol/clientCapabilities` in `_meta` must be refused with JSON-RPC `-32602`. It is unscored.

- [#9041](https://github.com/MCPJam/inspector/pull/9041) [`d69cb1f`](https://github.com/MCPJam/inspector/commit/d69cb1fcb53ce319f1133df31ee6ab9070118500) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S236 conformance check `modern-missing-meta-rejected` (2026-07-28): a request with no `_meta` must be refused with JSON-RPC `-32602`. It is unscored.

- [#9042](https://github.com/MCPJam/inspector/pull/9042) [`d1c773c`](https://github.com/MCPJam/inspector/commit/d1c773ce2b67646b8a44feccfe330f9ae00196a1) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S237 conformance check `modern-missing-protocol-version-rejected` (2026-07-28): a request with no `io.modelcontextprotocol/protocolVersion` in `_meta` must be refused with JSON-RPC `-32602`. It is unscored.

- [#9058](https://github.com/MCPJam/inspector/pull/9058) [`770bdf4`](https://github.com/MCPJam/inspector/commit/770bdf417fd6a2f63e9c87cc824dfdfe56755186) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S242 Tasks conformance check `tasks-created-task-readable` (2026-07-28): a `tasks/get` sent right after a task is created must get the task, not `-32602`. It is unscored.

- [#9059](https://github.com/MCPJam/inspector/pull/9059) [`c310caf`](https://github.com/MCPJam/inspector/commit/c310caf5f0e85f3a0ffee107be5530cc84424968) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S249 Tasks conformance check `tasks-get-status-valid` (2026-07-28): every `tasks/get` answer must carry the task's status, one of the five values. It is unscored.

- [#9135](https://github.com/MCPJam/inspector/pull/9135) [`55efa63`](https://github.com/MCPJam/inspector/commit/55efa638fc3e988546309c84b0db55b11a98c83a) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - `tasks-get-status-valid` and `tasks-input-requests-complete` now read the task until it ends or waits for input when they share it with `tasks-created-task-readable`. Before, they graded only that check's one early read, so a bad status that came later passed. Checks that share a task now poll it once: a failed poll is not repeated, and `tasks-input-request-key-one-request` reuses the poll of the two checks above.

- [#9057](https://github.com/MCPJam/inspector/pull/9057) [`baece11`](https://github.com/MCPJam/inspector/commit/baece115c218214a0b736222c850edfd398ed9e9) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S269 Tasks conformance check `tasks-partial-update-keeps-unanswered` (2026-07-28): after a `tasks/update` that answers only some of a task's input requests, a task that still waits for input must still list the requests that got no answer. It is unscored.

- [#9157](https://github.com/MCPJam/inspector/pull/9157) [`e07fdf7`](https://github.com/MCPJam/inspector/commit/e07fdf77485482db7b223293e3252745ff98f5f8) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - `tasks-partial-update-keeps-unanswered` no longer passes a read the server sent before it applied the partial answer: the check now waits while the task still lists a key the run already answered, and reports could-not-run if that key is still listed at the polling deadline. A `tasks/update` that timed out or failed at the HTTP level is now could-not-run instead of a refusal, a key answered by an earlier update stays answered when a later acknowledgement is malformed, and with no answers configured the check shares the observed task instead of calling the tool again. This check and `tasks-update-ack-shape` now report a failed task read as could-not-run instead of "never reported input_required".

- [#9065](https://github.com/MCPJam/inspector/pull/9065) [`30bdc47`](https://github.com/MCPJam/inspector/commit/30bdc47a6b75eb9d58b39aad5e36be5e4d8ccfed) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S272 Tasks conformance check `tasks-input-requests-complete` (2026-07-28): a task that reports `input_required` must list the requests it is waiting on in `inputRequests`. It is unscored.

- [#9146](https://github.com/MCPJam/inspector/pull/9146) [`b84d479`](https://github.com/MCPJam/inspector/commit/b84d479b44964431fa6569e91cc4333b6dc3b9a4) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - `tasks-input-requests-complete` now names the error when reading the task fails before the task asks for input. Before, its Warning blamed the time limit.

- [#9115](https://github.com/MCPJam/inspector/pull/9115) [`b668908`](https://github.com/MCPJam/inspector/commit/b6689089f730ac470387308ebb9a1c2173461c50) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - OAuth conformance: Metadata Advertises iss in Authorization Responses (`oauth_iss_advertised_when_sent`) now grades a sign-in callback that comes back with an error, with no code, or with the wrong `state`, when that callback has `iss`. It passes when the authorization server metadata sets `authorization_response_iss_parameter_supported` to `true`, and fails otherwise. Before, these callbacks got a warning that said sign-in never reached the callback. Sign-in itself still fails on them, as before.

- [#9056](https://github.com/MCPJam/inspector/pull/9056) [`c6a729f`](https://github.com/MCPJam/inspector/commit/c6a729f0a785c047351f4e27d8f21a29d594395a) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add an OAuth conformance check that an authorization server which sends `iss` in the authorization response advertises it in its metadata (2026-07-28).

- [#9153](https://github.com/MCPJam/inspector/pull/9153) [`984bbb5`](https://github.com/MCPJam/inspector/commit/984bbb5599a904dd2127aa214a532cfc34847d7e) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The input request key checks (`tasks-input-request-key-one-request`, `tasks-input-request-key-not-reused` and `tasks-input-request-keys-unique`) no longer count a change in `params._meta` as a different request, so a server that stamps a new `traceparent` on every `tasks/get` no longer fails. When an answered key holds a new request, the run now stops reading the task and fails at once, instead of reading on until the poll time limit; `tasks-inline-result` then says why the task never finished. When the task waits on a key that has no answer in setup, `tasks-input-request-key-not-reused` and `tasks-input-request-keys-unique` now name that key and ask for an answer in setup, instead of a Warning about a time limit that was never reached. When the server rejects a later answer, they now say so, and ask to fix the answer in setup when it does not fit the request, instead of the same Warning. `tasks-inline-result` also says when the server rejected an answer, and names the key that has no answer in setup, instead of telling you to raise the poll time limit.

- [#9062](https://github.com/MCPJam/inspector/pull/9062) [`f3f8cf2`](https://github.com/MCPJam/inspector/commit/f3f8cf246f444380189ed58f1e722ee0af7064fa) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S543 Tasks conformance check `tasks-input-request-keys-unique` (2026-07-28): each key in a task's `inputRequests` is used for one request over the task's lifetime. It fails when a key holds a different request, or comes back after its answer was delivered. It is unscored.

- [#9061](https://github.com/MCPJam/inspector/pull/9061) [`992e9f5`](https://github.com/MCPJam/inspector/commit/992e9f529137d5c22e6b24266294609ff1389396) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S544 Tasks conformance check `tasks-input-request-key-not-reused` (2026-07-28): after the answer to an input request is delivered, the server must not ask again under the same key. It is unscored.

- [#9060](https://github.com/MCPJam/inspector/pull/9060) [`2478b78`](https://github.com/MCPJam/inspector/commit/2478b78f514042b78040799665549076af604b1b) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S545 Tasks conformance check `tasks-input-request-key-one-request` (2026-07-28): while a task waits for input, each key in `inputRequests` must hold the same request on every `tasks/get`. It is unscored.

- [#9151](https://github.com/MCPJam/inspector/pull/9151) [`19d169d`](https://github.com/MCPJam/inspector/commit/19d169d5b5d388d345f370853fad3e5bb559e963) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The input request key checks (`tasks-input-request-key-one-request`, `tasks-input-request-key-not-reused` and `tasks-input-request-keys-unique`) now say the task is waiting for input but showed no input request, when it shows `input_required` with an empty `inputRequests`. Before, their Warning said the task neither finished nor asked for input within the time limit.

- [#9066](https://github.com/MCPJam/inspector/pull/9066) [`6aea06a`](https://github.com/MCPJam/inspector/commit/6aea06a6a293c1c4a30f2172647e2bf19bde8f37) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S551 Tasks conformance check `tasks-listen-no-progress-or-log` (2026-07-28): a `subscriptions/listen` stream opened for a task must carry no progress or log notifications. It is unscored.

- [#9150](https://github.com/MCPJam/inspector/pull/9150) [`f347781`](https://github.com/MCPJam/inspector/commit/f34778199dc71264ad1e089696c6d5f6ea797926) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - `tasks-listen-no-progress-or-log` now keeps the task's listen stream open for half a second after it stops watching the task, so a progress or log notification sent right after the acknowledgment still counts. It also reads the stream the client opens again after a 401, not the refused first try.

- [#9178](https://github.com/MCPJam/inspector/pull/9178) [`c61ea65`](https://github.com/MCPJam/inspector/commit/c61ea6594dbc2a010cd3b9ba409d80c7d5377d76) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Required OAuth checks now count toward the score and verdict by default. The Inspector lists them with the other selectable checks. Advice stays separate and costs no points.

- [#9363](https://github.com/MCPJam/inspector/pull/9363) [`7f81498`](https://github.com/MCPJam/inspector/commit/7f81498e5cdd9cc551ecc416c76d7a049503ae2f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Recover from brief connection failures when starting evals or paying for iterations in Jest. Payment retries reuse the original iteration key, and payment failures report how many iterations completed.

- [#9196](https://github.com/MCPJam/inspector/pull/9196) [`700223e`](https://github.com/MCPJam/inspector/commit/700223e9640b28b64de3fc401d47b6f6f1bb1689) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Mark Swarm sessions blocked by an unanswered tool approval as limited and exclude them from server scores. A simulated user's decision to deny a call still counts toward grading.

- [#9134](https://github.com/MCPJam/inspector/pull/9134) [`34e1439`](https://github.com/MCPJam/inspector/commit/34e1439bd4e063a02e0bfd104972d344d70e7951) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Tasks conformance now grades `tasks-status-payload-shape` when the run has its own RPC logger, such as `mcpjam tasks conformance --rpc`. Before, the check could not see the server's `tasks/get` answers and gave a Warning. The run's logger still gets every message. `tasks-created-task-readable`, `tasks-get-status-valid` and `tasks-input-requests-complete` now report a failed tool call as a Warning, not as a Skip for "a plain result". When the call throws, the Warning shows the real error. When the tool returns `isError: true`, it says only that the tool returned a tool error.

- [#9302](https://github.com/MCPJam/inspector/pull/9302) [`2dbb201`](https://github.com/MCPJam/inspector/commit/2dbb201e3683cd18a0b3a286b283e152f92aea89) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Show what the judge saw for Eval grades and Swarm sessions. Mark shortened tool results and record their cut positions for exact replay.
- Updated dependencies [[`e631d1e`](https://github.com/MCPJam/inspector/commit/e631d1e0ab29c17511f71f0b22467151b868b1d6), [`9e719f4`](https://github.com/MCPJam/inspector/commit/9e719f4994901001547e3e1126c21d933745f2fc), [`5b00784`](https://github.com/MCPJam/inspector/commit/5b00784be3645543969f643de6ff566ffcdabcf4)]:
  - @mcpjam/evaluators@0.12.0

## 12.4.0

### Minor Changes

- [#8666](https://github.com/MCPJam/inspector/pull/8666) [`4d155aa`](https://github.com/MCPJam/inspector/commit/4d155aafde987d4862cad2f2fae4122e5e22d4d1) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Pick the prompt for the embedded resource URI check. The pick is saved with the server, never in browser storage.

- [#8902](https://github.com/MCPJam/inspector/pull/8902) [`7b7b274`](https://github.com/MCPJam/inspector/commit/7b7b274d0a00e5ec7428c491acd94935bd9287aa) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the audit-23a conformance check `progress-token-from-active-request` (every revision): MCPJam calls the tool picked for the progress checks, `progressProbe`, once with a `progressToken` and fails a progress notification for any other token. On 2026-07-28 it also fails progress on the `subscriptions/listen` stream, whose request gave no token. A tool that sends no progress is not applicable; no tool picked, a login wall or a failed call with no progress is a gray setup gap. The check is unscored for now.

- [#8906](https://github.com/MCPJam/inspector/pull/8906) [`5d5c1c3`](https://github.com/MCPJam/inspector/commit/5d5c1c373ba93e77ada44d480f459d0410bcbae8) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the unscored `progress-only-while-in-progress` conformance check. It uses the selected progress tool to detect notifications sent after the tool call has completed.

- [#8818](https://github.com/MCPJam/inspector/pull/8818) [`d39b846`](https://github.com/MCPJam/inspector/commit/d39b846c3e5903d9a8e4053e149997ff17c7efba) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the Audit-29 conformance check `prompt-image-data-base64` (every revision): each image content block in the prompt picked for it must carry standard Base64 `data` (RFC 4648, with its padding). With no prompt picked for it, it grades the run's shared prompt fixtures instead. It reads the raw `prompts/get` reply, so data the client SDK rejects is still graded. Text-only prompts are not applicable; a login wall, no prompt to call at all, or a required argument left out is a gray setup gap. The `mcp-protocol` profile moves to v2026-12-06.4 and scores it.

- [#8819](https://github.com/MCPJam/inspector/pull/8819) [`21a7f1a`](https://github.com/MCPJam/inspector/commit/21a7f1a4a094d8f35f06c7ff221ecb5ff3fc2b94) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the Audit-30 conformance check `prompt-image-mime-type-valid` (every revision): each image content block in the prompt picked for it must carry a valid MIME type (`type/subtype` by RFC 6838, optional RFC 9110 parameters). A missing `mimeType`, or one like `png`, fails. With no prompt picked for it, it grades the run's shared prompt fixtures instead. Text-only prompts are not applicable; a login wall, no prompt to call at all, or a required argument left out is a gray setup gap. The `mcp-protocol` profile moves to v2026-12-06.5 and scores it.

- [#8859](https://github.com/MCPJam/inspector/pull/8859) [`a09df1d`](https://github.com/MCPJam/inspector/commit/a09df1d191d10096ad9c6d5b699b4ece39550d83) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the Audit-31 conformance check `prompt-audio-data-base64` (every revision): each audio content block in the prompt picked for it must carry standard Base64 `data` (RFC 4648, with its padding), the same rule as Audit-29's image check. With no prompt picked for it, it grades the run's shared prompt fixtures instead. It reads the raw `prompts/get` reply, so data the client SDK rejects is still graded. Prompts with no audio are not applicable; a login wall, no prompt to call at all, or a required argument left out is a gray setup gap. The `mcp-protocol` profile moves to v2026-12-06.6 and scores it.

- [#8860](https://github.com/MCPJam/inspector/pull/8860) [`df70a69`](https://github.com/MCPJam/inspector/commit/df70a6909153a795e608754ae6d542281023c3df) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the Audit-32 conformance check `prompt-audio-mime-type-valid` (every revision): each audio content block in the prompt picked for it must have a valid MIME type (`type/subtype` by RFC 6838, with optional RFC 9110 parameters), the same syntax rule as Audit-30's image check. With no prompt picked for it, it grades the run's shared prompt fixtures instead. It reads the raw `prompts/get` reply, so a MIME type the client SDK rejects is still graded. Prompts with no audio are not applicable; a login wall, no prompt to call at all, or a required argument left out is a gray setup gap. The `mcp-protocol` profile moves to v2026-12-06.7 and scores it.

- [#8733](https://github.com/MCPJam/inspector/pull/8733) [`5da3355`](https://github.com/MCPJam/inspector/commit/5da335523ccebc21c08b3adc9cfd009d5894f8c1) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Check that every embedded resource in a selected prompt has a nonblank MIME type.

- [#8798](https://github.com/MCPJam/inspector/pull/8798) [`d844685`](https://github.com/MCPJam/inspector/commit/d844685688971b73bb01af4b1e8283a6c0e5ea35) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Check that every resource a server lists has a valid RFC 3986 URI.

- [#8894](https://github.com/MCPJam/inspector/pull/8894) [`505f4de`](https://github.com/MCPJam/inspector/commit/505f4de92ff1bc6ac4cb7a49f2ed6d3822eede1e) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Check metadata key prefixes for empty labels on MCP 2025-06-18 and later. The protocol profile scores this check starting with v2026-12-07.2.

- [#8893](https://github.com/MCPJam/inspector/pull/8893) [`6ec3611`](https://github.com/MCPJam/inspector/commit/6ec36119bcd3a8dd4be9ca2bdad347a417be6a05) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the scored `meta-key-prefix-label-edges` check for MCP versions from 2025-06-18 onward. Each label in a metadata key prefix must start with a letter and end with a letter or digit.

- [#8890](https://github.com/MCPJam/inspector/pull/8890) [`5a93e1a`](https://github.com/MCPJam/inspector/commit/5a93e1a57abdaa253ac4379e2bede5f1e80c74f0) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Check that the characters between the first and last character of each label in a server's `_meta` key prefix are letters, digits or hyphens from MCP 2025-06-18 onward.

- [#8892](https://github.com/MCPJam/inspector/pull/8892) [`6298220`](https://github.com/MCPJam/inspector/commit/62982208ef11df093298230fd0df297efef8cc73) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Check that nonempty names in server `_meta` keys start and end with a letter or digit from MCP 2025-06-18 onward.

- [#8891](https://github.com/MCPJam/inspector/pull/8891) [`9e283ce`](https://github.com/MCPJam/inspector/commit/9e283cec9ff653db76adcd585bf896e78dece67b) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the read-only `messages-utf8-encoded` conformance check for UTF-8 JSON-RPC replies on all four protocol versions.

- [#8805](https://github.com/MCPJam/inspector/pull/8805) [`2112388`](https://github.com/MCPJam/inspector/commit/2112388f5dcd28938739f81d2cdb0f059511ec0f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A tool call made through `getToolsForAiSdk` now records the access-token refreshes it waited on: how many, their total time, and whether one produced no token. `toolCallSpanFields` returns them as `authRefresh`, and `HostRunner` puts them on its tool spans. A refresh shared by parallel calls, or one during a status check of the task the call started, counts on each call that waited. A handler that declines by rethrowing the error it was given records nothing. Refreshes while connecting, on servers configured with a refresh token or an OAuth provider, and on calls with no tool span are not recorded.

- [#8785](https://github.com/MCPJam/inspector/pull/8785) [`385b340`](https://github.com/MCPJam/inspector/commit/385b3406970b9ac685af0f030bd580317e054571) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Check that every embedded resource in a selected prompt has text or valid Base64 blob data.

- [#8832](https://github.com/MCPJam/inspector/pull/8832) [`a182ad9`](https://github.com/MCPJam/inspector/commit/a182ad9c65dcaa692dd991163d3fd3acffd79e86) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `create_eval_case`, `create_eval_cases`, `update_eval_case` and each case of `create_eval_suite` take `failOnToolError`. Set it to `false` when the agent may recover from a tool error; case reads return it.

- [#8719](https://github.com/MCPJam/inspector/pull/8719) [`83153ea`](https://github.com/MCPJam/inspector/commit/83153eac61fb1eb7aa74c49d57431cbf5c52d445) Thanks [@moisonmaxime](https://github.com/moisonmaxime)! - A Claude web client offers claude.ai's own models (Fable 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5) and an effort, and each chat is set to both before anything is sent. A saved model selection can now name `source: "account"`, the client runtime's own account, which has no connection and never falls back.
  
  While an organization requires its own AI keys, Claude web is not available, in the Playground, the model pickers and eval launch alike: it runs on a claude.ai account, not on an organization key.

- [#8883](https://github.com/MCPJam/inspector/pull/8883) [`57fe391`](https://github.com/MCPJam/inspector/commit/57fe39180f2605198371b00d47d207dac6a7ed31) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Climbs on a mock that asks for sign-in. `submit_climb_round` refuses a round before its run starts while the mock has a sign-in fault on (`CLIMB_MOCK_FAULTS_ON`) or asks for sign-in differently from the baseline round's version (`CLIMB_SIGN_IN_CHANGED`). When the run is refused because your sign-in to the mock is missing, lacks a scope or uses an account that can't be used (409 `CONFLICT`, with the refusal in `details.code` and the account's state in `details.account`), the error's `details.signInUrl` opens the climb page where you sign in. `getClimb` and `get_climb` take an optional mock and return it with its sign-in, and the CLI adds `mcpjam cloud climbs get --mock <mock>`.

- [#8790](https://github.com/MCPJam/inspector/pull/8790) [`f7badf7`](https://github.com/MCPJam/inspector/commit/f7badf7b6e9a7f9dfc6953178fd3a732fba4eb74) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Adds climbs: `start_climb`, `get_climb`, `list_climbs`, `submit_climb_round` (reruns the climb's suite with the climb's server replaced by a mock and registers the round) and `stop_climb`. The CLI has `cloud climbs`. Climbs answer to the `climbs-enabled` flag. Overruling a round is left to members in the app.

- [#8732](https://github.com/MCPJam/inspector/pull/8732) [`ac3cac8`](https://github.com/MCPJam/inspector/commit/ac3cac8f8d03bf72e94a5eabd9459b66aefd39e8) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Hosted Codex API callers can correct a rejected form answer and resume the same turn.
  State-only MCP requests between forms are retried within the existing round limit.
  Form editors count Unicode code points when checking string length.
  Hosted Codex retries a form checkpoint if its acknowledgment is lost.

- [#8823](https://github.com/MCPJam/inspector/pull/8823) [`23c1216`](https://github.com/MCPJam/inspector/commit/23c12162224a393a43b7685892cb36d3c5e14e11) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Goal and persona generation can ground drafts in a search of the product's public docs. The `generate_goals` and `generate_personas` operations send `searchDocs: true` unless given `searchDocs: false`, and such a request waits at least 200 seconds. `mcpjam cloud goals generate` and `personas generate` take `--no-search` and wait up to 200 seconds by default.

- [#8831](https://github.com/MCPJam/inspector/pull/8831) [`bcbac97`](https://github.com/MCPJam/inspector/commit/bcbac97f8ba9320f3f693b50df663800bfd7eca5) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `create_goal` and `update_goal` take `judgeNote`, `sources` and `possibleGap` (on update, `null` clears each), goal reads return them when set, and a goal-run read returns `frozenGoal`, the goal as the run launched it. Adds the `PlatformGoalLineage`, `PlatformGoalLineageUpdate`, `PlatformGoalSource` and `PlatformFrozenGoal` types.

- [#8900](https://github.com/MCPJam/inspector/pull/8900) [`5570397`](https://github.com/MCPJam/inspector/commit/5570397b190830c0a7b89d112884b74c539a0046) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add an unscored conformance check for servers handling late cancellation on 2025 Streamable HTTP.

- [#8876](https://github.com/MCPJam/inspector/pull/8876) [`9425327`](https://github.com/MCPJam/inspector/commit/942532716a58b9ff96415aa0c8514fd9555a0849) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `buildMock` now serves a mock with an `auth` section behind a sign-in gate. The host passes `options.auth` with the caller the request's mock token names (or none), the resource metadata URL, and whether an anonymous live call may go out; without it, `buildMock` throws for such a definition. The gate answers 401 or 403 with a `WWW-Authenticate` challenge, or a tool-result challenge, and answers a token-less `initialize` older than 2025-06-18 with a JSON-RPC error. An anonymous call to a public tool is answered from a saved answer, then by a live call when the tool is in `auth.anonymousLiveCalls` and the host allows it, and otherwise with a tool error. `tools/list` gives each tool's `securitySchemes`, and state declarations and saved answers can read `{{auth.subject}}`, `{{auth.email}}` and `{{auth.name}}`. A subscriptions/listen that names resource subscriptions needs the base scopes, as resources/read does. `decideMockAuth` and `mockAuthResponse` are exported for hosts that check a request before building the mock.

- [#8875](https://github.com/MCPJam/inspector/pull/8875) [`e23749a`](https://github.com/MCPJam/inspector/commit/e23749ab9aed996fbe9a6d0cf016701172931236) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A mock definition can now have an `auth` section that says how the mock asks for sign-in: on connect or when a tool needs it, its scopes, which tools are public or need which scopes, how clients register, how long tokens last, and which of 23 named sign-in faults are on. `validateMockDefinition` checks it and names the field to fix. `readMockAuth` reads it with defaults, and new builders return the mock's protected resource metadata, authorization server metadata, 401 and 403 challenges, and tool-result challenge. The Inspector's mock server API checks and saves the section: a whole definition that leaves `auth` out keeps the stored one with a warning, and `"auth": null` removes it. `mocks patch` in the CLI can change one sign-in setting, such as `auth.faults`. Mocks do not ask for sign-in yet; that comes in a later release.

- [#8880](https://github.com/MCPJam/inspector/pull/8880) [`f447f02`](https://github.com/MCPJam/inspector/commit/f447f02544742dbe0c42fb30bc7e1088c2fb6cc0) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Agents can expire their own sign-in to a mock server, to check that their client refreshes its token. The SDK adds `expireMockSignIn` and the `expire_mock_sign_in` operation, and the CLI adds `mcpjam cloud mocks sign-ins expire --mock <mock>`. Expire ends the current access token only: the next call is refused, and a refresh gets a new token.

- [#8898](https://github.com/MCPJam/inspector/pull/8898) [`3f69bbb`](https://github.com/MCPJam/inspector/commit/3f69bbb583c6f8d191bcc80fdd97fcb87043825f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Agents can list and end sign-ins to a mock server, and expire any sign-in they can see by its ID. Each person acts on their own sign-ins, and a mock's editors on everyone's. The SDK adds `listMockSignIns`, `endMockSignIn`, an optional `signInId` on `expireMockSignIn`, and the `list_mock_sign_ins` and `end_mock_sign_in` operations, with `signIn` on `expire_mock_sign_in`. The CLI adds `mcpjam cloud mocks sign-ins list --mock <mock>`, `mcpjam cloud mocks sign-ins end --mock <mock> --sign-in <id>`, and `--sign-in <id>` on `mcpjam cloud mocks sign-ins expire`. Ending a sign-in means its client has to sign in again.

- [#8997](https://github.com/MCPJam/inspector/pull/8997) [`dbcc70f`](https://github.com/MCPJam/inspector/commit/dbcc70f5b86b65b9c272b13e8a3fb0bd4f3b5754) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Report whether the authorization server metadata URL and advertised endpoints use HTTPS in OAuth conformance.

- [#8814](https://github.com/MCPJam/inspector/pull/8814) [`9c875a5`](https://github.com/MCPJam/inspector/commit/9c875a5b837873d7aa44adae3fe68964e6fbe52f) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - OAuth conformance adds `oauth_refresh_token_rotation`: it refreshes the token once and checks that the server sends a new refresh token, as the MCP authorization spec requires for public clients from 2025-06-18. The run keeps the new tokens.

- [#8941](https://github.com/MCPJam/inspector/pull/8941) [`bebfa2b`](https://github.com/MCPJam/inspector/commit/bebfa2bfa2c9246ab5c66bfd3983d4c7e5e74cb0) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Report whether a protected MCP request ran with an invalid access token separately from whether a refusal used HTTP 401 and a Bearer challenge.

- [#8975](https://github.com/MCPJam/inspector/pull/8975) [`ce435dd`](https://github.com/MCPJam/inspector/commit/ce435dd7518c9c05def7637adc06ec1ed7325278) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S048 conformance check `modern-missing-version-header-rejected` (2026-07-28): a request with no `MCP-Protocol-Version` header must be refused with HTTP 400 and JSON-RPC `-32020`. It sends the normal `server/discover` with only that header left out. It is not applicable when the server serves the request, or when its `server/discover` lists a protocol version older than 2025-06-18, because the spec lets a server that still supports such clients treat the request as `2025-03-26`. A wrong refusal could not run when `server/discover` does not list its supported versions. It replaces the `readiness-protocol-version-header-required` advice, which is removed. That advice id is still accepted (`RETIRED_MCP_READINESS_IDS`): picking it runs the new check instead. The `mcp-protocol` profile moves to v2026-12-08.5 and scores it.

- [#8858](https://github.com/MCPJam/inspector/pull/8858) [`bc386c0`](https://github.com/MCPJam/inspector/commit/bc386c0cb34dca762fbf6ccce5941aecdf3c8af0) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the S123 conformance check `modern-param-header-mismatch` (2026-07-28): a `tools/call` whose `Mcp-Param-*` header does not match the body must be refused with HTTP 400 and JSON-RPC `-32020`. It sends one of the run's `fixtures.toolCalls` that sets an `x-mcp-header` argument, with that header changed to another value of the same kind. It is not applicable without such a tool call. The `mcp-protocol` profile moves to v2026-12-08.3 and scores it.

- [#8735](https://github.com/MCPJam/inspector/pull/8735) [`2b7deef`](https://github.com/MCPJam/inspector/commit/2b7deefedb8ca2fe68f395e3e8e3f1fc0c8098a4) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the S126 conformance check `modern-param-header-missing-rejected` (2026-07-28): a `tools/call` that leaves out an `Mcp-Param-*` header while the body has the value must be refused with HTTP 400 and JSON-RPC `-32020`, which the spec requires for any header validation failure (`-32020` covers "required headers are missing"). A JSON-RPC result at any status means the tool ran, and a tool call that times out could not run. It sends one of the run's `fixtures.toolCalls` that sets an `x-mcp-header` argument, with that header left out. It is not applicable without such a tool call. The `mcp-protocol` profile moves to v2026-12-06.9 and scores it.

- [#8769](https://github.com/MCPJam/inspector/pull/8769) [`2b9c1dc`](https://github.com/MCPJam/inspector/commit/2b9c1dca0fbb2cd2e4e4e197a300a528b8f685d6) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the S132 conformance check `modern-input-requests-known-kinds` (2026-07-28): every `inputRequests` value in an `input_required` answer must be an `elicitation/create`, `sampling/createMessage` or `roots/list` request. It calls the run's `inputRequiredProbe` tool, declaring form and URL elicitation, sampling with tools, and roots, and retries a `requestState`-only answer as a client does. It could not run without that tool, or when the tool completes or errors without asking for input; it is not applicable when the server serves no tools or never sends `inputRequests`. It grades only each request's `method`: the shape belongs to `wire-schema-valid`. The `mcp-protocol` profile moves to v2026-12-06.3 and scores it.

- [#8772](https://github.com/MCPJam/inspector/pull/8772) [`bd18e1c`](https://github.com/MCPJam/inspector/commit/bd18e1cb50f1e5703ee2e31af2317d46703bf5f8) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the S147 conformance check `modern-input-required-only-on-mrtr-methods` (2026-07-28): only `prompts/get`, `resources/read` and `tools/call` may be answered with `resultType: "input_required"`. It grades `server/discover` and the declared list calls, then every other JSON result the run got off the wire, such as `completion/complete`, a later list page or a relist. The `mcp-protocol` profile moves to v2026-12-06.5 and scores it.

- [#8784](https://github.com/MCPJam/inspector/pull/8784) [`851e861`](https://github.com/MCPJam/inspector/commit/851e86115c10bf1f2e94b98aa03eb12f4e7027ce) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the S231 conformance check `error-response-echoes-request-id` (every revision): an error response to a request the server could read must carry that request's id, not `null`, no id or another value. It reads the error the unknown-method request already draws, so the request is sent once for it and `protocol-invalid-method-error`. The `mcp-protocol` profile moves to v2026-12-06.8 and scores it.

- [#8871](https://github.com/MCPJam/inspector/pull/8871) [`78e45c8`](https://github.com/MCPJam/inspector/commit/78e45c8d2033368c932afa23892c47c6023391f8) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Add the S233 conformance check `modern-no-server-requests-on-stream` (2026-07-28): an SSE stream answering a request may carry notifications and the final response, but never an independent JSON-RPC request from the server. It reads the `server/discover` answer, then every other SSE answer the run got off the wire. It is added unscored.

- [#8879](https://github.com/MCPJam/inspector/pull/8879) [`866c82f`](https://github.com/MCPJam/inspector/commit/866c82f1f318be5d8ae8d3d12244d4d4d794cfd6) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the S304 conformance check `progress-values-increase` (every revision): MCPJam calls the tool picked for it, `progressProbe`, once with a `progressToken` and checks that each progress notification for that token carries a higher `progress` value than the one before. A tool that sends fewer than two progress notifications is not applicable; no tool picked, a login wall or a failed call is a gray setup gap. The CLI takes the tool as `--progress-tool` and `--progress-args`. In the Inspector the check has its own "Tool that reports progress" field, which lists every tool and is saved with the server. The `mcp-protocol` profile moves to v2026-12-07.1 and scores it.

- [#8888](https://github.com/MCPJam/inspector/pull/8888) [`4199786`](https://github.com/MCPJam/inspector/commit/419978613a4b9121556afa9b005087f0f4ace281) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the unscored S488 conformance check, `modern-param-header-not-expected-when-absent`. On 2026-07-28, the check uses a supplied tool call to verify that the server does not require an `Mcp-Param-*` header for an omitted or null argument.

- [#8887](https://github.com/MCPJam/inspector/pull/8887) [`e9bc6a2`](https://github.com/MCPJam/inspector/commit/e9bc6a22a33d879982f6fc84259f08222e9d9473) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S493 conformance check `modern-no-requests-on-listen-stream` (2026-07-28): a `subscriptions/listen` stream may carry notifications and its closing result, but never a JSON-RPC request from the server. It reads the run's one listen stream, and skips a server that answers `subscriptions/listen` with -32601. It is added unscored. S233 (`modern-no-server-requests-on-stream`) no longer reads the listen stream, so one request there fails only S493.

- [#8873](https://github.com/MCPJam/inspector/pull/8873) [`cb16a20`](https://github.com/MCPJam/inspector/commit/cb16a20649457a487d4642ed60b4a8a022d54986) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S494 conformance check `modern-stream-notifications-relate-to-request` (2026-07-28): while a server answers a request over an SSE stream, every notification before the response must be about that request. A tool, prompt or resource list change, a resource update, or progress for another token on that stream is a Fail. The check calls the logging tool with a log level and a progress token. It has its own tool pick, which falls back to the shared logging tool. The pick is saved with the server, never in browser storage; saving it needs the matching backend change to be live. The `mcp-protocol` profile moves to v2026-12-06.11 and scores it.

- [#8874](https://github.com/MCPJam/inspector/pull/8874) [`57dc3e9`](https://github.com/MCPJam/inspector/commit/57dc3e92f642a993989a2fcfe534c65edcdeb572) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S500 conformance check `modern-input-request-keys-unique` (2026-07-28): each key in the `inputRequests` of a server's `input_required` answer is written only once. A JSON parser keeps only one copy of a repeated key, so the check reads the raw text of that answer (the JSON body, or the SSE frame that carried it). It calls the run's `inputRequestKeysProbe` tool, else the shared `inputRequiredProbe` (JS config only, like `serverRequestsProbe`), the way S132 and S501 do. It fails when a key appears twice; it is not applicable when the server serves no tools or never sends `inputRequests`; it could not run without that tool, when the tool completes or errors without asking, or when the raw answer cannot be read. The check is scored in conformance profile `2026-12-08.2`. The `--input-required-tool` CLI help names the four checks that use it.

- [#8874](https://github.com/MCPJam/inspector/pull/8874) [`57dc3e9`](https://github.com/MCPJam/inspector/commit/57dc3e92f642a993989a2fcfe534c65edcdeb572) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add the S501 conformance check `modern-server-requests-use-mrtr` (2026-07-28): a server asks the client for input inside an `input_required` answer, never with a JSON-RPC request of its own while it answers. It calls the run's `serverRequestsProbe` tool, else the shared `inputRequiredProbe` (JS config only, like `loggingCapabilityProbe`), the way S132 does (form and URL elicitation, sampling with tools, and roots declared; a `requestState`-only answer retried) and keeps the SSE frames read before the deadline, so a request on a stream held open for its reply still fails. It counts only finished `message` events with a `jsonrpc: "2.0"` envelope, and stops calling the tool at the first server request (no `requestState` or header retry after it). It passes on `input_required` with `inputRequests`; it is not applicable when the server serves no tools or never sends `inputRequests`; it could not run without that tool, when the tool completes or errors without asking (an `input_required` answer with `isError: true` included), when the server cannot be reached, or when the stream ends before its answer. It stays pending outside the `mcp-protocol` profile. The `--input-required-tool` CLI help names the three checks that use it.

- [#8790](https://github.com/MCPJam/inspector/pull/8790) [`f7badf7`](https://github.com/MCPJam/inspector/commit/f7badf7b6e9a7f9dfc6953178fd3a732fba4eb74) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Adds session review: `get_review_queue` (the sessions of an eval run worth reading, each with a digest), `list_session_notes`, `add_session_note`, `update_session_note`, `remove_session_note` (an agent changes only the notes it wrote), `propose_findings` and `list_review_findings`. The CLI has `cloud review`. All answer to the `session-review-enabled` flag. Accepting or dismissing a finding is left to members in the app.

- [#8795](https://github.com/MCPJam/inspector/pull/8795) [`fd5d02a`](https://github.com/MCPJam/inspector/commit/fd5d02ac305dce2c921a738ade4d006030708772) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - An eval that stops early records a `toolCalledWith` check it skipped with its sensitive argument values hidden, as a check that ran is, so the case's iterations declare one grading config and the run saves. `sanitizePredicate`, the evaluator's own redaction, is exported for this from `@mcpjam/evaluators` and `@mcpjam/sdk/predicates`.

- [#8542](https://github.com/MCPJam/inspector/pull/8542) [`b4cc794`](https://github.com/MCPJam/inspector/commit/b4cc7946466ed2c437096da714c96a4f994a8245) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Configure per-server MCP request pacing and backoff for Swarms in the app, CLI, and MCP tools.
  
  Swarm requests now wait for their turn in order, and time spent waiting no longer counts against the host's request timeout. The SDK adds `admissionWaitMs` to server configs for this.

- [#8803](https://github.com/MCPJam/inspector/pull/8803) [`da89daf`](https://github.com/MCPJam/inspector/commit/da89daf2d97d5d39ad98fbfee46f5ef1ee4b4562) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A tool call made through `getToolsForAiSdk` is now metered: how many `tools/call` requests it sent, how long a server's question waited on a person, and, when the server answered with a task, which task and its status. `toolCallSpanFields(tool, toolCallId, startedAt)` reads them as span fields (the task id is hashed), and `HostRunner` puts them on its tool spans. On 2025 revisions a question names no call, so it is charged to the one call open on its server; see the OTLP conventions for the limits. `ToolTaskAwaitOptions` gains `onState`, called with each task state an `await` drive reads.

### Patch Changes

- [#8789](https://github.com/MCPJam/inspector/pull/8789) [`f1d8149`](https://github.com/MCPJam/inspector/commit/f1d8149d04740abb763fba17f0515841b56b8df5) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - UI Resource Contents Valid (`ui-resource-contents-valid`) now fails a UI resource whose `blob` is not valid standard Base64, such as one with missing padding, a space, or junk characters. Before, the blob was decoded loosely, so a bad blob passed as long as it still decoded to HTML.

- [#8666](https://github.com/MCPJam/inspector/pull/8666) [`4d155aa`](https://github.com/MCPJam/inspector/commit/4d155aafde987d4862cad2f2fae4122e5e22d4d1) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Add a conformance check for valid URIs in embedded prompt resources.

- [#8668](https://github.com/MCPJam/inspector/pull/8668) [`55b319d`](https://github.com/MCPJam/inspector/commit/55b319da041df7fe70fda4ee782ee84fd66e0bad) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Validate RFC 3986 schemes on listed resource URIs and resource templates in MCP
  conformance checks, and score the check in the conformance profile, which
  moves to v2026-12-06.1. A server that answers `resources/templates/list` with
  "method not found" now counts as having no templates instead of a failed
  listing.

- [#8988](https://github.com/MCPJam/inspector/pull/8988) [`96a0de5`](https://github.com/MCPJam/inspector/commit/96a0de50e006d7bd4d44209e634649e308a740b8) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - caniuse.dev lists four MCP extensions, Tasks, Skills over MCP, Events and Client Credentials, with each client's probe result: Supported, Partial, Beta, Not supported or Not yet tested. A tested cell shows the client version and test date and links to the probe run; a Partial cell lists how the client differs from the spec, and a Beta cell names the flag it needs. Until the probes run, every client reads Not yet tested. The host catalog gains an optional `extensionProbeResults` list per host, and `@mcpjam/sdk/host-compat` exports the `ExtensionProbeResult` type and its schema.

- [#8795](https://github.com/MCPJam/inspector/pull/8795) [`fd5d02a`](https://github.com/MCPJam/inspector/commit/fd5d02ac305dce2c921a738ade4d006030708772) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - `submit_climb_round` refuses, before it starts a paid run, a mock that is not of the climb's server, a baseline case the suite no longer has (compared by id, not by count), a baseline whose iterations it cannot read in full, and a round while another is running. A round repeats the one-off accounts the baseline chose for the servers it keeps. When the platform refuses to record a round, `submit_climb_round` cancels the run it started for it.
  
  `start_climb` says that it always watches goal completion when the run has it, as well as the pass rate, alongside the targets you pass.

- [#9017](https://github.com/MCPJam/inspector/pull/9017) [`83f2f71`](https://github.com/MCPJam/inspector/commit/83f2f710cee6a51e98e01ce52606de95031fbf54) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Apply an explicitly saved Evaluate per-tool timeout to MCP tool requests. A client’s per-server override still takes priority.

- [#8836](https://github.com/MCPJam/inspector/pull/8836) [`0a1c771`](https://github.com/MCPJam/inspector/commit/0a1c771e4e76525f0f1233904c1dce0b22266cc9) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Define the description for `get_project_server`'s `serverId` input, so the SDK builds again.

- [#8824](https://github.com/MCPJam/inspector/pull/8824) [`a654193`](https://github.com/MCPJam/inspector/commit/a654193e94259b3e4f2c530cf7a7291f21365cbc) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The `generate_goals` and `generate_personas` descriptions say that a goal draft may carry `sources` and `possibleGap`, and that `create_goal` accepts both and keeps them on the saved goal.

- [#6968](https://github.com/MCPJam/inspector/pull/6968) [`52c8650`](https://github.com/MCPJam/inspector/commit/52c8650b8f737f0bba6ca212453991681f59d0c3) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Let `get_project_server` and `mcpjam cloud projects servers get` find a saved server by name as well as by ID, like the other server tools.

- [#8717](https://github.com/MCPJam/inspector/pull/8717) [`c2f25d3`](https://github.com/MCPJam/inspector/commit/c2f25d39abcee77e07fc29217e4200f7a004016f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Local Playground managed turns preserve form elicitation through the in-process stream. The SDK global elicitation callback also accepts the MCP request's optional abort signal.

- [#8790](https://github.com/MCPJam/inspector/pull/8790) [`f7badf7`](https://github.com/MCPJam/inspector/commit/f7badf7b6e9a7f9dfc6953178fd3a732fba4eb74) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `checkSavedOutputs(definition, realTools?)` also checks a saved result against the real tool's output schema when the definition keeps it, so a mock refuses a saved answer that breaks it when it is saved, not first when a client calls the tool. A real schema that does not compile is left to the call.

- [#8885](https://github.com/MCPJam/inspector/pull/8885) [`7859dcd`](https://github.com/MCPJam/inspector/commit/7859dcd77604211251251ca09ae16f426f1bf11d) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A mock refresh preview (`PlatformMockRefresh`) now has a `signIn` entry for a mock whose sign-in was copied from its real server: each copied setting the real server now answers differently, whether someone edited it, what happens to the lists anonymous callers see, and a warning when applying would change how the mock asks for sign-in. A create's `warnings` can now carry `auth_not_copied` and `auth_rule_not_copied`.

- [#8902](https://github.com/MCPJam/inspector/pull/8902) [`7b7b274`](https://github.com/MCPJam/inspector/commit/7b7b274d0a00e5ec7428c491acd94935bd9287aa) Thanks [@ZeHuari](https://github.com/ZeHuari)! - `progress-values-increase` (S304) now reads progress notifications that a 2025-03-26 server sends inside a JSON-RPC batch; before, such a server was skipped instead of graded. The new `progress-token-from-active-request` check reads them the same way. Other revisions do not allow batches and are unchanged. Both checks also no longer pass a tool call that the check's timeout cut off before it answered: it is now "could not run (timed out)", while a violation seen before the cut still fails.

- [#8730](https://github.com/MCPJam/inspector/pull/8730) [`62edb0a`](https://github.com/MCPJam/inspector/commit/62edb0af815590ab577cd951bb690586e29c805e) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the 2026-07-28 conformance check `modern-param-header-base64-decoded`
  (S120): a server must decode a Base64 `Mcp-Param` header (`=?base64?…?=`)
  before comparing it with the body. It sends the first `toolCalls` fixture
  whose `x-mcp-header` argument holds a value a client must encode (a non-ASCII
  letter, a control character, leading or trailing spaces). It first runs
  `modern-param-header-mismatch` (S123) on that same tool call: only when the
  server refuses a mismatched header with HTTP 400 and `-32020` does it
  provably compare the header with the body, so only then is the encoded value
  sent. When S123 fails, S120 does not apply (S123 already grades it); when
  S123 could not run, neither can S120. It then sends an encoded value that
  decodes to something else than the body, which the server must refuse with
  `-32020`: a server that lets every encoded value through unchecked fails. The
  right encoded call passes on a JSON-RPC result and fails on a `-32020`
  refusal; any other error could come from the body, so the check could not
  run, at no cost when the tool call's arguments do not fit the tool's schema.
  A tool call that does not answer in time could not run either. Without such a fixture it is not
  applicable. The scored profile moves to v2026-12-08.4.

- [#8716](https://github.com/MCPJam/inspector/pull/8716) [`cdcb89d`](https://github.com/MCPJam/inspector/commit/cdcb89d509ccfa3ec7cda945c092480176254c5e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Expose the incoming elicitation request signal to server-specific handlers.

- [#8923](https://github.com/MCPJam/inspector/pull/8923) [`fd3aed9`](https://github.com/MCPJam/inspector/commit/fd3aed95a1e396cd14bcf89ba3ed0419b5e6fcf5) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Swarm findings can carry the `approvalUnanswered` signal for a tool call that needed human approval when no approver was present.
- Updated dependencies [[`2112388`](https://github.com/MCPJam/inspector/commit/2112388f5dcd28938739f81d2cdb0f059511ec0f), [`e4f394c`](https://github.com/MCPJam/inspector/commit/e4f394cd6017abe1b768b1c5ff9188bb58b4e237), [`abaa04c`](https://github.com/MCPJam/inspector/commit/abaa04c487e1bf204067a7b6c8994acfee6dd8f2), [`fd5d02a`](https://github.com/MCPJam/inspector/commit/fd5d02ac305dce2c921a738ade4d006030708772), [`da89daf`](https://github.com/MCPJam/inspector/commit/da89daf2d97d5d39ad98fbfee46f5ef1ee4b4562), [`2906fba`](https://github.com/MCPJam/inspector/commit/2906fbac910d98ac8880e025ef42e27d08c8aa66)]:
  - @mcpjam/evaluators@0.11.0

## 12.3.0

### Minor Changes

- [#8708](https://github.com/MCPJam/inspector/pull/8708) [`7c08e96`](https://github.com/MCPJam/inspector/commit/7c08e9680131d4723e5380286141d65e54da29b5) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add opt-in shared agent-loop context compaction with digest-validated records, model-usage and context-refusal triggers, and request-only compacted views.

### Patch Changes

- [#8709](https://github.com/MCPJam/inspector/pull/8709) [`0098240`](https://github.com/MCPJam/inspector/commit/00982401c9093615773018d792c4e204a5e8c4a5) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add opt-in hosted-loop context compaction, retain its metadata in browser history while stripping it from model requests, and treat blank compaction settings as unset.

- [#8723](https://github.com/MCPJam/inspector/pull/8723) [`b7e84d7`](https://github.com/MCPJam/inspector/commit/b7e84d73d9f3095298f241c503440721fe905194) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the 2026-07-28 conformance check `modern-result-type-known` (S041): every
  `resultType` must be a value the server supports, `complete` or
  `input_required`, plus `task` when it advertises the tasks extension. Which
  request may get which value is left to its own rules (S147, S241). It reads the
  same results as `modern-result-type-present`, which now grades only that the
  member is there, so one server bug fails one check. Both checks now also grade
  every 2026-07-28 result the run got off the wire (`prompts/get`,
  `resources/read`, `tools/call`). A fixture call answered with a task gets one
  `tasks/get` and is then cancelled, so the run leaves nothing working on the
  server; both results are graded too. The scored profile moves to
  v2026-12-04.1.

- [#8734](https://github.com/MCPJam/inspector/pull/8734) [`a1a67d4`](https://github.com/MCPJam/inspector/commit/a1a67d4af35535bde1c6a9305b224241d3a66794) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Count one request that two protocol checks both send as one timeout, so a single unanswered request no longer skips the rest of the client checks.

## 12.2.0

### Minor Changes

- [#8688](https://github.com/MCPJam/inspector/pull/8688) [`ec71f46`](https://github.com/MCPJam/inspector/commit/ec71f46f2ed910d5ee5179b598f5fd11acbca0c6) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add the S006 completions capability declaration conformance check.

- [#8630](https://github.com/MCPJam/inspector/pull/8630) [`1782c81`](https://github.com/MCPJam/inspector/commit/1782c811bb0a31162ea226d68ad825a66afcc88d) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A host can attach request `_meta` to one model tool call: `withToolCallMetadata(options, metadata)` puts the entries on the AI SDK execution options, and the tools from `getToolsForAiSdk` send them as the `tools/call` request's `_meta` on every leg and retry of that call, on every protocol revision. A call with none sends exactly what it did before. `resolveHostTraceContext(host)` reads a client's `com.mcpjam/trace-context` setting; the MCPJam, VS Code and Goose templates now save `{ toolCalls: true }`.

### Patch Changes

- [#8658](https://github.com/MCPJam/inspector/pull/8658) [`d5b9e87`](https://github.com/MCPJam/inspector/commit/d5b9e879ef6270a8d5f141c7b63e3784cb349d19) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Add a check for servers that send log messages without declaring the `logging` capability.

- [#8674](https://github.com/MCPJam/inspector/pull/8674) [`7195151`](https://github.com/MCPJam/inspector/commit/71951517cc754e0584c7e1113ae5352fd0251316) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Add the 2026-07-28 conformance check `modern-declared-list-answered` (S007): a
  server that declares tools, prompts or resources must answer that list call
  with the list. It reads the run's own list calls and sends no request.
  `capabilities-consistent` no longer grades declared lists, so one server bug
  fails one check.

- [#8366](https://github.com/MCPJam/inspector/pull/8366) [`1123c80`](https://github.com/MCPJam/inspector/commit/1123c8012370f52f2104d370d64c92ec38f6d540) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Show a plain-language summary and retry guidance for Swarm session failures. Keep the redacted error in the card’s details.
  
  Use the shared design-system Alert for consistent error card styling and spacing.
  
  Keep error-card help links on MCPJam Docs.
- Updated dependencies [[`65ebcba`](https://github.com/MCPJam/inspector/commit/65ebcbaad0c4aa0f972012f8e0b38866c615d883)]:
  - @mcpjam/evaluators@0.10.0

## 12.1.2

### Patch Changes

- [#8578](https://github.com/MCPJam/inspector/pull/8578) [`de6f13e`](https://github.com/MCPJam/inspector/commit/de6f13e687fb08b571ddf560045b178e5b0428f2) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Tool Input Schemas Valid is now not applicable when the server lists no tools, and x-mcp-header Declarations Valid when no tool declares `x-mcp-header`, instead of passing with nothing checked. An empty tool list is allowed and `x-mcp-header` is optional, so there is no subject to grade; the output-schema check already reports the same case as not applicable.

- [#8585](https://github.com/MCPJam/inspector/pull/8585) [`3893f6c`](https://github.com/MCPJam/inspector/commit/3893f6c594a43e726c05e4242683e004a42b8263) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Wire Schema Valid (`wire-schema-valid`) now reports could not run when a result could not be matched to the request it answers (its id matched no request), instead of passing. Such a result is checked only against the generic JSON-RPC message, not its method's result, so the check had not graded it as it says it does. The unmatched results are listed in the details, also when a schema violation elsewhere fails the check.

## 12.1.1

### Patch Changes

- [#8601](https://github.com/MCPJam/inspector/pull/8601) [`3722695`](https://github.com/MCPJam/inspector/commit/3722695e6a1dd8c56df692371e0f5bc078fc30e5) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Scrub private MCP protocol metadata while preserving ordinary tool data, public MCP Apps content, and raw saved results across resumed chats.

## 12.1.0

### Minor Changes

- [#8476](https://github.com/MCPJam/inspector/pull/8476) [`ef125bc`](https://github.com/MCPJam/inspector/commit/ef125bcbcfce4a5a6f034e8819dc6928d303a44f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - An eval iteration that fails after its run met a question no saved reply fit, or a tool call no approval rule covered, now ends as `left_recording` rather than as a failure: the journey changed, so the failure says nothing comparable about the server. One that passes stays completed, and one whose Interact target never appeared stays a failure. Each step's result lists where the run left its recording, and the trace names why an approval was denied. Each iteration reports its effort: the questions, approvals and app clicks it took and the time spent on them. Results read "Left the recording" and leave such iterations out of pass rates. In the SDK, gates evaluated from a hosted run's iterations leave their scores out and report how many (`GateReport.leftRecording`), a hosted suite gate's comparative rules carry the same count (`leftRecording` on a condition), and a decision summary tells the reader to update the case.

- [#8479](https://github.com/MCPJam/inspector/pull/8479) [`17d9816`](https://github.com/MCPJam/inspector/commit/17d9816cf4b91f702ab793725815df4524c16e0f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Eval runs take a `mode`. A `frozen` run replays the tool calls each prompt recorded instead of asking the model, so it spends no model tokens. When the run's client asks before a tool runs, each call is approved or denied by the case's `toolApprovals`, and a call no rule fits, or past a rule's `times`, is denied. Checks on the model's reply, and checks on which tools the model chose, are skipped and reported with the reason. A case with an agent step, or with nothing recorded to replay, is refused before it starts. `run_eval_suite`, `run_eval_case`, `POST /eval-runs` and `POST /eval-run-groups` accept `mode`, and `mcpjam cloud eval run` and `cloud eval cases run` take `--mode live|frozen`. The mode is stored on the run; absent means live. The evaluators export `FINAL_MESSAGE_PREDICATE_KINDS`, the checks that read the model's reply.

- [#8462](https://github.com/MCPJam/inspector/pull/8462) [`632780a`](https://github.com/MCPJam/inspector/commit/632780a71c2dee86f40babbb62101614e70df244) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Read and respond to pending tool approvals on opted-in hosted Claude Code API turns using the public session-grant endpoint.

- [#8602](https://github.com/MCPJam/inspector/pull/8602) [`178b690`](https://github.com/MCPJam/inspector/commit/178b690a1a82efa46de14a7e7eceb4f7a5368d2a) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Eval suites can set **Max concurrent cases** (`executionBudgets.maxConcurrentCases`, 1 to 100) in Time & retry limits, through the suite settings API, or with `mcpjam cloud eval update --json`. One launch then never runs more cases at once than that number, counted across every client and model it starts: with 1, Run all runs one case at a time across all of them. Clients and models take turns, and the platform's own limits still apply underneath. The Inspector process that runs the launch keeps the limit, so a self-hosted deployment with several Inspector instances applies it per instance. Time a run spends waiting for its turn doesn't count toward its run time limit. A blank setting keeps today's behavior. The run page now shows cases that haven't started as Queued instead of Running, with running and queued counts and the limit in effect.
  
  Hosted runs no longer stop partway with "Worker heartbeat lost" when they outlast the browser's sign-in token: the run now keeps its sign-in fresh while it goes on, the way swarm runs do.

- [#8606](https://github.com/MCPJam/inspector/pull/8606) [`6d1f148`](https://github.com/MCPJam/inspector/commit/6d1f14880fd76fd10ad14de2c39fa7ff1742212a) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Eval trace spans from `HostRunner` now record how each MCP tool call was made and, when it failed, why. A tool span gains optional fields: the negotiated protocol revision, the transport, the server's host and port, a 16-character hash of the session id (never the id itself), and the server's own name and version. A failed call adds `errorType` (the server's JSON-RPC code, `tool_error`, `output_schema_error`, `timeout`, `cancelled`, `connection_closed`, an HTTP status, a network or SDK code, a standard error name, or `_OTHER`) and `errorSource` (`server`, `tool`, `client` or `transport`), and a 401 or 403 sign-in challenge adds `authChallenge`. The type is `McpCallSpanFields`, exported from `@mcpjam/sdk` and `@mcpjam/sdk/browser`, and `EvalTraceSpanInput` includes it.
  
  A Streamable HTTP tool call whose response stream ends before a result now fails with `ToolResponseStreamEndedError` (same message as before) rather than a plain `Error`.

- [#8471](https://github.com/MCPJam/inspector/pull/8471) [`5e00f58`](https://github.com/MCPJam/inspector/commit/5e00f586a3d6abe4e2bee4cec98fd97e3831f471) Thanks [@chelojimenez](https://github.com/chelojimenez)! - New `propose_eval_case` operation (SDK, platform MCP, agent API, and `mcpjam cloud sessions propose-case --session <id>`): turns a Playground chat or goal-run session into a proposed eval case. The prompts become prompt steps that keep the tool calls they made; answers to a server's questions become saved replies matched by server and tool; approvals become `toolApprovals` rules, an approve rule capped at every call to its tool the recording let run (approved, or run before Tool Approval was on) and a deny rule at the denials made; recorded app clicks and typing become Interact steps; and loose checks the recording satisfies (`toolCalledWith` with partial arguments, `serverAsked`, `approvalDecided`) are included as assert steps. It returns `{ case, proposals, notes }`, where notes say what couldn't be compiled. It is read-only; save the case with `create_eval_case`. The compiler is the pure `compileSessionCase` in `@mcpjam/sdk/contract`.

- [#8502](https://github.com/MCPJam/inspector/pull/8502) [`ff3d4fb`](https://github.com/MCPJam/inspector/commit/ff3d4fb0be5676f6bcc671f0e55e07f95d3bf8ca) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Generate, edit, compare and download versioned ChatGPT and Claude publishing packs from a project submission.

- [#8499](https://github.com/MCPJam/inspector/pull/8499) [`75c75bd`](https://github.com/MCPJam/inspector/commit/75c75bd5931c89e593fa6c750e0f926db1e95677) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Generate and inspect ChatGPT plugin ZIPs and Claude connector packs, preserve publisher edits, and compare rehearsal evidence across revisions.

- [#8473](https://github.com/MCPJam/inspector/pull/8473) [`749566f`](https://github.com/MCPJam/inspector/commit/749566f2ec3dd62198baad7760fbf8562a529e58) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A chat session's app recording (`GET /chat-sessions/{id}/trace?includeAppRecording=true`) now includes what a person did in a Playground chat's apps: each action has `actor: "person"`, the app's `toolName`, the element it acted on (`locator`) and, for typing, `text`. With the `eval-recorded-cases` flag on, a signed-in Playground saves your clicks and typing in every MCP App on the session, so the chat can later become a test case with its clicks. Typing into a password field, a field named like a key or token, or a value shaped like a credential or an email address is saved as `{{secret:?}}`; the value never leaves the app. A field's label counts too, and a clicked or typed-into element is never located by text shaped like a secret or holding a value already kept back, so neither leaves the app through a locator. This applies to the eval editor's Record mode too.

- [#8467](https://github.com/MCPJam/inspector/pull/8467) [`29ca10b`](https://github.com/MCPJam/inspector/commit/29ca10bbc5e969dfbc41fc4eee398ee45492936c) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Eval cases can carry what a recorded session needs to replay. `toolApprovals` decides tool calls that need approval: rules matched by tool, server and partial arguments, the first that fits decides, and `times` caps how many calls a rule decides in one iteration; a call no rule fits is denied. A new `agent` step holds an instruction an agent carries out in an app at run time, with action and time budgets and a `canApprove` switch, and a prompt step can keep the tool calls it made when recorded (`recordedToolCalls`). Two checks read a run's decisions: `serverAsked` and `approvalDecided`. Iterations gain the `left_recording` status, for a run that failed after meeting a question or approval its recording didn't cover, which verdicts and gates leave out (`leftRecording`), and an `effort` count of the questions, approvals and clicks it took. Runners that predate agent steps fail them rather than skip them. A suite file's `toolApprovals` sync to the hosted case with `mcpjam cloud eval run --file` and come back with `eval export`. A local run (`mcpjam test`) and a code-first `EvalTest` refuse `toolApprovals`, `serverAsked` and `approvalDecided`, since neither has a client to apply the rules or record the decisions.

- [#8464](https://github.com/MCPJam/inspector/pull/8464) [`ef9af60`](https://github.com/MCPJam/inspector/commit/ef9af60dfa4f3c3da3d58019751247e16d8f3d4a) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Client action receipts can record a person's decision: `actor` accepts `"person"`, and a receipt can carry the server's name, the question as it was asked (`asked.message`, `asked.fields`) and the form values that answered it (`reply.content`, at most 4,000 characters). With the `eval-recorded-cases` flag on, a signed-in Playground saves a receipt for each question you answer and each tool call you approve or deny, on the turn it belongs to, so the chat can later become a test case.

- [#8500](https://github.com/MCPJam/inspector/pull/8500) [`24852bd`](https://github.com/MCPJam/inspector/commit/24852bd81dfe660cf8092262821fbf03849734f1) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Rehearse a selected read-only reviewer case in the MCPJam emulator, retain its screenshot and recording, and check widget network requests, structured results, and the expected value with the widget hidden.

### Patch Changes

- [#8443](https://github.com/MCPJam/inspector/pull/8443) [`f39735f`](https://github.com/MCPJam/inspector/commit/f39735f7d7bbae205b151f35b1440b0fedd0f59d) Thanks [@ZeHuari](https://github.com/ZeHuari)! - The Apps suite now grades the content `resources/read` returns for a UI resource with two checks instead of one, so each requirement gets its own verdict:
  
  - **UI Resource MIME Type Valid** (`ui-resource-mime-type-valid`, new): the content's `mimeType` MUST be `text/html;profile=mcp-app`.
  - **UI Resource Contents Valid** (`ui-resource-contents-valid`): exactly one content entry for the URI, carrying a valid HTML5 document as `text` or as a base64 `blob`. It no longer fails on the mimeType.
  
  UI Resource Contents Valid also grades content the MCP client refuses instead of skipping it. A `resources/read` answer whose content has neither `text` nor `blob`, or a `blob` that is not base64, fails, with the client's reason. When UI resources exist but none could be read (an error answer, a timeout, a resource the server does not have), both checks report could not run instead of not applicable.

- [#8538](https://github.com/MCPJam/inspector/pull/8538) [`572dd27`](https://github.com/MCPJam/inspector/commit/572dd27ee80200b58d71e0bb218af3ef278c2be5) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Ignore unknown permission names when grading MCP Apps UI resource metadata.

- [#8533](https://github.com/MCPJam/inspector/pull/8533) [`232a43a`](https://github.com/MCPJam/inspector/commit/232a43a299d1b19080d828be296a333f6c0ac0e5) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Apps conformance no longer fails a server when a `resources/list` or `resources/read` gets no answer about the resource. A timeout, a dropped or closed connection, or an internal error (`-32603`) now makes UI Resources Listed Validly (`ui-listed-resources-valid`) and UI Resources Readable (`ui-resources-readable`) report that they could not run. A login refusal on either reports the login. A read the server answered is still graded: "resource not found" (`-32002`, or `-32602` on 2026-07-28) still fails UI Resources Readable. When some reads fail on an answer and others get none, only the answered ones are reported. When `tools/list` stops before its last page, a check that already could not run keeps its own reason.
  
  A JSON-RPC error answer is now read by its code, not its message: `-32601` is an absent method whatever the server says with it ("No such method" too), and any other code is not, even when its message reads "unsupported" or "not implemented". So a `resources/list` answered `-32603` "Unsupported database version" could not run instead of being treated as an empty list.

- [#8441](https://github.com/MCPJam/inspector/pull/8441) [`dd972a8`](https://github.com/MCPJam/inspector/commit/dd972a8ea063ae1d76eb9d7d2e22ad2a762afb53) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Listed UI Resources Valid (`ui-listed-resources-valid`) no longer fails a UI resource listed with a mimeType other than `text/html;profile=mcp-app`, or with none. The Apps spec says the listed mimeType SHOULD be that value; the MUST is on the content `resources/read` returns, which `ui-resource-contents-valid` still grades. The listed mimeType is now the new `apps-readiness-listed-ui-mime-type` advice, which costs no points. A listed UI resource without a `ui://` URI still fails.

- [#8488](https://github.com/MCPJam/inspector/pull/8488) [`c243e25`](https://github.com/MCPJam/inspector/commit/c243e2560cb9acfa5cde3ed04d25fd743fd98e13) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Remove the duplicate UI tool input schema check from Apps conformance. Protocol conformance covers input schemas for all tools. The Apps suite can still grade UI metadata when the client rejects a malformed tool entry.

- [#8531](https://github.com/MCPJam/inspector/pull/8531) [`7e447dc`](https://github.com/MCPJam/inspector/commit/7e447dc20444be8ec760c10ca89289b99ec75360) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The Apps metadata check now passes tools with different valid resource URIs in the current and deprecated fields. The deprecated field triggers its existing advisory when both fields are present.

- [#8522](https://github.com/MCPJam/inspector/pull/8522) [`8c003c7`](https://github.com/MCPJam/inspector/commit/8c003c7f5091a01b1c566d5322c4cb3a13456697) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Remove `ui-tools-present` from Apps conformance scoring. Discovery still reports how many tools link to a UI resource. Saved selections skip the retired check ID.

- [#8362](https://github.com/MCPJam/inspector/pull/8362) [`41fd604`](https://github.com/MCPJam/inspector/commit/41fd6045907bcaa2a2bc1ed7c9eb3da17315add3) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `selectFormSchema` (set with `setMrtrInputCollector`) and `uploadEvalArtifact`'s `customParser` can now return a promise, which the SDK awaits. Existing synchronous functions work as before, and `validateRoundResponses` stays synchronous: it refuses a selector that returns a promise instead of validating against it.

- [#8514](https://github.com/MCPJam/inspector/pull/8514) [`c40f653`](https://github.com/MCPJam/inspector/commit/c40f653a0168b788f4de28d6ef1a284eb32bd1ea) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Completion Complete (`completion-complete`) now asks about an argument the server declared. It used to ask the first prompt about an argument named `value` (or the first template about `id`) without reading what the server listed, so a server whose prompt names its argument differently answered with a correct -32602 and failed. The check now uses the first prompt argument the server lists, or else the first variable of a resource template. When nothing listed takes an argument, the check is not applicable. When the server still answers -32602 (for example because the prompt needs other arguments in `context`), the check reports that it could not run instead of failing the server. A resource-not-found reply for a listed template still fails the check.

- [#8558](https://github.com/MCPJam/inspector/pull/8558) [`593736c`](https://github.com/MCPJam/inspector/commit/593736c3e2c88e7d613c32e3c90d60dbd17d242b) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Use a saved GitHub Copilot CLI client for a hosted API turn that requires caller approval.

- [#8257](https://github.com/MCPJam/inspector/pull/8257) [`7ae2c20`](https://github.com/MCPJam/inspector/commit/7ae2c20460c39bd1d88e7dc1421a3a696161a614) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Tool Input Schemas Valid now fails invalid JSON Schemas in `tools/list` on MCP 2025-11-25 and later. It validates the declared dialect or defaults to JSON Schema 2020-12. Missing targets in a local schema fail, and references to unavailable schemas are marked Could not run. Earlier revisions continue to grade schema shape.

- [#8490](https://github.com/MCPJam/inspector/pull/8490) [`296d052`](https://github.com/MCPJam/inspector/commit/296d0522b5bb92f283d597f30cf4c37f693fe905) Thanks [@nachocossio](https://github.com/nachocossio)! - The built-in host catalog matches the late-November probes. VS Code offers fullscreen and no longer grants `local-network-access` to the widget frame. Codex advertises `downloadFile` and sandbox permissions. Claude Desktop drops `downloadFile` and grants neither declared widget permission. Cursor reads every page of `tools/list`. Host versions move to VS Code 1.148.0, Codex 26.1120.50957 and Cursor 3.32.23.

- [#8554](https://github.com/MCPJam/inspector/pull/8554) [`2db12bd`](https://github.com/MCPJam/inspector/commit/2db12bd914392ebfd88912bcec1a57bff5067bdd) Thanks [@nachocossio](https://github.com/nachocossio)! - The catalog lists Slackbot support for MCP 2026-07-28 and updates ChatGPT Work’s dark theme. The Copilot template uses the Microsoft 365 web user agent and omits device capabilities and safe-area insets. Cursor reports host version 3.32.24 and Gemini reports google-adk 2.14.1.

- [#8526](https://github.com/MCPJam/inspector/pull/8526) [`6aec3e7`](https://github.com/MCPJam/inspector/commit/6aec3e7c243aab7eaa3138261d6596ac1c54b493) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Protocol checks no longer fail a server for an answer written by something in front of it. When a login wall, a gateway or a rate limiter answers a probe with a non-2xx status and no recognizable JSON-RPC reply, at a status the rule does not name, the check reports that it could not run instead of failing. This covers Invalid Method Error (`protocol-invalid-method-error`) and, on 2026-07-28, the mismatched `MCP-Protocol-Version` and `Mcp-Method` header checks, the missing `Mcp-Method` header check, and Removed Methods Not Found (`modern-removed-methods-not-found`). A server that answers with the status the rule names but leaves out the JSON-RPC error object (a bare HTTP 400 to a missing header, for example) still fails. Invalid Method Error and Unsupported Version Error both report that they could not run when a gateway sends HTTP 502 with a plain JSON error.

- [#8383](https://github.com/MCPJam/inspector/pull/8383) [`7d2a2ee`](https://github.com/MCPJam/inspector/commit/7d2a2eed71972467c921a388b4549cbd981a3edb) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `parseJUnitXmlArtifact` no longer merges a self-closing `<testcase .../>` with the case after it. The pair parsed as one failed case named after the first.

- [#8418](https://github.com/MCPJam/inspector/pull/8418) [`c8b82ec`](https://github.com/MCPJam/inspector/commit/c8b82ec59bbfa5a7d1c2f9e5d3eb363ef51ad71e) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Skip the removed-methods check when initialize negotiates a legacy MCP version and the other four methods return the expected errors.

- [#8537](https://github.com/MCPJam/inspector/pull/8537) [`b08bf49`](https://github.com/MCPJam/inspector/commit/b08bf49ecdd144532686fa407e61a730661499df) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Tools List (`tools-list`), Prompts List (`prompts-list`) and Resources List (`resources-list`) no longer fail a 2025 server for answering the list call with a JSON-RPC error. The rule that a server declaring the capability MUST respond to the list request is new in 2026-07-28, so on 2025-03-26, 2025-06-18 and 2025-11-25 the check now reports that the list could not be inspected. On 2026-07-28 the error still fails. This includes "method not found" for a capability the server declared, which the client manager would otherwise turn into an empty list. Only a JSON-RPC error the server answered counts: a timeout, an HTTP-layer error and a list the client refuses as malformed are graded as before.

- [#8577](https://github.com/MCPJam/inspector/pull/8577) [`c9fb56e`](https://github.com/MCPJam/inspector/commit/c9fb56e3b0e8430b7431353d940585426f29e9df) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Tools List, Tool Input Schemas Valid, Prompts List and Resources List are now not applicable when the server does not declare the capability, instead of passing with zero items. The client sends no list request for a capability the server did not declare, so there was nothing to grade. A server that serves the feature anyway is still failed by Capabilities Consistent.

- [#8567](https://github.com/MCPJam/inspector/pull/8567) [`4725a38`](https://github.com/MCPJam/inspector/commit/4725a381b031311dae27fd8f2961b6d83edc8718) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Local harness clients can subscribe to MCP tool, prompt and resource changes through the loopback bridge. Each listener receives its own acknowledged changes and closes when the turn is held, rebound or stopped.

- [#8527](https://github.com/MCPJam/inspector/pull/8527) [`90d130e`](https://github.com/MCPJam/inspector/commit/90d130eae5cb00c0f3b19036c636ef3192a85ef8) Thanks [@ZeHuari](https://github.com/ZeHuari)! - The two missing-resource checks on 2026-07-28, Resource Not Found Is Invalid Params (`modern-resource-not-found-invalid-params`) and No Empty Contents For A Missing Resource (`modern-resource-read-no-empty-contents`), no longer grade a read that a listed resource template can serve. They probe a made-up URI. When a template such as a catch-all `{+uri}` can match that URI and the server answers with a result, the URI may name a resource that exists, so both checks report that they could not run instead of failing (or passing) the server. An error answer is still graded, because then the server itself called the URI missing. When the run has no client listing of the templates, the checks read `resources/templates/list` themselves.

- [#8561](https://github.com/MCPJam/inspector/pull/8561) [`fb4228f`](https://github.com/MCPJam/inspector/commit/fb4228fa985dbf3ababb945464b9228d297e4f6f) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - OAuth conformance now passes the invalid-client check only when the token endpoint returns HTTP 400 or 401 with an `invalid_client` error. A server error fails the check. An unrelated OAuth rejection leaves the check incomplete.

- [#8569](https://github.com/MCPJam/inspector/pull/8569) [`5cb06fa`](https://github.com/MCPJam/inspector/commit/5cb06fa9ff492c7a44c11d241c819f83b1f7d3a6) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The invalid access token conformance check now requires HTTP 401 with a WWW-Authenticate Bearer challenge to pass.

- [#8557](https://github.com/MCPJam/inspector/pull/8557) [`30ace0b`](https://github.com/MCPJam/inspector/commit/30ace0b7812642cd08ad9ade3e0322f3df93b238) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Reject Invalid Origin (`localhost-host-rebinding-rejected`) now runs on 2026-07-28 instead of being skipped as not applicable. That revision still says servers MUST validate `Origin` and answer an invalid one with HTTP 403. On a 2026-07-28 run the probe sends `server/discover` instead of `initialize`, and it requires exactly 403. On every version, a probe the server does not answer in time is now reported as could not run, like any other check that times out, instead of failing the server.

- [#8562](https://github.com/MCPJam/inspector/pull/8562) [`e0093bc`](https://github.com/MCPJam/inspector/commit/e0093bce91af407787aa10dd63d3291ac4c92344) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Reject Invalid Origin (`localhost-host-rebinding-rejected`) now checks remote servers. On versions that require HTTP 403, a 403 passes only when the same request without `Origin` succeeds. If that request also fails, or the remote server accepts the foreign Origin, the result is inconclusive.

- [#8201](https://github.com/MCPJam/inspector/pull/8201) [`f66ca70`](https://github.com/MCPJam/inspector/commit/f66ca706058fd6ff1d8a4cad9250e2d4915fc577) Thanks [@weimar-torres-herrera](https://github.com/weimar-torres-herrera)! - A chat too long for the model's context window now shows "Chat too long for this model", with the token counts when the provider states them, the next steps, Choose another model and Reset chat, instead of "An error occurred" and the provider's raw sentence. The same title appears on hosted chats, chats on your own provider key, eval iterations and swarm sessions. The SDK error describer recognizes the refusal as `provider/context_length_exceeded` and exports `CONTEXT_LENGTH_EXCEEDED_MESSAGE` and `contextLengthCounts`.

- [#8515](https://github.com/MCPJam/inspector/pull/8515) [`05ba425`](https://github.com/MCPJam/inspector/commit/05ba42511d003cc1fc6910b9ce54f32e2e1a6f16) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Report “Could not run” when the server’s capabilities cannot be read for the tool header, cache pagination, missing resource, and two subscription checks.

- [#8524](https://github.com/MCPJam/inspector/pull/8524) [`6e8d3f3`](https://github.com/MCPJam/inspector/commit/6e8d3f3c68223d142b1c7dcf711c8fabb757a4e9) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Remove the localhost Origin acceptance check. MCP requires servers to validate Origin and leaves the choice of allowed origins to each server.
  
  Check 12 now keeps the real Host and reports an inconclusive result when the server also refuses a request without Origin.

- [#8575](https://github.com/MCPJam/inspector/pull/8575) [`08da81d`](https://github.com/MCPJam/inspector/commit/08da81d89bddbcace3595fb344bafb3240058340) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Modern Result Type (`modern-result-type-present`, check 23) now grades the `resultType` value, not only its presence. Discovery and the lists may only answer `complete` or `input_required`; `task` is allowed only on a `tools/call` that declared the tasks extension, from a server that advertises it. Any other value fails the check, named per method. The check also grades the `tools/call` answers the run got, and in a run that configures `toolCalls` fixtures it sends them with the tasks extension declared, so a task from a server that does not advertise the extension fails it. Because it can call tools, the check is now side-effecting: the server canvas no longer runs it in the background.

- [#8432](https://github.com/MCPJam/inspector/pull/8432) [`417ef36`](https://github.com/MCPJam/inspector/commit/417ef360927e981763a0834693879a609cce54ce) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Share one login across CLI conformance suites when the target requires authorization.

- [#8440](https://github.com/MCPJam/inspector/pull/8440) [`5c811e4`](https://github.com/MCPJam/inspector/commit/5c811e4e1020ab1a1d18795ce52271e445c26b74) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Functional SSE Streams reports Could not run when it cannot reconnect to observe a stream.

- [#8288](https://github.com/MCPJam/inspector/pull/8288) [`99a9447`](https://github.com/MCPJam/inspector/commit/99a944783163f3e63119c7e0afc4fd8de04b0d43) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Functional SSE Streams keeps replies that arrive before the probe deadline. Streams that stay open after replying or close cleanly without a reply can pass. Silent or cut-off streams report Could not run when the probe has incomplete evidence.
  
  The check's source link points to Multiple Connections.

- [#8582](https://github.com/MCPJam/inspector/pull/8582) [`928246d`](https://github.com/MCPJam/inspector/commit/928246dadaf6a16a003428c3a6bba7c1c4d300b1) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Functional SSE Streams (`server-sse-streams-functional`) is now not applicable when all three concurrent requests to a declared listing come back as plain JSON, instead of passing. A JSON answer is allowed, but no SSE stream was opened, so there was nothing to grade; the `ping` fallback already reported the same case this way.

- [#8442](https://github.com/MCPJam/inspector/pull/8442) [`693259f`](https://github.com/MCPJam/inspector/commit/693259f56ad04e0f3df81f392cdba7baa5875c1b) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Show zero-point advice when a subscription stream closes without a final result. A completion result matching the listen request earns passed advice at zero points. Existing selections of the graceful-close check run the replacement advice.

- [#8489](https://github.com/MCPJam/inspector/pull/8489) [`934cfb3`](https://github.com/MCPJam/inspector/commit/934cfb3f437d9c4d850a1ab882aaecba3ecee324) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Fail the subscription filter check when a listen stream sends an unrequested notification, including log and progress messages. Report the offending method in the failure.

- [#8587](https://github.com/MCPJam/inspector/pull/8587) [`db0e77e`](https://github.com/MCPJam/inspector/commit/db0e77e59a281a04faaf3994ab7a80e208ecf9c5) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Undeclared Task Creation Refused (`tasks-undeclared-creation-refused`, T4) now checks that the probe tool makes a task when the tasks extension is declared before it passes a plain answer to the undeclared call. A tool that never makes a task (for example one that always returns `isError`) gave the server nothing to keep back, so the check now reports could not run instead of passing. When no other Tasks check made the declared call, T4 sends one itself.

- [#8596](https://github.com/MCPJam/inspector/pull/8596) [`673c119`](https://github.com/MCPJam/inspector/commit/673c11937431875fbcc7da2de91b1d02699dfb69) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Inline Result (`tasks-inline-result`, T7) is now not applicable on the tasks extension wire when the task ends `cancelled`, instead of passing. A cancelled task is returned with its status and nothing else; the result and error rules apply to completed and failed tasks, so there was no payload to grade.

- [#8446](https://github.com/MCPJam/inspector/pull/8446) [`e86fef4`](https://github.com/MCPJam/inspector/commit/e86fef45f85e20e1f3f1cb0bcd6d9bbd473d2417) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Undeclared Creation Refused (`tasks-undeclared-creation-refused`) and Undeclared Capability Rejected (`tasks-undeclared-capability-rejected`) now check the HTTP status of a `-32021` refusal. 2026-07-28 says that on HTTP the response status MUST be `400 Bad Request`. A `-32021` on any other status fails, and the message names the status, also when Undeclared Creation Refused fails the same refusal for not naming the tasks extension. The Tasks suite records the status of each response for this. A refusal off HTTP is not judged on status.

- [#8444](https://github.com/MCPJam/inspector/pull/8444) [`7508483`](https://github.com/MCPJam/inspector/commit/7508483e2260a15a796ba8eaee6143f30c7a6df9) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Result Type Discipline (`tasks-result-type-discipline`) and Undeclared Creation Refused (`tasks-undeclared-creation-refused`) no longer treat a `tools/call` result with `resultType: "complete"` as a task because it carries a `taskId` member. The tasks extension makes `resultType` the discriminator, and only `"task"` marks a `CreateTaskResult`. A result with a `taskId` and no `resultType` at all still fails as an undiscriminated task.

- [#8487](https://github.com/MCPJam/inspector/pull/8487) [`efcd563`](https://github.com/MCPJam/inspector/commit/efcd5634a9380dc8430501f9de7fe12bb6bb0c06) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Status Payload Shape (`tasks-status-payload-shape`) now fails a 2026 Tasks extension `tasks/get` reply if `resultType` is missing or has any value other than `"complete"`.

- [#8485](https://github.com/MCPJam/inspector/pull/8485) [`e52aa75`](https://github.com/MCPJam/inspector/commit/e52aa75b7a78c9358f1934efafa4a0e2d04d86a4) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Completed Task Carries Its Result (`tasks-inline-result`) now grades what the finished task hands back, not only that something came back. On 2025-11-25, a `tasks/result` answer fails when it has no `content` array, when it is a task object instead of the tool's result, or when its `_meta` lacks the `io.modelcontextprotocol/related-task` key for the task. The spec says `tasks/result` MUST return exactly what the `tools/call` would have returned, and MUST include that key. On 2026-07-28, a completed task whose `tasks/get` answer has no `result` now fails instead of reporting could not run. The tool result is graded against the revision's `CallToolResult`, with every `content` entry a valid content block, and a 2026-07-28 failed task's `error` against the JSON-RPC `Error` (a numeric code and a string message).

- [#8493](https://github.com/MCPJam/inspector/pull/8493) [`0b9f5e6`](https://github.com/MCPJam/inspector/commit/0b9f5e638b4ee213f9c10da967cb54913ccecf1f) Thanks [@ZeHuari](https://github.com/ZeHuari)! - The Tasks suite now grades a 2026-07-28 task that the MCP client refuses because it is malformed. A `CreateTaskResult` whose `status` is outside the five, or whose `ttlMs` is missing or not a number, made the client reject the `tools/call`, so TTL And Poll Interval Shapes (`tasks-ttl-shape`) and Status Payload Shape (`tasks-status-payload-shape`) reported "there was no task to check". When the raw answer still names the task (`resultType: "task"` with a `taskId`), the run keeps that task. TTL And Poll Interval Shapes now also reads the raw `tasks/get` answers on 2026-07-28, so it fails a missing or non-numeric `ttlMs`, and Status Payload Shape fails the unknown status. Mcp-Name Task Routing (`tasks-mcp-name-routing`) no longer fails when the server serves the routed `tasks/get` and the client refuses the task it returns: that payload is graded by the shape checks.

- [#8559](https://github.com/MCPJam/inspector/pull/8559) [`ac9280e`](https://github.com/MCPJam/inspector/commit/ac9280e99840c81ca61a77b409cd21547ea2c090) Thanks [@ZeHuari](https://github.com/ZeHuari)! - TTL And Poll Interval Are Integers (`tasks-ttl-integer-shape`) now grades 2025-11-25 servers instead of skipping them as not applicable. That revision's schema types `Task.ttl` as an integer or null and `Task.pollInterval` as an integer, so a fractional value, a value sent as a string, or a null `pollInterval` on the creation result or any `tasks/get` answer fails the check.

- [#8523](https://github.com/MCPJam/inspector/pull/8523) [`9619c74`](https://github.com/MCPJam/inspector/commit/9619c742635fc16f9402c5ab391992b7b26e2deb) Thanks [@ZeHuari](https://github.com/ZeHuari)! - TTL And Poll Interval Are Integers (`tasks-ttl-integer-shape`) now fails a 2026-07-28 task whose `ttlMs` or `pollIntervalMs` is sent as a string, such as `"60000"`. The check also rejects a null pollIntervalMs. Only ttlMs may be null. Legacy grading is unchanged.

- [#8472](https://github.com/MCPJam/inspector/pull/8472) [`c5c6d7f`](https://github.com/MCPJam/inspector/commit/c5c6d7f272d6885efd3ca9477f6ae7f276f91955) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A tool result with `isError: true` now records a failed tool span in SDK eval runs, so the trace timeline and the trace export show the call as failed, as hosted evals already do. A policy-blocked call still records no span. A run that already counted the result as a tool error keeps its verdict; one whose stored transcript lost the `isError` flag (an error result with images, or a host that turns tool results into text) now fails the tool-execution check, as the same run does when hosted. In hosted evals, an App's tool call that gets such a result is recorded as failed, and the App and the model still receive the result as before.

- [#8436](https://github.com/MCPJam/inspector/pull/8436) [`d40fff3`](https://github.com/MCPJam/inspector/commit/d40fff3644182954640a49db09ff8b9f4c5d5e25) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Skip the output schema check when no tool declares an output schema, even if a tool was selected. On MCP 2026-07-28, skip calls that ask for more input and grade any final results from the other selected tools.

- [#8477](https://github.com/MCPJam/inspector/pull/8477) [`0a6a470`](https://github.com/MCPJam/inspector/commit/0a6a4705ecf676692beb1e2600b9ccbf6f32e233) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `compile_recorded_app_case` is deprecated in favor of `propose_eval_case`, which compiles any recorded session, decisions included. It is no longer listed in the operation catalog, the platform MCP tools, the agent API or CLI help. It still runs: `compileRecordedAppCaseOperation` stays exported from `@mcpjam/sdk/platform`, and `mcpjam cloud sessions compile-app-case` still works.

- [#8383](https://github.com/MCPJam/inspector/pull/8383) [`7d2a2ee`](https://github.com/MCPJam/inspector/commit/7d2a2eed71972467c921a388b4549cbd981a3edb) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `uploadEvalArtifact` now passes every reporting option on to the reporter. It forwarded a fixed list of fields, so `project`, `transport`, `tags`, `failOnToolError`, `serverReplayConfigs` and the run metadata were ignored: a run given a `project` was still filed to the default one.

- [#8438](https://github.com/MCPJam/inspector/pull/8438) [`8e0cad7`](https://github.com/MCPJam/inspector/commit/8e0cad77de7430393b9e8df64337f873e6a69c20) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Wire Schema Valid (`wire-schema-valid`) no longer fails two answers the spec allows. On 2026-07-28, an `input_required` answer to `prompts/get`, `resources/read` or `tools/call` is graded as `InputRequiredResult` instead of the method's own result. An `input_required` answer to any other method still fails. An HTTP error answer to GET or DELETE whose JSON body is not JSON-RPC, such as `{"detail": "Method Not Allowed"}` on a 405, is no longer graded as a JSON-RPC message.

- [#8519](https://github.com/MCPJam/inspector/pull/8519) [`a4fd3e6`](https://github.com/MCPJam/inspector/commit/a4fd3e68072655ecfd4eb591cb9a854148d41084) Thanks [@ZeHuari](https://github.com/ZeHuari)! - x-mcp-header Declarations Valid (`tools-x-mcp-header-declarations-valid`) now fails an `x-mcp-header` on a `number`-typed property. The 2026-07-28 spec allows the header only on integer, string and boolean parameters ("Parameters with type `number` are not permitted"), and upstream SDK 2.4.0 rejects it too. The check used to pass it, because MCPJam copied an older upstream rule that accepted `number` for a conformance fixture since corrected. How MCPJam mirrors `Mcp-Param-*` headers on its own calls does not change.
- Updated dependencies [[`17d9816`](https://github.com/MCPJam/inspector/commit/17d9816cf4b91f702ab793725815df4524c16e0f), [`6d1f148`](https://github.com/MCPJam/inspector/commit/6d1f14880fd76fd10ad14de2c39fa7ff1742212a), [`29ca10b`](https://github.com/MCPJam/inspector/commit/29ca10bbc5e969dfbc41fc4eee398ee45492936c)]:
  - @mcpjam/evaluators@0.9.0

## 12.0.0

### Major Changes

- [#8411](https://github.com/MCPJam/inspector/pull/8411) [`387c91f`](https://github.com/MCPJam/inspector/commit/387c91f06d88c4855ebaf83ed55be91f0e719aa3) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The operation feature table now matches what the backend gates, so `isOperationAvailable` answers with what `GET /v1/me/features` reports.
  
  - `PLATFORM_FEATURE_KEYS` mirrors the backend's gated feature keys, plus `scheduled-evals`, which no organization has yet. Added: `mock-servers`, `github-checks`, `eval-account-selection`, `client-agent-loop`, `copilot-cli-harness`, `opencode-harness`, `harness-box-preparation`, `production-traffic`, `eval-code-evaluators` and `eval-setup-cleanup-scripts`. Removed, because the backend gates none of them: `sandboxes`, `conformance`, `computers`, `browser`, `local-browser` and `multi-account-connections`.
  - A gated feature is hidden whole: its reads and cleanup operations now map to its key too.
  - Swarms, studies, conformance, readiness runs and `rotate_share_link` are released (`null`). Mock server operations map to `mock-servers`, `reset_computer` to `sandbox-images`, and `set_eval_suite_schedule` to `scheduled-evals`.
  - `OperationFeature` is a single key or `null`; the any-of-several form is gone.

### Minor Changes

- [#8330](https://github.com/MCPJam/inspector/pull/8330) [`63a6c74`](https://github.com/MCPJam/inspector/commit/63a6c742a4134ec8213485d5527e201a1926f170) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `get_chat_session` and `send_chat_message` no longer cut long content into a broken JSON string. Shortened message content and tool inputs and outputs keep their JSON type, so a field such as `isError` stays readable: a long string ends in `…[+N chars]`, a long array ends in an `…[+N items]` item, and the new `truncatedFields` lists each cut with its path and reason. A page of messages also stops early to stay under about 96,000 characters, so keep following `nextMessageIndex` to read the rest.

- [#8376](https://github.com/MCPJam/inspector/pull/8376) [`d6cc96c`](https://github.com/MCPJam/inspector/commit/d6cc96cad985c2f5f258cb5a0cc5392463de7918) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Write session exports into your organization's own bucket: S3 or an S3-compatible store, Google Cloud Storage, or Azure Blob. Organizations with export destinations can manage them through `/organizations/{organizationId}/export-destinations`, the SDK's `list_export_destinations`, `get_export_destination`, `create_export_destination`, `update_export_destination`, `delete_export_destination` and `test_export_destination`, and `mcpjam cloud export-destinations`. Credentials are write-only: the CLI reads them from `--credentials-file` or `--credentials-env`, and no call returns them. Pass `destinationId` to `request_session_export`, or `--destination` to `mcpjam cloud sessions export`, to write an export into a destination; its status then lists the object keys and the manifest key instead of download links. Switching a destination off works even without the feature.

- [#8327](https://github.com/MCPJam/inspector/pull/8327) [`c00d687`](https://github.com/MCPJam/inspector/commit/c00d68770f6ff1d2040ea35d65ad858ed36aa720) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Read persona app recordings from goal-run traces, compile a recording into a model-free eval case, and summarize app action counts and recording coverage through the SDK, CLI, and MCP server.

- [#8327](https://github.com/MCPJam/inspector/pull/8327) [`c00d687`](https://github.com/MCPJam/inspector/commit/c00d68770f6ff1d2040ea35d65ad858ed36aa720) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Goal-run personas can click named controls in MCP Apps. The SDK can compile a recorded persona click into a model-free eval case with app assertions.

- [#8092](https://github.com/MCPJam/inspector/pull/8092) [`73b450b`](https://github.com/MCPJam/inspector/commit/73b450b33a8ae1fc05a9db98605db33d2de552d7) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Default progressive tool discovery to On in all four ChatGPT presets and in Cursor CLI, Grokbot, and Notion.
  
  Set `progressiveToolDiscovery: false` on a seeded config to keep exposing every tool up front in MCPJam's emulated loop.

- [#8326](https://github.com/MCPJam/inspector/pull/8326) [`a803fe1`](https://github.com/MCPJam/inspector/commit/a803fe1884346c3f8100c06b7905b8de608ed605) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Eval cases can save replies to MCP form questions and carry those replies across suite-file imports, exports and runs.

- [#8268](https://github.com/MCPJam/inspector/pull/8268) [`87d7bbb`](https://github.com/MCPJam/inspector/commit/87d7bbbd7ee8e359d4292517322d8349a5e847f4) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Mock servers can be read in bounded pages. `get_mock_server` takes `family`, `name`, `path`, `search`, `limit` and `cursor`: a page of the changes, a page of names, one entry, or one field, with an oversized string in ordered chunks. Cursors are opaque and bound to the version, the caller and the read. `@mcpjam/sdk/mocks` adds `changeEntries` and `readMockView`.

- [#8267](https://github.com/MCPJam/inspector/pull/8267) [`d780858`](https://github.com/MCPJam/inspector/commit/d780858fd72c84ea5d445569203e99d1b8433e4c) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Mock servers are available through `PlatformApiClient` and five operations: `create_mock_server` (from a saved server or from nothing), `update_mock_server` (a whole definition or a merge patch against `expectedVersion`; an identical retry returns the same version, a stale one reports the head), `get_mock_server` (a small read: version, base, forwarding policy, counts and changed paths), `get_mock_forwarding_policy` and `set_mock_forwarding_policy` (workspace admins only). All of them answer to the `mock-servers-enabled` flag.

- [#8269](https://github.com/MCPJam/inspector/pull/8269) [`f33f18a`](https://github.com/MCPJam/inspector/commit/f33f18af8235f9b9369d7d6642cee32df6c7a899) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `patch_mock_server` sets or removes exactly one path of a mock against `expectedVersion`, and `refresh_mock_server` previews the real server's changes and the overrides they break, and saves them when `apply` is set. A mock whose override no longer fits the real server answers with the override's path (`findBindingIssues`, `applyFieldEdit`).

- [#8281](https://github.com/MCPJam/inspector/pull/8281) [`bbbe002`](https://github.com/MCPJam/inspector/commit/bbbe0025e1c5771d11987bd30b3f9f73d37e819a) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Adds test runs of a mock server: `open_mock_run` pins a version and gives the run its own copy of the version's records at an MCP URL of its own (it returns `runId`, `version`, `runUrl`, `epoch` and `expiresAt`; a run lasts 24 hours), `reset_mock_run` restores the saved records and returns the next epoch's URL, and `close_mock_run` ends access at once. The client has `openMockRun`, `resetMockRun` and `closeMockRun`. `call_server_tool` and `callServerTool` take an `operationKey` that makes a write to a mock's records safe to retry: the same key with the same call writes once.

- [#8262](https://github.com/MCPJam/inspector/pull/8262) [`a501d40`](https://github.com/MCPJam/inspector/commit/a501d40df22757d938bd4e2332153e98cb69b2b5) Thanks [@chelojimenez](https://github.com/chelojimenez)! - New entries `@mcpjam/sdk/mocks` and `@mcpjam/sdk/mocks/definition` for mock MCP servers. `@mcpjam/sdk/mocks/definition` exports the definition's types and `validateMockDefinition` (with the size, depth, node, pattern and `$ref` caps). `@mcpjam/sdk/mocks` adds the mock error codes, `checkSavedOutputs`, and `checkStructuredOutput`, which checks a filled result when a tool is called. `checkSavedOutputs` refuses a saved result that breaks the output schema the definition writes for its tool, and an output schema that does not compile. Three cases are not checked there: a result holding a `{{...}}` placeholder is checked when a call fills it, an error result is exempt, and a schema in a dialect the validator does not know, or with a root `$async`, is not validated (its results still need `structuredContent`); `validateMockDefinition` refuses a root `$async`. A definition that asks for a generated answer, or for prompts, resources, steps or tasks, is refused with a message that says it is not supported yet. `@modelcontextprotocol/server` is now a dependency of the SDK rather than a dev dependency.

- [#8276](https://github.com/MCPJam/inspector/pull/8276) [`599451c`](https://github.com/MCPJam/inspector/commit/599451ca4929ab7e3b0b55c67df01ae2c9a18dfb) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `@mcpjam/sdk/mocks` now exports `findInvalidSchemas`, which finds the tools of a mock definition whose input or output schema is not valid JSON Schema, such as `type: "bogus-type"` or `required: "id"`. Each issue has the code `invalid_schema`, the field path and what to change.

- [#8272](https://github.com/MCPJam/inspector/pull/8272) [`315540b`](https://github.com/MCPJam/inspector/commit/315540b38531f8fad3d9723488b91760ad7259ef) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Mock MCP servers now carry prompts, resources, resource templates, skills and MCP Apps. A definition can add, edit or hide each one, and `buildMock` serves them over the real server's own: an entry with `messages`, `text` or `blob` is the mock's, anything else is read from the real server after the host's `authorizeForward` allows it. Lists follow the real server's page size (or the definition's `pageSize`), a mock declares prompts, resources or the skills extension only when the real server or the definition has them, and an app resource's `_meta` reaches the client in the listing and in what it reads. `validateMockDefinition` no longer refuses `prompts`, `resources` or `resourceTemplates`; it checks their shape. New exports: `matchTemplate`, `templateVariables`, `listMockSkills`, `resolveMockPrompts`, `resolveMockResources`, `resolveMockTemplates`.

- [#8266](https://github.com/MCPJam/inspector/pull/8266) [`34aefff`](https://github.com/MCPJam/inspector/commit/34aefffaf09b7814141595b1175372923708a2a9) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `MockRealServer` gains an optional `pinnedListing(family)` that a host answers from a version's saved discovery contract, so a mock lists every family without reading the base while forwarding is blocked.

- [#8280](https://github.com/MCPJam/inspector/pull/8280) [`6350246`](https://github.com/MCPJam/inspector/commit/63502463a0bc14681ceacf1ed486621818d2c38f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A mock's record store can refuse a call for a reason the caller should read, such as a test run that was closed or has expired, by throwing `MockRecordRefusedError`. The mock answers the call with a tool error carrying the store's message instead of a JSON-RPC internal error.

- [#8275](https://github.com/MCPJam/inspector/pull/8275) [`0322820`](https://github.com/MCPJam/inspector/commit/03228205b309f843b7061432fb7809534d1f7814) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A mock tool can declare `state: { op, collection, key?, where?, limit?, cursor?, value?, set?, result? }` with `op` one of `get`, `list`, `create`, `patch` or `delete`, and a definition can carry a `seed` of records by collection and key. `validateMockDefinition` checks each declaration and names the field path of a mistake, and refuses a tool that has both a saved answer and `state`; `checkStateOutputs(definition, realTools?)` checks each declared result against the tool's output schema using the seed. `buildMock` serves these tools from a host-supplied `MockRecordStore` (`BuildMockOptions.records`, with the state context: the version's shared records or a run's copy at its epoch). A write can carry an operation key in the request's `_meta["mcpjam.com/operationKey"]`; the store returns the saved outcome for a repeat and refuses a conflicting one. New exports: `MockRecordStore`, `MockRecords`, `MockStateContext`, `MockRecordOp`, `MockRecordOutcome`, `OPERATION_KEY_META`, `operationKeyMeta`, `fingerprintToolCall`, `checkStateOutputs`, `MockToolState`, `MockSeed`.
  
  A seed over 2000 records is refused at save (`MOCK_SEED_MAX_RECORDS`), a store can answer `records_full` when a scope holds 10,000, and a mock call event carries `catchAll` beside `caseIndex`.

- [#8264](https://github.com/MCPJam/inspector/pull/8264) [`69b730d`](https://github.com/MCPJam/inspector/commit/69b730da270452201cd9dab4d89a43177cb681e1) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `@mcpjam/sdk/mocks` now exports `buildMock`, which serves a mock MCP server for one request from a definition and a real-server interface. A tool call answers from a matching saved answer, or is forwarded to the real tool after the host's `authorizeForward` allows it; a blocked or unmatched call returns an error that says why. The optional observer reports each call's source (saved, forwarded, blocked or unmatched) and the real tool of a forward. A saved result is checked against the tool's output schema, and a mock of a server with no tools advertises none.

- [#8273](https://github.com/MCPJam/inspector/pull/8273) [`a6b658c`](https://github.com/MCPJam/inspector/commit/a6b658caf0088d4e028627d4e5ed31179f89170e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A saved case on a mock can now do what a real tool does while it runs: send progress, log messages, list-changed notifications and resource updates, ask the client a question (a form or a page) or a request to its model, and shape its result from the replies (`{{steps.<id>.action}}`, `{{steps.<id>.content.<field>}}`, `{{steps.<id>.text}}`). Questions ride 2026-07-28's multi round trip; a 2025-era caller, which a mock keeps no session for, gets a tool error that names 2026-07-28. A mock declares only the capabilities the caller's revision defines (`tasks` on 2025-11-25, `extensions` on 2026-07-28, so its own skills extension is declared on 2026-07-28 only), answers a method the revision lacks with method not found, sends list changes on 2026-07-28 through a `subscriptions/listen` bus (`BuildMockOptions.bus`), passes `resources/subscribe` to the real server after `authorizeForward` allows it, and relays a real server's `input_required` question to the caller. `validateMockDefinition` no longer refuses `steps`.

- [#8274](https://github.com/MCPJam/inspector/pull/8274) [`8ea28da`](https://github.com/MCPJam/inspector/commit/8ea28da4ced60d80e069e0a1504f1ff462e1e466) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A saved case marked `task` now runs as a task on a mock: on 2025-11-25 when the call carries a `task`, and on the 2026-07-28 tasks extension when the request declares it. Tasks live in a `MockTaskStore` the host passes in `BuildMockOptions.tasks`, so a task created on one replica is polled on another, and a question a task asks is answered with `tasks/update`. A mock declares `tasks` (2025-11-25) or the tasks extension (2026-07-28) only when it has a store and a task case. A definition can list `completions` for prompt and resource-template arguments; `buildMock` answers from the list and passes any other argument to the real server after `authorizeForward` allows it. `validateMockDefinition` no longer refuses `task`. New exports: `MockTaskStore`, `MockTaskRecord`, `MockTaskPatch`, `MockTasks`, `MockTaskStatus`, `isTerminalTask`, `TASKS_EXTENSION_ID`, `MODERN_REVISION`.

- [#8276](https://github.com/MCPJam/inspector/pull/8276) [`599451c`](https://github.com/MCPJam/inspector/commit/599451ca4929ab7e3b0b55c67df01ae2c9a18dfb) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `@mcpjam/sdk/mocks` now exports `findUncallableInputs`, which finds the tool edits of a mock definition that leave the real tool impossible to call with valid input, such as a required real parameter that is hidden with no fixed value. Each issue has the code `uncallable_input`, the field path and what to change.

- [#8409](https://github.com/MCPJam/inspector/pull/8409) [`5cf45b6`](https://github.com/MCPJam/inspector/commit/5cf45b62fc2a738eddb8886d0625e6c331474aa1) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add `client.getMyFeatures()`, which lists the gated features on for the caller in each of their organizations, and `featureAvailabilityFromReport()`, which turns that answer into the input `isOperationAvailable` takes.

- [#8358](https://github.com/MCPJam/inspector/pull/8358) [`763cb93`](https://github.com/MCPJam/inspector/commit/763cb93cab12bf2af0426673f60a18be5ba2752f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Adds `launch_swarm_run`, `plan_swarm_run`, `stop_swarm_run` and `resume_swarm_run`. `launch_swarm_run` launches the goals of a swarm run again, of a swarm's latest swarm run, or of a list in one call, and returns once the first goal has started; the same `idempotencyKey` answers with the same launch and resumes it once stopped. `plan_swarm_run` returns what that launch would start, its session total, every problem that would refuse it and its funding, with nothing launched. `stop_swarm_run` stops the launch and every goal run still running; `resume_swarm_run` starts the goals a stopped or interrupted launch did not start. The client has `launchSwarmRun`, `planSwarmRun`, `stopSwarmRun` and `resumeSwarmRun`, and `launchSwarmRunKeyedInput` is the launch input with the key required. `launch_goal_run`, `create_goal` and `launch_journey_run` no longer say they are behind the sandboxes beta.

- [#8347](https://github.com/MCPJam/inspector/pull/8347) [`0bd7b04`](https://github.com/MCPJam/inspector/commit/0bd7b04951b74dc7a0333d66ceb8ab59df865658) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Adds `get_swarm_run` and `list_swarm_run_sessions`, the reads of one swarm run: the goal runs launched together. `get_swarm_run` returns its state, `settled`, session and grading counts for each goal run and in total, and the launch that started it; `includeLaunchFailures` adds why sessions never ran. `list_swarm_run_sessions` pages the sessions of every goal run in it, oldest first. The client has `getSwarmRun` and `listSwarmRunSessions`. `get_swarms_overview` returns the runs grouped by swarm run as `swarmRuns` when the server reports them, and `list_goal_run_sessions` now says that `get_chat_session` reads a session's transcript.

- [#8375](https://github.com/MCPJam/inspector/pull/8375) [`adc1d85`](https://github.com/MCPJam/inspector/commit/adc1d8557a13ae4e2109c08fb1d7d2b239f38130) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Export the full, uncut transcripts of a finished swarm run, a finished eval run or up to 500 listed sessions as JSON Lines files, one session per line: OpenTelemetry GenAI messages plus a `toolCalls` index, with each tool result whole and `isError` as a field. The API adds `POST /projects/{projectId}/session-exports` and `GET /projects/{projectId}/session-exports/{exportId}`, both able to wait up to 25 seconds for the export to finish; the SDK and the MCP server add `request_session_export` and `get_session_export`. `mcpjam cloud sessions export --out <file>` waits for the export and downloads every part into one file, and `cloud sessions export-status <exportId>` reads it. Part links work without credentials for about an hour, and exports are private to the person who requested them and deleted after 24 hours.

- [#8325](https://github.com/MCPJam/inspector/pull/8325) [`04ed32c`](https://github.com/MCPJam/inspector/commit/04ed32c3af44e374d6094d892878b240ea77fcfd) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Opted-in goal-run personas can answer MCP forms and decide tool approvals. Goal runs save receipts for those choices.

### Patch Changes

- [#8308](https://github.com/MCPJam/inspector/pull/8308) [`badf1ec`](https://github.com/MCPJam/inspector/commit/badf1ecb98a3c3fd55c96f58c89cc5156b1544ed) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The MCP Apps host bridge now answers `ui/open-link` and `ui/download-file` with `{ isError: true }` when the host passes no callback to open the link or save the file, instead of reporting success. The eval run page passes neither, so an app in an eval or goal run is no longer told its link opened or its download saved when nothing happened.

- [#8310](https://github.com/MCPJam/inspector/pull/8310) [`2cff840`](https://github.com/MCPJam/inspector/commit/2cff840e02de698d824d5202e78b4d3a89351e8c) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Capabilities Consistent (`capabilities-consistent`) can now fail. The official client never lists what a server did not declare, so the check could never see a feature served without its declaration. It now asks for each undeclared `tools/list`, `prompts/list`, `resources/list` and `resources/templates/list` itself, and one that returns items fails. On 2026-07-28, a declared listing that answers with an error (Method not found included) also fails, because that revision says a server that declares the capability MUST answer it. The check grades the original list response. A malformed declared list also fails on 2026-07-28. On the 2025 revisions, a declared list error reports could not run. A listing with no answer, such as a timeout, a gateway, a 429 or a 401, reports could not run instead of a pass.

- [#8200](https://github.com/MCPJam/inspector/pull/8200) [`f8e1543`](https://github.com/MCPJam/inspector/commit/f8e15432686d521b2d1501b56ac2c27f70484582) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Discover the new authorization server after an issuer change during OAuth login verification and retry with fresh credentials.

- [#8128](https://github.com/MCPJam/inspector/pull/8128) [`f65d822`](https://github.com/MCPJam/inspector/commit/f65d822d5916aefa7f62a082345ded1bde8b8821) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Request additional OAuth scopes and retry the verification tool call once when the MCP server returns insufficient_scope.

- [#8061](https://github.com/MCPJam/inspector/pull/8061) [`ab850d8`](https://github.com/MCPJam/inspector/commit/ab850d8ec64c70ab9b6482f0554d1c38dc5130f6) Thanks [@olartgabo](https://github.com/olartgabo)! - `mcpjam inspector start` works on Windows again when the Inspector is not installed next to the CLI. It spawned `npx.cmd` without a shell, which Node refuses with `spawn EINVAL` since its CVE-2024-27980 fix. It now runs npm's `npx-cli.js` with the current Node, in a hidden window, and only falls back to a quoted cmd.exe command when that file is missing. Neither path prints Node 24's DEP0190 warning.
  
  JSON flags that read `@file` or `-` (stdin) now accept input saved with a UTF-8 byte-order mark, which Notepad and PowerShell's `Out-File -Encoding utf8` write. Such files used to fail with "must be valid JSON".
  
  The `mcpjam cloud sessions browser` subcommands now have help text.

- [#8296](https://github.com/MCPJam/inspector/pull/8296) [`3b28c7a`](https://github.com/MCPJam/inspector/commit/3b28c7a953e43a69e64fe05f8fadffc2adc66900) Thanks [@chelojimenez](https://github.com/chelojimenez)! - New event subscriptions from the Playground agent and Connect event pick their delivery mode in SEP-3415's order: webhook when the server can reach a receiver and signs MCPJam in (hosted, through the inbox; local, through a saved `https` receiver), then push, then poll. A local watch now streams instead of polling every second. Push streams honour the `heartbeatMs` the server grants on `notifications/events/active` and reconnect only after three silent intervals, so a server granting more than 30 s is no longer reconnected every minute.

- [#8300](https://github.com/MCPJam/inspector/pull/8300) [`e182423`](https://github.com/MCPJam/inspector/commit/e182423121472e66a57f487b6f58ce64c4feb82a) Thanks [@ZeHuari](https://github.com/ZeHuari)! - TTL And Poll Interval Shapes (`tasks-ttl-shape`) now accepts `ttl: null` on the 2025-11-25 tasks wire. The 2025-11-25 schema types `Task.ttl` as `number | null`, where null means "unlimited". A `ttl` of another type still fails, now with "legacy task ttl must be a number or null".

- [#8302](https://github.com/MCPJam/inspector/pull/8302) [`3264082`](https://github.com/MCPJam/inspector/commit/3264082a69b3fed853eff3c4d73642e63f159c3d) Thanks [@ZeHuari](https://github.com/ZeHuari)! - TTL And Poll Interval Shapes (`tasks-ttl-shape`) now fails a 2025-11-25 task that has no `ttl`. The 2025-11-25 schema lists `ttl` as required on `Task`: a number, or null for unlimited. A task that sends the extension wire's `ttlMs` instead is named in the message.

- [#8303](https://github.com/MCPJam/inspector/pull/8303) [`1d60a3c`](https://github.com/MCPJam/inspector/commit/1d60a3c17618b92735d9124a7875f349a0c731f0) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Invalid Task Id Rejected (`tasks-invalid-task-id-rejected`) now runs on the 2025-11-25 tasks wire instead of reporting not applicable. That revision requires `-32602` (Invalid params) for an unknown `taskId` on `tasks/get`, `tasks/result` and `tasks/cancel`, so a wrong answer on any of them fails. `tasks/cancel` is sent only to a server that declares `tasks.cancel`. A call that gets no JSON-RPC answer, such as a rate limiter's 429, reports could not run.

- [#8298](https://github.com/MCPJam/inspector/pull/8298) [`e9ed6ce`](https://github.com/MCPJam/inspector/commit/e9ed6ceb9a780d9d7552e136af551233569d10bf) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Logs Require A Log Level (`modern-logs-require-log-level`) now passes a `logProbe` tool that sends no logs when asked for them. On 2026-07-28 the server "MAY send" log notifications once a level is requested, so sending none is allowed. A log on a request without a level still fails. The `readiness-log-level-filtering` advice still reports a silent tool, at no cost. Because a server that never logs now passes, this check is no longer evidence for the logging features on the server-features page.

- [#8284](https://github.com/MCPJam/inspector/pull/8284) [`6028cb5`](https://github.com/MCPJam/inspector/commit/6028cb526896eee116b36559378906828e1e1fae) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Report Notification POST Accepted as Could not run when an HTTP error leaves the acceptance path unverified. An accepted notification still requires HTTP 202 with an empty body.

- [#8412](https://github.com/MCPJam/inspector/pull/8412) [`4be0137`](https://github.com/MCPJam/inspector/commit/4be01374e863f9572dd9aa165d8838763441a0f6) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The MCP surface helpers list beta tools per caller: `resolveCallerFeatures` reads the caller's features report with a one-minute per-token cache, and `localEvalToolNames` takes the caller's features. The fixed hold list (`HELD_OPERATION_NAMES`, `HELD_WHILE_IN_BETA`) is removed.

- [#8285](https://github.com/MCPJam/inspector/pull/8285) [`b880050`](https://github.com/MCPJam/inspector/commit/b88005024c9776c5ce9d20f9cd4a49220fa7adc3) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The internal `@mcpjam/sdk/internal/mcp-surface` entry now names the eval tools `mcpjam mcp --evals` serves, and carries the `list_models` result projection MCPJam's MCP servers share.

- [#8353](https://github.com/MCPJam/inspector/pull/8353) [`97808c9`](https://github.com/MCPJam/inspector/commit/97808c9d2d3a497e6d212b6faf508ad36a50c7e9) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The internal `@mcpjam/sdk/internal/mcp-surface` hold list now holds the mock server tools and the directory submission tools while their betas last, so MCPJam's MCP servers stop listing them to every caller. No public API changes.

- [#8263](https://github.com/MCPJam/inspector/pull/8263) [`797928e`](https://github.com/MCPJam/inspector/commit/797928e504fa293138a42de5f086db732a5a0b79) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Adds `@mcpjam/sdk/internal/mcp-surface`, an internal entry with the tool annotations and beta hold list that MCPJam's MCP servers share. No public API changes.

- [#8321](https://github.com/MCPJam/inspector/pull/8321) [`78951ce`](https://github.com/MCPJam/inspector/commit/78951ce1cad3345efbc4361eca2f49d7444f03f3) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `open_mock_run` refuses a `platformRunId` longer than 200 characters once trimmed, before it sends the request, as the route does.

- [#8283](https://github.com/MCPJam/inspector/pull/8283) [`9bd8f52`](https://github.com/MCPJam/inspector/commit/9bd8f5204a757cca23a9a39e4821a267a79d5166) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `isPlatformApiError` now recognizes a `PlatformApiError` thrown from another SDK entry point. Each entry point bundles its own copy of the class, so `instanceof` alone missed errors that crossed between them. The internal `@mcpjam/sdk/internal/mcp-surface` entry also gains the result and error shaping that MCPJam's MCP servers share.

- [#8287](https://github.com/MCPJam/inspector/pull/8287) [`ea21df0`](https://github.com/MCPJam/inspector/commit/ea21df0b271174557c50a29efd3f07b68701c506) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Retire `modern-no-session-id` from the protocol score. Its replacement, `readiness-no-session-id`, sends a discovery request with a session ID and warns if a 2026-07-28 response echoes or mints an ID. Existing check selections run the replacement advice. The protocol scoring profile is now `2026-11-28.1`.

- [#8128](https://github.com/MCPJam/inspector/pull/8128) [`f65d822`](https://github.com/MCPJam/inspector/commit/f65d822d5916aefa7f62a082345ded1bde8b8821) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Detect MCP 2026 and 2025 servers automatically in `server probe` and `server doctor`, including OAuth challenges.

- [#8378](https://github.com/MCPJam/inspector/pull/8378) [`3323d81`](https://github.com/MCPJam/inspector/commit/3323d81cbb095f75c5b23b9925689642e6991850) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Retry state-only tool replies in the undeclared client capability check. Warn when the server completes the tool call without needing a client capability or keeps returning state until the retry limit.

- [#8249](https://github.com/MCPJam/inspector/pull/8249) [`5fccbb8`](https://github.com/MCPJam/inspector/commit/5fccbb8e0a032c130d7191271c27fe9bc1971ae5) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Unsupported Envelope Version (`modern-unsupported-version-error`) now reads the `-32022` error's `data` as the 2026-07-28 schema defines it: `supported` and `requested` are both required. It used to accept the list under `supportedVersions` and never read `requested`, so an error missing either member passed. The failure message names the member, and says so when the list is under `supportedVersions`. The check's details gain `requestedVersion`.

- [#8286](https://github.com/MCPJam/inspector/pull/8286) [`0458925`](https://github.com/MCPJam/inspector/commit/045892528696595c2238bb94a571a912c769a19c) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Fail the Functional SSE Streams check when a stream sends malformed JSON-RPC or the server sends the same message on multiple streams.

## 11.0.0

### Major Changes

- [#8233](https://github.com/MCPJam/inspector/pull/8233) [`34101ce`](https://github.com/MCPJam/inspector/commit/34101cedd5b46284b79d943889c9b1575fee3089) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A client's MCP Events delivery modes now come only from its saved setting (`mcpProfile.extensions["com.mcpjam/events"]`). Nothing saved, an unreadable setting, or a vendor harness (`agentLoop` or `harness`) means the client receives no events; the MCP Apps style no longer supplies a default.
  
  - Removed `HOST_STYLE_EVENT_DELIVERY_MODES`, `hostStyleEventDeliveryModes` and `clearEventsHostSetting`.
  - `resolveHostEventDeliveryModes` and `subscribableModes` change meaning: a host with nothing saved now resolves to no modes. `EventsSupportHost` drops `hostStyle` and gains `harness` and `agentLoop`.
  - The seed templates save their Events setting: MCPJam every mode, ChatGPT Work webhook, personal ChatGPT none.

### Minor Changes

- [#7693](https://github.com/MCPJam/inspector/pull/7693) [`fa672b5`](https://github.com/MCPJam/inspector/commit/fa672b513058a752f954058eb2b2d4a652e71a08) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - A check can record which library evaluator it was added from, as `evaluator: { id, version }` beside `role` and `severity`. Suite files accept it, and it does not change a check's criterion id, so a check added from the library shares its score history with the same check written by hand.
  
  `toolResultMatchesSchema` also accepts `schema: "declared"`, which checks each result's `structuredContent` against its tool's declared output schema. With complete evidence, it skips tool errors and results from tools without output schemas. It reports Not applicable when no in-scope result qualifies and no schema rejection was recorded.

- [#8234](https://github.com/MCPJam/inspector/pull/8234) [`4273d10`](https://github.com/MCPJam/inspector/commit/4273d10e1920ba995c219cd6d4852bac8a69b152) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A client's MCP Events delivery modes move from the bottom of the MCP Protocol tab to a new **Events** tab, which names each mode as the spec does (Poll, Push, Webhook, with their methods). Two status lines say whether the client receives events and whether the agent can subscribe from chat, with the fix when either can't; a client run by a vendor harness shows none, read-only, naming the harness. Refusals point to the client's Events tab, and `describeModeRefusal` and `describeNoSubscribableMode` take an optional harness name for a client that a vendor harness runs.

- [#8226](https://github.com/MCPJam/inspector/pull/8226) [`543c518`](https://github.com/MCPJam/inspector/commit/543c518d91e0c4032c917873a0f6276aca826e51) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Choose a project account for each MCP server in an eval run. Case selections take precedence, and run results record the account used by each case.
  
  Quick Run uses the case’s saved account choices and supports one-off selections. Update older Inspectors before running suites that use migrated shared accounts.
  
  Reruns and replays reuse the project accounts recorded for the cases they execute.

### Patch Changes

- [#8229](https://github.com/MCPJam/inspector/pull/8229) [`77e77a3`](https://github.com/MCPJam/inspector/commit/77e77a3f191b7d2fb3d2931966d4c6cfc23900a4) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A chat session's trace now names the MCP event that started each event turn: `GET /v1/chat-sessions/:id/trace`, `getChatSessionTrace` in the SDK, `get_chat_session_trace` and `mcpjam cloud sessions trace` return an `event` on that turn with its name, origin and when MCPJam received it, plus its id, the server's timestamp and the delivery mode when known. Trace destinations accept a new `event` source type that selects background trigger runs, which you can turn on or off in the destination settings, the v1 API, the SDK and the CLI, where `--source` works on `mcpjam cloud trace-destinations create` and `update`: `mcpjam cloud trace-destinations update --org <id> --destination <id> --source event`. `update --source` replaces the source list, so repeat each source to keep, for example `--source direct --source event`. Until background trigger runs export under their own source type, a server-side rollout, they still match `direct`. In the Inspector's trace timeline, the prompt row of a turn an event started reads `Event: <name>`, with a `Test` badge for a test event, and selecting it shows when the event occurred, when MCPJam received it and when the turn started, with the event's ids to copy. This holds for live Playground turns, reopened conversations, background trigger runs and Sessions detail.

- [#8256](https://github.com/MCPJam/inspector/pull/8256) [`46eacc6`](https://github.com/MCPJam/inspector/commit/46eacc6b008500fdb5368c49a9cb9fe0acf89762) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A path declared for a suite's grading box is refused when it's longer than 512 characters, as the platform already refuses it. Before, a suite file or settings write with such a path passed the SDK's check and failed on save.

- [#8247](https://github.com/MCPJam/inspector/pull/8247) [`11e5e37`](https://github.com/MCPJam/inspector/commit/11e5e3772043a5a64a6fb2cc810d871a78ed7be2) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Tool Output Schema Honored (`modern-tool-output-schema-conformant`) now runs on 2025-06-18 and 2025-11-25, not only on 2026-07-28. Those revisions state the same rule: "If an output schema is provided: Servers MUST provide structured results that conform to this schema." The check said "not applicable" there, so a tool whose result broke its own `outputSchema` was never caught. On the 2025 revisions it opens its own session, lists the tools, calls the ones named in `fixtures.toolCalls`, and closes the session. With no tool named it calls nothing: it is not applicable when no tool declares an `outputSchema`, and could not run (a setup gap, at no cost to the score) when one does. 2025-03-26 has no `outputSchema`, so the check stays not applicable there and sends nothing. The SDK exports `CHECK_FIRST_PROTOCOL_VERSION` and `checkRunsOnVersion` for a check whose rule is younger than its era. In the inspector, the check and its "Tool to check output" field now show on 2025-06-18, 2025-11-25 and Auto, and not on 2025-03-26.

- [#8220](https://github.com/MCPJam/inspector/pull/8220) [`45095d8`](https://github.com/MCPJam/inspector/commit/45095d847c2e827bb70b2b8da9128a712275be14) Thanks [@ZeHuari](https://github.com/ZeHuari)! - On a 2025 server, when the Ping check gets no answer in time, the protocol checks now treat the connection as lost: the checks that follow are skipped as "the server stopped responding" instead of carrying on with the same session. The Ping result says so.

- [#8223](https://github.com/MCPJam/inspector/pull/8223) [`029ed99`](https://github.com/MCPJam/inspector/commit/029ed9987817e305529fb01350466a1456c85172) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - `MCPClientManager.pingServer` now closes the connection when a `ping` gets no answer in time, as the 2025 revisions ask ("Timeouts SHOULD be treated as connection failures"). The timeout is still thrown, and the next call on that server opens a new connection. A caller's own abort, any other ping error, and the 2026-07-28 `server/discover` probe leave the connection as it is.

- [#7735](https://github.com/MCPJam/inspector/pull/7735) [`f819dde`](https://github.com/MCPJam/inspector/commit/f819dde111cd445dfc26429483f8cd091bd786cb) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - `PlatformEvalLlmTouchpointId` now includes `customJudges`, `metadataAttribution` and `suspectedCondition`, matching the touchpoints the backend lists in an eval run's disclosure.

- [#7886](https://github.com/MCPJam/inspector/pull/7886) [`98bf055`](https://github.com/MCPJam/inspector/commit/98bf055fc5c5de25dc7d285957fee7cd71ba4010) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Continue a Claude or ChatGPT reviewer rehearsal in your browser when the hosted browser cannot sign in. A project teammate can open the same submission and finish the reviewer checks.

- [#8260](https://github.com/MCPJam/inspector/pull/8260) [`9f7216b`](https://github.com/MCPJam/inspector/commit/9f7216b49d898d1567a6d8b33b41399eda1ab392) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `MCPClientManager` no longer sends a modern `tools/call` after the `tools/list` that reads the tool's schema times out, is cancelled, or loses its connection: `executeTool` throws that error instead, and so do `mrtrToolParamHeaders` and `mrtrToolParamHeadersAfterMismatch`. When the server answers that `tools/list` with a JSON-RPC error, `-32000` and `-32001` included, the call still goes out, as for any other lookup miss.

- [#8248](https://github.com/MCPJam/inspector/pull/8248) [`1a28a02`](https://github.com/MCPJam/inspector/commit/1a28a027b521715b8c9cbd752a79edf490c492e4) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Modern Client Handshake (`modern-client-handshake`) no longer fails a 2026-07-28 server that sends no `io.modelcontextprotocol/serverInfo`. The spec says servers SHOULD include it and types the field optional, so leaving it out breaks no MUST. A run against such a server went from failed to passed. The missing identity is now reported by a new piece of advice, Server Identity (`readiness-server-identity`, 2026-07-28 only), which costs no points. A malformed identity still fails Server Discover.
  
  On a 2026-07-28 pin, an internal error from `server/discover` or invalid required discovery fields now fail the discovery checks. Reports include the original JSON-RPC error when the server sends one.

- [#8219](https://github.com/MCPJam/inspector/pull/8219) [`645e65d`](https://github.com/MCPJam/inspector/commit/645e65da4b78085cf1fea57f73408c58ff531835) Thanks [@ZeHuari](https://github.com/ZeHuari)! - The three subscription checks now compare the filter the server acknowledged with the one they asked for. The check details list what the server left out (`notAcknowledged`) and what it confirmed without being asked (`acknowledgedNotRequested`). A server may honor only part of a request, so a difference never fails a check.

- [#8221](https://github.com/MCPJam/inspector/pull/8221) [`0bf2434`](https://github.com/MCPJam/inspector/commit/0bf2434830adb915f48481882590f725b44fb246) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - On the 2025-11-25 tasks wire, MCPJam now calls `tasks/result` when a task reports `input_required`, as the spec asks: in every Tasks conformance run, and in `mcpjam tasks watch` / `mcpjam tools call --task --task-watch`. With `--interactive` on a terminal the call stays open until the watch's deadline, so the server's question can be answered. The call is not made when the connection advertises an input capability nothing can answer (for example `--interactive --yes`), so such a watch still exits 6 and the task stays answerable. `driveTaskToTerminal` gains `inputRequiredResultWaitMs`, `skipInputRequiredResultCall` and an options argument for `getResult`, and `MCPClientManager` gains `getAdvertisedClientCapabilities`.

- [#8246](https://github.com/MCPJam/inspector/pull/8246) [`88e6a6f`](https://github.com/MCPJam/inspector/commit/88e6a6ff525889ece8a83568e16be351131ef861) Thanks [@ZeHuari](https://github.com/ZeHuari)! - On 2026-07-28, Invalid Method Error (`protocol-invalid-method-error`) now fails a server that answers an unknown method with `-32601` on an HTTP status other than 404. The spec asks for both: "it MUST respond with `404 Not Found` and a JSON-RPC error with code `-32601`". The check compared only the code, so `-32601` on HTTP 200 passed. The 2025 revisions name no status for an unknown method and are graded as before.
- Updated dependencies [[`fa672b5`](https://github.com/MCPJam/inspector/commit/fa672b513058a752f954058eb2b2d4a652e71a08), [`fa672b5`](https://github.com/MCPJam/inspector/commit/fa672b513058a752f954058eb2b2d4a652e71a08)]:
  - @mcpjam/evaluators@0.8.0

## 10.15.2

### Patch Changes

- [#8149](https://github.com/MCPJam/inspector/pull/8149) [`01b7dfe`](https://github.com/MCPJam/inspector/commit/01b7dfe046406fd873940a653de712242fdfab4c) Thanks [@moisonmaxime](https://github.com/moisonmaxime)! - A Platform API client built with a `launcher` now names that client on every request in an `x-mcpjam-client` header, used only for usage analytics. Launch headers are still sent only on calls that start a run.

- [#8101](https://github.com/MCPJam/inspector/pull/8101) [`4da1a6e`](https://github.com/MCPJam/inspector/commit/4da1a6e0d4326236b49e4e377a7f8126a1552c7e) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Removed the Multiple POST Streams protocol check (`server-accepts-multiple-post-streams`). The only rule behind it, "The client MAY remain connected to multiple SSE streams simultaneously", binds the client, so the check failed servers for a requirement the 2025 revisions do not state. The `mcp-protocol` profile is now `2026-11-25.1` and scores 43 checks. A config or `--check-id` list that still names the check runs its other checks; a list that names only this check is refused with the reason, before any suite of a `conformance run` starts. `REMOVED_MCP_CHECK_IDS` lists removed ids. Functional SSE Streams no longer fails a server for refusing one of its three concurrent POSTs: it grades only the streams that came back. When the server turns all three down it is not applicable, and when a request got no HTTP answer at all it could not run. Every verdict names the probe method.

- [#8191](https://github.com/MCPJam/inspector/pull/8191) [`a8c1bab`](https://github.com/MCPJam/inspector/commit/a8c1bab4b0c34ce6eb6ae566bec74798fd802482) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - On a 2025 server that hands an SSE answer to polling, the protocol checks now call the server back for the answer instead of grading an empty stream. Invalid Method Error no longer fails such a server, and Functional SSE Streams now grades the real answers.

- [#8100](https://github.com/MCPJam/inspector/pull/8100) [`9dfed7c`](https://github.com/MCPJam/inspector/commit/9dfed7ce2e702694cc70902a3fbd6eadd07ff6c9) Thanks [@ZeHuari](https://github.com/ZeHuari)! - The protocol checks that open their own 2025-era session now send `notifications/initialized` right after `initialize`, as a client must, before any other request. A server that refuses requests until that notification arrives used to be failed by Invalid Method Error for a refusal MCPJam caused. Notification POST Accepted grades the notification the handshake sent, so it still goes out once per session.
  
  The handshake now gives one verdict that every one of those checks reads. When `initialize` is answered with an error (a JSON-RPC error on HTTP 200 included), on another version, or the notification cannot be delivered, the checks that would send more requests on the session say "could not run" with the same reason instead of probing a session that is not ready. Only the notification Notification POST Accepted grades enters the wire record, so one bad answer to it is listed once. An `initialize` refused because the server does not speak the run's version is a setup gap for every one of those checks: no points lost, and the message names a version to run on.
  
  A 2026-era pinned run with no client check now asks the server once with `server/discover` before the raw checks. If the server refuses the pin (`-32022`, or a 2025 server's `400` with `-32000`), every selected check says "could not run" as a setup gap, the same as when the client connection is refused for the pin, and no raw probe is sent.

- [#8101](https://github.com/MCPJam/inspector/pull/8101) [`4da1a6e`](https://github.com/MCPJam/inspector/commit/4da1a6e0d4326236b49e4e377a7f8126a1552c7e) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Functional SSE Streams now passes a stream only when it carries the JSON-RPC response to its own request ("The SSE stream SHOULD eventually include a JSON-RPC response for the JSON-RPC request sent in the POST body"). A stream that only sent other events, such as a notification, or the response to another request, used to pass and now fails. Failures list the streams that never answered in `unansweredStreams`.

- [#8205](https://github.com/MCPJam/inspector/pull/8205) [`5e19df5`](https://github.com/MCPJam/inspector/commit/5e19df59333f12cf32f89c2a8c062559162df3ef) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Removed the Tasks checks `tasks-wire-resolvable` and `tasks-declaration-hygiene`. Both graded MCPJam's own client, not the server: the first passed whenever a protocol version was negotiated (even on a server with no tasks), and the second read only the requests MCPJam sent. Every Tasks run scored both, so a server with no tasks at all collected two passed checks. Their rules now run as client tests in CI. The `mcp-tasks` profile is now `2026-11-26.1` and scores 12 checks, and the `dispatch` category, which held only these two, is gone. A config or `--check-id` list that still names them runs its other checks, and a list that names only them is refused with the reason; the same goes for `--category dispatch`. `REMOVED_MCP_TASKS_CHECK_IDS` and `REMOVED_MCP_TASKS_CHECK_CATEGORIES` list them.

- [#8101](https://github.com/MCPJam/inspector/pull/8101) [`4da1a6e`](https://github.com/MCPJam/inspector/commit/4da1a6e0d4326236b49e4e377a7f8126a1552c7e) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Functional SSE Streams no longer sends `tools/list` to a 2025-era server that declared no tools. It sends the listing of a capability the server did declare, or a `ping` when it declared none. A server that answers an undeclared `tools/list` with an error status used to fail the check. When the probe is a ping answered as JSON, it reports "not applicable" instead of a pass.

## 10.15.1

### Patch Changes

- [#8166](https://github.com/MCPJam/inspector/pull/8166) [`82a6acb`](https://github.com/MCPJam/inspector/commit/82a6acb5ee5f5ad28d8c9e26e0991a1dbc29657e) Thanks [@sophiemarinavo](https://github.com/sophiemarinavo)! - OAuth conformance on 2026-07-28 now checks the authorization response's `iss` (RFC 9207) before the token request. A missing `iss` from a server that advertises `iss` support, or an `iss` that doesn't match the recorded issuer, now fails the run. A callback with no `state` is rejected when the run expected one.

## 10.15.0

### Minor Changes

- [#8148](https://github.com/MCPJam/inspector/pull/8148) [`0a552fd`](https://github.com/MCPJam/inspector/commit/0a552fd1d3d4fedd2e8800564bd41d898723fce3) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Progressive discovery accepts a valid early call to an eligible MCP tool when the host enables unloaded calls. The provider sees its definition after loading. New VS Code profiles require loading first.

### Patch Changes

- [#8151](https://github.com/MCPJam/inspector/pull/8151) [`dfc98e8`](https://github.com/MCPJam/inspector/commit/dfc98e832667b200a45237800782cc7789e035e2) Thanks [@chelojimenez](https://github.com/chelojimenez)! - On Node 26, MCP connections and conformance runs from the SDK, the CLI and the local Inspector use HTTP/1.1 by default, as they do on Node 24. Node 26's `fetch` switched to HTTP/2, where a request cancelled as it starts could crash the process about four seconds later with `socket idle timeout`, for example during a conformance run against a Python-SDK server. Other requests keep Node's default, and a `fetch` you pass in is used as given.

- [#8147](https://github.com/MCPJam/inspector/pull/8147) [`e3f78ba`](https://github.com/MCPJam/inspector/commit/e3f78bab5ef62f59b89193cad5ace843223a884a) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Evaluations keep pre-dispatch refusals in the trace and exclude them from executed calls and MCP errors. A retry that reaches the server counts on its own.
- Updated dependencies [[`e3f78ba`](https://github.com/MCPJam/inspector/commit/e3f78bab5ef62f59b89193cad5ace843223a884a)]:
  - @mcpjam/evaluators@0.7.1

## 10.14.0

### Minor Changes

- [#7761](https://github.com/MCPJam/inspector/pull/7761) [`f67b5cf`](https://github.com/MCPJam/inspector/commit/f67b5cf20e0e2e16c67d2deebdcbd8eac7d24c9c) Thanks [@moisonmaxime](https://github.com/moisonmaxime)! - Local eval results now count tool errors the same way MCPJam does. A failed tool call and an iteration error each write a score row (`platform:toolExecution`, `platform:iterationError`), and `test.accuracy()`, `result.aggregate.accuracy` and the uploaded `passed` all come from the same rows. An iteration whose tool call errored, even if the model retried and got the right answer, now fails locally too, unless the run sets `failOnToolError: false`, which makes both rows advisory.
  
  - Each case's evaluation config gains these two definitions, so comparing your first run on this version with an older run shows "evaluation config changed" once.
  - `promptsToEvalResult` and `PromptResult.toEvalResult` now upload score rows built from your `passed` value plus the two platform checks. Use the same `failOnToolError` for every call within one case: the backend rejects a case whose iterations report different evaluation configs.
  - Suite-file runs always apply the tool-error check.
  - A cancelled iteration never counts as a success in `successes`, `accuracy()` or the suite aggregate, even when its rows pass.
  - `runToEvalResults`, `suiteRunToEvalResults` and the reporter's run-based methods still apply `failOnToolError` to an iteration without platform rows, such as one produced by an older SDK. A current iteration's rows already carry the role its run set. When that check fails an older iteration whose score rows pass, the run's results upload without score rows, so no result reports a failure next to rows that derive a pass.
  - Deprecated: `finalizePassedForEval` (use `scoresPassed`).

- [#8137](https://github.com/MCPJam/inspector/pull/8137) [`1c4cd08`](https://github.com/MCPJam/inspector/commit/1c4cd08791c80ccab81e82be4e0f39336892fa44) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Use a custom callback URL for local MCP Events webhooks and request a ten-minute lifetime by default in Inspector and the CLI watch command.

- [#8102](https://github.com/MCPJam/inspector/pull/8102) [`754c1eb`](https://github.com/MCPJam/inspector/commit/754c1eb9d9d35a2fa46c50e6e9fb2b9302c8df01) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A host config can now record which part of a tool result its client shows the model: `modelVisibleMcpToolResults.structuredContent` is `"fallback"` (the text, or structuredContent when content is empty, as Claude Desktop does), `"preferred"` (structuredContent when present, as Claude Code and Codex CLI do) or `"both"`. When it is set, the model gets that part as plain text, never the result's `_meta`, and the raw result stays available to widgets and traces. Hosts without it, and every harness run, keep the projection they had.
  
  `EvalSuite.runWithClient` and other API callers now tell the server they understand the key, so clients that carry it reach this SDK intact; older SDKs are sent the config without it. Local `mcpjam test --host <id>` takes the catalog row's value too.

- [#8003](https://github.com/MCPJam/inspector/pull/8003) [`959c8a4`](https://github.com/MCPJam/inspector/commit/959c8a4d2d5bc75290b0f78a84e16b171d7ce8a2) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add Claude web and ChatGPT web as harness runtimes behind the `web-clients-enabled` flag. `HARNESS_IDS` accepts `claude-web` and `chatgpt-web`, the platform features add `web-clients`, and the inspector registers both runtimes, whose MCP calls reach a project's servers through the forwarding endpoint.

### Patch Changes

- [#8124](https://github.com/MCPJam/inspector/pull/8124) [`0e7864b`](https://github.com/MCPJam/inspector/commit/0e7864bae7f9b05009c841bb29b29948994e9f56) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Refresh the Events catalog when a Beta server acknowledges catalog change notifications and sends a change on the active subscription.

- [#8089](https://github.com/MCPJam/inspector/pull/8089) [`0ec2456`](https://github.com/MCPJam/inspector/commit/0ec2456f1ebd5dff92a212f5faaead6224196551) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Support MCP Events beta discovery, HTTP routing, error codes, and signed webhook delivery checks.

- [#8125](https://github.com/MCPJam/inspector/pull/8125) [`0f21475`](https://github.com/MCPJam/inspector/commit/0f214757b6824ea6b578fb4d5c6b265d35f02ad3) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Report the Events Beta contract in CLI conformance and Inspector capability details, with the draft and dated ChatGPT profiles available for legacy results.

- [#8123](https://github.com/MCPJam/inspector/pull/8123) [`e861290`](https://github.com/MCPJam/inspector/commit/e8612906c0711b0b5574265697b853e676901a1b) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Validate MCP Events Beta result envelopes and apply the negotiated wire contract to error handling and HTTP routing. Explicit CLI profiles select the corresponding wire behavior.

- [#8118](https://github.com/MCPJam/inspector/pull/8118) [`130ba3b`](https://github.com/MCPJam/inspector/commit/130ba3b6633559d020c88be4de186b60db46a786) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The Events tab says why the server ended a subscription (event type removed, schema changed, access revoked), shows when webhook delivery is suspended or throttled, says when a server can't replay, labels ending a subscription Unsubscribe, Stop polling or Close stream, and reads the event types again when the server sends `notifications/events/list_changed`. Hosted subscriptions now use MCPJam (built-in) and local ones use the active client, so the "Receive as" picker is gone. The SDK's browser entry exports `classifyEventsRpcError`.

- [#8107](https://github.com/MCPJam/inspector/pull/8107) [`2e34873`](https://github.com/MCPJam/inspector/commit/2e348730b4332c89437de124ac64e2e15ce59c5f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Allow Events unsubscribe to reuse known routing headers when the event catalog is unavailable, while refreshing and retrying once if the server rejects outdated headers.

- [#8116](https://github.com/MCPJam/inspector/pull/8116) [`8b5cf33`](https://github.com/MCPJam/inspector/commit/8b5cf33b1c36a946b3e65ecbf1e0d2fa95543436) Thanks [@nachocossio](https://github.com/nachocossio)! - Refresh short Events webhook grants at their midpoint. A grant of 60 s or less was refreshed about once a second, because the 60 s refresh lead covered the whole grant; the lead is now capped at half the remaining grant. Grants longer than 2 min keep the `max(60 s, 10%)` lead.

- [#8111](https://github.com/MCPJam/inspector/pull/8111) [`56978ba`](https://github.com/MCPJam/inspector/commit/56978bad16d8f78a738f893d9d0a865bdfd6fb28) Thanks [@nachocossio](https://github.com/nachocossio)! - Keep Events webhook refreshes before `refreshBefore`: a failed refresh is retried before the grant expires instead of after the backoff, and a grant shorter than 2 s is refreshed before it expires.

- [#8045](https://github.com/MCPJam/inspector/pull/8045) [`246569f`](https://github.com/MCPJam/inspector/commit/246569f7306f5ba92285b6a28127537d651d9f23) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Hosted MCP connections send a User-Agent again (`MCPJam/<version> (+https://mcpjam.com) MCP-Inspector/1.0`), so servers behind firewalls that block requests without one can connect.

- [#8048](https://github.com/MCPJam/inspector/pull/8048) [`d999931`](https://github.com/MCPJam/inspector/commit/d999931013b256ccfbe900fb9931bf62feb281ef) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - MCPJam now sends `MCPJam/<version> (+https://mcpjam.com) MCP-Inspector/1.0` as its User-Agent to MCP servers and OAuth servers, the same in the desktop app, `npx @mcpjam/inspector` and the hosted app. Local connections used to send `node`. A User-Agent set in a server's Headers still wins. The SDK adds `mcpjamUserAgent`, `getDefaultUserAgent` and `setDefaultUserAgent`.

- [#8103](https://github.com/MCPJam/inspector/pull/8103) [`d307cf0`](https://github.com/MCPJam/inspector/commit/d307cf054a3573b4dc0966b1aa81a8ef6a31e1bd) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The bundled host catalog now records which part of a tool result each measured client shows its model: Claude Desktop is `"fallback"`, Claude Code and Codex CLI are `"preferred"`. Local `mcpjam test --host claude-desktop` now sends the model the text Claude Desktop sends, without structuredContent or `_meta`.

- [#8091](https://github.com/MCPJam/inspector/pull/8091) [`e0491d8`](https://github.com/MCPJam/inspector/commit/e0491d8772cf6d9e8d07116c1243ad0667d62327) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - When a modern (2026-07-28) server refuses a tool call with `-32020` (HeaderMismatch), the client now lists the tools again, rebuilds the `Mcp-Param-*` headers from the fresh `x-mcp-header` marks, and sends the call once more, as the spec says a client SHOULD. This covers the multi-round-trip (MRTR) path, which every inspector tool call takes, and the hosted resume step. Before, these calls failed with the `-32020`. The client does not send again when header mirroring is turned off (`mirrorToolParamHeaders: false`), when the caller set its own `Mcp-Param-*` header, or when the fresh list gives the same headers. `MCPClientManager.mrtrToolParamHeadersAfterMismatch` gives surfaces that send a step themselves the same decision.

- [#8074](https://github.com/MCPJam/inspector/pull/8074) [`6f02fab`](https://github.com/MCPJam/inspector/commit/6f02fabd70c148b997140d293d4ec4e129203d61) Thanks [@ZeHuari](https://github.com/ZeHuari)! - An unpinned HTTP connection no longer falls back to the older HTTP+SSE transport after the server answers with the modern "protocol version not supported" error (`-32022`). That error identifies a modern server. When the server lists a 2025 version, the client retries once with the 2025 handshake and connects. Otherwise it fails with a message that names what the server offers, in place of the old combined "Streamable HTTP error … SSE error … (405)". A server that never sent that error still gets the SSE fallback. `ModernProtocolVersionRefused` is exported for callers that want to catch it.
  
  In hosted mode that failure now reads "The MCP server doesn't support an MCP protocol version this client speaks", with the versions the server offers, and it is classified as an unsupported protocol version, not as an unknown internal error.

- [#8082](https://github.com/MCPJam/inspector/pull/8082) [`4d36415`](https://github.com/MCPJam/inspector/commit/4d364153e3243292a28967ba57af98d746e54481) Thanks [@ZeHuari](https://github.com/ZeHuari)! - A protocol run pinned to a version the server does not speak now stops instead of failing the server for it.
  
  - When the MCP connection is refused because the server does not support the pinned version, every selected check shows "could not run" with one message naming the version to run instead. The raw checks and the advice probes do not run.
  - When the server answers `initialize` with a version MCPJam speaks but the run does not use (for example a run pinned to 2025-11-25 against a server that only speaks 2025-06-18), the five checks that open their own 2025-era session stop after `initialize`: Invalid Method Error, Multiple POST Streams, Functional SSE Streams, Notification POST Accepted and GET Opens SSE Or Returns 405. They used to go on sending the run's version, and the server's 400 failed them.
  - These "could not run" rows count like a missing login: they cost no points, and the run stays incomplete.
  - The DELETE that closes the session, and the one behind the Explicit Session Termination advice, now carry the version the server answered with. That advice is no longer given when the server answered with another version, so a 400 to the pinned version is not blamed on the server.
- Updated dependencies [[`f67b5cf`](https://github.com/MCPJam/inspector/commit/f67b5cf20e0e2e16c67d2deebdcbd8eac7d24c9c), [`2f2f828`](https://github.com/MCPJam/inspector/commit/2f2f8288b76a843d0b9120667cbb946bbc99a162)]:
  - @mcpjam/evaluators@0.7.0

## 10.13.0

### Minor Changes

- [#7987](https://github.com/MCPJam/inspector/pull/7987) [`159a5a6`](https://github.com/MCPJam/inspector/commit/159a5a6765a5cd0e4e42075a4333ed14eecaf005) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add `MCPClientManager.ensureManagedClient(serverId)`, which waits for a connection the manager queued at construction before handing over the server's client. Reading `getManagedClient` right after building a manager with servers can find the connect still running.

### Patch Changes

- [#8039](https://github.com/MCPJam/inspector/pull/8039) [`f310b2a`](https://github.com/MCPJam/inspector/commit/f310b2a6cc59680d5c24ff2f195a353318e121dd) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - MCPJam's client now refuses to call a tool as a task on a 2025-11-25 server that did not declare `tasks.requests.tools.call`, instead of sending a call the spec forbids. It throws `MCPTasksWireError`, which the hosted Inspector already reports as a 400 `TASKS_UNSUPPORTED`.

- [#8043](https://github.com/MCPJam/inspector/pull/8043) [`92ec2f3`](https://github.com/MCPJam/inspector/commit/92ec2f34a6d96ad595dc9561bbab5fd845a51a77) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - MCPJam's client now refuses to call a tool as a task on a 2025-11-25 server when the tool has no `taskSupport`, or has it set to `forbidden`, instead of sending a call the spec forbids. It throws `MCPTasksWireError`, and `mcpjam tools call --task` reports it as `TASKS_UNSUPPORTED`.

- [#8033](https://github.com/MCPJam/inspector/pull/8033) [`27f1868`](https://github.com/MCPJam/inspector/commit/27f1868fa980b58f40195692774b06840d2675ce) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Two conformance results that could never go wrong now report what they actually saw.
  
  - The tool-order advice asks the server for its tool list a second time instead of reading the cached copy. On a 2026-07-28 server that sends `ttlMs`, it used to compare the list with itself and never warned. It also stays silent when a tool was added or removed between the two listings: the spec asks for a stable order only while the set of tools is unchanged.
  - Tool Output Schema Honored no longer passes a result whose output schema is written in a JSON Schema dialect other than 2020-12 or draft-07. Those results were never validated. The check now shows as "Not run" and names the tool and the dialect.

- [#8070](https://github.com/MCPJam/inspector/pull/8070) [`ec1d83a`](https://github.com/MCPJam/inspector/commit/ec1d83ab20fe099feaf35ff910d7f3f70115a79e) Thanks [@ZeHuari](https://github.com/ZeHuari)! - The 2026-07-28 protocol checks that send their own named request now write `Mcp-Name` the way a client must: plain ASCII as it is, and Base64-encoded when the name is not plain ASCII or looks like the `=?base64?…?=` marker. A server with such a tool, resource or prompt used to refuse the request, and the check behind it could not run.

- [#8087](https://github.com/MCPJam/inspector/pull/8087) [`075294c`](https://github.com/MCPJam/inspector/commit/075294cfee570ea7381cbdcb0e9be8e9df66ee72) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Two hand-built requests in the 2025-era protocol checks now carry the `MCP-Protocol-Version` header, which 2025-06-18 and later require on every request after `initialize`: the fake-method request that Invalid Method Error sends, and the DELETE that closes the session after the transport checks. A server that checks this header strictly could refuse those requests and fail Invalid Method Error for it.

- [#8069](https://github.com/MCPJam/inspector/pull/8069) [`b235a4e`](https://github.com/MCPJam/inspector/commit/b235a4ea65734df075400927bf2201cbd35d8f5a) Thanks [@ZeHuari](https://github.com/ZeHuari)! - The protocol checks that open their own 2025-era session stop when the server answers `initialize` with a protocol version MCPJam does not support. They used to keep sending requests on that session and could report the checks as passed. Invalid Method Error, Multiple POST Streams, Functional SSE Streams, Notification POST Accepted and GET Stream Or 405 now show "could not run" with the version the server picked.

- [#8073](https://github.com/MCPJam/inspector/pull/8073) [`bfbdc71`](https://github.com/MCPJam/inspector/commit/bfbdc718115a29465d7af1db807b8520735ef840) Thanks [@ZeHuari](https://github.com/ZeHuari)! - The 2026-07-28 protocol checks that call a tool by hand now send the `Mcp-Param-*` headers the tool asks for with `x-mcp-header`, and retry once after a fresh `tools/list` when the server answers `-32020`. A probe tool with such an argument used to be refused on every call: Undeclared Client Capability then failed the server for it, and Tool Output Schema Honored, Logs Require A Log Level and the log-level advice could not run.

- [#8038](https://github.com/MCPJam/inspector/pull/8038) [`730b122`](https://github.com/MCPJam/inspector/commit/730b122632df63605a2acc0aac0df1547e4c676b) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Tasks checks no longer call a tool as a task on a 2025-11-25 server that did not declare `tasks.requests.tools.call`. The spec forbids that call, whatever the tool's own `taskSupport` says. The three checks that need a task (Result Type Discipline, TTL And Poll Interval Shapes, and Completed Task Carries Its Result) now show as not applicable instead of failing or not running.

- [#8041](https://github.com/MCPJam/inspector/pull/8041) [`a994412`](https://github.com/MCPJam/inspector/commit/a994412a8d49c0ab4268522b1575374c6b7d0b40) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Tasks checks no longer call the picked tool as a task on a 2025-11-25 server when that tool has no `taskSupport`, or has it set to `forbidden`. The spec forbids that call. The three checks that need a task now show as could not run, and the message names the tools that can run as a task.

- [#8046](https://github.com/MCPJam/inspector/pull/8046) [`cc679b7`](https://github.com/MCPJam/inspector/commit/cc679b7edeaaa4342fe6537a6bcccc9ab38ac1a1) Thanks [@ZeHuari](https://github.com/ZeHuari)! - The tool-order advice now runs only on 2026-07-28. The deterministic-order SHOULD is new in that revision, so a run on 2025-11-25 or older no longer shows it or lists the tools a second time.

## 10.12.0

### Minor Changes

- [#7964](https://github.com/MCPJam/inspector/pull/7964) [`afa4639`](https://github.com/MCPJam/inspector/commit/afa46392e1c68761cc10abd931ff8a0cc5705ca8) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `list_eval_suite_runs` now answers "what was the latest eval run in this project" in one call. `suite` is optional: without it, the listing reads the suite holding the project's most recent run, so the first item is the newest run in the project. Before, a call without a suite was refused as invalid input. And when none of the listed runs has finished, the result adds `latestFinishedRun`, the newest run of that suite that has, or `null` when none of its last 25 runs has. A run still in progress has no verdict, so before this a caller asking about the latest result learned only that it was pending. Naming a suite works as before.

- [#7229](https://github.com/MCPJam/inspector/pull/7229) [`80bdccd`](https://github.com/MCPJam/inspector/commit/80bdccd3b75b169520b26e22b0a40f50bd15ad12) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Local eval reports in HTML and JUnit now show each iteration's tool calls with their arguments, tokens, scorer results and duration for every case, including cases that passed. Before, they showed only each case's verdict. HTML lists this under "Iteration evidence", one collapsed section per case below the summary. JUnit puts it in each test case's `<system-out>`. Long values are cut with a note: tool arguments after 2,000 characters in HTML and 500 in JUnit, scorer reasons and errors after 1,000, and tool calls after 25 per iteration. The JSON report and the terminal summary are unchanged. This applies to `mcpjam test --reporter html|junit-xml` and to `renderStructuredRunHtml` / `renderStructuredRunJUnitXml` for an `eval-local-run` report.

- [#7888](https://github.com/MCPJam/inspector/pull/7888) [`e24282e`](https://github.com/MCPJam/inspector/commit/e24282ee4239399ca1d3051f7a10121a916f978e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Move the CLI's start-or-attach logic for a local Inspector into `@mcpjam/sdk/internal/inspector`, an internal, Node-only entry, so `@mcpjam/inspector`'s launcher can share it. The CLI behaves as before.

- [#7818](https://github.com/MCPJam/inspector/pull/7818) [`6d1460c`](https://github.com/MCPJam/inspector/commit/6d1460c75db44f987e7eeef89429d1f76833b233) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Export the server feature model behind MCPJam's server canvas: the feature catalog and its evaluator, conformance check maps and intrusiveness levels, a frame classifier with feature observation on `MCPClientManager`, and a Server Card probe. Also export `gradeMCPApps`, `discoverAuthorizationMetadata`, `readServerSkillCatalog` and `readServerEventTypes`, and let `collectConnectedServerDoctorState` list without reading skill files and stop when a signal fires.

### Patch Changes

- [#7957](https://github.com/MCPJam/inspector/pull/7957) [`ea544a2`](https://github.com/MCPJam/inspector/commit/ea544a260c29e9bff759129901eec01d2b7735f5) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `diagnose_server` returns a diagnosis instead of failing when hosted MCPJam won't connect to a saved server: a plain `http://` URL, a stdio command, or no URL. The report fails the connection check, gives the reason and the next step, and skips the other checks. The descriptions of `list_server_tools`, `call_server_tool` and `list_server_resources` now say that a saved server's tools, such as a documentation server's search, are how it does work, and that `call_server_tool` runs one.

- [#7866](https://github.com/MCPJam/inspector/pull/7866) [`1c68c79`](https://github.com/MCPJam/inspector/commit/1c68c79bc0a78eac2d5d62865be54fcd18df6a72) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Flag explicit directions to call an unlisted snake_case tool before or after another call in Claude directory readiness.

- [#7868](https://github.com/MCPJam/inspector/pull/7868) [`3377de6`](https://github.com/MCPJam/inspector/commit/3377de6c5b43233a29526c00a77853dd251806bd) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Detect empty and HTML fallback responses when checking the OpenAI domain challenge.

## 10.11.0

### Minor Changes

- [#7793](https://github.com/MCPJam/inspector/pull/7793) [`44d9cd0`](https://github.com/MCPJam/inspector/commit/44d9cd0c3a2e9b811fc382d8c8ad289e729c250a) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Agents and scripts can run an eval run's analysis the way the run page does. `request_eval_run_insights`, `cancel_eval_run_insights` and `build_eval_run_findings` (MCP), `mcpjam cloud eval request-insights`, `cancel-insights` and `build-findings` (CLI), and `DELETE …/eval-runs/:runId/insights` and `POST …/eval-runs/:runId/findings/build` (REST) are new. `POST …/eval-runs/:runId/insights` and the SDK's `requestEvalRunInsights` now start the findings analysis the app runs instead of the older per-tool analysis; read the result from the run's `insights.currentFindings`, or on MCP, from `insights.findings` when `currentFindingsSameAsFindings` is `true`. Because the findings analysis explains a run's findings, such a request now answers 409 on a run whose findings are not built yet or are being rebuilt, where it used to start the older analysis; build them first with `build_eval_run_findings` or `mcpjam cloud eval build-findings`. The run page no longer shows "Waiting for analysis…" on a run whose findings analysis finished.

- [#7850](https://github.com/MCPJam/inspector/pull/7850) [`0ce9aa9`](https://github.com/MCPJam/inspector/commit/0ce9aa91f500b753b3cb2d10ce243782ae15e247) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Eval runs read through the API now include `accounts`: the account each server used, whether it was personal or the project's, when its token was stored and by whom, when it expires, and whose it was. An account's email is included only when you may see it: a project account's for every project member, a personal account's only for the person who started the run, which for an API key is the key's owner. In human output, `mcpjam eval status`, `eval run --wait` and `eval rerun --wait` print one line per server naming those accounts.

### Patch Changes

- [#7831](https://github.com/MCPJam/inspector/pull/7831) [`6dcdaf2`](https://github.com/MCPJam/inspector/commit/6dcdaf2a41b06bef3f169266a80d15f950c9f648) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Accept the required JSON-RPC resource-not-found error without requiring HTTP 200. Clarify that modern logging is deprecated without implying support for the removed logging/setLevel method.

## 10.10.0

### Minor Changes

- [#7737](https://github.com/MCPJam/inspector/pull/7737) [`688d1a6`](https://github.com/MCPJam/inspector/commit/688d1a61de8b6b4549cd51d421bb7076d66a5fde) Thanks [@chelojimenez](https://github.com/chelojimenez)! - New clients from the Claude Code, Codex CLI, Cursor CLI and GitHub Copilot CLI templates start with Tool Approval on and present their CLI's own MCP handshake (client name, version and capabilities). Where a turn doesn't forward, MCPJam's client shows the server that same identity. A GitHub Copilot CLI client's handshake no longer keeps it from native forwarding where that opens. A new OpenCode template appears for organizations with OpenCode enabled. Saved clients keep their settings.

- [#7717](https://github.com/MCPJam/inspector/pull/7717) [`3608bcb`](https://github.com/MCPJam/inspector/commit/3608bcbc27405010c2c0277d72378b220746256e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Eval trace llm spans now carry `cost` for their one provider call: the dollars the provider reported to the runner, such as OpenRouter's `usage.cost`, recorded as runner-reported (`source: "runner_reported"`), not provider-reported, because MCPJam cannot verify them; or "unavailable" with a reason when the provider reported none. The evidence marks its usage as runner-supplied and the call as customer-funded. The runner holds no rates, so it never estimates; MCPJam prices runner usage on its own side.

- [#7708](https://github.com/MCPJam/inspector/pull/7708) [`7c6b4a8`](https://github.com/MCPJam/inspector/commit/7c6b4a8c5e9ed74863cc364a35cfa4247e9179dc) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add `parseModelCallCostEvidence` and `toModelCallCostEvidence`. The parser reads per-call cost evidence from a stream finish, a stored span or a usage row and returns undefined for anything incoherent, such as an unavailable result that carries an amount, a complete one without it, or an amount with no known source, so a malformed value shows as no cost rather than a wrong number. `toModelCallCostEvidence` attaches the usage, usage source and funding a priced call was computed from.

- [#7692](https://github.com/MCPJam/inspector/pull/7692) [`50fb31b`](https://github.com/MCPJam/inspector/commit/50fb31b0527fd38536b338b64858ee7103d7d1e6) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add per-call model cost helpers. `normalizeModelUsage` turns one request's AI SDK usage into separate uncached-input, cache-read, cache-write, output and reasoning counts, and `extractReportedProviderCost` reads the dollar amount the Vercel AI Gateway or OpenRouter returned. `priceModelCall` prices the request from that amount or from a supplied rate, including context tiers, cache retention and web searches; a part it cannot price makes the result partial or unavailable instead of $0. `aggregateModelCallCosts` sums calls into a known subtotal with coverage counts. The helpers are pure and available from both `@mcpjam/sdk` and `@mcpjam/sdk/browser`.

- [#7716](https://github.com/MCPJam/inspector/pull/7716) [`16febc2`](https://github.com/MCPJam/inspector/commit/16febc248956424f3ea52b89c881ed4f74354ee4) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Export `parseModelRates`, which reads a rate card from a public price row, an organization rate or a local override. It returns undefined unless the card is in US dollars with input and output rates, and drops invalid optional rates so the tokens they would price count as unpriced rather than free.

### Patch Changes

- [#7780](https://github.com/MCPJam/inspector/pull/7780) [`bdb43eb`](https://github.com/MCPJam/inspector/commit/bdb43ebc9b39f673dd338fcf031f84177dc99422) Thanks [@chelojimenez](https://github.com/chelojimenez)! - OAuth conformance no longer reports a server that requires sign-in as not applicable when the server is already signed in. The suite now ignores an `Authorization` custom header, because it signs in for itself, and a challenge the run already saw is no longer undone by a later 200.

- [#7773](https://github.com/MCPJam/inspector/pull/7773) [`5951e1f`](https://github.com/MCPJam/inspector/commit/5951e1fb3b798112489bbe15fc3c0a7046d6425d) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Grade saved ChatGPT rehearsal answers, including partial submissions, without treating unimported package fields as evidence.

- [#7779](https://github.com/MCPJam/inspector/pull/7779) [`63a867a`](https://github.com/MCPJam/inspector/commit/63a867a2f33ee0d500be013f2c352af145d1971f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Grade ChatGPT rehearsal listing and review metadata from the selected plugin package, track package changes, and explain the evidence needed for remaining checks. Distinguish a verified reviewer organization from a verified account identity.

- [#7743](https://github.com/MCPJam/inspector/pull/7743) [`a666251`](https://github.com/MCPJam/inspector/commit/a666251e8ad15291f904822e9fa9b2eb0765214d) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Reviewer sign-in fails closed. An attempt whose identity check was asked for but could not be made (the tool erred, its result lacked the field, or the reviewer's session failed) now fails instead of passing as unverified; only a submission that names no identity tool passes unverified. The sign-in stage passes only when MCPJam's callback carries a code, not when the page changes after the password.

- [#7775](https://github.com/MCPJam/inspector/pull/7775) [`83da846`](https://github.com/MCPJam/inspector/commit/83da8465814bfff00666a811a5af610902f6f00b) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Recover rejected shared-account tokens on initial connections, preserve actionable run errors, and protect shared and uploaded account tokens from remote plaintext transport.

## 10.9.0

### Minor Changes

- [#7681](https://github.com/MCPJam/inspector/pull/7681) [`19560e5`](https://github.com/MCPJam/inspector/commit/19560e5e0620b591303cc58f071e9e8e5c92bb02) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Anonymous SDK telemetry now records how runs end. `EvalTest.run`, `runSuiteFile` and `runServerDoctor` each send one `sdk_run_completed` event when they finish, with which of them ran, the outcome (`passed`, `failed`, `errored` or `aborted`), the duration, the iteration count when there is one, and whether it ran in CI. `runSuiteFile` sends one event per call, not one per case. `runEventsConformance` now sends `conformance_run_triggered` like the other conformance runners, and that event now carries the suite family and whether it was a single test or a suite. All SDK events now include the SDK version. No event carries server URLs, tool names, prompts, results or error messages, and `DO_NOT_TRACK=1` or `MCPJAM_TELEMETRY_DISABLED=1` turns them all off.

### Patch Changes

- [#7706](https://github.com/MCPJam/inspector/pull/7706) [`2e9b7ca`](https://github.com/MCPJam/inspector/commit/2e9b7cad1ba77b4895498f60592115945514a932) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Readiness: each reviewer sign-in stage opens its own stored screenshot, or says why it has none (a credential was typed on the page, or no picture was taken). The "Approximated" label is gone; earlier attempts' recordings still play.

## 10.8.0

### Minor Changes

- [#7499](https://github.com/MCPJam/inspector/pull/7499) [`ba613a0`](https://github.com/MCPJam/inspector/commit/ba613a0231cc5d5ec2f4151836debfbd033014b3) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The plugin parser's `openai-compatible` profile accepts what the ChatGPT portal accepts: a plugin zipped inside one top-level folder, and a name with uppercase letters or `_`. A ZIP with files beside that folder, or with two folders that each hold a manifest, is refused with the portal's code and message. The ChatGPT readiness reader now finds the plugin the same way, so a package with a root `plugin.json` no longer grades as having no manifest. It reports the portal's codes for a missing manifest and for `name`, including the portal's 64-character limit.

- [#7591](https://github.com/MCPJam/inspector/pull/7591) [`b034795`](https://github.com/MCPJam/inspector/commit/b034795f05dadc1e4dbfc6a99ff10f789c44569e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - ChatGPT's plugin submission is now a directory flow. `CHATGPT_PLUGIN_FLOW` (`getDirectoryFlow("chatgpt-plugin")`) describes the portal's stages: the ZIP upload, the "Metadata & Skills" and "MCPs" tabs, "Review information", "Submit for review" with its six attestations, and publishing. It places every OpenAI readiness check on them. Fields the package manages carry `managedBy: "package"` and a `packagePath`, and `validateDirectoryAnswerInput` refuses a person's write to one in the portal's words, while a package import passes `{ origin: "imported" }`. The reviewer's password is a `secret` field that holds a project secret's name, never the password; given the project's `savedSecrets`, `validateDirectoryAnswers` and `placeDirectoryResults` report `secretUnset` when that secret has no value. Also new: the `rows` control, `requiredWith`, placements for a family of ids (`prefix.*`) and `directoryPlacementOf`.
  
  The OpenAI engine no longer fails `openai.domain.challenge-served` on a 404 before the portal has issued a verification token: without a token the check is not evaluated and names the next step. The three UI checks whose evidence no run gathers (`openai.ui.csp-exact`, `openai.ui.output-schema` and `openai.ui.useful-without-ui`) say so, and `directoryVerdict` lists them apart instead of waiting on them. `collectZipArchiveObservations` reads encryption flags from the archive's central directory, so a valid package uploaded as a ZIP can reach a ready package lane.

- [#7512](https://github.com/MCPJam/inspector/pull/7512) [`0b5e7b4`](https://github.com/MCPJam/inspector/commit/0b5e7b4a70375613996685e8d24222426c7d8eee) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The ChatGPT readiness engine carries the plugin portal's 269 submission error codes as data (`OPENAI_PORTAL_CODES`), each with the portal's message, severity, stage, and the field or file it names. `validateOpenAIPortalDocument` checks a plugin manifest, a skill's front matter or `agents/openai.yaml`, `.mcp.json` or `.app.json` against the codes' presence, type, length, pattern, value and count rules. Each portal issue now has a `portalCode` when the portal lists one for its rule, and findings from checks that grade a single portal rule have `details.portalCode`, so a result can be matched to the portal's own message.

- [#7612](https://github.com/MCPJam/inspector/pull/7612) [`f823a35`](https://github.com/MCPJam/inspector/commit/f823a358e646be03150cf5affec3de8b74097f5e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A ChatGPT plugin submission names the stored plugin it submits. Submission reads carry `pluginId`, `pluginVersionId` and `attempt`. `updateDirectorySubmission` and `update_directory_submission` set `plugin` (`{ pluginId?, pluginVersionId? }`, or `null` to clear it) and `attempt` under the same revision guard as answers. `startDirectorySubmissionRun` and `start_directory_submission_run` take `pluginVersionId`, which a ChatGPT plugin submission's run requires: the run grades that version's package beside the saved server. `PlatformReadinessRun.pluginVersionId` names the version a run graded.

- [#7515](https://github.com/MCPJam/inspector/pull/7515) [`3b80a51`](https://github.com/MCPJam/inspector/commit/3b80a51118fdc96e75e0d91b1e77936a22ddc5ee) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Every step of Claude's connector form is graded from a submission's answers. Five new checks: `claude.submission.use-cases` (one to three use cases, each with its example prompt, and the prerequisites), `claude.submission.company` (company name, an https website, contact name and email), `claude.submission.authentication` (the requirement and the OAuth client are answered), `claude.submission.data-handling` (API ownership, personal health data and sponsored content are answered and confirmed rather than left at the portal's default) and `claude.submission.test-instructions` (test setup instructions when users sign in, from Claude's review criteria). `claude.submission.attestations` also asks for the seven acknowledgments to be confirmed and lists the ones not ticked, and `claude.submission.declared-auth-mode` holds the Authentication answers against the server's sign-in when the run saw it. A problem the portal refuses is reported in its words; a rule that is MCPJam's own says so. Every Claude check has exactly one placement on the connector flow, naming the answers it reads and what it needs, and a choice field whose options were never captured (Categories) carries `freeEntry: true`.
  
  `directoryVerdict(findings, { checkGate, path })` decides a run under a submission's gate. By default every violated `required` or `runtime-blocker` check fails the run; `warnOnly` takes a check out and `failOn` adds any check. A gated check with no current verdict (not evaluated, blocked, stale or never reported) makes the run `incomplete`. Checks the path cannot evaluate (the intrusive probes on the hosted path, and the RFC 8707 resource check without a recorded OAuth sign-in) are listed in `notCheckedOnPath` with the reason and stay out of the default gate. It is exported from `@mcpjam/sdk` and `@mcpjam/sdk/browser`. The `status` that `gradeClaudeReadiness` reports is unchanged.
  
  Claude citations point at the current pages under `https://claude.com/docs/connectors/building/`; the directory overview and the verification page have their own URLs. Pages read on 2026-11-13 carry that date as their `snapshotDate` and `revision`, and `CLAUDE_POLICY_SNAPSHOT_DATE` is 2026-11-13; `isPolicyCorpusVerified()` counts only the sync script's hashes. OpenAI's guidelines citation moves from the `app-guidelines` page to `plugin-guidelines`.

- [#7506](https://github.com/MCPJam/inspector/pull/7506) [`65b66b0`](https://github.com/MCPJam/inspector/commit/65b66b0c79f3a8fe2c3df53e0f2836b55626a5e6) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A Claude readiness run against a server it cannot use now keeps every result that needs no server. `gatherClaudeReadinessEvidence` records `serverFailure` (`unreachable` when nothing at the connector URL answered, `connection` when the server refused the MCP session), and `gradeClaudeReadiness` gives each check that needed the server the reason "blocked: …" with the failure, instead of grading an unanswered request as the server's defect. An unreachable server no longer makes a run `not-ready`, its summary names the failure, and model observations about a server the run never read are not published. `placeDirectoryResults` shows a finding whose reason starts with "blocked: " as blocked.
  
  Three new Claude checks: `claude.submission.access-matches-annotations` compares the Use cases read/write answer with the tools' `readOnlyHint` annotations; `claude.submission.declarations-confirmed` lists declarations still at the portal's default, imported, reset or unanswered (MCPJam's own check, not the portal's); and `claude.scan.cross-tool-direction-candidates` proposes sentences in tool and parameter descriptions that tell Claude to call another tool, as a heuristic that never fails a lane. `unconfirmedDeclarations(flow, answers)` is exported from `@mcpjam/sdk` and `@mcpjam/sdk/browser`.

- [#7592](https://github.com/MCPJam/inspector/pull/7592) [`154e908`](https://github.com/MCPJam/inspector/commit/154e9088a82dc06b54c700e3c540259fd573c3ba) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Directory readiness gains the SDK half of the decision scan, off by default. `DIRECTORY_DECISION_QUESTIONS` mirrors the backend's question catalog: `claude.decision.cross-tool-direction`, `openai.decision.fair-play`, `openai.decision.secret-seeking` and `both.decision.annotation-matches-behaviour`, each with its verdicts (the violation first) and the inputs it reads. `findDecisionCandidates(directory, { tools, instructions, listing })` proposes the text a decision model should judge, `selectDecisionItems` builds the request (only the inputs each question reads, unique keys, likeliest violations first, at most 24 questions), and `gradeDecisionAnswers` keeps a verdict only when its quote occurs verbatim in the candidate's text, counting the rest as dropped. A violation at or above the confidence threshold is violated; an `unsure` answer, or any answer below the threshold, is inconclusive and never a pass. Each question becomes one finding with its citation and each candidate's field, quote, verdict and confidence.
  
  Claude and OpenAI runs now report these checks in every run (`decisionScan` on the run's input carries the request, the answers and the threshold), placed on Claude's Compliance and Tools steps and ChatGPT's MCPs step. Until a confidence threshold is set they are not evaluated, say why, and `directoryVerdict` lists them apart instead of waiting on them. `directoryVerdict` also counts a gated check whose evidence is inconclusive as undetermined rather than passed.

- [#7615](https://github.com/MCPJam/inspector/pull/7615) [`c8c4d47`](https://github.com/MCPJam/inspector/commit/c8c4d47141ee0374ca83ae89a8356414026cd5ab) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A directory flow's pairs field can set `grow: true`, so its rows show as they fill, one empty row at a time up to `maxRows`. The reviewer fixtures field (`DIRECTORY_REVIEWER_FIXTURE_PAIRS`, on both flows) grows. A portal's own fixed rows, such as Claude's three use cases, still all show.

- [#7615](https://github.com/MCPJam/inspector/pull/7615) [`c8c4d47`](https://github.com/MCPJam/inspector/commit/c8c4d47141ee0374ca83ae89a8356414026cd5ab) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A Claude connector submission whose authentication answer is "None" has no reviewer account, so the checks that need one (the reviewer identity and fixtures, and the authentication checks a reviewer's sign-in would show) report that they do not apply, with that reason, instead of asking for a reviewer sign-in. `directoryDeclaresNoSignIn(answers)` reads the answer, and `holdToReviewerAccount` takes it as `noSignIn`. Any other answer, and every ChatGPT plugin submission, keeps holding those checks to the reviewer account.

- [#7614](https://github.com/MCPJam/inspector/pull/7614) [`f931660`](https://github.com/MCPJam/inspector/commit/f931660d31852593c13f6da396867c65c104d3e6) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Directory readiness checks a submission's reviewer path. Both flows' reviewer sections gain an identity tool, its fixed JSON arguments, the expected reviewer and organization with a JSON path to each, and fixtures (a resource and the read-only tool call that finds it): `reviewer.*` on the ChatGPT flow and `testLaunch.*` on the Claude flow, read with `directoryReviewerStep` and `directoryReviewerSpec`. Three checks report on both directories: `both.reviewer.identity` (verified, wrong account, wrong tenant, or unverified with the reason), `both.reviewer.fixtures` (a missing resource is named with the cases it blocks) and `both.auth.client-signatures` (discovery requested again as a browser and a common HTTP library; a refusal keeps its status and the first 2,000 characters of its body).
  
  `gradeClaudeReadiness` and `gradeOpenAIReadiness` take `reviewerPath` and `clientSignatures`. A check whose placement needs the reviewer runs on the reviewer account only: on a run without one, `holdToReviewerAccount` blocks it with the reason and withdraws any verdict it reached. Reviewer checks with no verdict leave the default gate unless `failOn` names them. From the root entry, `gatherDirectoryReviewerPath`, `checkDirectoryReviewerIdentity`, `lookupDirectoryReviewerFixtures` and `probeDirectoryClientSignatures` gather that evidence; a tool is called only when the listing marks it `readOnlyHint: true`, not destructive, with its required arguments fixed.

- [#7612](https://github.com/MCPJam/inspector/pull/7612) [`f823a35`](https://github.com/MCPJam/inspector/commit/f823a358e646be03150cf5affec3de8b74097f5e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `update_directory_submission` takes `checkGate` (`{ failOn?, warnOnly? }`, or `null` to restore the directory's blocking checks), saved under the same revision guard as an answer, and a gate on its own is a change worth saving. `get_directory_submission_results` returns `verdict`: the run judged with `directoryVerdict` under the submission's gate on the hosted path, decided from each finding's full details before they are left out of the result. `PlatformDirectorySubmission`, `PlatformDirectorySubmissionResults` and `PlatformDirectorySubmissionUpdateBody` carry `checkGate`, and `updateDirectorySubmission` sends it.

- [#7615](https://github.com/MCPJam/inspector/pull/7615) [`c8c4d47`](https://github.com/MCPJam/inspector/commit/c8c4d47141ee0374ca83ae89a8356414026cd5ab) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A directory submission's test cases live in an eval suite, and the API and the platform client now reach it. `getDirectorySubmissionEvals` reads the suite the submission links to, the eval run that last ran its cases, and each case's result in that run: how it was graded (assertions, a judge, both or neither), whether the judge's verdict counts or is advisory, its threshold, and the client that ran it. `setDirectorySubmissionEvals` links or unlinks the suite and the run at the revision you read; a stale revision is refused with `409` naming the current one. `importDirectorySubmissionTestCases` copies the review test cases a ChatGPT plugin package declares into the linked suite, and importing the same version again writes nothing. `exportDirectorySubmissionTestCases` returns the suite's cases as the `successful` and `gracefulFailure` lists of `{prompt, expectation}` that ChatGPT's form takes, as a file whose `content` is its exact bytes; Claude's directory takes no test cases, so a Claude submission is refused.

- [#7615](https://github.com/MCPJam/inspector/pull/7615) [`c8c4d47`](https://github.com/MCPJam/inspector/commit/c8c4d47141ee0374ca83ae89a8356414026cd5ab) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Four platform operations work on the eval suite that holds a directory submission's test cases. `getDirectorySubmissionEvalsOperation` reads the linked suite and run with each case's result; `setDirectorySubmissionEvalsOperation` links or unlinks them, reading the current revision when none is given and deriving a replay key from the change; `importDirectorySubmissionTestCasesOperation` imports a ChatGPT plugin package's review test cases into the suite; and `exportDirectorySubmissionTestCasesOperation` returns the cases in the shape ChatGPT's form takes. The `directory-readiness` feature gates the link and the import; the reads stay open. They follow the test plan operations in `ALL_OPERATIONS`.

- [#7502](https://github.com/MCPJam/inspector/pull/7502) [`b794d09`](https://github.com/MCPJam/inspector/commit/b794d09803a334de0111c543a5dbd8916e16cbbb) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Claude's "Submit an MCP connector" form is now available as data: `DIRECTORY_FLOWS`, `getDirectoryFlow` and `CLAUDE_CONNECTOR_FLOW` describe its ten steps with the portal's labels, defaults and error lines, and say where each Claude readiness check belongs. `validateDirectoryAnswers` and `validateDirectoryAnswerInput` check a submission's answers the way the portal does, `withDirectoryFlowDefaults` and `directoryFieldWordingRevision` help store them, and `placeDirectoryResults` puts a run's findings on the portal's steps with an evidence status (established, inconclusive, stale, not tested or blocked). All of these are also exported from `@mcpjam/sdk/browser`.
  
  `gradeClaudeReadiness` accepts `submissionAnswers` and grades the listing, link and acknowledgment checks with the portal's rules; `claudeSubmissionEvidenceFromAnswers` returns what it reads. The screenshot checks report not applicable for a connector submission. `CLAUDE_SUBMISSION_LIMITS.oneLinerMaxLength` is 200, as the portal counts it, and a submission profile's tagline may be that long; `taglineMaxLength` now matches it and is deprecated. The submission profile (`submissionProfile`, `parseClaudeSubmissionProfile`, `claudeSubmissionProfileSchema` and their types) keeps working and is deprecated in favor of submission answers.

- [#7613](https://github.com/MCPJam/inspector/pull/7613) [`7b337d9`](https://github.com/MCPJam/inspector/commit/7b337d954b8e4e217dace0131872789c088a7350) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Eight platform operations pick a directory submission up from its id. `getDirectorySubmissionHandoffOperation` reads the handoff summary and is the first call when resuming from a link; `listDirectorySubmissionFindingsOperation` pages through every finding by status, step or lane; `getDirectorySubmissionFindingOperation` reads one check with its evidence; `exportDirectorySubmissionOperation` returns the pack's exact bytes as JSON or Markdown; and `listDirectorySubmissionEventsOperation` lists what was recorded. `recordDirectorySubmissionStatusOperation`, `recordDirectorySubmissionSnapshotOperation` and `importDirectoryFindingOperation` record a status, the server revision a copy of the catalog holds, and what the directory said, as `reported` unless the caller says it `observed` it; the `directory-readiness` feature gates these three, and the reads stay open. They follow the submission operations in `ALL_OPERATIONS`. The handoff's next actions can now point at a blocker's evidence, at the failing checks past the first ten, and at the export once only a person's steps in the portal are left.

- [#7516](https://github.com/MCPJam/inspector/pull/7516) [`ae217ef`](https://github.com/MCPJam/inspector/commit/ae217ef03805175a666ac3abc81ee0bb30398ab5) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Nine platform operations rehearse a directory submission: `listDirectoryFlowsOperation` and `getDirectoryFlowOperation` read a directory's form (or one step of it), `createDirectorySubmissionOperation`, `listDirectorySubmissionsOperation`, `getDirectorySubmissionOperation`, `updateDirectorySubmissionOperation` and `deleteDirectorySubmissionOperation` keep the answers for a saved server, and `startDirectorySubmissionRunOperation` and `getDirectorySubmissionResultsOperation` grade them and read the findings by the portal's steps. They are in `ALL_OPERATIONS`, after the readiness run operations. `update_directory_submission` reads the current revision when `expectedRevision` is omitted, and derives an idempotency key from the change and the revision when none is given, so retrying the same change at the same revision is answered from the first write instead of refused. The new `directory-readiness` platform feature gates creating, editing and running a submission; reads and the delete stay open. The readiness run operations now say in their descriptions that the feature is in beta.

- [#7615](https://github.com/MCPJam/inspector/pull/7615) [`c8c4d47`](https://github.com/MCPJam/inspector/commit/c8c4d47141ee0374ca83ae89a8356414026cd5ab) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `summarizeDirectoryToolTests` takes `account: null` for tests run with no account, on a server that needs no sign-in. A call record without an account was made with none: it reads as stale once tests run as a reviewer account, and a record made as a reviewer account reads as stale when tests run with none. Leaving `account` out still compares no accounts.

- [#7614](https://github.com/MCPJam/inspector/pull/7614) [`f931660`](https://github.com/MCPJam/inspector/commit/f931660d31852593c13f6da396867c65c104d3e6) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A directory submission's test plan can be read, drafted and saved through the API and the platform client. `getDirectorySubmissionTestPlan` reads the current plan or a kept revision, with its issues against the server's stored tool list. `draftDirectorySubmissionTestPlan` drafts a plan that runs every tool in that list, and saves nothing. `saveDirectorySubmissionTestPlan` saves a plan as the next revision at the revision you read: a stale revision is refused with `409` naming the current one, and a plan over a limit is refused with its issues. `PlatformReadinessRun.testPlanRevision` names the revision a run executes.
  
  `getDirectorySubmissionToolTests` reads what a run's plan calls showed, tool by tool: a finished run's own summary from its report (`source: "report"`, with how the sweep ended in `sweep`), or the calls recorded so far while it runs (`source: "ledger"`). Valid-input and negative cases are counted apart, calls that may have changed data and never finished are named in `inDoubt`, and cleanup calls are listed apart. `directoryTestPlanSchema` checks a plan's shape, and `summarizeDirectoryToolTests` now takes `tools` as optional, to grade calls as they were made when the listing they were made against is not at hand.

- [#7615](https://github.com/MCPJam/inspector/pull/7615) [`c8c4d47`](https://github.com/MCPJam/inspector/commit/c8c4d47141ee0374ca83ae89a8356414026cd5ab) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `getDirectorySubmissionToolTests` now returns `drafting` when a run drafted arguments: the arguments MCPJam's broker proposed for the plan's cases that had none, the cases it left undrafted and why, how many drafts it dropped, and how many cases it did not send. They are proposals only. The run sent none of them, and they reach the plan only when someone accepts them into a new revision. `PlatformDirectoryTestArgumentDrafting`, `PlatformDirectoryTestArgumentDraft` and `PlatformDirectoryTestArgumentUndecided` describe them.
  
  On the Readiness page, the run button names the saved test plan revision a run starts with, and starting the run authorizes that revision's calls. With no saved plan, a run calls none of the server's tools. A run start that names a revision for a submission with no saved plan now says so, where it answered "Readiness run not found".

- [#7614](https://github.com/MCPJam/inspector/pull/7614) [`f931660`](https://github.com/MCPJam/inspector/commit/f931660d31852593c13f6da396867c65c104d3e6) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Four platform operations work on a directory submission's test plan, the calls its runs may make on the submission's server. `getDirectorySubmissionTestPlanOperation` reads the saved plan or a kept revision, with what keeps it from running; `draftDirectorySubmissionTestPlanOperation` drafts a plan that calls every tool the server lists and saves nothing; `saveDirectorySubmissionTestPlanOperation` saves a plan at the revision you read, which it requires, so a plan saved since is never overwritten; and `getDirectorySubmissionToolTestsOperation` reads what a run's calls showed, tool by tool, valid input apart from expected refusals, with the calls that may have changed data named. By default it lists the tools that need attention, without call records; `status` and `tool` narrow it. `startDirectorySubmissionRunOperation` takes `testPlanRevision`, which starts a run that makes the plan's calls and is never filled in for the caller. The `directory-readiness` feature gates the save; the reads stay open. They follow the submission operations in `ALL_OPERATIONS`.

- [#7612](https://github.com/MCPJam/inspector/pull/7612) [`f823a35`](https://github.com/MCPJam/inspector/commit/f823a358e646be03150cf5affec3de8b74097f5e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A readiness run can now execute a directory submission's saved test plan. `startDirectorySubmissionRun` takes `testPlanRevision`, the saved plan revision the run executes; naming it authorizes the plan's calls, and a revision that is no longer current is refused with the current one. `dialToolCall` takes the dot paths a test plan captures from a creating call's `structuredContent` and returns only those values, as `captured`; nothing else of a tool's result is kept. `summarizeDirectoryToolTests` blocks a case whose fixture's creating call passed but returned no value for it, and says which value and which case.

- [#7522](https://github.com/MCPJam/inspector/pull/7522) [`0242f32`](https://github.com/MCPJam/inspector/commit/0242f32274aecff9416b464befd9aa891f40f064) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Directory test plans are now available as data. `draftDirectoryTestPlan` turns a server's tool list into a plan that runs every tool, in the default order `orderDirectoryTestCases` gives: cases that create fixtures, then reads, then other writes, then destructive calls, with open-world calls after closed-world ones in each group. It reads each tool's read-only, destructive and open-world annotations with MCP's defaults (`directoryToolEffect`). A plan names its fixtures, the writes each tool may make, a budget and its cleanup, and any tool can be excluded with a reason. `validateDirectoryTestPlan` lists what keeps an edited plan from being authorized: a tool left out, an exclusion without a reason, a destructive case before other cases, a write with no fixture scope, a plan that treats a tool as safer than its annotations say, a fixture used before it is created or never cleaned up, and plans too large to store.
  
  `summarizeDirectoryToolTests` reports each tool's outcome from its recorded calls: valid input succeeded, expected refusal, unexpected failure, ambiguous, setup blocked, excluded, untested or stale. Valid-input and negative cases are counted apart: a negative case passes when the tool refuses as planned and never counts as valid-input coverage. A write that started and did not finish is reported as ambiguous and `resumeDirectoryTestCall` never sends it again. `classifyDirectoryTestCall` maps a tool call's evidence to a ledger phase and outcome, `directoryTestCaseDigest` fingerprints what a result depends on, and each call record names the client that ran it. All of these are also exported from `@mcpjam/sdk/browser`.

- [#6811](https://github.com/MCPJam/inspector/pull/6811) [`f1d0fcc`](https://github.com/MCPJam/inspector/commit/f1d0fcc281341a0b1f157185824a677ff2a50c82) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Add `PlatformEvalFindingsView` and its problem, explanation and option types. An eval run's `unifiedFindings.findingsView` lists one problem per recorded observation, with the explanations and options the backend checked against it.

- [#7625](https://github.com/MCPJam/inspector/pull/7625) [`eeff3ad`](https://github.com/MCPJam/inspector/commit/eeff3adcc5d70313cf1d14cb04540477284044c1) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `HttpServerConfig.credentialHeaderNames` names a server's own credential headers; the HTTP exchange log redacts their values as it does `Authorization`, `Cookie` and `X-API-Key`, and `wrapFetchForHttpLogging` takes the same list. A server config with `credentialSource: "mcpjam-backend"` is never written into a replay config.
  
  The local Inspector keeps OAuth tokens the MCPJam backend delivers inside its own process. The server list returns only the config fields the app reads, so a refreshed token no longer reaches the browser; eval runs no longer upload these tokens in replay configs; logs, error reports and server analytics replace them even without a `Bearer` prefix; and a token is sent only to the origins it was issued for, so a reconnect after a server moved to another origin asks you to sign in again. A server signed in with a project-shared or uploaded test account can't be published through a tunnel. The local server also answers only requests addressed to one of its own hosts (`MCPJAM_ALLOWED_HOSTS` adds more), accepts `?_token=` only on its event streams, and a production build no longer accepts the Vite and Electron dev servers as origins.

- [#7619](https://github.com/MCPJam/inspector/pull/7619) [`b63da4f`](https://github.com/MCPJam/inspector/commit/b63da4f8dff80b3794dba1e157f082c32b7ac6d9) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Open saved directory submissions from shared links and finish paused reviewer sign-ins in a browser.

- [#7588](https://github.com/MCPJam/inspector/pull/7588) [`244e202`](https://github.com/MCPJam/inspector/commit/244e2029a071368f0e196758f6b3bcd7c5899f17) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Claude connector answers: a new check, `claude.submission.other-answers`, reports every review-page issue no other check owns (such as a blank server URL or an answer to a field the flow no longer has), so each issue is reported exactly once. `listing.name` is held to 100 characters. A confirmation made under wording that has since changed no longer counts as standing behind a declaration. A placed result that read a changed answer is `stale` whether it was established or inconclusive, and a placement with `readsConfirmation: true` also goes stale when only an answer's origin changed. The Authentication answers are compared with the server only on conclusive evidence: a `none` answer fails when a tool call made without sign-in is refused, and a server error is not read as agreement. `claude.auth.prm-discoverable` stays violated for a challenge pointing at another origin even when no metadata request was answered. `directoryVerdict` accepts `blocking`, the directory's blocking check ids, and counts one the run never reported as unknown unless `warnOnly` names it.
  
  OpenAI: `openaiPolicySource` accepts `app-guidelines` again as a deprecated alias of `plugin-guidelines`. The portal-code validators read versions as semver.org 2.0.0 does, refuse an HTTPS URL whose authority is only a port, refuse a line break in the plugin's short description, and no longer let a stopped field hide a sibling key that contains a dot. `openaiIssuePortalCode` matches no inherited name such as `toString`.

- [#7524](https://github.com/MCPJam/inspector/pull/7524) [`96ef89b`](https://github.com/MCPJam/inspector/commit/96ef89bd682d1ea61b9a74cc62972259d4c43daa) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A hosted readiness run whose server-side node stopped can now be resumed by the person who started it. `PlatformApiClient.resumeReadinessRun` and `resumeReadinessRunOperation` (`resume_readiness_run`, in `ALL_OPERATIONS` after `cancel_readiness_run`) run it again with the caller's credentials and return the run's receipt. Run reads carry `resumable: true` while a run waits to be resumed. The operation is available under the `conformance` or `directory-readiness` feature.

- [#7622](https://github.com/MCPJam/inspector/pull/7622) [`1eb4096`](https://github.com/MCPJam/inspector/commit/1eb409648853f572f3b3e5835743f0ada0eebd98) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Accept wrapped plugin archives consistently and run their files from the selected plugin root.

- [#7612](https://github.com/MCPJam/inspector/pull/7612) [`f823a35`](https://github.com/MCPJam/inspector/commit/f823a358e646be03150cf5affec3de8b74097f5e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `PlatformApiClient` reads and writes a directory submission's reviewer sign-in attempts: `createDirectoryReviewerAttempt` (secret names and plain fields only; returns the attempt and the readiness run that signs in), `listDirectoryReviewerAttempts`, `getDirectoryReviewerAttempt`, `resumeDirectoryReviewerAttempt` and `cancelDirectoryReviewerAttempt`, with the `PlatformReviewerAttempt` types. `startDirectorySubmissionRun` takes an optional `reviewerAttemptId` for a run to work on a running attempt.

- [#7612](https://github.com/MCPJam/inspector/pull/7612) [`f823a35`](https://github.com/MCPJam/inspector/commit/f823a358e646be03150cf5affec3de8b74097f5e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Five platform operations drive a reviewer sign-in for a directory submission: `createReviewerAttemptOperation`, `listReviewerAttemptsOperation`, `getReviewerAttemptOperation`, `resumeReviewerAttemptOperation` and `cancelReviewerAttemptOperation`, in `ALL_OPERATIONS` after the directory submission operations. Their inputs take project secret names only and refuse any field they do not name. The `directory-readiness` feature gates starting and resuming; reading and cancelling stay open.

### Patch Changes

- [#7540](https://github.com/MCPJam/inspector/pull/7540) [`cd25a7f`](https://github.com/MCPJam/inspector/commit/cd25a7f4aeb3396f7d92d6d41847405e690d1257) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Grokbot now shows MCP Apps widgets, and its MCP Apps features read as not yet tested instead of not supported. Compare has a new `io.modelcontextprotocol/ui` row, first in the MCP Apps section, that shows which clients show MCP Apps widgets. MCP Protocol is now the first section in Compare, and the client version row shows the client's name with its version. The built-in MCPJam client now turns on Skills over MCP in the SDK too.

- [#7486](https://github.com/MCPJam/inspector/pull/7486) [`243628c`](https://github.com/MCPJam/inspector/commit/243628c01e24a9f61bafb9ea50361f913157c26d) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Mid-session sign-in fixes from release QA:
  
  - Resources and Prompts no longer show the raw 401 error under the Connect card.
  - When the selected client ignores a 401 sign-in request (for example, a custom client set to pass it through), Tools, Resources and Prompts now show the call as failed, with the server's reason. Before, the call showed only a note.
  - After the sign-in redirect reloads the page, a Compare pane shows "Loading saved configuration…" until the models load, instead of briefly saying its saved model is unavailable.
  - The Claude readiness finding for a 401 without a `WWW-Authenticate` header no longer adds a note about `isError` results. That note now appears only when the server answered with a 200 `isError` result.

- [#7626](https://github.com/MCPJam/inspector/pull/7626) [`03865c3`](https://github.com/MCPJam/inspector/commit/03865c36e8031f2524a8f64945907cc5e4a4fc61) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Shared sign-ins and API-uploaded accounts work in the local app (`npx @mcpjam/inspector` and the desktop app). A shared server connects as the project's account once a project admin turns on **Allow local runs** in the server's sharing settings; sharing a server from the dialog now says that members' local apps receive the accounts' access tokens, and turns local runs on with it. An account uploaded to your own server reaches only your local app. Local connects show the backend's refusal and its next step (for example, ask an admin to allow local runs) instead of retrying a refresh that cannot succeed, and the app no longer offers **Reveal tokens** for shared or uploaded accounts. The CLI and SDK descriptions of `server-accounts` uploads say the same.

- [#7612](https://github.com/MCPJam/inspector/pull/7612) [`f823a35`](https://github.com/MCPJam/inspector/commit/f823a358e646be03150cf5affec3de8b74097f5e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `gatherOpenAIReadinessEvidence` now keeps the server's `instructions` from `initialize` as `instructions` on the evidence, since the model reads them too, and `packageSelfDescription(pkg)` is exported: what a plugin package says about itself (its manifest description, interface name and short description, and skill descriptions) as `{ field, text }` entries. Together they are the text a ChatGPT run's decision questions read besides its tools.

- [#7621](https://github.com/MCPJam/inspector/pull/7621) [`bb2ead8`](https://github.com/MCPJam/inspector/commit/bb2ead864f88e952db762351fa389dd2deda7d0d) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Require destructive test cases and cleanup to name permitted test fixtures.

## 10.7.0

### Minor Changes

- [#7479](https://github.com/MCPJam/inspector/pull/7479) [`8c541e8`](https://github.com/MCPJam/inspector/commit/8c541e815e75ff771e0140fa7ab3f9e5a99ddb76) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Eight new built-in clients from the November probes: ChatGPT Desktop, ChatGPT Work, ChatGPT Work Desktop, Claude Code Desktop, Claude Code Web, Codex CLI, Muse and Grokbot. Each has a host template, a client style and a bundled catalog row. Codex CLI runs on the Codex harness and sits behind the same rollout flag as Codex.

### Patch Changes

- [#7485](https://github.com/MCPJam/inspector/pull/7485) [`13b5fba`](https://github.com/MCPJam/inspector/commit/13b5fba0c451c16923b0c832a01e81f3e77d73d4) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The chat sessions API now refuses a client that runs a vendor's agent loop instead of answering on MCPJam's emulated engine under that client's name. Use the client in the Playground, or choose a different client.

- [#7437](https://github.com/MCPJam/inspector/pull/7437) [`a0b5a68`](https://github.com/MCPJam/inspector/commit/a0b5a680307967fa1329245cbf938c4db7b81ba7) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The built-in host catalog matches the November probes. ChatGPT supports `downloadFile`, ChatGPT and Codex grant clipboard write and no longer load cdn.jsdelivr, unpkg or esm.sh without declaring them, Claude Desktop sends `toolInfo` and 12px safe-area insets, and Copilot, Cursor and Slack run Apps in a same-origin iframe. Host versions move to Codex 26.1103.60933, Cursor 3.29.9, Gemini ADK 2.14.0 and Claude Code 2.1.312.

- [#7478](https://github.com/MCPJam/inspector/pull/7478) [`fff6ee6`](https://github.com/MCPJam/inspector/commit/fff6ee6e0a46dcfd999d433c7f63f67ec55af345) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The built-in VS Code client now turns on Skills over MCP and runs MCP Apps in a same-origin frame, as the latest VS Code probe measured.

## 10.6.0

### Minor Changes

- [#7417](https://github.com/MCPJam/inspector/pull/7417) [`53163b1`](https://github.com/MCPJam/inspector/commit/53163b1852e2e6e56958af6d7dd5301f223ff8b1) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The SDK manages a saved server's accounts. It adds `listServerAccounts`, `getServerAccount`, `uploadServerAccountTokens`, `updateServerAccount` and `deleteServerAccount` with matching operations, each addressing an account by id or name, and none returns a token. `uploadServerAccountTokens` answers `created: true` when the upload made the account and `created: false` when it replaced the token of an existing one. Listing, reading and deleting accounts are tools on the hosted MCP server, and a turn of `POST /projects/{projectId}/agent` can list and read them. Uploading a token and updating an account are not tools: a token in a tool argument reaches the model before anyone approves the call, and the default decides which account a run with no saved account choice signs in as.

### Patch Changes

- [#7386](https://github.com/MCPJam/inspector/pull/7386) [`626d8a9`](https://github.com/MCPJam/inspector/commit/626d8a95fafe523ad6a85e0037cf3bc087ad654e) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Claude Haiku 5.5 is selectable with your own Anthropic key, and the SDK sends it to Anthropic as `claude-haiku-5-5`.

- [#7397](https://github.com/MCPJam/inspector/pull/7397) [`f4c57f5`](https://github.com/MCPJam/inspector/commit/f4c57f565f5ea849683b91af8986edf7c2c5c274) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Claude clients with plugin extensions list global Apps the way Claude does: the sidebar lists an App only when its tool is visible to the model, lists no quick actions, and lists but won't open a tool whose name has two underscores or dots in a row (or a dot next to an underscore), with a Logs entry naming the characters. A global App that can't go full screen opens inline at the top of a new chat instead of full screen. Claude on the web now turns on Sidebar Apps by default; Claude Desktop keeps it off. ChatGPT, Codex and every other client behave as before. `@mcpjam/widget-react` adds the `onFixedDisplayModeUnsupported` renderer prop, which lets a host take back an App that leaves out the display mode the host fixed.

- [#7400](https://github.com/MCPJam/inspector/pull/7400) [`6c52eb3`](https://github.com/MCPJam/inspector/commit/6c52eb3d9d2e3916e77cdf410ac5f9da9b371269) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Claude and Claude Desktop client styles now allow an MCP App's declared `frameDomains`, following Claude's embedded-sites docs, so an App can show its own site in an iframe. The bundled host catalog fallback is regenerated to match.

- [#7399](https://github.com/MCPJam/inspector/pull/7399) [`54fb168`](https://github.com/MCPJam/inspector/commit/54fb168737bb9923b645aca7194af82f4b684f29) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The GitHub Copilot CLI host template no longer pins MCPJam's client identity, the 2025-11-25 protocol or a 10 second request timeout, and it lists App-only tools as the CLI does. Its MCP connections now match the CLI's own handshake, so its calls can pass through to your server unchanged.

- [#7386](https://github.com/MCPJam/inspector/pull/7386) [`626d8a9`](https://github.com/MCPJam/inspector/commit/626d8a95fafe523ad6a85e0037cf3bc087ad654e) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Host templates now default to current, cheap models. Gemini uses `google/gemini-3.8-flash` (it named `google/gemini-3-pro`, which MCPJam does not serve). Claude, Claude Desktop, Cursor, VS Code, AgentCore, Cline and Notion use `anthropic/claude-haiku-5.5`. ChatGPT, Copilot, Copilot CLI, Goose, Slack, n8n and Perplexity use `openai/gpt-6-luna`. Mistral uses `mistralai/mistral-small-2603`.

- [#7370](https://github.com/MCPJam/inspector/pull/7370) [`af0f51a`](https://github.com/MCPJam/inspector/commit/af0f51a72522a9778d25b29e9e2bf5585276c322) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Match host template tool discovery defaults to Claude, Claude Code, Cursor, Codex, Copilot CLI, and VS Code.

## 10.5.0

### Minor Changes

- [#7389](https://github.com/MCPJam/inspector/pull/7389) [`0da2838`](https://github.com/MCPJam/inspector/commit/0da283805afa76779e3ff97c64fe7c87f8379e7d) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Claude and Claude Desktop clients with plugin extensions show MCP Apps the way Claude does: an App starts in the chat and, once its tool call returns without an error, moves to the side panel if its `ui://` resource sets `_meta.ui.preferredDisplayMode: "fullscreen"`. An App that supports only full screen opens in the side panel with an Open App card in the chat. These clients start with only the Display modes extension on, and a client's `pluginExtensions.behavior` setting can choose ChatGPT's or Claude's rules field by field. ChatGPT, Codex and every other client behave as before. In `@mcpjam/widget-react`, the `displayBehavior` surface setting replaces `openAIDisplayModes`.

- [#7297](https://github.com/MCPJam/inspector/pull/7297) [`a988978`](https://github.com/MCPJam/inspector/commit/a98897845dfe23c9e977c6b4d063d797cd49b95b) Thanks [@chelojimenez](https://github.com/chelojimenez)! - HTTP connections can set `versionNegotiation: "legacy-first"` in place of automatic negotiation. It opens with the 2025 `initialize` handshake and moves to `server/discover` at 2026-07-28 only when the server refuses that handshake with a `-32022` error listing 2026-07-28, which is how the Cursor CLI negotiates. Any other refusal fails the connection, and a `mcpProtocolVersion` pin still takes precedence. Client profiles set it as `mcpProfile.versionNegotiation`, and the Cursor CLI template and its bundled catalog row now use it.

- [#7377](https://github.com/MCPJam/inspector/pull/7377) [`43ae3b7`](https://github.com/MCPJam/inspector/commit/43ae3b7b8fe3b4cd14fbca7cfb8ff22ef1ca9fea) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `HostRunner`, `EvalSuite.runWithClient` and `mcpjam test --host` now apply a host's Progressive tools setting the way hosted runs do. On starts the model with `search_mcp_tools` and `load_mcp_tools` and loads only the tools it needs. A saved client or host template left on Auto (unset) does the same once it has 30 tools or about 10k tokens of tool definitions; a host built in code that leaves the setting unset still sends every tool. Off sends every tool. `runWithClient` no longer refuses clients set to On. While discovery is on, a call to a tool the model has not loaded never runs and is left out of `toolsCalled()`. Before this, `HostRunner` sent every tool even when the setting was on, while results reported discovery as enabled.

- [#7381](https://github.com/MCPJam/inspector/pull/7381) [`670d139`](https://github.com/MCPJam/inspector/commit/670d139fbe25127602bd52ece7eedeea70f81316) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A saved server's revision history is readable outside the History tab. The API serves `GET /projects/{projectId}/servers/{serverId}/revisions`, `.../revisions/{revisionNumber}` and `.../revisions/{revisionNumber}/diff`, the SDK adds `listServerRevisions`, `getServerRevision` and `diffServerRevisions` with matching operations, and the CLI adds `cloud projects servers revisions`, `revision` and `revision-diff`. The same three are tools on the hosted MCP server and in Playground chat. A diff returns each changed tool's old and new definition and each changed server info field's values. These read stored data, so they work for stdio servers too.

### Patch Changes

- [#7296](https://github.com/MCPJam/inspector/pull/7296) [`294ec59`](https://github.com/MCPJam/inspector/commit/294ec59b45c4a62e878d829aae748bfdc6faf4fb) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The Cursor CLI template and its bundled catalog row no longer filter App-only tools or pin a capability claim, client identity or protocol version, and their request timeout is 300 seconds instead of 10, so Cursor's own 60-second limit applies. Each of these settings kept a Cursor CLI client's MCP traffic off pass-through forwarding. The catalog row records the measured Cursor CLI handshake as probe evidence instead.

- [#7329](https://github.com/MCPJam/inspector/pull/7329) [`2594df7`](https://github.com/MCPJam/inspector/commit/2594df7a6e5c90f4c6791ec728a4ee3404b63894) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Chat on a custom provider connection now runs with a saved reasoning effort instead of being refused: the effort is left out and a notice says so. A local-runtime organization connection also works when a stdio server or the local browser is selected, the hosted Inspector checks every request to a custom provider's base URL against its egress rules, and an organization that denies credential export can still use local-runtime connections in the hosted app. An Azure OpenAI base URL is now read as a resource only from its hostname, so a resource-shaped string elsewhere in the URL can't redirect the key.

- [#7365](https://github.com/MCPJam/inspector/pull/7365) [`46c1756`](https://github.com/MCPJam/inspector/commit/46c1756dea67ca77d2e01082ed13b588e829458c) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Tool calls, resource reads and prompts now work on a server whose saved URL redirects to its endpoint, such as `https://mcp.excalidraw.com/` answering `308 → /mcp`. Since 3.17.0 they failed with "Error POSTing to endpoint (HTTP 308)" even though the server connected and listed fine, which also stopped MCP Apps from rendering. A redirect to a different origin, or a 301/302 that would turn the call into a GET, is still refused, and the error now names the URL to use instead.

- [#7360](https://github.com/MCPJam/inspector/pull/7360) [`a02f8a7`](https://github.com/MCPJam/inspector/commit/a02f8a77744102e842bd369ede2764faa77efe87) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The SDK's error reports to MCPJam now name their release `mcpjam-sdk@<version>`. Sentry rejects a release containing a slash, so reports sent under the old `@mcpjam/sdk@<version>` arrived with no release and their stack traces could not be matched to source maps.

- [#7346](https://github.com/MCPJam/inspector/pull/7346) [`3974549`](https://github.com/MCPJam/inspector/commit/3974549b048079b16a20008cea480d4f10e76198) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - A connection pinned to an older MCP protocol version now reports "this server doesn't support that version" when a 2026-07-28 server refuses it with JSON-RPC -32022, instead of trying the SSE fallback and showing a raw "HTTP 400, then HTTP 405" error.

## 10.4.0

### Minor Changes

- [#7283](https://github.com/MCPJam/inspector/pull/7283) [`6bdc13c`](https://github.com/MCPJam/inspector/commit/6bdc13c40d4206bed9982db28f2eb70d5ccfdb11) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Hosted conformance runs can be read check by check. `get_conformance_check` (`GET /api/v1/projects/:projectId/conformance-runs/:runId/checks/:checkId`, `mcpjam cloud conformance check`) returns one check with its stored evidence, each of `details` and `output` capped at 16 KB. Run history and a finished run's failing checks page with `cursor` and `nextCursor`. `mcpjam cloud conformance run`, `runs`, `status`, `report` and `check` take a hosted run from start to evidence, and the hosted MCP server serves the conformance tools.

- [#7268](https://github.com/MCPJam/inspector/pull/7268) [`07ad9e8`](https://github.com/MCPJam/inspector/commit/07ad9e837e45a037de44b3a3b991c6757e8b5a07) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance: a check that could not run now costs a point only when the server is to blame. No login, a rejected login, a picked tool that is not listed or makes no task, and arguments the tool's own schema rejects show as gray "Not run" with a plain fix. Completion, Name header, task cancel and graceful close show as "Not applicable" when there is nothing to test. A check skipped because an earlier one broke now names that check.

- [#7254](https://github.com/MCPJam/inspector/pull/7254) [`8d6464e`](https://github.com/MCPJam/inspector/commit/8d6464e0a733e1c9c575b054bfbb06be842a9392) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `mcpjam conformance run --reporter junit-xml` writes one well-formed JUnit document covering every suite, including in CI, where it used to print JSON. A suite that could not run gets a skipped testsuite in the file, and stderr says why. The SDK exports `renderConformanceRunJUnitXml` for a `runConformance` report.

- [#7299](https://github.com/MCPJam/inspector/pull/7299) [`e4bcd54`](https://github.com/MCPJam/inspector/commit/e4bcd54b16abb3e4f805b2d6d03db001ec276160) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - `conformance run --suite oauth` signs in the way `oauth conformance` does: through the browser by default (`--oauth-strategy interactive`, `headless` or `client_credentials`), with any client registration (`--registration auto`, `dcr`, `cimd` or `preregistered`). So one command runs and uploads all four suites for a server that uses a browser sign-in. `auto` picks pre-registered credentials when given, else what the server supports at the run's protocol version. The run also takes `--client-metadata-url`, `--redirect-url`, `--scopes`, `--step-timeout` and `--print-url`. In the SDK, `runConformance` accepts `registrationStrategy: "auto"` for its OAuth suite.

- [#7282](https://github.com/MCPJam/inspector/pull/7282) [`2b7b5c9`](https://github.com/MCPJam/inspector/commit/2b7b5c9a7165c4feed5475a0be00f84ed3b46f63) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `runConformance` takes a `signal`. Every suite receives it beside its own, so aborting it stops the suites still running.

- [#7261](https://github.com/MCPJam/inspector/pull/7261) [`eef5eec`](https://github.com/MCPJam/inspector/commit/eef5eecb47128ff5552756a2d714ba8fe341b42c) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add GitHub Copilot CLI to the hosted Playground for members of the client agent loop pilot. Copilot uses the selected MCP tools, and a pending tool approval survives a chat reload.

- [`12f86dc`](https://github.com/MCPJam/inspector/commit/12f86dc6621a2b4319eb5755985151c0e71092fb) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Export one definition of eval run and iteration lifecycle from `@mcpjam/sdk/contract`: `EVAL_RUN_STATUSES`, `isEvalRunTerminalStatus` (a run whose verdict can be read; `grading` is not terminal), `isEvalRunPastExecution` (nothing left to execute, terminal or `grading`) and `isEvalIterationTerminalStatus`.

- [#7211](https://github.com/MCPJam/inspector/pull/7211) [`9e23897`](https://github.com/MCPJam/inspector/commit/9e238976e24a33a4b986d396b0a1838fde190b78) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Decide MCP Events support from each client's saved host config instead of a per-subscription profile. The Events tab subscribes as a chosen client and offers only the delivery modes that client, the event and the runtime all support; the host editor gains an Event delivery setting; and trigger runs connect as the subscription's client. The SDK exports `subscribableModes` and the `com.mcpjam/events` helpers.

- [#5764](https://github.com/MCPJam/inspector/pull/5764) [`0295efd`](https://github.com/MCPJam/inspector/commit/0295efdf4faf23b037391cc46e1e7ed7d774e31b) Thanks [@chelojimenez](https://github.com/chelojimenez)! - MCP Events (triggers), pinned to the working-group draft `28ec35e`. `MCPClientManager` reads a server's top-level `capabilities.events`, which the official client drops (`getEventsSupport`), and speaks `events/list`, `events/poll`, `events/subscribe`, `events/unsubscribe` and `events/stream`. Webhook signing secrets are redacted from every captured RPC frame, while the server still receives them exactly. The new `@mcpjam/sdk/events` entry has:
  
  - the lifecycle coordinator for poll, webhook and push
  - the in-memory inbox
  - Standard Webhooks signing and verification
  - delivery and run identities
  - the draft and ChatGPT profiles, with every field tagged documented, observed or MCPJam policy
  - the shared event-turn prompt
  
  `runEventsConformance` checks a server against either profile, reporting MUST failures and SHOULD warnings separately.

- [#7258](https://github.com/MCPJam/inspector/pull/7258) [`e96b5be`](https://github.com/MCPJam/inspector/commit/e96b5bed71af9b91249dcf1c038a8f886e0a9e82) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add hosted OpenCode as a private Playground harness. Persistence accepts `opencode`, the inspector runs it through the published AI SDK adapter with MCPJam host-executed tools and a platform-brokered Anthropic lease, and guest/local/public catalog stay off.

- [#7156](https://github.com/MCPJam/inspector/pull/7156) [`48e6442`](https://github.com/MCPJam/inspector/commit/48e644206a29db1634b9c93cbc6272c00c91e147) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Expose typed SDK methods and the API contract for retained widget sessions on a local Inspector, including snapshots, actions, scripted steps and owner cleanup.

### Patch Changes

- [#7163](https://github.com/MCPJam/inspector/pull/7163) [`227aab0`](https://github.com/MCPJam/inspector/commit/227aab03b55ab093d6a7871fdb34d21c062aeca1) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add authenticated App document admissions with per-view HTTP security policies and bounded, renewable lifetimes.

- [#7254](https://github.com/MCPJam/inspector/pull/7254) [`8d6464e`](https://github.com/MCPJam/inspector/commit/8d6464e0a733e1c9c575b054bfbb06be842a9392) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A protocol conformance run without `--protocol-version` no longer fails Wire Schema Valid on a 2025-era server. The check was grading the server's reply to the `server/discover` probe the client sends to negotiate a version, which no 2025 client sends.

- [#7277](https://github.com/MCPJam/inspector/pull/7277) [`0480a45`](https://github.com/MCPJam/inspector/commit/0480a452b70ec53359b7f984bfe3834c00d0be90) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The conformance run operations and their wire types now live in their own modules. Every export keeps its name and import path, and the operation catalog keeps its order.

- [#7284](https://github.com/MCPJam/inspector/pull/7284) [`58075c1`](https://github.com/MCPJam/inspector/commit/58075c19ab60dd2958ab3cb29d382222aeee034e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A hosted conformance run records which client started it. `startConformanceRun` sends the same launch headers an eval launch does, and a run read over `/api/v1` returns `launcher`, `attribution` (the surface the server verified, and the API key) and `settingsSource`. Requires a backend that stores them.

- [#7244](https://github.com/MCPJam/inspector/pull/7244) [`58e7ba8`](https://github.com/MCPJam/inspector/commit/58e7ba82b6129a06db79afe26ad56350416c010d) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Every conformance run now sends one anonymous `conformance_run_triggered` usage event with a `run_source` (`ui`, `cli`, `sdk`, `api`, `github_app` or `benchmark`), so conformance use can be counted in one place. Each surface keeps its own telemetry opt-outs.

- [#6650](https://github.com/MCPJam/inspector/pull/6650) [`76b5524`](https://github.com/MCPJam/inspector/commit/76b5524a3244256e3757358c497556b904badab4) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The `run_eval_suite` tool description now lists `timed_out` as a terminal run status, so an agent polling `get_eval_run` stops when a run times out.

- [#7215](https://github.com/MCPJam/inspector/pull/7215) [`781c768`](https://github.com/MCPJam/inspector/commit/781c768bd43619776e4a4cb6a35755653e815eae) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The SDK's bundled client catalog now states ChatGPT's and MCPJam's MCP Events delivery modes. The Event delivery row in client comparisons and on caniuse.dev shows only a client's saved setting, so clients nobody has measured read "Not yet tested".

- [#7217](https://github.com/MCPJam/inspector/pull/7217) [`c18cda4`](https://github.com/MCPJam/inspector/commit/c18cda418f75fd7c1299c4eb85d7a6cdfa9d520d) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `@mcpjam/sdk/host-config/internal` exports `parseHarnessMcpAtTurn`, the reader for the harness MCP route receipt the Inspector records on each harness turn trace.

- [#7250](https://github.com/MCPJam/inspector/pull/7250) [`951820e`](https://github.com/MCPJam/inspector/commit/951820e8a931924766bd06a68ae6d451818660c2) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Release the latest Inspector, CLI, and SDK improvements together.

- [#7322](https://github.com/MCPJam/inspector/pull/7322) [`78463b1`](https://github.com/MCPJam/inspector/commit/78463b19b84308683630600cd776293a35e26e94) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Release the latest Inspector, CLI, and SDK improvements together.

- [#7203](https://github.com/MCPJam/inspector/pull/7203) [`747bbb5`](https://github.com/MCPJam/inspector/commit/747bbb54643c621ef74b4d5fef9697ae7096d584) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Chat now runs a paused tool call again after a mid-session sign-in when the server has only one saved login. Before, the call was dropped with "signed in with a different account" for both 401 and `_meta["mcp/www_authenticate"]` challenges, because a single login carried no connection ID for the resume check. The SDK's `McpToolConnection` gains an optional `implicit` flag for a host-grouped only login.

- [#7153](https://github.com/MCPJam/inspector/pull/7153) [`8a781f7`](https://github.com/MCPJam/inspector/commit/8a781f74478f1edb0d54a2b58bbac9929c9e909d) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Honor the selected client's Forms setting for local manual calls, preserving explicit server capability overrides and withholding modern-only form claims from legacy connections. Keep default local connection capabilities additive so modern form support can apply after negotiation.

- [`0b59742`](https://github.com/MCPJam/inspector/commit/0b5974288a8e22ab1632baa36a90429e2ab47e2d) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Keep app tool calls alive while their owned form or approval awaits a person, using the caller's progress token. Preserve ordinary tool deadlines, stop progress on cancellation or completion, and show the server name in owned forms. Send progress only on the original connected request transport. Keep global legacy forms visible in Compare and extend only their matching App request while the owned form is pending.

- [#7150](https://github.com/MCPJam/inspector/pull/7150) [`b7bd067`](https://github.com/MCPJam/inspector/commit/b7bd067535254756d6abefef2525164ad37f257a) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Show the server's settings discovery failure description, honor App context group titles, and enable composer mentions in new ChatGPT web client defaults. Existing saved client preferences are preserved.
  
  Transfer owned file bytes through a bounded binary transport supporting files up to 8 MiB. Preserve path authorization and ETag conflicts, and report oversized reads and writes as size-limit failures.

- [#7013](https://github.com/MCPJam/inspector/pull/7013) [`35ee0e1`](https://github.com/MCPJam/inspector/commit/35ee0e1654246a6a81e5a9045d678111429c30c1) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Apply the operator's private-network allowlist during MCP discovery and credential validation.

- [#7013](https://github.com/MCPJam/inspector/pull/7013) [`35ee0e1`](https://github.com/MCPJam/inspector/commit/35ee0e1654246a6a81e5a9045d678111429c30c1) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Hosted mode can reach the private MCP servers and model endpoints an operator lists in `MCPJAM_PRIVATE_EGRESS_ALLOWLIST`, a comma-separated list of CIDRs and host suffixes. Cloud metadata, link-local and unspecified addresses stay refused whatever the list says, and a list with an invalid entry admits nothing. The pinned streaming transport takes an `admitPrivateDestination` option that every redirect hop is checked against.

- [#7145](https://github.com/MCPJam/inspector/pull/7145) [`47a46c6`](https://github.com/MCPJam/inspector/commit/47a46c68f670d33def1c204512ef30d518959888) Thanks [@nachocossio](https://github.com/nachocossio)! - Alias MCP tool names that Anthropic, Bedrock or OpenAI reject (such as `cart.add`) in the request a provider sees, and restore them in its reply. Direct BYOK chat and evals, hosted chat and evals, and `HostRunner` no longer fail every turn on a server with dotted or slashed tool names. Claude Code harness turns on Anthropic or Bedrock models still reject them up front.

- [#7163](https://github.com/MCPJam/inspector/pull/7163) [`227aab0`](https://github.com/MCPJam/inspector/commit/227aab03b55ab093d6a7871fdb34d21c062aeca1) Thanks [@chelojimenez](https://github.com/chelojimenez)! - End pending tool requests when their HTTP response stream is lost without a final response, preserving resumable streams and ordinary reconnects.

## 10.3.0

### Minor Changes

- [#6760](https://github.com/MCPJam/inspector/pull/6760) [`5b44ee3`](https://github.com/MCPJam/inspector/commit/5b44ee3a603a3aa366744e8b974b065f81a84e4b) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Preserve each protected call's sign-in challenge across HTTP and auth-provider failures. Queue auth-provider operations per server so resetting one failed session cannot close another active call; cancelled queue waits end promptly. A rebuilt refresh-token connection starts from the newest rotated refresh token instead of the configured one. CLI errors report sign-in needed without opening a browser and omit credential-bearing URLs from login hints.
  
  Compatibility: HTTP 401/403 use ClientHttpAuthentication/ClientHttpForbidden instead of ClientHttpNotImplemented. resources/read and prompts/get preserve these failures as SdkHttpError; callers matching numeric codes must update their handling. CLI JSON errors for a 401 now report `AUTH_REQUIRED` instead of `SERVER_UNREACHABLE` or `INTERNAL_ERROR`; the exit code is unchanged.

- [#6759](https://github.com/MCPJam/inspector/pull/6759) [`baea466`](https://github.com/MCPJam/inspector/commit/baea466756e134839a223a2287072890360a1c5d) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Parse mid-session HTTP and tool-result sign-in challenges with a shared host policy. Preserve tool security declarations when the transport strips them. A bare `insufficient_scope` with no scope or metadata pointer is now a step-up challenge instead of an unrecognized error, and a challenge is read from error data only when it comes from an HTTP 401.

- [#6764](https://github.com/MCPJam/inspector/pull/6764) [`85f5efd`](https://github.com/MCPJam/inspector/commit/85f5efdfb016f487a86034f5a0ec744313356c0f) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Grade Claude lazy authentication using the protected call's challenge and rediscovered metadata. Input-validation errors stay inconclusive instead of being graded as unsupported authentication.

- [#6768](https://github.com/MCPJam/inspector/pull/6768) [`ad39f3b`](https://github.com/MCPJam/inspector/commit/ad39f3bd4ae7818ae8663886535ed0f5e51a4014) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Record sign-in-required calls in CLI suites and hosted evals without opening a browser or retrying them. Persist only the safe challenge projection; raw headers and server error descriptions are excluded.

- [#6761](https://github.com/MCPJam/inspector/pull/6761) [`b54a92c`](https://github.com/MCPJam/inspector/commit/b54a92c4723fc7825425cfada1968882b8c7de6e) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Configure sign-in challenge behavior per client. Host presets and compatibility reports distinguish HTTP challenges from tool-result challenges using the shared policy and preserved tool security declarations.

- [#6765](https://github.com/MCPJam/inspector/pull/6765) [`1dc4e6f`](https://github.com/MCPJam/inspector/commit/1dc4e6f83d4068df0a2eab3afb24ce2d453842d7) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Grade OpenAI tool-result authentication using declared OAuth security schemes and observed challenges. Preserve usable metadata when a later discovery request fails.

- [#6763](https://github.com/MCPJam/inspector/pull/6763) [`7d8726b`](https://github.com/MCPJam/inspector/commit/7d8726b6454c6ecd8fb092983afc94eb81c78051) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add an opt-in anonymous protected-tool probe. It makes at most two tool calls and requires readOnlyHint; this annotation is supplied by the server and is not a security guarantee. Run probes only against trusted test servers because calls use empty inputs and can execute.

- [#6766](https://github.com/MCPJam/inspector/pull/6766) [`c662df6`](https://github.com/MCPJam/inspector/commit/c662df64c10b23f86acb9541fbd81249bd658296) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Carry explicitly enabled lazy-authentication probes and feature claims through hosted readiness and CLI workflows. Omitted probe options make no tool calls.

- [#7053](https://github.com/MCPJam/inspector/pull/7053) [`886c7c7`](https://github.com/MCPJam/inspector/commit/886c7c79ddf346b826222fa90c1eb48190ded703) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Conformance timeouts are reported per check. A protocol check the server does not answer within the check timeout (`checkTimeout`, the CLI's `--check-timeout`) now reports that it could not run, with a `timedOut` marker in its details, instead of failing and marking every check after it unhealthy. The checks after it still run, until two in a row time out; the rest are then skipped as could-not-run without a timeout marker. Checks that only read connection data do not reset the timeout count. `isTimedOutCheck` is exported from `@mcpjam/sdk` and `@mcpjam/sdk/browser`.
  
  Hosted runs give each protocol check 15 seconds, matching the CLI default, and end a protocol or apps run that passes 85 seconds with a 504 that names the limit. The report card tags timed-out checks "Timed out", names them in the verdict, and explains above the suites that a timeout is untested rather than failed. A suite cut off by the proxy reads as too slow instead of "Request failed (524)".
  
  Hosted protocol and Apps deadlines now cancel the run and its active requests. SDK callers can also cancel either suite with `signal`. A per-check timeout aborts that check before the next one starts.

- [#7100](https://github.com/MCPJam/inspector/pull/7100) [`9e642cb`](https://github.com/MCPJam/inspector/commit/9e642cb92cd484c52fa8ff821730d9dc2fb29c3c) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Let the log level filtering advice call its own tool through the new `logLevelFilteringProbe` option, falling back to `logProbe`. In the inspector, every conformance check that calls a tool now shows its tool dropdown, filled with the shared tool until you pick a different one.

- [#7054](https://github.com/MCPJam/inspector/pull/7054) [`c411e75`](https://github.com/MCPJam/inspector/commit/c411e7533dd328c2ca0a873baddc4101ecc18ec7) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The conformance score is now the share of applicable checks that passed, to one decimal and rounded down. SHOULD/MAY advice is still listed but no longer costs points.

- [#6999](https://github.com/MCPJam/inspector/pull/6999) [`f913d00`](https://github.com/MCPJam/inspector/commit/f913d006cf24ae3b7dd595fc9e84be016fd5acdd) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Read an IT settings file that sets, and can lock, the MCPJam server for every Node entry point: `/Library/Application Support/MCPJam/managed-settings.json` on macOS, `/etc/mcpjam/managed-settings.json` on Linux, `C:\Program Files\MCPJam\managed-settings.json` on Windows, with `{ "version": 1, "apiUrl": "https://…/api/v1", "lock": true }`. No environment variable moves the file.
  
  - `"lock": true` makes its server the only one: an explicit `baseUrl` or a variable naming another server throws `DEPLOYMENT_LOCKED` before any request, and the SDK's PostHog and Sentry are off.
  - `"lock": false` makes it the organization default, below explicit options, the variables and the saved login.
  - A file the SDK cannot enforce exactly (bad JSON, a missing or mistyped field, an unknown key, plain `http://` to a non-loopback host) throws `MANAGED_SETTINGS_INVALID` from everything that would contact MCPJam, and turns telemetry off.
  - `createModelFromString` from `@mcpjam/sdk` honors the file for `mcpjam/…` models; `@mcpjam/sdk/model-factory` imported alone still reads only the environment. An eval run mints its model leases on the server it started on, and lease mint and revoke never follow a redirect.

- [#6563](https://github.com/MCPJam/inspector/pull/6563) [`daca7cb`](https://github.com/MCPJam/inspector/commit/daca7cbd5ed6e91feed45a39bae48af93223df34) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The host config canonicalizer keeps `mcpProfile.apps.modelContextPolicy`, a client's budgets for plugin App context (`updateMaxBytes`, `maxBlocks`, `turnMaxBytes`), and `resolveModelContextPolicy` reads them. A key the client never saved resolves to MCPJam's defaults (256 KiB per update, 64 blocks, 1 MiB per turn); canonicalization refuses unknown keys, non-integers, and values over 4 MiB, 1024 blocks or 8 MiB. The four mid-session sign-in knobs (`unauthorizedChallenge`, `unauthorizedChallengeTrigger`, `toolResultAuthChallenge`, `toolResultAuthChallengeTrigger`) are now kept and hashed instead of dropped, so a config carrying them gets the content address the backend stores for it.

- [#6998](https://github.com/MCPJam/inspector/pull/6998) [`66179a5`](https://github.com/MCPJam/inspector/commit/66179a5db2cfc6f87ff1b7b17d1259c97ea6ebe2) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Choose the MCPJam server for every Node entry point by one order: an explicit `baseUrl`, then `MCPJAM_API_URL` or `MCPJAM_BASE_URL`, then the saved login's server when the saved login is the credential, then MCPJam Cloud. Behavior changes:
  
  - A `baseUrl`, `MCPJAM_API_URL` or `MCPJAM_BASE_URL` with credentials, a query or a fragment now throws `API_URL_INVALID`. The message masks those parts and does not repeat a value that is not a URL.
  - `MCPJAM_API_URL` is now honored by eval reporting, conformance uploads and eval runs, which read only `MCPJAM_BASE_URL` before. Setting the two to different servers throws `McpjamDeploymentError` (`DEPLOYMENT_CONFLICT`) before any request.
  - A saved login is only sent to its own server. An eval run that would send it elsewhere throws `LOGIN_DEPLOYMENT_MISMATCH` before any request; a login saved before logins recorded their server counts as an MCPJam Cloud login, and one whose recorded server is not a usable address throws `LOGIN_DEPLOYMENT_MISMATCH` rather than going to MCPJam Cloud.
  - Requests to MCPJam's ingest API never follow a redirect: a `3xx` answer throws `BACKEND_REDIRECT_REFUSED`.
  - `reportEvalResultsSafely` and `reportConformanceRunSafely` rethrow these refusals instead of logging a warning.
  - `reportConformanceRun` accepts `headers` for a deployment behind an edge authenticator.

- [#6757](https://github.com/MCPJam/inspector/pull/6757) [`d073ff0`](https://github.com/MCPJam/inspector/commit/d073ff04f7489b963e1e08c2b848d427f98158a0) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Readiness runs no longer send the caller's credential to discovery endpoints.
  
  Before this change, a token supplied to `readiness check` (with `--access-token`, `--credentials-file` or `--header`), or the saved credential on a hosted run, was sent on every discovery request. That included the unauthenticated probe, Protected Resource Metadata, and authorization-server metadata on whichever origin the server's `authorization_servers` named. Discovery requests now carry none of the caller's headers. The credential goes on the MCP requests to the server (the `initialize` and listing dial, and the imported-skills walk), and on redirect-trace hops only while they stay on the server's origin. The dial's own requests still follow redirects through the transport, which drops `Authorization` on a cross-origin hop but not a custom header (such as one passed with `--header`). That is unchanged here.
  
  This also fixes the grade for OAuth servers checked with a token. The unauthenticated probe used to carry the token, so an OAuth server answered it and was graded as authless. Claude's 401-challenge checks and OpenAI's auth checks then reported `not-applicable`. They are graded now.
  
  SDK: the readiness options gain `mcpHeaders`. `headers` still works as a deprecated alias with the same narrow scope.

- [#7116](https://github.com/MCPJam/inspector/pull/7116) [`105b123`](https://github.com/MCPJam/inspector/commit/105b12397d43140bda1c18b69aa42b1726a4cefe) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Export reviewed OpenAI, Anthropic and Google model names through a dependency-free lookup shared with the Inspector.

- [#7087](https://github.com/MCPJam/inspector/pull/7087) [`54ad12d`](https://github.com/MCPJam/inspector/commit/54ad12d248946e50640fcc46a4c5c6a749987dc8) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Allow individual Tasks conformance checks to override the suite's default tool and arguments. Reuse compatible observations, isolate task mutations, and combine separately bounded runs into one report with per-check tool and task details.

### Patch Changes

- [#6971](https://github.com/MCPJam/inspector/pull/6971) [`59505b9`](https://github.com/MCPJam/inspector/commit/59505b93e4255698abb6deba16ec686ccf7476c8) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add account-aware Task handle contracts and a pre-dispatch identity snapshot hook. Keep bound browser bookmarks separate from the legacy storage format.

- [#7055](https://github.com/MCPJam/inspector/pull/7055) [`e2f558c`](https://github.com/MCPJam/inspector/commit/e2f558c507777d51ab23640cb214c683040fb2e4) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance advice: the Apps note about the deprecated `_meta["ui/resourceUri"]` field is now a "Deprecation Notice" advice item instead of a check warning, and costs no points for now. The OAuth `iss` advice is now labeled SHOULD, matching the MCP auth spec, and RECOMMENDED is no longer a strength.

- [#6770](https://github.com/MCPJam/inspector/pull/6770) [`8717984`](https://github.com/MCPJam/inspector/commit/8717984a3ef5e569815ad763f274abfd27acfcfd) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Suspend protected chat calls for sign-in and resume only the bound continuation. Settle abandoned history calls with sign-in-specific messages and never claim a cancellation succeeded without server confirmation. OAuth discovery no longer falls back to the origin's authorization-server metadata when Protected Resource Metadata answers a rate limit or server error.

- [#6762](https://github.com/MCPJam/inspector/pull/6762) [`a3cc322`](https://github.com/MCPJam/inspector/commit/a3cc322c37d0254eb80a9acceda30685f5f630af) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Grade optional authentication from valid published resource metadata when an MCP endpoint accepts anonymous initialization.

- [#7045](https://github.com/MCPJam/inspector/pull/7045) [`12c0b9a`](https://github.com/MCPJam/inspector/commit/12c0b9aeefb111b5ec19de8c95bb8213dcd77d9c) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Claude readiness's step-up check now fails a protected tool that refuses the call with a 2xx error instead of a 403 `insufficient_scope` challenge, rather than reading it as already authorized.

- [#7117](https://github.com/MCPJam/inspector/pull/7117) [`04aa580`](https://github.com/MCPJam/inspector/commit/04aa580e3e99e320fa68617630bba1bebb068191) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Export the reviewed Anthropic native model id table from `@mcpjam/sdk/browser`. Every model the organization eval picker offers now saves with its organization provider connection, so GPT-5.1 suites no longer show "isn't allowed here" or block Setup Run.

- [#6640](https://github.com/MCPJam/inspector/pull/6640) [`9bab480`](https://github.com/MCPJam/inspector/commit/9bab4805188b867c7a6a1c508bcafa474fdb8038) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The `chatgpt` host template, and the bundled host catalog fallback, carry ChatGPT's App context budgets in `mcpProfile.apps.modelContextPolicy`: 2,548,000 bytes per update, 256 blocks and 8 MiB per turn. The update budget sits just under what ChatGPT web takes in one request; the other two are MCPJam guardrails. A ChatGPT client seeded from the SDK now admits plugin App context up to that size instead of MCPJam's defaults. Other templates are unchanged.

- [#6991](https://github.com/MCPJam/inspector/pull/6991) [`88e54db`](https://github.com/MCPJam/inspector/commit/88e54db42c53373f187dfcbcb0413d8166e93a7f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Support hosted App resource-template listing, preserve all follow-up text blocks, and honor the configured App user agent.

- [#6951](https://github.com/MCPJam/inspector/pull/6951) [`0eafeed`](https://github.com/MCPJam/inspector/commit/0eafeedada13af1ac4d7654e402032f30903254f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Describe hosted tool results and asynchronous status without directing calls to other tools.

- [#7001](https://github.com/MCPJam/inspector/pull/7001) [`d6d9c00`](https://github.com/MCPJam/inspector/commit/d6d9c003fca9bca0fef2ea119bc309719c0cd81e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Preserve account-bound MCP App actions with Codex-powered clients and add native MCP forwarding for qualified Codex profiles.
  
  Keep host approval waits outside the server timeout for multi-round tool calls.

- [#6922](https://github.com/MCPJam/inspector/pull/6922) [`c06573b`](https://github.com/MCPJam/inspector/commit/c06573b07101f43a5ab7619e167d06848fd34782) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Conformance: Server Initialize now reports how long the initialize handshake took instead of 0ms, including when the connect fails. The Conformance page no longer shows a "0ms" duration on checks that were skipped.

- [#7072](https://github.com/MCPJam/inspector/pull/7072) [`8a85a92`](https://github.com/MCPJam/inspector/commit/8a85a92b2e40f72439e44c026dc7c00b57ac82b0) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Use Deprecation Notice as the strength for deprecated protocol features, show the same short deprecation label across suites and older saved reports, and remove the deprecation explanation from Additional enhancements.

- [#7068](https://github.com/MCPJam/inspector/pull/7068) [`362faa0`](https://github.com/MCPJam/inspector/commit/362faa058cf0f4356a24c829ed2c4b9f1e9ecb5e) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Leave checks blocked by missing tool inputs out of the score while keeping the run incomplete. Show these checks as gray Not run rows with a clear setup instruction.
  
  Name missing inputs in score summaries and keep timeout explanations when other checks also need input.
  
  Show the same neutral Not run status and setup instructions on shared score rows.
  
  Keep missing-input tooltips accurate for older saved scores on every results page.

- [#7029](https://github.com/MCPJam/inspector/pull/7029) [`c9d4c20`](https://github.com/MCPJam/inspector/commit/c9d4c20351e26fccd361b8adfe0a63a5ccb648db) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Conformance lets a server's OAuth checks be left out of the score. OAuth's checks are one sign-in flow, so they all still run; an unchecked check reads as unscored and does not count toward the score or the verdict. The SDK's `scoreFromOAuthResult` takes `unscoredCheckIds`, and `toConformanceReport` takes `oauthUnscoredCheckIds` for OAuth results, marking those cases `pending`.

- [#6943](https://github.com/MCPJam/inspector/pull/6943) [`48156c8`](https://github.com/MCPJam/inspector/commit/48156c8206e9036ce4236d4bde175af2a21e6f90) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Conformance: a failed or incomplete run now scores the share of applicable checks that passed (capped at 94), so the percentage matches the fraction beside it. Runs where every applicable check passed score as before. The Conformance page lists passed, failed, could-not-run, unscored and not-applicable counts separately, and marks a score with unrun checks "partial". When checks were refused for sign-in, it reads "Incomplete. N checks could not run because sign-in failed." instead of "Not conformant".

- [#7033](https://github.com/MCPJam/inspector/pull/7033) [`7544339`](https://github.com/MCPJam/inspector/commit/754433969e857c5842e49c8f1169c635e3f563de) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance runs always share through the Share dialog (team, invited people, or anyone with the link) for everyone with Conformance, instead of waiting on a separate share flag. Share links now open for guests without Conformance, and the shared page shows the score and each suite's checks instead of raw JSON.

- [#7089](https://github.com/MCPJam/inspector/pull/7089) [`0eff028`](https://github.com/MCPJam/inspector/commit/0eff0282bd2a9c81c41551c2de143795b2702b81) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add a 300-second default total timeout for conformance runs with saved overrides from 1 to 300 seconds, a Step 2 clock control, and setup breadcrumbs. Clearing an override restores the default.

- [#7000](https://github.com/MCPJam/inspector/pull/7000) [`79d5f53`](https://github.com/MCPJam/inspector/commit/79d5f533ae489331380806c1415cf94f01ab3102) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The CLI now requires Node.js 22 or later (Node.js 20 reached end of life) and works behind a corporate proxy. When `HTTPS_PROXY` or `HTTP_PROXY` is set, the CLI sends its `fetch` requests (MCPJam's API, model providers, MCP servers over HTTP) through the proxy and honors `NO_PROXY`: `HTTPS_PROXY` for `https` destinations, `HTTP_PROXY` for `http` ones and for `https` when it is the only one set; `localhost`, `127.0.0.1` and `[::1]` always connect directly, so local MCP servers and the local Inspector keep working. A proxy value without a scheme means `http://`. The relay connection of `mcpjam cloud tunnel` and the `mcpjam oauth` proxy do not use the proxy yet. The update check uses Node.js's own proxy support, and is skipped behind a proxy on Node.js older than 22.21 or 24.5 rather than sent directly. Private CAs keep working through `NODE_EXTRA_CA_CERTS`, or `--use-system-ca` on Node.js 22.15 or later.
  
  The connection-timeout diagnosis now suggests `HTTPS_PROXY` and `NO_PROXY` to CLI users on networks that allow outbound traffic only through a proxy.

- [#7075](https://github.com/MCPJam/inspector/pull/7075) [`b37ca4e`](https://github.com/MCPJam/inspector/commit/b37ca4eb492e2648414dd2a4b0557a8949f945f8) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Use one protocol version for every HTTP conformance suite, resolving Auto once per run and refusing unsupported pinned versions without fallback.

- [#7046](https://github.com/MCPJam/inspector/pull/7046) [`5d8dcb9`](https://github.com/MCPJam/inspector/commit/5d8dcb9400c926eb7a439dee5b71ea95b56512d5) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Mark Apps checks as not applicable when no app surface is present, and show a neutral badge without a percentage or explanation.

- [#7034](https://github.com/MCPJam/inspector/pull/7034) [`e0c034f`](https://github.com/MCPJam/inspector/commit/e0c034fd1692f9a1f6a9497b3aea8b1e53d1a36e) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance: remove two Protocol advice items with no MCP spec rule behind them. "Metadata Quality" (tools with no description or title) no longer costs 2 points, and "Resource Errors Name Their URI" (which already cost 0) is no longer reported.

- [#7052](https://github.com/MCPJam/inspector/pull/7052) [`fd9e215`](https://github.com/MCPJam/inspector/commit/fd9e2159242e50a1713f18766438396196530086) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance: remove two Protocol advice items with no MCP spec rule behind them. "Useful Cache TTLs" (`ttlMs: 0` on tools/list, which the spec allows) no longer costs 2 points, and "Parse Error Handling" (a success answer to broken JSON) no longer costs 1 point.

- [#7048](https://github.com/MCPJam/inspector/pull/7048) [`3ae8ab8`](https://github.com/MCPJam/inspector/commit/3ae8ab8387d450bbb1b0850eb44e2e3210636e75) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Tasks conformance: removed seven warnings no spec rule backs — a leftover nested `task` object on a new task, an extra `ttl`/`ttlMs` from the other version, a non-number TTL (already failed by the TTL shape check), a negative TTL, listing the Tasks extension on 2025-11-25, and `tasks/cancel` on an already-finished task answering -32602.

- [#6965](https://github.com/MCPJam/inspector/pull/6965) [`22f4222`](https://github.com/MCPJam/inspector/commit/22f42228341cf642c3ca07d4764eb8c7ed76f534) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance: a bad `x-mcp-header` declaration is no longer charged twice. The `readiness-x-mcp-header-declarations` advice repeated the `tools-x-mcp-header-declarations-valid` MUST check, so it is removed; the check's failure already says the tool is dropped from `tools/list`.

- [#7070](https://github.com/MCPJam/inspector/pull/7070) [`242e8ed`](https://github.com/MCPJam/inspector/commit/242e8ed03469442bac390d31c508557ba665ae79) Thanks [@ZeHuari](https://github.com/ZeHuari)! - `withEphemeralClient` names its one-off connection after the server (the HTTP endpoint's host, or the stdio command's name) instead of `__ephemeral__`. Conformance and other one-off runs that fail to connect, or meet a protocol version the server doesn't support, now say `MCP server "bart.example.com" …` rather than `MCP server "__ephemeral__" …`. A caller that passes `serverId` keeps it.

- [#7139](https://github.com/MCPJam/inspector/pull/7139) [`5bd4e0b`](https://github.com/MCPJam/inspector/commit/5bd4e0bbdda7dbc28c77f4f244c2991f93ff84b8) Thanks [@nachocossio](https://github.com/nachocossio)! - Redact credentials in the first field of a hash-route fragment. `#/access_token=…` and `#!/access_token=…` kept the token in shared reports because the segment before the first `?` or `&` was always treated as a route path.

- [#7040](https://github.com/MCPJam/inspector/pull/7040) [`083d692`](https://github.com/MCPJam/inspector/commit/083d692159931fff799ded550ffef1dcb950840a) Thanks [@nachocossio](https://github.com/nachocossio)! - Stop reporting oversized guest requests as MCPJam failures.
  
  The error catalog gains `account/guest_input_too_large`. The backend `/stream` code `guest_input_too_large` (HTTP 413) now maps to it instead of `internal/unknown`, so a guest whose request is over the input limit is told to sign in or send less, and the refusal no longer pages MCPJam.

- [#6953](https://github.com/MCPJam/inspector/pull/6953) [`ab593fd`](https://github.com/MCPJam/inspector/commit/ab593fdec2d7f6a73b13dfa1367e891c78150917) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Clarify eval suite edits and report study publication settings without promising that optional overrides were applied.

- [#6944](https://github.com/MCPJam/inspector/pull/6944) [`3ad5330`](https://github.com/MCPJam/inspector/commit/3ad53300f8db78c78d9f6a87379db383760bb743) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A suite's judge can be set to Required, letting it fail runs.

- [#7118](https://github.com/MCPJam/inspector/pull/7118) [`2ab9e73`](https://github.com/MCPJam/inspector/commit/2ab9e73bf7b6072dcab6117af63d672b1273d024) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Fix several lazy-authentication and OAuth discovery edge cases:
  
  - OAuth conformance no longer accepts Protected Resource Metadata whose `resource` is blank as the server's own metadata.
  - Claude readiness reports lazy authentication as confirmed only when the protected call answered HTTP 401 with a `Bearer` challenge, which is what Claude acts on.
  - OpenAI readiness treats an HTTP 401 on the protected call as a sign-in request even when no challenge could be parsed, and no longer reports lazy authentication as unsupported when the anonymous `initialize` failed for a reason other than HTTP 401 or 403.
  - Server doctor no longer says a server allows anonymous access when the run supplied credentials; it says OAuth metadata was found.
  - OAuth discovery no longer fails when the Protected Resource Metadata document is `null` or names no usable authorization server: it uses the server origin as the authorization server, and a document that is an object keeps its `resource`.

- [#7030](https://github.com/MCPJam/inspector/pull/7030) [`c6986f3`](https://github.com/MCPJam/inspector/commit/c6986f37a6b88af50419b1c08cf34ceb98b5facc) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Protocol conformance: `modern-log-level-filtering` is now the `readiness-log-level-filtering` advice, which costs no points. The spec only says a server "MAY send" logs at or above the requested level, so a pass/fail check was too strict. The advice shows when no logs come back, or when logs come back below the requested level. `logProbe` takes a new `level` (default `warning`). The CLI adds `--log-probe-tool`, `--log-probe-args` and `--log-probe-level`. The app no longer lists the old check. Advice can now be picked per run with the new `readinessIds` option (absent runs all advice, empty runs none, and advice left out sends no probe). Tasks and OAuth take the same `readinessIds`. The app lists each suite's advice in step 2 (Protocol, Tasks, OAuth; Apps has none) with a checkbox each, and the "Log level to request" picker sits on the Log Level Filtering row. The "Authorization Response iss" advice moves from the Protocol suite to the OAuth suite, read from the metadata the OAuth flow already fetches; it now costs OAuth points instead of Protocol points, and the CLI prints OAuth advice. Compatibility: drop `modern-log-level-filtering` from `checkIds` / `--check-id`.

- [#7096](https://github.com/MCPJam/inspector/pull/7096) [`0a012b8`](https://github.com/MCPJam/inspector/commit/0a012b8827725d1ba52ec96ed74bf8d6b01b25bd) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance checks that only need a tool picked in setup no longer make a run incomplete. They still show as needing input, and a run whose only gaps are these checks now passes.

- [#6970](https://github.com/MCPJam/inspector/pull/6970) [`60dd1b7`](https://github.com/MCPJam/inspector/commit/60dd1b77187e7d688ede59326375c116df79ab41) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add per-attempt authorization for modern MCP input continuations and owned chat input delivery for qualified harness profiles.

- [#6975](https://github.com/MCPJam/inspector/pull/6975) [`6252eaa`](https://github.com/MCPJam/inspector/commit/6252eaaa7ea8a55e79f31c502f4b06029c67ba02) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Use the shared form and URL-consent dialogs for modern Task input, including URL requests without a legacy elicitation ID.

- [#6986](https://github.com/MCPJam/inspector/pull/6986) [`abd4950`](https://github.com/MCPJam/inspector/commit/abd49500dae0db17b9d38a1f08e0869185723078) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Support Tasks on the qualified Claude forwarding route, and keep saved Task controls bound to their original execution, account and host settings.
  
  Wait for Task capability negotiation before inspecting a new hosted connection.

- [#6947](https://github.com/MCPJam/inspector/pull/6947) [`a62cd2d`](https://github.com/MCPJam/inspector/commit/a62cd2de60ca9f8266050efc5ef520721d4936ec) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Preserve saved MCP connection profiles through harness bridges, share App result projection, report malformed modern results, and preserve authenticated original App results separately from model output when chats are saved and reopened.

- [#6934](https://github.com/MCPJam/inspector/pull/6934) [`50ae4b5`](https://github.com/MCPJam/inspector/commit/50ae4b54768f4c8ee14ae0a9e83ca6ebc935163b) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance: the OAuth "401 Unauthorized Received" step is now green only when the server really sent a 401. A 200 reports OAuth as not applicable, and a 403 challenge marks the step failed while the rest of the flow still runs.

- [#6859](https://github.com/MCPJam/inspector/pull/6859) [`e36099f`](https://github.com/MCPJam/inspector/commit/e36099f9569269612f8826ffc2367e270f5804d8) Thanks [@weimar-torres-herrera](https://github.com/weimar-torres-herrera)! - The OAuth debugger no longer reports an authorization server's refusal of Dynamic Client Registration (any non-2xx answer to the registration request) as an MCPJam error. The message still shows on screen, and a failure of the debug proxy itself still reports. The SDK adds `isDynamicClientRegistrationHttpError` to spot it.

- [#6934](https://github.com/MCPJam/inspector/pull/6934) [`50ae4b5`](https://github.com/MCPJam/inspector/commit/50ae4b54768f4c8ee14ae0a9e83ca6ebc935163b) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance: on a 2026-07-28 server that doesn't need OAuth, the OAuth section now says "Not applicable" instead of showing a green "401 Unauthorized Received" for an HTTP 200 and then failing at resource metadata.

- [#7056](https://github.com/MCPJam/inspector/pull/7056) [`00599c8`](https://github.com/MCPJam/inspector/commit/00599c811bf41727020301f8a7bcacdc5562522b) Thanks [@weimar-torres-herrera](https://github.com/weimar-torres-herrera)! - When the local inspector's OAuth proxy cannot connect to the server under test (connection refused, reset or timed out), it now answers 502, or 504 for a timeout, with "The connection to the server failed" followed by Node's message and what to check, instead of a 500. When Node tried several addresses (`localhost` on Windows and macOS), the message lists them instead of being empty. In the Docker image, a `localhost` or `127.0.0.1` target also gets a hint to use `host.docker.internal`. The OAuth Debugger shows the message without "Backend debug proxy error" and no longer reports it as an MCPJam error. Connecting to an OAuth server shows the same message for token and registration requests, and "HTTP 502" (or 504) instead of "HTTP 500" when its metadata cannot be fetched. The SDK adds `unreachableTargetFailure`, `isUnreachableTargetFailure` and `UNREACHABLE_TARGET_FAILURE`.

- [#7039](https://github.com/MCPJam/inspector/pull/7039) [`7244056`](https://github.com/MCPJam/inspector/commit/7244056c20e622ced20cbd2d09d44805d080e7c0) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance: check ids from older releases keep working instead of failing as unknown. `modern-log-level-filtering` runs the `readiness-log-level-filtering` advice that replaced it, and `tasks-input-required-update-completes` runs as `tasks-update-ack-shape`. The CLI prints a note naming the replacement.

- [#6977](https://github.com/MCPJam/inspector/pull/6977) [`417ae04`](https://github.com/MCPJam/inspector/commit/417ae04cd246fbcda85e09620646492663a44df3) Thanks [@nachocossio](https://github.com/nachocossio)! - MCP Apps widgets rendered with `window.openai` injected no longer log "Received a response for an unknown message ID". Requests from the `window.openai` runtime now use string ids prefixed `openai-compat:` instead of numbers, so a host that embeds the runtime and assumes numeric JSON-RPC ids needs to accept strings. The runtime keeps the host's replies to its requests away from the widget's MCP Apps client.

- [#7078](https://github.com/MCPJam/inspector/pull/7078) [`4f4fc97`](https://github.com/MCPJam/inspector/commit/4f4fc97248cda27ee25031fd1b865da236606847) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Skip dynamic client registration checks as not applicable when OAuth conformance uses a pre-registered client, without sending a registration request. Other OAuth checks continue to run.

- [#6938](https://github.com/MCPJam/inspector/pull/6938) [`9a2c7d1`](https://github.com/MCPJam/inspector/commit/9a2c7d12e923e6ad8d0bcf7cde2c8d0611ae4468) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - OAuth: when a server answers the protected resource metadata URL with a 200 that is not JSON (like an HTML landing page), the step now says "Protected resource metadata is not valid JSON (got text/html)." instead of the raw "Unexpected token '<'" parser error.

- [#7002](https://github.com/MCPJam/inspector/pull/7002) [`a8d0201`](https://github.com/MCPJam/inspector/commit/a8d0201ba9d1a6a2d2fd2c37850921fd0bf291bb) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Allow clients to require qualified native tool discovery without changing existing eager clients.

- [#7069](https://github.com/MCPJam/inspector/pull/7069) [`a2ea4e9`](https://github.com/MCPJam/inspector/commit/a2ea4e9945bf248e43a5232bc7574132904b3a0d) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance reports now save each suite's advice, so "Additional enhancements" still shows when you reopen a run from history or a shared link.

- [#7031](https://github.com/MCPJam/inspector/pull/7031) [`e30731d`](https://github.com/MCPJam/inspector/commit/e30731d2179f5e7046c18473597d4dbe8e9c216d) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance: 11 checks that were reported but unscored now count toward the score, because each one tests a spec MUST. Protocol (`mcp-protocol` profile `2026-11-01.1`): `wire-schema-valid`, `modern-cache-hint-coverage`, `modern-cache-hint-values-valid`, `modern-cache-scope-stable-across-pages`, `modern-missing-method-header-rejected`, `modern-header-names-case-insensitive` and `modern-resource-read-no-empty-contents`. Tasks (`mcp-tasks` profile `2026-11-01.2`): `tasks-invalid-task-id-rejected`, `tasks-status-payload-shape`, `tasks-cancel-ack-shape` and `tasks-undeclared-capability-names-requirements`. A server that breaks one of them now fails the run instead of only seeing it marked unscored. `modern-tool-output-schema-conformant` and `modern-log-level-filtering` stay unscored: the first can't run without tool-call fixtures, and the second asks for more than the spec does. `modern-cache-hint-coverage` no longer reads as could-not-run when a server advertises resources but lists none: `resources/read` is not applicable there, since there is nothing to read.

- [#7020](https://github.com/MCPJam/inspector/pull/7020) [`733aaba`](https://github.com/MCPJam/inspector/commit/733aabaf04b6f879c32ee3120238934639a26d8c) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Tasks conformance now scores `tasks-ttl-integer-shape` (profile `mcp-tasks` v2026-10-31.1), and the check reads every task payload the server sent (the creation result and each `tasks/get` answer), not just the final one. A task whose `ttlMs` or `pollIntervalMs` is not a whole number in any of them now fails the Tasks score, because the Tasks extension's schema types both fields as integers.

- [#7038](https://github.com/MCPJam/inspector/pull/7038) [`03fdeee`](https://github.com/MCPJam/inspector/commit/03fdeee916930c52e03f87a007c4f7ba3c61c5d0) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance: `modern-tool-output-schema-conformant` now counts toward the score (`mcp-protocol` profile `2026-11-02.1`). Step 2 has a "Tool to check output" field for it, listing only tools that declare an output schema; the tool is sent to the SDK as `fixtures.toolCalls`. With no tool named, the check is not applicable when no tool declares an output schema, and could not run when one does. Also, an empty `resources/list` page that still carries a `nextCursor` no longer makes `resources/read` not applicable for `modern-cache-hint-coverage`.

- [#6944](https://github.com/MCPJam/inspector/pull/6944) [`3ad5330`](https://github.com/MCPJam/inspector/commit/3ad53300f8db78c78d9f6a87379db383760bb743) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `PLATFORM_FEATURE_KEYS` and `PLATFORM_FEATURES` no longer list `grading-engine-mode`. The grading engine is not a per-organization feature, and no operation was gated on it.

- [#7080](https://github.com/MCPJam/inspector/pull/7080) [`3affc44`](https://github.com/MCPJam/inspector/commit/3affc443c899528afd3c6d966e60784071c76ae5) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Redact secret URL parameters however their names are spelled, such as `x-api-key`, in shared conformance reports.

- [#7062](https://github.com/MCPJam/inspector/pull/7062) [`921c665`](https://github.com/MCPJam/inspector/commit/921c6650715b212199df73fc81ac3295c6ac6257) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Tasks conformance no longer sends `tasks/update` and `tasks/cancel` for an unknown task id when the `tasks-readiness-unknown-task-id-mutations` advice was not picked.

- [#6956](https://github.com/MCPJam/inspector/pull/6956) [`75677e2`](https://github.com/MCPJam/inspector/commit/75677e20bbaf33122b71436f948a2e078565c160) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance: on 2025-era servers, the session-termination advice now fires when the `DELETE` gets anything other than a 2xx (session ended) or HTTP 405 (termination declined), the two answers the spec offers. Before, only a 5xx earned advice.

- [#7019](https://github.com/MCPJam/inspector/pull/7019) [`608f103`](https://github.com/MCPJam/inspector/commit/608f103cb5af812a6a54ee191e5813143038de3e) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Tasks conformance no longer costs a point for a missing `resultType` on a `tasks/update` or `tasks/cancel` reply when the raw reply could not be read. The MUST check on the raw reply is unchanged.

- [#7039](https://github.com/MCPJam/inspector/pull/7039) [`7244056`](https://github.com/MCPJam/inspector/commit/7244056c20e622ced20cbd2d09d44805d080e7c0) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Tasks conformance now says when the "Failed Task Status Message" advice could not be checked: a run whose task never failed reports it in a new `uncheckedAdvice` list ("Not checked: the task didn't fail, so there was no failure reason to look at."), shown as a grey line in the Tasks results. It is kept apart from `readiness`, so it never costs points.

- [#6985](https://github.com/MCPJam/inspector/pull/6985) [`3b59a44`](https://github.com/MCPJam/inspector/commit/3b59a44400a3a1c61a9371b9572fbe16c9b9982d) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Tasks conformance: the warning for a server that lists the Tasks extension on 2025-11-25 now says listing it is allowed, and reminds that tasks on that connection must use the 2025-11-25 tasks capability, not the extension (SEP-2663).

- [#7099](https://github.com/MCPJam/inspector/pull/7099) [`ac45ad8`](https://github.com/MCPJam/inspector/commit/ac45ad86c6c25115e5c075805422f2a38aa4da89) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Explain in plain words when the chosen Tasks tool returns a normal result instead of a task. The CLI keeps its flag hints, and the app points to setup.

- [#7032](https://github.com/MCPJam/inspector/pull/7032) [`b46e1f5`](https://github.com/MCPJam/inspector/commit/b46e1f53e542e052b8ecb1c88ce3bcaf220c0e8b) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Tasks conformance: two of the extension's SHOULDs now show as advice instead of check warnings — a failed task with no `statusMessage`, and `tasks/update` or `tasks/cancel` answering an unknown task id with something other than -32602. They are labeled SHOULD and cost no points for now.

- [#7021](https://github.com/MCPJam/inspector/pull/7021) [`3ae9193`](https://github.com/MCPJam/inspector/commit/3ae9193d3bb5b5354d7096a5931c8f6a3e354369) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Tasks conformance: `tasks-input-required-update-completes` is now `tasks-update-ack-shape`, and it counts toward the score (`mcp-tasks` profile `2026-11-01.1`). It checks only what the extension requires of the `tasks/update` reply: an empty result with `resultType: "complete"`. It no longer fails a task that hasn't finished by the poll timeout, because the extension lets an answered task keep working or ask for more input. Without `--input-responses` the check is not applicable instead of could not run. A server that rejects the update now reads as could not run instead of failed, because the answers come from the user. The app hides this check for now, since it can't send input answers. Compatibility: pass the new id to `--check-id`.

- [#6980](https://github.com/MCPJam/inspector/pull/6980) [`33272bb`](https://github.com/MCPJam/inspector/commit/33272bb4c2d851eea93bc35354843f7aae887945) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Conformance: the tool-name advice (1–128 characters, allowed characters, unique names) moves from the Apps suite to Protocol advice. It now covers every tool, not only tools with a UI, applies from protocol 2025-11-25 on, and costs no points for now.

- [#7050](https://github.com/MCPJam/inspector/pull/7050) [`27eacde`](https://github.com/MCPJam/inspector/commit/27eacde74f32679f2b70af8761aa43420cb0f717) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Tasks conformance: two `-32021` rules now fail instead of passing with a warning, because the spec states both as MUSTs. `tasks-undeclared-creation-refused` fails when the server refuses an undeclared `tools/call` with any code other than `-32021` (Missing Required Client Capability), or with a `-32021` that does not name the Tasks extension. `tasks-undeclared-capability-names-requirements` fails when a `-32021` error's `requiredCapabilities` does not name the Tasks extension. The `mcp-tasks` profile moves to `2026-11-02.1`.

## 10.2.0

### Minor Changes

- [#6856](https://github.com/MCPJam/inspector/pull/6856) [`34b740d`](https://github.com/MCPJam/inspector/commit/34b740dd00d8978ec0fe31f1ceca1e03390bb6f7) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Report a server that answers 401 to a run without accepted credentials as `incomplete`, not `failed`, in the protocol, apps and tasks conformance suites. Refused checks are `could-not-run` with a message to connect and run again, carry `details.authorizationRequired: true` (read it with the new `isAuthorizationRequiredCheck`), and the Conformance page shows one reconnect notice. `mcpjam protocol conformance` and `mcpjam conformance run` exit 3 instead of 1 for such a server. Other connection failures still fail.

- [#6879](https://github.com/MCPJam/inspector/pull/6879) [`6c62260`](https://github.com/MCPJam/inspector/commit/6c6226026b8bc9412cd7643345145eec2ded1e93) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A tool call that failed and was then made again with the same arguments now counts as one call. `evaluateToolCalls` grades the failed attempt as part of its retry: it is never an extra under `maxExtraToolCalls`, and it takes no position under `toolCallOrder: "strict"`. Two successful identical calls still count as two. Mark a failed actual call with `failed: true` (or use `markFailedToolCalls` with the run's tool errors); the result lists each retried attempt in the new `retries` field, and `findToolCallRetries` returns the same list on its own. Inspector eval runs read failures from the run's trace, record the retries on each turn's trace summary, and show them as "retried" in the tool-call diff instead of "unexpected".

- [#6845](https://github.com/MCPJam/inspector/pull/6845) [`105b626`](https://github.com/MCPJam/inspector/commit/105b62626c08116ddaba0e5acbc7cec4333d7000) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add shared WebMCP app-tool request helpers and an opt-in sandbox relay for app views.

### Patch Changes

- [#6876](https://github.com/MCPJam/inspector/pull/6876) [`160e002`](https://github.com/MCPJam/inspector/commit/160e00273a50974c4ad0a9af1b9bc015bd3c2aae) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Case match options now take the same names everywhere in the v1 eval API. Inline cases on `POST /eval-runs` and `POST /eval-suites`, case create and update, batch case create and suite defaults all accept the public names (`toolCallOrder: any | in-order | exact`, `extraToolCalls`, `arguments`) as well as the internal ones (`ignore | superset | strict`, `maxExtraToolCalls`, `argumentMatching`), the way run-level `matchOptionsOverride` already did. Before, `toolCallOrder: "exact"` worked on a run and was refused on an inline case. A body that mixes the two vocabularies in one object is still a 400, and responses keep returning the public names.

- [#6803](https://github.com/MCPJam/inspector/pull/6803) [`584117c`](https://github.com/MCPJam/inspector/commit/584117c76cabb860fd3391546204b3291b557caf) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - When a host doesn't advertise `serverResources`, an MCP App's `resources/read` now fails with "This host does not allow resource reads." instead of "Method not found". The error code stays -32601, and the message is exported as `RESOURCE_READS_DISABLED_MESSAGE` from `@mcpjam/sdk/widget-runtime`.

- [#6872](https://github.com/MCPJam/inspector/pull/6872) [`befe8c7`](https://github.com/MCPJam/inspector/commit/befe8c79fc83658e45e96acf776a80d75eb39156) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Evals can discover and call MCP App view tools under the suite tool policy. Dispatched view tools count toward assertions by their original names. Views stay mounted for a turn and views with tools carry across prompts; suites may therefore observe new calls or changed outcomes. Use `view:make_move` to allow or deny a view tool in a suite policy; unqualified server tool names are still validated before the run.
  
  Do not warn about unmatched allow names that the runner explicitly defers until tools become available.

- [#6844](https://github.com/MCPJam/inspector/pull/6844) [`4dbef72`](https://github.com/MCPJam/inspector/commit/4dbef72d18e15e24316b090e853ec1123d7be53f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Keep chat running when a saved server cannot connect, and name the server and remedy when a recorded run is blocked. Chat-session API responses now list skipped servers.

- [#6906](https://github.com/MCPJam/inspector/pull/6906) [`2c5f17b`](https://github.com/MCPJam/inspector/commit/2c5f17bc91bf8304e429c435ebc1964582014ea6) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Release the latest Inspector, CLI, and SDK improvements together.

- [#6832](https://github.com/MCPJam/inspector/pull/6832) [`e0b2724`](https://github.com/MCPJam/inspector/commit/e0b2724c5d7c1e91cfeb4c027c0feac47622f046) Thanks [@weimar-torres-herrera](https://github.com/weimar-torres-herrera)! - When the server under test presents a TLS certificate that Node.js does not trust, the local inspector's OAuth proxy now answers 502 with "The server's TLS certificate could not be verified" followed by Node's own message, instead of a 500. The OAuth Debugger shows that message without "Backend debug proxy error" and no longer reports it as an MCPJam error. The SDK adds `tlsTrustFailure`, `isTlsTrustFailure` and the `transport/tls_untrusted` error code.

- [#6883](https://github.com/MCPJam/inspector/pull/6883) [`8f0c006`](https://github.com/MCPJam/inspector/commit/8f0c0061557269a3402fb1ac37e60e7dd7cedf81) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Resolve API chat turns through reusable environments while preserving empty selections and continuation pins.

- [#6846](https://github.com/MCPJam/inspector/pull/6846) [`c80698f`](https://github.com/MCPJam/inspector/commit/c80698f945f03368fcefa74f830bf4e7664d984e) Thanks [@prathmeshpatel](https://github.com/prathmeshpatel)! - Forward renewable MCPJam authentication, billing project, and caller-owned lease scope to goal-completion judges.

- [#6873](https://github.com/MCPJam/inspector/pull/6873) [`b04d738`](https://github.com/MCPJam/inspector/commit/b04d73842b43cb72f8759820aadc6745957a39be) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Start new Claude and Cursor clients on Haiku 5.5, and say in the Playground composer when a client's saved model needs sign-in instead of only disabling Send.

- [#6796](https://github.com/MCPJam/inspector/pull/6796) [`19b28fd`](https://github.com/MCPJam/inspector/commit/19b28fd17c247cfc92c7787fe526bd2ff070d4cf) Thanks [@olaservo](https://github.com/olaservo)! - `server doctor` reports a skills server that omits the `ttlMs` and `cacheScope` the stable Skills extension spec requires on `skills/list` and `skills/get`, lists a file without its `size`, or declares the extension without the `resources` capability. The skills check is `error` for such a server, the doctor's status is `partial`, and `mcpjam server doctor` exits 1, so a CI step that runs the doctor fails for a server built against the draft spec until it sends the required fields. The skills check also carries its findings as data (`checks.skills.findings`), which the hosted doctor uses instead of its sentence.

- [#6796](https://github.com/MCPJam/inspector/pull/6796) [`19b28fd`](https://github.com/MCPJam/inspector/commit/19b28fd17c247cfc92c7787fe526bd2ff070d4cf) Thanks [@olaservo](https://github.com/olaservo)! - Preserve `ttlMs` and `cacheScope` on `skills/get` and `resources/directory/read` results. `getServerSkillResult` and `assertSkillsGetEnvelope` return the `skills/get` envelope with them, and a verified skill loaded by URI carries them.

- [#6797](https://github.com/MCPJam/inspector/pull/6797) [`c5cbf41`](https://github.com/MCPJam/inspector/commit/c5cbf4116ac498d8f1953444273facd829f57968) Thanks [@olaservo](https://github.com/olaservo)! - Bring the host side of Skills over MCP in line with the stable spec: `bash` and `read_server_resource` always ask while a server-provided skill is loaded, and an org provider on the local runtime, which cannot resume after an approval, refuses such a turn; file reads are held to the manifest the skill was loaded under, read only from the load that wrote it; captured server skills carry the origin banner and are re-checked against their stored digest; verification uses the spec's 16 MiB budget while one tool result is capped at 256 KiB; a URI two servers serve resolves with the `server` hint; a colliding captured ref is disambiguated instead of dropped; relative references resolve like paths; verified reads are cached in memory per manager and dropped when the server is removed.
- Updated dependencies [[`6c62260`](https://github.com/MCPJam/inspector/commit/6c6226026b8bc9412cd7643345145eec2ded1e93)]:
  - @mcpjam/evaluators@0.6.0

## 10.1.0

### Minor Changes

- [#6788](https://github.com/MCPJam/inspector/pull/6788) [`5e5b326`](https://github.com/MCPJam/inspector/commit/5e5b32613bf19bdf4158f1ef4ae762b5ae5e7bf5) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add an agentLoop host setting to select a vendor harness while retaining the host's MCP client. Preserve existing config hashes when the setting is absent.

## 10.0.0

### Major Changes

- [#6714](https://github.com/MCPJam/inspector/pull/6714) [`9fe6b0c`](https://github.com/MCPJam/inspector/commit/9fe6b0c2af9501860f0642cbbb0a114eac965284) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Require an online MCPJam login or organization `sk_` API key before every official eval, including BYOK and uploads-off runs. The SDK reads the saved CLI login after explicit credentials and `MCPJAM_API_KEY`; explicit failures never fall back. CI never opens a login browser.
  
  Record one idempotent start per logical run. The start-run request sends only the credential and any MCPJam API headers you configure, project selection, client version/surface, run-start ID, planned iteration count, provider names, and client-profile usage. It sends no prompts or results; MCPJam-hosted inference still sends prompts through MCPJam to the model, as before. Planned iterations are not completed work or a charge. Analytics opt-out does not disable this request. Bounded retries stop execution on an outage; there is no offline validation cache.
  
  Deploy the backend start-run endpoint before publishing SDK 10, CLI 6, and Vitest 0.3. Earlier package versions retain their existing behavior.

- [#6723](https://github.com/MCPJam/inspector/pull/6723) [`4b9d2b4`](https://github.com/MCPJam/inspector/commit/4b9d2b480098e9b5c94f3e69d520bae0fb298621) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Require a platform payment before each official eval iteration, including BYOK and runs with uploads disabled. Code-first EvalTest callbacks that issue more than one prompt must declare `billableSteps`; the default is one. Authored corpus and suite-file cases derive this count from their prompt steps. Provider-internal model/tool loops do not add prompt steps.
  
  Callback retries reuse the payment and reset the per-attempt prompt counter. Attempts that exceed the declaration stop before the extra prompt. Using fewer prompts does not automatically refund the declaration. A local crash creates no new refund entitlement; existing server-verified refunds remain unchanged.
  
  Suites share one authenticated start and retain payment receipts through reporting. A refused payment stops queued work and preserves completed paid results. Deploy the compatible backend and Inspector proxy before publishing these packages; result uploads use receipts to avoid collecting the same fee twice.

### Minor Changes

- [#6462](https://github.com/MCPJam/inspector/pull/6462) [`1548509`](https://github.com/MCPJam/inspector/commit/154850937b5025fa3be4284101bd015060b21c12) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `parsePluginBundle` reads OpenAI's keyed `.app.json` (`{ "apps": { "<server>": { "id": "plugin_asdk_app_…" } } }`): a registered app runs through the bundle server of the same name (`binding: "registered"`, `status: "bound"`) and is otherwise `unresolved`, never reported runnable, since ChatGPT's app directory is not reachable from MCPJam. A keyed file may declare at most as many apps as a bundle may declare servers (`maxMcpServers`). An unreadable, invalid or oversized app file now skips only its own apps (`skipped` kind `"app"`) instead of rejecting the bundle. The display name is read from OpenAI's `interface.displayName` (the `com.mcpjam` namespace still wins; a display name or icon left as an unresolved `[TODO: …]`, in either `interface` block, or a display name that isn't a string, is reported and ignored, and the copy kept in `extensions` leaves it out), and the manifest gains a typed `onboarding` field: the `extensions["com.openai"].onboardingSkill` reference is kept only when it names a skill the bundle loaded, including long paths the secret screen would otherwise drop, and removed otherwise.

- [#6465](https://github.com/MCPJam/inspector/pull/6465) [`d1b7910`](https://github.com/MCPJam/inspector/commit/d1b7910d5322a3ea96444d200b62fc98718cdb47) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Plugin file sources can report POSIX `mode` bits, and the Node directory and ZIP sources now do; a ZIP entry whose mode marks it as a symbolic link, or as any other type that is neither a regular file nor a directory, is reported as a link, which the parser rejects, rather than as an executable file. `parsePluginBundle` lists the files that carry an executable bit (`executableFiles`; special bits are never kept), records the parser revision it applied (`interpretation.revision`, from the new `PLUGIN_PARSER_REVISIONS`), and returns an `executionDigest` over the bundle hash, the executable files, and the profile and revision. Two parses with the same digest can share a stored version and a runtime cache entry; different executable bits or a different interpretation of the same bytes cannot, while ZIP timestamps and compression do not matter. `bundleHash` keeps its meaning.

- [#6456](https://github.com/MCPJam/inspector/pull/6456) [`f575aca`](https://github.com/MCPJam/inspector/commit/f575acaadb73efaa52f4a010b1e14df846181d8e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `parsePluginBundle` takes a `profile` option. The default, `strict`, reads Agent Plugins 1.0 exactly as before. `openai-compatible` also reads the layouts OpenAI documents for Codex plugins: a `.codex-plugin/plugin.json` overlay beside a root `plugin.json` (which a root `extensions["com.openai"]` object replaces rather than merges with), or, when there is no root manifest, `.codex-plugin/`, `.agent-plugin/` or `.claude-plugin/plugin.json`. A root manifest stays authoritative and an invalid one is never rescued by a legacy manifest. Every result now carries `interpretation` (profile, layout, manifest path and any overlay), so callers can store how a bundle was read next to what it contains.

- [#6459](https://github.com/MCPJam/inspector/pull/6459) [`1601df7`](https://github.com/MCPJam/inspector/commit/1601df756c70a8a354adf3e848beefbc94ebe3da) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Under the `openai-compatible` profile, `parsePluginBundle` reads the MCP servers of Codex and Claude packages: the file or inline object a legacy manifest's `mcpServers` names, else `.mcp.json`. When a legacy manifest declares `mcpServers`, a `.mcp.json` it doesn't name is reported as ignored. Each entry is rewritten into a strict Agent Plugins entry (`http` becomes `streamable-http`, an absent type is inferred from `command` or `url`, `cwd: "."` becomes the plugin root, `${CLAUDE_PLUGIN_ROOT}` and `${CLAUDE_PLUGIN_DATA}` become the portable placeholders) and then validated by the same rules as a root `mcp.json`. A disabled entry, or one mixing stdio and HTTP fields, is skipped on its own with its reason; a root `mcp.json` is still never inferred or rewritten.

- [#6461](https://github.com/MCPJam/inspector/pull/6461) [`97552cd`](https://github.com/MCPJam/inspector/commit/97552cd3035839c2293c57e1fc801c928f303e88) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Under the `openai-compatible` profile, an MCP server entry may carry `extensions["com.openai"].auth`, which `parsePluginBundle` reads into a typed `auth` descriptor (`none`, `oauth`, `mixed` or `api_key`) through an allowlist of OpenAI's documented fields: endpoint overrides must be absolute `https://` URLs (plain `http://` only on a loopback host) with no credentials (user info, or a path segment, query value or query parameter name that looks like a key) and no fragment, even an empty one, and no whitespace, backslash or control character, so the URL kept is the one checked; credentials are never stored, and an invalid declaration skips only its server. OAuth setup requirements now say whether sign-in is `required` (`mixed` also serves public access), an API key becomes a secret header requirement carrying its `scheme`, and `renderPluginApiKeyHeader` builds the header from a supplied credential without doubling a `Bearer` or `Basic` prefix, or returns `null` for a credential with no token or with a character a header value cannot carry (anything but tab, printable ASCII and Latin-1). A plain-HTTP loopback endpoint is reported as working only in local development, the fields an auth object carries outside the allowlist are reported once for that object, and a declared `none` or `api_key` outranks MCPJam's own `oauth` hint, so neither asks for a sign-in. The strict profile keeps the closed entry schema.

- [#6464](https://github.com/MCPJam/inspector/pull/6464) [`e537343`](https://github.com/MCPJam/inspector/commit/e53734315a4d7a40385209e8bbe152fb1a48ad8d) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `parsePluginBundle` follows more of the Agent Plugins 1.0 MCP rules: a remote URL carrying user info, a fragment (even an empty one), whitespace, a backslash or a control character, or a path segment, query value or query parameter name that looks like a credential, or without exactly two slashes before its host, invalidates its server (and is never stored or repeated in an issue), header names that differ only in case invalidate their server, a `${PLUGIN_ROOT}/…` or `${PLUGIN_DATA}/…` working directory that escapes its placeholder is refused, and any `127.0.0.0/8` or `::1` host counts as loopback for plain HTTP. A malformed or non-HTTPS `homepage`, `repository` or `author.url` is now reported and not stored instead of rejecting the plugin, as the spec requires, and one carrying a credential (a user name or password, or a key in its path, query or fragment), or anything URL parsing would rewrite (a backslash, whitespace, a control character, empty user info, or other than two slashes before the host), is reported, without repeating it, and not stored; any other fragment is kept, and a long slug of words is not read as a key; a non-string `author.name` or `author.email` is rejected and unknown `author` fields are reported.

- [#6713](https://github.com/MCPJam/inspector/pull/6713) [`f11b31d`](https://github.com/MCPJam/inspector/commit/f11b31d0024a0af90f916377a1043aa0e1febc1a) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add the Node-only `@mcpjam/sdk/platform-auth` entry, which reads and refreshes the saved `mcpjam cloud login`. The CLI now uses it, so the CLI and SDK share one saved login. The file format and location are unchanged.

### Patch Changes

- [#6743](https://github.com/MCPJam/inspector/pull/6743) [`a6526ec`](https://github.com/MCPJam/inspector/commit/a6526ece1f98a39d4f70a70c6a1cb7e606553954) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Use Claude Haiku 5.5 for newly created Claude Code clients.

- [#6738](https://github.com/MCPJam/inspector/pull/6738) [`b658d74`](https://github.com/MCPJam/inspector/commit/b658d7481d3083960d08ff8042efc8c04687bf0b) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Explain client availability errors with actionable next steps and offer plan or organization-key actions for models outside the free allowance.

- [#6736](https://github.com/MCPJam/inspector/pull/6736) [`8c8876d`](https://github.com/MCPJam/inspector/commit/8c8876d304995cd14134212e6b3048a7e1c07f82) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Run evals selected by client against their saved environment.

- [#6783](https://github.com/MCPJam/inspector/pull/6783) [`c87419a`](https://github.com/MCPJam/inspector/commit/c87419af3b8962c428b494e7ff5c228e78f00582) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Release the latest Inspector, CLI, and SDK improvements together.

- [#6498](https://github.com/MCPJam/inspector/pull/6498) [`851fbd5`](https://github.com/MCPJam/inspector/commit/851fbd5bd82fdcbe7cb133b35e377cc4bdd2ff2f) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Stop reporting refused model choices as MCPJam failures.
  
  The error catalog gains `provider/model_retired` and `org/model_not_allowed`. The backend `/stream` codes `model_retired` and `model_not_allowed` (HTTP 400) now map to them instead of `internal/unknown`, so a retired model, or a model the organization's provider does not allow, says what to change and no longer pages MCPJam.

- [#6505](https://github.com/MCPJam/inspector/pull/6505) [`4dd0c66`](https://github.com/MCPJam/inspector/commit/4dd0c6632cd3233f20cfbd1ef198ec7b4c4d0002) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `parsePluginBundle` now finds a key in a server URL, an OpenAI auth endpoint or a `homepage`, `repository` or `author.url` when the key is written in letters only or percent-encoded (`sk%2Dlive…`), and refuses or drops that URL as it does any other URL carrying a key. A docs slug of two or more words is still kept.

- [#6506](https://github.com/MCPJam/inspector/pull/6506) [`3360fcb`](https://github.com/MCPJam/inspector/commit/3360fcb18457cd6dd4851f331b7a12129a6cedaa) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A ZIP entry typed as a link is now refused as a link (`PATH_LINK_ENTRY`) even when its name ends in `/`, as the backend's reader already does, instead of being listed as an empty directory.
- Updated dependencies [[`e65357e`](https://github.com/MCPJam/inspector/commit/e65357ead288b4b42f6efb7af6b51643c931c9d9)]:
  - @mcpjam/evaluators@0.5.1

## 9.3.1

### Patch Changes

- [#6385](https://github.com/MCPJam/inspector/pull/6385) [`2dfc194`](https://github.com/MCPJam/inspector/commit/2dfc19414efdda058c675fe7bc634c0108aa2096) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Show a clear generation failure and request ID when a model response cannot be validated.

- [#6420](https://github.com/MCPJam/inspector/pull/6420) [`5777933`](https://github.com/MCPJam/inspector/commit/5777933e2985c3ee60a6723705eabc99e49bafdb) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The Codex client template now reports a ChatGPT desktop build (26.928.20710) as its MCP Apps `hostInfo`, so Apps that require OpenAI's minimum desktop version for the DevDay 2026 extensions (such as Bits & Bolts) run instead of asking for an update.

- [#6405](https://github.com/MCPJam/inspector/pull/6405) [`e62d4d1`](https://github.com/MCPJam/inspector/commit/e62d4d18cf76c23d052eb85e95e4ca953578b297) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Publish hosted MCPJam's egress addresses for IP allowlists, at docs.mcpjam.com/hosted/network and as JSON at app.mcpjam.com/egress-ips.json, and point the "Proxy rejected" guidance to them.

- [#6472](https://github.com/MCPJam/inspector/pull/6472) [`5dd89b5`](https://github.com/MCPJam/inspector/commit/5dd89b54aeae778e45baa79715a7fb581bc11285) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Release the latest Inspector, CLI, and SDK improvements together.

- [#6369](https://github.com/MCPJam/inspector/pull/6369) [`10969cd`](https://github.com/MCPJam/inspector/commit/10969cd9c388d1f48f0503ab4c1289d365855da9) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Carry hosted lease selections for requested-versus-executed model evidence.

- [#6366](https://github.com/MCPJam/inspector/pull/6366) [`6c082bf`](https://github.com/MCPJam/inspector/commit/6c082bf02c80be4474bc533f322f85e7001a5602) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Label AI requests with their client version and surface, and carry the platform agent's hosted model selection.

- [#6417](https://github.com/MCPJam/inspector/pull/6417) [`13d207f`](https://github.com/MCPJam/inspector/commit/13d207f9d9bd4e67f817796d95da6dc723e3c63f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - ChatGPT and Codex clients with the Display modes extension on follow OpenAI's display-mode rules for the Apps plugin extensions host (entrypoint Apps and the model-invoked Apps the extension workspace owns): an App whose resource declares both inline and fullscreen starts fullscreen, a preference picks the starting mode without narrowing the others, and an entrypoint App that says at initialization it can't show fullscreen is refused with a Logs entry instead of being forced fullscreen. Other MCP Apps keep the existing display-mode negotiation.

- [#6415](https://github.com/MCPJam/inspector/pull/6415) [`acc9ddc`](https://github.com/MCPJam/inspector/commit/acc9ddc39ce33a2cce7cef81bf3a5d0c26fbe936) Thanks [@chelojimenez](https://github.com/chelojimenez)! - OpenAI extended forms work over MCP 2026-07-28 (MRTR): the ChatGPT and Codex clients advertise `extensions["openai/elicitation"]` alongside form elicitation, and a form's schema is read from `_meta["openai/elicitation"].requestedSchema` everywhere it is shown, bound and validated. A form whose extension schema is missing or invalid is refused with a described error instead of appearing empty.
  
  SDK: `setMrtrInputCollector` takes `extensionClaims` and `selectFormSchema`, and `runInputRequiredOperation` takes `selectFormSchema`, so an answer collected in-process is validated against the schema the form showed. A collector's extension claims are withheld on 2026-07-28 connections that don't drive MRTR rounds (`supportsMrtr: false`).

- [#6364](https://github.com/MCPJam/inspector/pull/6364) [`3fee6ab`](https://github.com/MCPJam/inspector/commit/3fee6ab3931a5ff47e3f4ec95fd1d08c5aa998c0) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Preserve validated selection origins and own-key markers when reading execution records.

- [#6430](https://github.com/MCPJam/inspector/pull/6430) [`297627a`](https://github.com/MCPJam/inspector/commit/297627a1ec742e1b25db90c64c29ace34a18a311) Thanks [@ZeHuari](https://github.com/ZeHuari)! - Name the MCP server in refused-connection and HTTP 404 connect errors, so a hosted chat or reconnect against a stopped server reports the server as the problem instead of an MCPJam outage.

- [#6396](https://github.com/MCPJam/inspector/pull/6396) [`de063f1`](https://github.com/MCPJam/inspector/commit/de063f1691e9abaed6fa7dfaa9cec856224e50f0) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Restore reliable identity, error grouping, and delivery diagnostics while preserving organization telemetry restrictions and opt-outs.

- [#6421](https://github.com/MCPJam/inspector/pull/6421) [`061e14f`](https://github.com/MCPJam/inspector/commit/061e14f6b51d29fdcb4d0e1f1181916dea3a5068) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Group SDK diagnostics by Sentry's default grouping and approved error codes instead of build-specific file and line positions, and keep verified SDK file and line locations when the SDK runs on Windows.

- [#6340](https://github.com/MCPJam/inspector/pull/6340) [`f12d220`](https://github.com/MCPJam/inspector/commit/f12d22010b1e5ccfdefba798fcf29b8ee4c9f717) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Restrict SDK analytics to bounded run counts and honor telemetry opt-outs again before network delivery.

- [#6332](https://github.com/MCPJam/inspector/pull/6332) [`5ebe792`](https://github.com/MCPJam/inspector/commit/5ebe7925319d9b7e498d64dc41f0f3b801d94eca) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add a reconstructive telemetry boundary for first-party clients.

- [#6340](https://github.com/MCPJam/inspector/pull/6340) [`f12d220`](https://github.com/MCPJam/inspector/commit/f12d22010b1e5ccfdefba798fcf29b8ee4c9f717) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Keep verified SDK file and line locations in packaged diagnostics without sending function names or customer paths.

## 9.3.0

### Minor Changes

- [#6120](https://github.com/MCPJam/inspector/pull/6120) [`2988f2c`](https://github.com/MCPJam/inspector/commit/2988f2cce072de6a7218bfc53900a40a1b74da7a) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The default eval pass threshold is now 70% instead of 100%. A suite with no threshold of its own passes a run when at least 70% of it passes. The new `DEFAULT_SUITE_WIDE_THRESHOLD_PERCENT` export is `70` (`LEGACY_SUITE_WIDE_THRESHOLD_PERCENT` is kept as a deprecated alias), so the reporter's local fallback, `cloud eval export` (`passThreshold: 0.7`) and the inspector's rerun and replay follow it. Suites with a threshold you set keep it, and past runs keep the result they were judged at.

- [#6199](https://github.com/MCPJam/inspector/pull/6199) [`f123d6e`](https://github.com/MCPJam/inspector/commit/f123d6ebeae3e88f4a42069bbff94b5d7da2b31d) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Recognize the refusal codes MCPJam sends when an organization requires its own provider keys for AI features. The SDK exports the codes and how each is handled (`AI_EXECUTION_REFUSAL_CODES`, `AI_REUSED_REFUSAL_CODES`, `AI_REFUSAL_CODES`, `AI_CONFIGURATION_REFUSAL_CODES`, `AI_RETRYABLE_REFUSAL_CODES`, `aiRefusalClass`, `recognizedAiRefusalCode`, `isAiExecutionRefusalCode` and the `AiRefusalCode`, `AiExecutionRefusalCode` and `AiRefusalClass` types), and its error describer maps them to new `org/*` catalog entries (new `orgPolicySlugForCode` export). Directory-readiness observations accept the `platform_cap_reached` and `ai_unavailable` reasons, and `mcpjam eval run` exits 2 for a configuration refusal and 4 for a temporary one.

- [#6247](https://github.com/MCPJam/inspector/pull/6247) [`7f179d5`](https://github.com/MCPJam/inspector/commit/7f179d552aaa1b5871c81f02c1f8a72544a99303) Thanks [@chelojimenez](https://github.com/chelojimenez)! - When an organization requires its own provider keys for AI features, the inspector server reads that policy before it routes a model: MCPJam-provided models, personal keys, keys sent with the request and local runtimes are refused with `org_keys_required`, and a policy that can't be read refuses the run instead of running it. Launch refusals now answer with their code and every listed problem rather than a server error. The SDK's model lease classifier reports these refusals as `policy` (never as a credential problem), and suite-file runs stop with the new `AI_POLICY_REFUSED` error code and `orgPolicy` refusal.

- [#6132](https://github.com/MCPJam/inspector/pull/6132) [`6574269`](https://github.com/MCPJam/inspector/commit/6574269ad7ca942e03049e293811bbfb79c436c9) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Clients can now say whether the MCP App iframe shares the sandbox page's origin (`mcpProfile.apps.sandbox.sameOriginAppIframe`). When it is `false`, every App mounts with `srcdoc` and no `allow-same-origin`, so it runs in an opaque origin where storage throws and fetches send `Origin: null`. Claude, Claude Desktop, ChatGPT and Codex are measured as same-origin (`true`). Copilot is measured as not same-origin (`false`), so Apps in MCPJam's Copilot client now see storage throw and `Origin: null`, like they do in real Copilot. The setting is a toggle in the Clients tab and a "Same-origin app iframe" yes/no row on caniuse.

### Patch Changes

- [#6236](https://github.com/MCPJam/inspector/pull/6236) [`b552b02`](https://github.com/MCPJam/inspector/commit/b552b02828896ed660130bdb6ea87c5ad6b9a9d8) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Host templates now match how real clients treat `esm.sh` when an MCP App loads from it without declaring it. Claude and Claude Desktop no longer allow it, because real Claude blocks those loads. ChatGPT and Codex now allow it by default, because real ChatGPT and Codex load it. Clients already set up keep their old list until the user clicks "Update to latest".

- [#6275](https://github.com/MCPJam/inspector/pull/6275) [`cd3e25a`](https://github.com/MCPJam/inspector/commit/cd3e25a7add70950f4479614ef7e5548bfef55bc) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The bundled Codex and Copilot host templates now match the 2026-10-12 probes. Both connect at protocol 2026-07-28. Codex sends `openai-mcp (Codex)` 1.0.0, follows `nextCursor`, allows clipboard write and offers form elicitation only. Copilot sends `Sydney` 1.0.0 with hostInfo `M365Copilot` 1.0.0, allows clipboard write and advertises serverResources, logging and downloadFile.

- [#6315](https://github.com/MCPJam/inspector/pull/6315) [`39152d5`](https://github.com/MCPJam/inspector/commit/39152d580a5c35831fc22c9f8b3680ebaa007244) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Use GPT-5.6 Luna as the default model for Copilot client templates.

- [#6154](https://github.com/MCPJam/inspector/pull/6154) [`06e4846`](https://github.com/MCPJam/inspector/commit/06e48462f9402c3b841465cb2161aa136a1812bc) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Release the latest Inspector, CLI, and SDK improvements together.

- [#6130](https://github.com/MCPJam/inspector/pull/6130) [`c059870`](https://github.com/MCPJam/inspector/commit/c059870df2f174c9103f475898e0c63cd6d98c0a) Thanks [@chelojimenez](https://github.com/chelojimenez)! - New MCPJam clients now default to Claude Haiku 5.5 (`anthropic/claude-haiku-5.5`) instead of Claude Haiku 4.5.

- [#6175](https://github.com/MCPJam/inspector/pull/6175) [`970b8d4`](https://github.com/MCPJam/inspector/commit/970b8d4fabd081444bb10f4b5fca3b54235d352c) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Organization → AI providers gains a "Default AI model" card under the AI keys card. While "Use your keys for all AI features" is on, work nobody picks a model for (insights and findings, generation, typed decisions, simulated users) runs on this organization model; until an admin chooses one, that work is unavailable. Admins choose it from the organization's eligible providers that can run it, can apply MCPJam's suggestion with one click (it is never applied on its own), test it, and clear it; each row shows the last test's result and time. Like the switch, it is available on Enterprise plans, and a model saved before an organization left Enterprise stays visible and can be cleared. Members see it read-only. Model pickers never use it, and each suite still chooses its own judge. The AI keys card's feature coverage now says when a feature is waiting for the default model, and the billing page, error-code docs and SDK error hints say that Swarm and other background AI run on it.

- [#6169](https://github.com/MCPJam/inspector/pull/6169) [`877ea00`](https://github.com/MCPJam/inspector/commit/877ea00012a2a2cb8aa42acd6ebe8fc76a23ecac) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Preserve organization-key policy refusals as unavailable analysis in readiness results.

## 9.2.0

### Minor Changes

- [#6056](https://github.com/MCPJam/inspector/pull/6056) [`76a9d01`](https://github.com/MCPJam/inspector/commit/76a9d01b17d6ffd19830ed421509dc7d2e06d455) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Muse readiness results carry `readinessKind: "muse-directory-readiness"`, with `isMuseReadinessResult`, and render through `toConformanceReport` under their own name. The platform client adds `startMuseReadinessRun` and the `start_muse_readiness_run` operation; `PlatformReadinessKind` gains `muse` and `PlatformReadinessLane` gains `tool-policy`.

- [#5925](https://github.com/MCPJam/inspector/pull/5925) [`691af06`](https://github.com/MCPJam/inspector/commit/691af066216df8769004153e1ad60eb690ecfb7c) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `@mcpjam/sdk/platform` now says which platform feature each operation belongs to. `OPERATION_FEATURES` maps every operation, deprecated aliases included, to its feature (`null` when released), and `PLATFORM_FEATURES` names each feature. Given the feature availability the platform reports, `isOperationAvailable(name, features)` and `disabledOperations(features)` say what a caller can use. Both fail closed: a feature that is not reported as on counts as off.

- [#5718](https://github.com/MCPJam/inspector/pull/5718) [`912f6c2`](https://github.com/MCPJam/inspector/commit/912f6c259c6099b43b5ac27064dcf87ee309ed2f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `launchGoalRun` and the deprecated `launchJourneyRun` accept an optional `expectedSponsored`, and a launch response can carry `funding` (`sponsored`, `credits`, `total`). When the sponsored split no longer matches, the launch is refused with a 409 and nothing is created; `describeSwarmFundingChange(error)` reads the typed `swarm_funding_changed` details.

### Patch Changes

- [#6081](https://github.com/MCPJam/inspector/pull/6081) [`03b3c2a`](https://github.com/MCPJam/inspector/commit/03b3c2aae53ddbd701776a25279df0af606fdfac) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Each `cloud eval run --file` invocation starts a new run unless `--idempotency-key` is supplied. The CLI prints the retry key before launch and includes it in receipts and launch errors; replayed runs are marked `deduped` in the receipt and human output. Repeating a file command without a key can now start and bill a second run, while retrying with the printed key safely reuses the first.

- [#6083](https://github.com/MCPJam/inspector/pull/6083) [`c633019`](https://github.com/MCPJam/inspector/commit/c633019c9a362cf371c4aa0d98f1caf2fe0d38dd) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Eval suite files now preserve per-case scenario metadata in both schema dialects. Exporting a UI-owned suite uses a stable `s_export_<sourceSuiteId>` identity, and file sync can explicitly clear a removed scenario binding.

- [#6103](https://github.com/MCPJam/inspector/pull/6103) [`555de44`](https://github.com/MCPJam/inspector/commit/555de4414f5241f65fa24d734b1979dc44d98644) Thanks [@nachocossio](https://github.com/nachocossio)! - The hosts page no longer crashes with `Cannot read properties of undefined (reading 'provider')` on a host whose model id is outside the hosted catalog. The backend stores such a host's selection as `{ source: "legacy", modelId }`, without a `fallback`, and the editor's dirty check passed it to `selectionConfigKey`, which read `fallback.provider`. `selectionConfigKey` now accepts a stored legacy selection and keys it as the backend's stored form.

- [#6002](https://github.com/MCPJam/inspector/pull/6002) [`f4d6fa8`](https://github.com/MCPJam/inspector/commit/f4d6fa867bd952f7f3af2e8b926f3739d5d42681) Thanks [@olartgabo](https://github.com/olartgabo)! - Accept `@sentry/node` 10 as the optional Sentry peer (`^8.55.0 || ^10.0.0`). The SDK's error reporting only uses `NodeClient`, `Scope`, `defaultStackParser` and `makeNodeTransport`, which both majors provide.
- Updated dependencies [[`f693f65`](https://github.com/MCPJam/inspector/commit/f693f6557be383db27974a4287736d385670fa9e)]:
  - @mcpjam/evaluators@0.5.0

## 9.1.0

### Minor Changes

- [#6026](https://github.com/MCPJam/inspector/pull/6026) [`da3b8ac`](https://github.com/MCPJam/inspector/commit/da3b8ac30d2cc914be838637b5422bd66f6dd514) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add Muse (Meta) connector readiness: `gatherMuseReadinessEvidence` and
  `gradeMuseReadiness`, a third directory-readiness publisher beside Claude and
  OpenAI, graded against Meta's connector guidelines at muse.ai/platform/docs.
  
  Muse adds no MCP extension, so most of its rules are about behaviour. The run
  has four lanes and two verdicts. The `technicalStatus` verdict comes from the
  wire alone: HTTPS and redirects, a combined read/write tool must not claim to be
  read-only, and no credential may appear in a tool listing. The `status` verdict
  adds the §5 submission, read from a submission profile with all fields optional.
  That covers the overview, contacts, attestations, tool documentation,
  integration credentials, the read-only option, the test account, a way to test
  without real charges, and a declared Read / Write / Sensitive-write class for
  every tool, checked against the server's own annotations. Heuristics for
  sensitive writes, writes hidden behind reads, money-movement or trade tools,
  and descriptions that steer the agent all go in experience-insights and never
  decide either verdict.
  
  Every result carries a suggested classification sheet, and
  `formatMuseClassificationSheet` renders it as the Markdown table §5.6 asks
  submitters to include in their documentation. The policy corpus is pinned by
  hash (`npm run muse-policy:sync` / `muse-policy:check`), with a weekly drift
  workflow.

### Patch Changes

- [#6048](https://github.com/MCPJam/inspector/pull/6048) [`97cf1e5`](https://github.com/MCPJam/inspector/commit/97cf1e5c1db438eeae7976e814b40efd00a7e8bb) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Release the latest fixes and improvements for Inspector, CLI, and SDK.

## 9.0.0

### Major Changes

- [#5912](https://github.com/MCPJam/inspector/pull/5912) [`ce59e1a`](https://github.com/MCPJam/inspector/commit/ce59e1acd2a89c3d8f1b3828fb39b7bc51977144) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Move to AI SDK 7 (`ai@7`) and the v7 line of every model provider package.
  
  `@mcpjam/sdk` now requires Node.js 22 or later, depends on `ai@7`, and emits model-visible MCP tool images as AI SDK 7 `file` parts (`{ type: "file", mediaType, data: { type: "data", data } }`) instead of `media` parts, which AI SDK 7 rejects. Read image parts with the new `readModelOutputImage`, which also accepts the older `media` and `image-data` shapes. Model-visible MCP tool images now reach the model in runs driven by the SDK, which its older provider packages had been dropping.
  
  `@mcpjam/chat-ui` now peers on `ai@^7` and `@ai-sdk/react@^4`.

### Minor Changes

- [#5890](https://github.com/MCPJam/inspector/pull/5890) [`d27c3aa`](https://github.com/MCPJam/inspector/commit/d27c3aab7f10cac025e121533e02c439193d3879) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Rerun a finished eval run's failed cases as a new run with `mcpjam cloud eval rerun <run-id> --failed` (add `--dry-run` to see which cases would rerun and why), `POST /api/v1/projects/{projectId}/eval-runs/{runId}/rerun`, or the SDK's `rerunEvalRun` and `getEvalRunRerunPreview`. The platform picks the cases. The new run records `rerunOfRunId` and `rerunScope`, and because it ran only what failed, it no longer counts toward the suite's latest run, trends, totals or comparison baselines.

- [#5923](https://github.com/MCPJam/inspector/pull/5923) [`8d36d95`](https://github.com/MCPJam/inspector/commit/8d36d95c3d0af04fcb20adaf8f8c237db04847a5) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A request refused because a feature is not enabled for your organization now says so in a machine-readable way. The answer stays `403 FORBIDDEN`, and `details` now carries `code: "FEATURE_UNAVAILABLE"` and the gated `feature` when the platform names it. The hosted browser answers the same way instead of `422 BROWSER_NOT_AVAILABLE`. The SDK adds `isFeatureUnavailable(error)` to tell that refusal apart from a permission denial.

### Patch Changes

- [#5941](https://github.com/MCPJam/inspector/pull/5941) [`c858114`](https://github.com/MCPJam/inspector/commit/c8581142c299ba071061b39cec7e000098b74490) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Claude directory readiness now requires `annotations.title` on every tool. A top-level `title` alone no longer passes `claude.tools.title-present`, because Claude's directory listing reads only the annotation and flags every tool without one as "Missing title annotation". MCPJam's own MCP server now sets `annotations.title` on every tool too.

- [#5950](https://github.com/MCPJam/inspector/pull/5950) [`0480237`](https://github.com/MCPJam/inspector/commit/04802370345d780d2b3c897f870e141f824df903) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Platform operation descriptions state facts instead of instructions. They no longer tell an agent where to start, what to check first, or to fetch a skill, and they no longer name tools or CLI commands an MCP client cannot reach. Several descriptions are corrected: `publish_study` creates a new study on every call (it is not idempotent), `get_capabilities` reports only the Swarms feature flag among betas, `update_project` can remove access when it makes a project private, and the judge and insight requests overwrite stored results when forced. `create_project_server`, `update_project_server`, `connect_project_server` and `call_server_tool` now link the API or MCP specification they follow.

- [#5873](https://github.com/MCPJam/inspector/pull/5873) [`c98c559`](https://github.com/MCPJam/inspector/commit/c98c559372ae41d8dcb930ff06f1b0d708026cb9) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Cut a fresh release of @mcpjam/inspector, @mcpjam/cli, and @mcpjam/sdk.
  
  This changeset carries no code changes. It ships the latest work on main and bumps all three packages in the same run so the published CLI depends on the new @mcpjam/sdk instead of the previous one.

- [#5946](https://github.com/MCPJam/inspector/pull/5946) [`65a9328`](https://github.com/MCPJam/inspector/commit/65a932884e17ca0bb62c506c8506f310580a5f1b) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Cut a fresh release of @mcpjam/inspector, @mcpjam/cli, and @mcpjam/sdk.
  
  This changeset carries no code changes. It ships the latest work on main and bumps all three packages in the same run so the published CLI depends on the new @mcpjam/sdk instead of the previous one.

- [#5969](https://github.com/MCPJam/inspector/pull/5969) [`e08ed12`](https://github.com/MCPJam/inspector/commit/e08ed12f8f66e100cf99913241bd8f543c06f710) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Release the latest changes on main for inspector, CLI, and SDK together so the CLI uses the updated SDK.

- [#5922](https://github.com/MCPJam/inspector/pull/5922) [`cf2a57e`](https://github.com/MCPJam/inspector/commit/cf2a57e9241d531bc36225dbf3235893c90cd30e) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Support durable swarm Stop requests. Runners poll every five seconds and abort active work when cancellation is reported. Show Stop requested during background cleanup and Stopped after settlement, including after refresh. Expose optional cancellation and cleanup fields through goal and legacy journey APIs and SDK types.

## 8.21.0

### Minor Changes

- [#5809](https://github.com/MCPJam/inspector/pull/5809) [`1b5edf1`](https://github.com/MCPJam/inspector/commit/1b5edf10c46b123fbbd7b7315d8616a8f8d2c611) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Results compare by effort, temperature, source and connection, not just by model id. Runs and iterations carry a `targetKey` (the model id for a default selection, so existing history is unchanged), and the evals tab keys columns, baselines, deltas, the case timeline, lanes, filters and Performance by Model by it, always naming a set effort ("Sonnet 5.5 · High", even alone) and otherwise only what differs. Past runs show their effort everywhere: the run header, run chips, the verdict hero, findings rows and the swarm run page columns (client, then "model · effort"). The SDK adds `comparisonKey`, `isDefaultSelection`, `selectionDistinguishers`, `executionVariantSelectionKey` and `defaultReasoningEffort`, and an eval execution variant gains an optional `selectionKey` (set only for a non-default selection, so every existing verdict key is unchanged). `--compose-model-selection` and `run_eval_suite` compose accept several selections of one model. The case editor counts an effort-only edit as a change.

- [#5760](https://github.com/MCPJam/inspector/pull/5760) [`f9dfb60`](https://github.com/MCPJam/inspector/commit/f9dfb60beab2cd8a13ed88c3fc0678741e1ea0a4) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Reasoning effort is settable through the platform operations that MCP, the in-app agent and the CLI share. `update_client` (`set.modelSelection`), `create_project_environment`, `update_project_environment`, `ensure_adhoc_environment`, `update_eval_suite` (`executionConfig.modelSelection`) and the eval case operations (`models[].selection`) accept a whole model selection, and `run_eval_suite` / `run_eval_case` `compose` accepts `modelSelection` / `modelSelections` (one cell per selection). A `reasoningEffort` shorthand on the update operations edits the effort on the selection the target already has, and is refused with "send `modelSelection`" when there is none. `send_chat_message` takes `reasoningEffort`. `HostRunner` gains a `reasoningEffort` option that is applied through the AI SDK provider's own option (and refused at construction when the model has no effort control), and `runWithClient` now applies a saved hosted selection's `settings` instead of deleting them.

- [#5809](https://github.com/MCPJam/inspector/pull/5809) [`1b5edf1`](https://github.com/MCPJam/inspector/commit/1b5edf10c46b123fbbd7b7315d8616a8f8d2c611) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The saved model selection is the one stored copy of a config's model. Routing and billing read it: a `hosted` selection runs on MCPJam credits, `org` on the organization's connection, `local` on the caller's own provider, and a stored `{ source: "legacy" }` selection means "your own key only" and never runs on MCPJam credits. A config with no selection yet (an older row) keeps today's behaviour exactly until the backend's one-time labelling has run. The v1 API returns `modelSelection` (plus a `modelSelectionOrigin` / `selectionOrigin` / `judgeSelectionOrigin` marker when the platform chose it) on environments, test cases, a suite's execution config and its judge; `modelId` / `model` stay on every response, computed, and stay accepted on input as a shorthand. `requestEvalRunJudge` (and `POST …/eval-runs/{runId}/judge`) accepts `modelSelection` for the run's judge. CLI `--model` and suite-file `model` keep working.

### Patch Changes

- [#5760](https://github.com/MCPJam/inspector/pull/5760) [`f9dfb60`](https://github.com/MCPJam/inspector/commit/f9dfb60beab2cd8a13ed88c3fc0678741e1ea0a4) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Codex hosts can now run at a reasoning effort. Both Codex transports apply low, medium, high and xhigh through their own runtime option (exec `reasoningEffort`; app-server `turn/start` effort), so a Codex turn at an effort runs instead of being refused. A host's saved effort takes part once `/web/host/runtime-config` returns the host's `modelSelection` (the backend half); until then, an effort sent with the turn is what applies. The turn's effort also rides the harness model-broker lease start so the backend can verify what reaches the wire. Claude Code carries the mapping code (`effort` option, adaptive thinking, the effort env instead of `unset`) but stays inert and still refuses an effort until it is verified live. Organization cloud connections no longer refuse an effort in the inspector; the backend applies it per provider, and the SDK offers it for the same provider families as a direct call.

- [#5866](https://github.com/MCPJam/inspector/pull/5866) [`c07f314`](https://github.com/MCPJam/inspector/commit/c07f314855bb99649db7ed5b193a0861c3ddddb1) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Cut a fresh release of @mcpjam/inspector, @mcpjam/cli, and @mcpjam/sdk.
  
  This changeset carries no code changes. It ships the latest work on main and bumps all three packages in the same run so the published CLI depends on the new @mcpjam/sdk instead of the previous one.

- [#5816](https://github.com/MCPJam/inspector/pull/5816) [`0bc140f`](https://github.com/MCPJam/inspector/commit/0bc140fa65a7385079a167e561d7cf111ea1d202) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Report an HTTP error status from the user's MCP server (a 404 at the wrong endpoint path, a 405, the server's own 500) as a 424 `UPSTREAM_HTTP_ERROR` that names the status, instead of a masked hosted 500. The SDK error describer classifies these as `server/http_error`.

## 8.20.1

### Patch Changes

- [#5784](https://github.com/MCPJam/inspector/pull/5784) [`345686f`](https://github.com/MCPJam/inspector/commit/345686f5dabd9d8120d3968b85876cfc15a3005b) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Release the latest Inspector, CLI, and SDK updates. Fix case import environment selection and report recurring import errors, capture stale code-split chunk failures in browser Sentry, and explain intentional client CSP blocks without unnecessary alerts.

## 8.20.0

### Minor Changes

- [#5749](https://github.com/MCPJam/inspector/pull/5749) [`d38ca05`](https://github.com/MCPJam/inspector/commit/d38ca055b280293f043578f643b399e0ce0e30c0) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add the reasoning-effort helpers to `@mcpjam/sdk/browser`: `supportedReasoningEfforts` (what a control may offer for a model on a route or harness), `reasoningEffortProviderOptions` (moved from the inspector), `selectionConfigKey` (selection identity including settings) and `selectionIfMatches`. The level tables stay on `@mcpjam/sdk/host-config/internal`.

  Behaviour change on the direct route: `reasoningEffortProviderOptions` now refuses model/level pairs the provider documents as unsupported instead of forwarding them, so a saved direct selection that used to reach the provider and fail there now gets `capability_missing` up front. This covers Opus 4.5 with `max`, Haiku and Sonnet 4.5 and earlier, `gpt-5` with `none`, `gpt-5.1` with `minimal`, Codex with `none`, `-pro` and `-chat` models, `o1-mini`/`o1-preview`, and Gemini 3 Pro with `minimal`.

### Patch Changes

- [#5773](https://github.com/MCPJam/inspector/pull/5773) [`63c7ce8`](https://github.com/MCPJam/inspector/commit/63c7ce81022fbfed75fd12dfb7390a7daac64447) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Cut a fresh release of @mcpjam/inspector, @mcpjam/cli, and @mcpjam/sdk.

  This changeset carries no code changes. It ships the latest work on main and bumps all three packages in the same run so the published CLI depends on the new @mcpjam/sdk instead of the previous one.

## 8.19.0

### Minor Changes

- [#5701](https://github.com/MCPJam/inspector/pull/5701) [`fe05660`](https://github.com/MCPJam/inspector/commit/fe056606b85443648a94cbf58a92e91a68c470c8) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add `runSuiteFile(sourceText, options)`: run an MCPJam suite file locally against explicitly bound MCP servers and decide it with the v2 verdict policy — the engine behind `mcpjam test <file>`. It validates the whole file and every selected case before anything connects (direct `toolCall` steps, widget/render and discovery assertions, gating assertions on tool results or per-call latency, suite-standard suppressions and gating judges are refused up front, as are ineligible imports and unused approvals), connects only the target servers, freezes their tool catalog and enforces the suite's `toolPolicy` per iteration (a denied call never reaches the server, is recorded with its `toolCallId`, and is excluded from graded calls and tool spans), pre-mints MCPJam leases for hosted inference or uses explicit BYOK provider keys, runs cases through the same corpus conversion and graders hosted materialization uses, and aggregates with the shared v2 aggregator. Provider and platform refusals are attributed (a rejected key is a credential failure, never a failing assertion), interrupted runs return partial evidence marked as not a completed gate, and nothing is ever uploaded.

  The result carries a validated `eval-local-run` structured report: the JSON, JUnit (`<properties>` plus a `system-out` explanation) and HTML renderers now narrow on it and show local/emulated provenance, the decision, not-measured diagnostics, policy blocks and un-run judges. `formatLocalEvalRunSummary` renders the same explanation as text. Failures to run throw a typed `SuiteFileRunError` with a stable `code`, `phase` and `category`.

- [#5701](https://github.com/MCPJam/inspector/pull/5701) [`fe05660`](https://github.com/MCPJam/inspector/commit/fe056606b85443648a94cbf58a92e91a68c470c8) Thanks [@chelojimenez](https://github.com/chelojimenez)! - MCPJam-hosted inference (`mcpjam/…` models) can now mint leases as a caller whose credential refreshes — a CLI login's session — instead of only with a fixed `sk_` key. Pass `mcpjamAuth: { getAuth, headers? }` to `HostRunner` (inherited by every clone) or `createModelFromString`, or bind a `McpjamModelLeaseScope` to it with `new McpjamModelLeaseScope({ auth })`. `getAuth` is read for every mint, mint retry and revoke, its credential is sent only to an `https://` origin (or a loopback `http://` one for local development) and never through a redirect, and what a failing callback said is redacted before it reaches the error; a `getAuth` failure that says the credential service could not be reached (`retryable: true`, or a network failure in its `cause` chain) is classified as `unavailable`, anything else as a refused credential; the optional `headers` go to MCPJam's lease API only, never to the model proxy or a provider, and cannot replace `authorization` or `content-type`. A key and a callback together are refused rather than resolved by precedence, and scopes key auth-callback clients by identity, so two auth contexts never share a lease. The fixed-key path and its `MCPJAM_API_KEY` fallback are unchanged.

  `McpjamLeaseError` now keeps the refusal's structured `details`, and the new `classifyMcpjamLeaseError` reads it: a billing code wins wherever it appears — including nested under an auth-shaped `FORBIDDEN` envelope — so a free-allowance or spend-budget refusal is reported as `billing`, not as bad credentials.

- [#5707](https://github.com/MCPJam/inspector/pull/5707) [`9094f76`](https://github.com/MCPJam/inspector/commit/9094f7622ecd70646d4327a45dcb28a8fb2184a6) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add `send_feedback`: one way to tell the MCPJam team about MCPJam itself (a bug, a missing capability, something confusing) at the moment you hit it. The text is sent to the MCPJam team (outside your organization) and kept for 180 days; it is stored in MCPJam's own database and never published.

  - `POST /api/v1/feedback` takes `{ kind, summary, details?, operation?, requestId?, errorCode?, projectId? }` and answers `201 { id, receivedAt, duplicate }` once the report is stored. An identical report within a day comes back as `duplicate: true` instead of being filed twice. Guests get `401`; a project you can't see is `404`; reusing an idempotency key for different content is `409`; bursts get `429` with `Retry-After`.
  - The idempotency key (`Idempotency-Key` or `x-mcpjam-idempotency-key`) is validated strictly on this route: an empty or over-long header, or two headers that disagree, is a `400` rather than silently ignored.
  - SDK: `PlatformApiClient.sendFeedback()`, the `sendFeedbackOperation` (`risk: "exposure"`, no default project), and the `PlatformFeedbackReceipt` / `PlatformFeedbackRequest` / `PlatformFeedbackKind` types.
  - SDK: an `idempotencyKey` passed as an empty string is now sent instead of dropped, so a route that validates keys strictly can refuse it. Routes that read keys leniently still treat an empty key as none.
  - MCP: the `send_feedback` tool (idempotent, `openWorldHint: true`). An `INTERNAL_ERROR` or `FEATURE_NOT_SUPPORTED` from another tool now suggests reporting it with its request id, but never for gateway failures, other client errors, anonymous sessions, or a failing report itself.

- [#5701](https://github.com/MCPJam/inspector/pull/5701) [`fe05660`](https://github.com/MCPJam/inspector/commit/fe056606b85443648a94cbf58a92e91a68c470c8) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add the v2 run verdict aggregator to `@mcpjam/sdk/contract`: `aggregateEvalRunVerdict` and `aggregateEvalCaseVerdict` turn iteration observations into an `EvalVerdictDecision` — validity phase first, then the task verdict, with reasons in vocabulary order — rule for rule the aggregator MCPJam's hosted and SDK-ingest finalization use, and every decision is checked against `evalVerdictDecisionSchema` before it is returned. Malformed evidence or policy throws `EvalVerdictAggregationError` with the same reason the backend gives. `evalV2TrialObservation` and `evalV2IterationHasEvaluatorError` read one iteration's evidence (lifecycle status, result, and the `metadata.scores` / `metadata.evaluationConfig` an SDK upload carries) the way the backend does, so a broken grader is an evaluator error rather than a task failure. Both are held to a run-level parity corpus generated by the backend.

  Also move the tool-policy name and block helpers into the contract: `validateToolPolicyNames` (an unmatched `deny` name throws `UnmatchedToolPolicyNameError`, which now also carries the unmatched `names`; an unmatched `allow` is a warning), `TOOL_POLICY_BLOCK_MARKER` and `isToolPolicyBlockResult`. The Inspector server re-exports them unchanged.

### Patch Changes

- [#5711](https://github.com/MCPJam/inspector/pull/5711) [`7d98fc4`](https://github.com/MCPJam/inspector/commit/7d98fc482fb752aaaaffbd8e853b8f64f82a1fca) Thanks [@chelojimenez](https://github.com/chelojimenez)! - An advisory `toolCalledWith` no longer stops a negative case from loading in `evalTestFromPlatformCase` (and so in `mcpjam test` and `@mcpjam/vitest`) when it comes from a step, the case's checks, or the suite's. An advisory check only warns, so it cannot contradict a case that passes with no calls; the same rule already applied to `toolInputMatches` and `toolResultMatches`. The case scorecard's "contradicts a negative case" warning now skips advisory checks of every kind, including `toolCalledAtLeastOnce` and `firstToolWas`.

- [#5701](https://github.com/MCPJam/inspector/pull/5701) [`fe05660`](https://github.com/MCPJam/inspector/commit/fe056606b85443648a94cbf58a92e91a68c470c8) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Fix BYOK Anthropic models named with the hosted catalog's canonical spelling (`anthropic/claude-sonnet-4.5`): `createModelFromString`, and every `HostRunner` built on it, now calls api.anthropic.com with the reviewed native id (`claude-sonnet-4-5`) instead of an id Anthropic does not serve. Native ids, dated snapshots and ids the table does not know pass through unchanged, and MCPJam-hosted `mcpjam/anthropic/…` routing still sends the canonical id.

  The reviewed table is exported as `ANTHROPIC_NATIVE_MODEL_IDS`, with `anthropicNativeModelId`, from `@mcpjam/sdk` and `@mcpjam/sdk/model-factory`. The Inspector's BYOK Anthropic adapter now reads the same rows, so the models it lists and the id an SDK eval sends cannot disagree.

- [#5701](https://github.com/MCPJam/inspector/pull/5701) [`fe05660`](https://github.com/MCPJam/inspector/commit/fe056606b85443648a94cbf58a92e91a68c470c8) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Fix materialized multi-prompt eval cases (`evalTestFromPlatformCase`, `buildCorpus`, `loadCorpusFromLock`): every prompt after the first is now sent with the iteration's earlier turns as its conversation `context`, as a hosted run sends them, instead of starting a new conversation per prompt. Each iteration still starts a fresh conversation.

  A turn that errors now ends the iteration, as it does hosted: the remaining prompts are not sent, and the iteration is recorded as an execution failure (`failed`, or `timed_out` / `cancelled` when that is what stopped the turn) carrying the turn's error, rather than as a completed iteration whose partial transcript is graded as a task failure.

- [#5702](https://github.com/MCPJam/inspector/pull/5702) [`363fdcb`](https://github.com/MCPJam/inspector/commit/363fdcb25c3e7a9a887b336227d6cc91913ff7b0) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Failed platform API calls now say which request failed. `PlatformApiError` gains `requestId`, read from the response's `x-request-id` header (the id the API logs the request under), including on the two `INTERNAL_ERROR`s synthesized from a real response: an unreadable body and a non-JSON success body. Client-side failures (`NETWORK_ERROR`, `TIMEOUT`, `status: 0`) never reached the API and carry none, and a header not in the shape the API mints is dropped. The CLI puts the id in the error's JSON `details` as `requestId`, so a bug report can quote it and be joined to the server's logs.

- [#5731](https://github.com/MCPJam/inspector/pull/5731) [`e6815e3`](https://github.com/MCPJam/inspector/commit/e6815e3bfaaa76723b2c43a676a25c0bd5115469) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Cut a fresh release of @mcpjam/inspector, @mcpjam/cli, and @mcpjam/sdk.

  This changeset carries no code changes. It ships the latest work on main and bumps all three packages in the same run so the published CLI depends on the new @mcpjam/sdk instead of the previous one.

- [#5682](https://github.com/MCPJam/inspector/pull/5682) [`054f3eb`](https://github.com/MCPJam/inspector/commit/054f3ebd1cd7bcd275eb7ab89b5c16d7597f7fe9) Thanks [@weimar-torres-herrera](https://github.com/weimar-torres-herrera)! - Swarm audience descriptions now accept up to 10,000 characters instead of 2,000.

  The create flow's Describe box shows a live character count and blocks Continue past the cap, instead of failing on submit with "description: Too big". A `.txt` or `.md` file of user research can be attached from a button or dropped on the box; its text is appended under the same count. The web and `/v1` generation routes, `create_swarm` / `update_swarm`, and the SDK/CLI `generate_personas` / `generate_goals` operations share the new cap.

## 8.18.0

### Minor Changes

- [#5674](https://github.com/MCPJam/inspector/pull/5674) [`d9d4fbd`](https://github.com/MCPJam/inspector/commit/d9d4fbd4b594b7829826da6d514ce809bf356cd4) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add `toolInputMatches` and `toolResultMatches`, two assertions that check what went into a tool call and what came back, with patterns. Each reads one unit at a time — a call to `toolName`, or one tool result in scope — and a unit matches only when every pattern in `patterns` matches that same unit, so labels split across several calls or results never add up to a match. `min` (default 1) and `max` count matching units, not all units; `min: 0, max: 0` means none matches, not that the tool was never called. An optional `path`, a JSON Pointer to one top-level key such as `"/elements"`, narrows the match to that argument, or to that key of the result's `structuredContent`. Patterns run on re2js (linear time; no lookaround or backreferences) with one shared `flags` set, and a pattern that does not compile is refused when the check is written.

  `toolInputMatches` requires `toolName`, files at the Tool call stage and can be scoped to a single turn. `toolResultMatches` reads every tool's results unless `toolName` is set, matches the same content `toolResultContains` searches, includes `isError` results, and files at the Response stage.

  Subjects are read with the new `canonicalJsonBounded`, which is byte-identical to `canonicalJson` under its budget and stops as soon as the budget is spent. A unit over 100,000 characters, or a result whose text was truncated for storage, is unreadable rather than truncated, and so are results an incomplete capture never recorded; a verdict any of them could decide is unscored instead of a pass or a fail. Reasons show values only with their keys, so sensitive-key redaction still applies, and scrub token-shaped text out of displayed patterns. Hosted authoring must wait for the matching backend deployment.

### Patch Changes

- [#5688](https://github.com/MCPJam/inspector/pull/5688) [`2b92d4c`](https://github.com/MCPJam/inspector/commit/2b92d4c393f2d8ced45a6b8d46eb710702eeedb1) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Cut a fresh release of @mcpjam/inspector, @mcpjam/cli, and @mcpjam/sdk.

  This changeset carries no code changes. It ships the latest work on main and bumps all three packages in the same run so the published CLI depends on the new @mcpjam/sdk instead of the previous one.

- Updated dependencies [[`d9d4fbd`](https://github.com/MCPJam/inspector/commit/d9d4fbd4b594b7829826da6d514ce809bf356cd4)]:
  - @mcpjam/evaluators@0.4.0

## 8.17.0

### Minor Changes

- [#5563](https://github.com/MCPJam/inspector/pull/5563) [`943bf24`](https://github.com/MCPJam/inspector/commit/943bf24eba36623c430a762ce401bdf59a8f8add) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add a saved model selection type beside a host config's model id.

  `HostConfigInputV2` gains an optional `modelSelection`: the canonical model id, whose credentials serve it (`source: "hosted" | "org" | "local"`), which connection (`connectionRef`, never a key), an optional native or deployment id, optional settings (reasoning effort, temperature) and the permitted fallback. `modelId` stays required. When both are set they must name the same model; the canonicalizer throws on a mismatch instead of picking one. A config without `modelSelection` canonicalizes and hashes exactly as before.

  `@mcpjam/sdk`, `@mcpjam/sdk/browser`, `@mcpjam/sdk/host-config` and `@mcpjam/sdk/host-config/internal` export the types (`ModelSelection`, `ModelConnectionRef`, `LegacyModelSelection`, `RequestedModelSelection`, …) and helpers: `validateModelSelection` (structured issues; rejects unknown keys, so a field like `apiKey` can never be saved), `isModelSelection`, `assertModelSelection`, `selectionFromLegacyModelId`, `isLegacySelection`, `selectionKey` and `defaultFallbackForPurpose`.

  `EvalSuite.runWithClient` only runs hosted MCPJam models. It now refuses a saved client whose `modelSelection` uses an organization or local provider, throwing `UnsupportedModelSelectionError` (exported from `@mcpjam/sdk`, with `source` and `modelId`), instead of running that model on MCPJam's key. Clients with a hosted selection, or with no selection, run exactly as before.

- [#5597](https://github.com/MCPJam/inspector/pull/5597) [`544aa1a`](https://github.com/MCPJam/inspector/commit/544aa1a8fa0ecb174ca0e7afce8ee4bac090eba7) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Share a ten-attempt connection queue across local Inspector tabs and desktop windows, with saved card order, manual priority, cancellation, and automatic recovery after interruption. Add optional caller cancellation to SDK connection startup and OAuth metadata discovery, and await startup resource cleanup before releasing local admission.

- [#5600](https://github.com/MCPJam/inspector/pull/5600) [`afb5862`](https://github.com/MCPJam/inspector/commit/afb586230a7b0abdb3230e07f1b56c251956da15) Thanks [@SebasKoria](https://github.com/SebasKoria)! - Swarms now say when a session never ran, and why, on every tab that shows it.

  A session whose attempt ended before it recorded a single message tested nothing about the server under test. Findings already said "Not run", but the Sessions tab showed an ordinary row with no preview, its detail pane hedged "May not have run" under a judge that tried to grade it, the Findings drawer listed it as "Session 1 (no preview)", and Insights drew the wave as 100% "Not analyzed". None of them said what actually happened, which is how a single endpoint returning 400 on every turn read for three days as "the server has friction at connection".

  - **Sessions detail**: "This session didn't run", with the refusal the attempt recorded, worded the way the Run tab words it. No judge request, and no promote copy for a conversation that does not exist.
  - **Sessions list and Findings drawer**: a "Didn't run" mark instead of an empty preview.
  - **Findings summary**: a "Why sessions didn't run" line naming the most common refusal, beside the existing count.
  - **Insights**: "These sessions didn't run" instead of waiting on or analyzing sessions that have nothing to read, and a one-line count beside a drawn flow when only some of them did.

  `@mcpjam/sdk` gains `swarmSessionNeverRan(lifecycle, messageCount)`, the one rule every surface uses: the attempt ended and the session recorded no message. The backend mirrors it.

  Deploy order: the backend change ships first (`getSession` error fields, `runAttemptStatus` on the swarm drilldown, `journeyRuns:listRunLaunchFailures`, and `notRun` in the insights summary). Against an older backend every surface keeps working: the detail pane falls back to status-only wording, the drawer keeps its old row, the Findings reason line is omitted, and Insights reads the backend's existing empty-transcript skips.

### Patch Changes

- [#5569](https://github.com/MCPJam/inspector/pull/5569) [`5f5f35a`](https://github.com/MCPJam/inspector/commit/5f5f35a47c6ab5a6fe3b2824480301e64f92b50e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Eval surfaces stop creating environments without a server group.

  An eval run takes its servers from the environment's server group alone, so an environment without one runs with no tools (the backend refuses it with `ENV_NO_SERVERS`).

  - `compose.hostServers` (SDK/MCP) and `--compose-host-servers` (CLI) are rejected for eval runs with an error that names `server`/`servers`/`serverGroup` and `--compose-server`/`--compose-server-group`; their help text no longer describes following the client's list.
  - The inspector's "Where it runs" gains a server-group picker. New clients and models take the picked group (never the suite's legacy `serverAttachmentId`), copy only a setup every candidate environment shares, and refuse rather than drop plugin pins, captured server skills or secret grants.
  - The run dialog no longer composes environments from a suite's legacy fields, blocks Start for a target with no server group, and launches a suite without environments through its own configuration.
  - The `/evals` create dialog seeds and requires a server group, like the create page.

- [#5575](https://github.com/MCPJam/inspector/pull/5575) [`06ab898`](https://github.com/MCPJam/inspector/commit/06ab89879cbfcc128feffa3c79bb2b7fde2f9bc0) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Show what each result actually ran on.

  The SDK adds `readExecutionRecord` and `formatExecutionProvenanceLine` (with `summarizeExecutionRecord` and friends) for the backend's execution record, `PlatformEvalIteration.execution`, the run disclosure's per-model `provenance` / `recorded` facts, and an error slug `provider/fallback_prohibited`. Eval iterations (and their scorecard), swarm sessions and chat turns show "Ran on <model> via <rail/connection>, <harness vX>, effort/temperature, max output" with a visible deviation banner, and `mcpjam cloud eval run --wait` prints the same line per iteration. Rows recorded before the record existed show nothing, or "not recorded" in the CLI; nothing is guessed.

- [#5613](https://github.com/MCPJam/inspector/pull/5613) [`a071d2e`](https://github.com/MCPJam/inspector/commit/a071d2e9c189d7a8b8e2aa9e36bbe91d7c878157) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - The OAuth debugger no longer reports an MCP server's own bad reply to the first no-token request (a 500, 404, or bare 403) as an MCPJam error. The message still shows on screen. The SDK adds `isUnexpectedProbeStatus` to spot it.

- [#5561](https://github.com/MCPJam/inspector/pull/5561) [`e66845f`](https://github.com/MCPJam/inspector/commit/e66845febe9e5b57913243b15009a2ec1d2ef2b2) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Explain a model whose provider is not enabled on MCPJam's hosted gateway.

  The error catalog gains `provider/not_allowlisted`. The backend `/stream` code `provider_not_allowlisted` now maps to it instead of `provider/auth_error`, so chat and swarm sessions say the provider is not enabled on MCPJam's hosted gateway, that retrying or changing your API key will not help, and suggest another model or your own provider key.

- [#5578](https://github.com/MCPJam/inspector/pull/5578) [`b5b30d0`](https://github.com/MCPJam/inspector/commit/b5b30d018b5bdee45fd4f8a274f2202b8b9b1dfe) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Send upload bytes through MCPJam's upload routes (MJ-006).

  `reportEvalResults` now sends widget HTML that is too large to report inline to `POST /api/v1/projects/:projectId/eval-ingest/artifacts` as raw bytes with its own `Content-Type`, and reads back the storage id. 429 and 5xx answers retry on the same schedule as every other ingestion call, honouring `Retry-After`; an upload that still fails keeps the widget inline, as before.

  The inspector serves that route, and its widget snapshots, saved views, eval attachments, skill supporting files, screenshots, replay videos and browser profile archives now send their bytes to routes that store them and answer with a storage id. Eval attachments over 19 MB and skill supporting files over 2 MB are refused with a clear message before anything is uploaded.

## 8.16.1

### Patch Changes

- [#5532](https://github.com/MCPJam/inspector/pull/5532) [`85d8d66`](https://github.com/MCPJam/inspector/commit/85d8d66b77502b346f51da7375b70c60505a5927) Thanks [@ZeHuari](https://github.com/ZeHuari)! - The OAuth debugger now says which authorization-server metadata URLs it tried and what each returned, instead of "Last error: null" when every one answered with a 4xx.

- [#5558](https://github.com/MCPJam/inspector/pull/5558) [`3eaec8a`](https://github.com/MCPJam/inspector/commit/3eaec8ae152287b4bc9dd8a7f6db72e830c28450) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Cut a fresh release of @mcpjam/inspector, @mcpjam/cli, and @mcpjam/sdk.

  This changeset carries no code changes. It ships the latest work on main and bumps all three packages in the same run so the published CLI depends on the new @mcpjam/sdk instead of the previous one.

- [#5526](https://github.com/MCPJam/inspector/pull/5526) [`5ae8e46`](https://github.com/MCPJam/inspector/commit/5ae8e461c117832444c403e90e70c844633cf3e1) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Show what an analysis provider may keep in the run disclosure.

  The run disclosure types gain an optional `capture.redaction.providerRetention` fact: the zero-data-retention and no-training policy every platform-key analysis call sends, and what it does not cover. `mcpjam eval run` and the run-disclosure tooltip print an `Analysis providers:` line read off those flags whenever the backend sends the fact. Older backends omit it, and then no line is printed.

## 8.16.0

### Minor Changes

- [#5488](https://github.com/MCPJam/inspector/pull/5488) [`befa526`](https://github.com/MCPJam/inspector/commit/befa5263261db80298b9fed658bb92dfc1fed913) Thanks [@chelojimenez](https://github.com/chelojimenez)! - On a run's scorecard, Connection, Discovery, Tool call and Response each start with a built-in runner check whenever the stage analysis measured that stage. The check reports what the runner itself observed there, in the same Expected / Actual form as the evaluators. It fails only for the runner's own reason: the connection failed, listing tools failed, a call never produced a result, or the server reported a tool error. When one of the stage's evaluators failed it instead (an assertion, the argument matcher, a widget check), the runner check says so and stays undecided rather than repeating the failure. A stage that does not apply to the case shows no runner check. A case's own scorecard lists Tool call and Response only when the case gives the runner a call or response to measure.

  A runner check wears a **Built-in** badge instead of a role and decides nothing on its own. It is not a score row, so gates and the evaluation config are unchanged.

  `STANDARD_CHECKS` gains the two runner checks this needs, `call.completed` ("Tool call completed") and `response.returned` ("Result returned to the model"). The `measuredBy` field of a runner check can now be `"call"` or `"response"` as well as `"connection"` or `"discovery"`.

  The settings tables now label runner checks **Built-in** instead of Required. Response gets its runner check too, and a case's own evaluator table describes its match rows with the case's match options rather than the defaults.

- [#5492](https://github.com/MCPJam/inspector/pull/5492) [`936e037`](https://github.com/MCPJam/inspector/commit/936e0372b89c19b24d34ef16129f79754b886676) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Split the argument check out of the expected-tool-calls score. A hosted case that expects tool calls is now graded by two scorers:

  - `toolCalls:match` (version 3) now covers **selection only**: every expected tool was called, and no turn made more extra calls than `maxExtraToolCalls` allows. A right tool called with a wrong argument no longer fails it.
  - `toolCalls:arguments` (new, at the Tool call stage) checks that the expected tools were called with the expected arguments. Its reason names the tool and the argument, never the value. It is declared only when the case compares arguments (`argumentMatching` is not `"ignore"`).

  Both scorers are required. Together they pass exactly when the old single score did, so an existing gate on `toolCalls:match` keeps its meaning in aggregate. The scorecard shows an **Arguments match** row under Tool call. Runs graded before this change show no such row and render as before.

  **Re-baseline after upgrading.** The set of score definitions changed, so `evaluationConfigHash` changed with it. The first run after this release cannot be gated against a `--baseline` from before it: `eval gate --baseline <older run>` exits 3 (not gateable). Record a new baseline from a run on this version.

  `EVALUATOR_STAGE` (and `GRADER_STAGE`) in `@mcpjam/sdk/contract` now files `toolCalls:arguments` at `call`.

### Patch Changes

- [#5459](https://github.com/MCPJam/inspector/pull/5459) [`048493a`](https://github.com/MCPJam/inspector/commit/048493af764d446457935e4e6ec498eaf7495e6f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Keep persisted conformance runs behind the hosted egress guard.

  `runConformance`'s protocol suite now dials through the fetch attached to the server config — `fetchFn`, then `baseFetch` — which is what the apps and tasks suites of the same run already did. It rebuilt its config from the URL, token and headers alone, so a caller's fetch never reached it and the suite, raw probes and MCP client both, fell back to the global `fetch`. An explicit `protocol.fetchFn` still wins.

  In the hosted inspector, every persisted conformance run — the public `/v1` start route, the GitHub checks worker and the benchmark worker — now dials through the DNS-pinned, hop-by-hop egress guard whoever starts it:

  - the executor defaults the MCP and OAuth transports to the hosted conformance guard when a caller passes none, and both workers now pass it explicitly instead of a bare `{ url }`;
  - a target the guard refuses outright is never handed to a suite. The run records the refusal as each suite's could-not-run reason. This also covers the protocol suite's localhost host-header checks, which open raw sockets that no fetch can guard;
  - a refused or failed dial reaches the stored report as the guard's verdict or one uniform message, never as the address a hostname resolved to or the socket, TLS or DNS error text;
  - the GitHub-check health probe dials the pull request's server through the hosted MCP transport rather than the global `fetch`.

  The CI guard (`check-hosted-manager-base-fetch.mjs`) now also scans `server/routes/shared` and fails when a hosted file imports an `@mcpjam/sdk` entry point that opens its own connection (`runConformance`, the conformance suites, `withEphemeralClient`, `probeMcpServer`, `runServerDoctor` and the like) without being listed with the guard it dials through.

  Local and desktop behaviour is unchanged: every guard, the up-front refusal and the redaction are no-ops outside hosted mode.

- [#5545](https://github.com/MCPJam/inspector/pull/5545) [`6c21ff2`](https://github.com/MCPJam/inspector/commit/6c21ff26bdc639bb1fedc4f49d67615393f5a008) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Cut a fresh release of @mcpjam/inspector, @mcpjam/cli, and @mcpjam/sdk.

  This changeset carries no code changes. It ships the latest work on main and bumps all three packages in the same run so the published CLI depends on the new @mcpjam/sdk instead of the previous one.

- [#5464](https://github.com/MCPJam/inspector/pull/5464) [`6e2f260`](https://github.com/MCPJam/inspector/commit/6e2f2609e45927f7c27bba6542ef8d234372e12a) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Profile pictures and organization logos now upload through the MCPJam backend, which accepts PNG, JPEG, GIF and WebP only and checks the file's own bytes rather than its declared type. The file picker offers only those formats, and a refused file says which formats are accepted.

  Widget snapshots captured by the inspector and uploaded by `reportEvalResults` are now stored as plain text instead of `text/html`, so a stored snapshot is never served as a web page. Replays read the same bytes and render as before.

## 8.15.0

### Minor Changes

- [#5468](https://github.com/MCPJam/inspector/pull/5468) [`3860e31`](https://github.com/MCPJam/inspector/commit/3860e31683fcd1a940586d6433744afff0c861f7) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add rubric checks, an advisory second judge for eval suites. Each grading criterion is asked on its own as a yes or no question with a probability, and a suite can add up to ten choice or score questions with a pass line each. Answers show on the trial scorecard under User value, and a criterion near even odds reads Uncertain. They never gate a run. Settings are edited in the app; the public API refuses `settings.judge.rubricChecks`. The SDK's run-disclosure types gain the `rubricChecks` touchpoint and the `typed_decision` rail routing, and `EVALUATOR_STAGE` gains `judge:rubricChecks`.

### Patch Changes

- [#5487](https://github.com/MCPJam/inspector/pull/5487) [`9f75d30`](https://github.com/MCPJam/inspector/commit/9f75d307d9e87eba261d962ee25dde6bfa110ea2) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Explain connection-refused and HTTP 404 failures with the MCP endpoint and a suggested next step. Preserve authentication handling and underlying transport errors, and omit credentials and query values from the displayed endpoint.

- [#5484](https://github.com/MCPJam/inspector/pull/5484) [`f5f03e1`](https://github.com/MCPJam/inspector/commit/f5f03e1f06c2b4f4b51ddeaa05fe77bdd36782cf) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Cut a fresh release of @mcpjam/inspector, @mcpjam/cli, and @mcpjam/sdk.

  This changeset carries no code changes. It ships the latest work on main and bumps all three packages in the same run so the published CLI depends on the new @mcpjam/sdk instead of the previous one.

## 8.14.0

### Minor Changes

- [#5429](https://github.com/MCPJam/inspector/pull/5429) [`afd161a`](https://github.com/MCPJam/inspector/commit/afd161a67a0f3226f016a078dec68e5af6b93a80) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Negotiate the public API's resource-noun **values** behind `x-mcpjam-api-vocabulary`.

  Three nouns were renamed at the API boundary: scenario → study, journey → goal, wave → swarm run. Operation names, routes, type names and field names could all move behind a deprecated alias, because a caller reaches them by a name it chose. A value cannot: `sourceType` is one field with one string in it, and a client switching on `"scenario"` has no second name to fall back to.

  So the values negotiate. `x-mcpjam-api-vocabulary: 2` asks for the canonical spellings; an absent header means vocabulary 1, byte-for-byte today's contract; anything else is a 400. A response that varies by vocabulary sends `Vary`.

  **What moves under vocabulary 2.** A session's `sourceType` reads `study`; its `parentRef.kind` reads `study` or `goalRun`, with `studyId` / `goalRunId` / `goalRefId` in place of `scenarioId` / `journeyRunId` / `journeyRefId`. A share's `resourceType` reads `study` — and because that value is also a path segment, `/shares/study/{id}` addresses the same rows `/shares/scenario/{id}` does. A trace destination's `sourceTypes` reads `study`.

  **What it accepts.** On the way in, a vocabulary-2 request may name a filter or a path segment by either spelling; a vocabulary-1 request may use only the legacy one. Widening vocabulary 1 to meet vocabulary 2 half way is exactly what makes a negotiation boundary undecidable. A trace destination's stored `sourceTypes` is the one place both are accepted at all times — it is stored configuration, so the vocabulary of the request that wrote it is a fact about that request, not about the row.

  **SDK.** `new PlatformApiClient({ apiVocabulary: 2 })`, or `client.withApiVocabulary(2)` on one you already hold. Separate from `evalVocabulary`, because the two negotiations are separate and a deployment may advertise one without the other — read `getProjectCapabilities()`, which now carries an `apiVocabulary` block beside `vocabulary`.

  **Permalinks** are the exception that proves the rule: `study` and `goal_run` are the canonical resource-type keys, `user_testing_scenario` and `journey_run` still resolve to the same routes, and which one a response carries follows the operation rather than the header. Both spellings stay in the table until general availability, because consumers outside this repo branch on them.

  Storage does not move. The stored literals are still `scenario`; every rename here is a projection at the boundary.

- [#5429](https://github.com/MCPJam/inspector/pull/5429) [`afd161a`](https://github.com/MCPJam/inspector/commit/afd161a67a0f3226f016a078dec68e5af6b93a80) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Rename the public `journey` surface to **goal**, and `sessionsPerTarget` to `iterations`.

  Swarms has called the thing a goal, and its per-target count Iterations, since the authoring flow was rebuilt; the API still said journey and `sessionsPerTarget`. It does not now. Storage is untouched — the Convex tables are still `journeys` and `journeyRuns`, and the stored config field is still `sessionsPerTarget`, exactly as the `scenarios` table stayed put when the public noun became study.

  **Operations.** The 12 journey operations become goal operations: `list_journeys` → `list_goals`, `launch_journey_run` → `launch_goal_run`, `generate_journeys` → `generate_goals`, and so on through the set. The selector is `goalId`, not `goal` — a goal's own task text is what `create_goal` writes, and one name cannot be both.

  **Routes.** `/projects/{id}/journeys` and `/journey-runs` become `/goals` and `/goal-runs`; `/journeys-overview` and `/journey-findings` follow the noun to `/goals-overview` and `/goal-findings`. Renamed responses say `goalId`, `iterations` and `swarmRunId` where they said `journeyId`, `sessionsPerTarget` and `waveId`.

  **SDK.** New `PlatformGoal*` types and `listGoals`…`generateGoals` client methods. `capabilities.can` gains `launchGoalRun` and `cancelGoalRun`.

  **CLI.** `cloud journeys` becomes `cloud goals`, which still answers to the old name. `--goal-id` takes the id, `--journey` still works, and passing both is refused rather than resolved by precedence. `--iterations` replaces `--sessions-per-target` on the same terms.

  **The operations that kept their names.** `get_swarms_overview`, `list_swarm_findings`, `create_swarm` and `update_swarm` did not rename, so they have no deprecated twin to hold the old field spellings. They emit both until general availability — `goalId`/`goalName`/`goalArchived`/`swarmRunId` beside `journeyId`/`journeyName`/`journeyArchived`/`waveId`, and `iterations` beside `sessionsPerTarget` — and accept either on input, never both in one request.

  Nothing is removed. Every old operation is still exported and still executable under its old name with its old input and its old DTO, calling its own old route — they are simply absent from the advertised catalog. Every old route still answers, with its original field spellings and a `Deprecation: true` header naming the successor. A body that mixes the two vocabularies is refused rather than guessed at. Both the operations and the routes go at general availability.

- [#5452](https://github.com/MCPJam/inspector/pull/5452) [`1094e68`](https://github.com/MCPJam/inspector/commit/1094e68843f600c8af5cb17fa7091be30630bf84) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Export `REGISTRATION_ENDPOINT_MISSING_NO_FALLBACK_CLIENT` and `REGISTRATION_ENDPOINT_MISSING_STRICT_CONFORMANCE` from `@mcpjam/sdk/browser`, the messages every OAuth state machine writes when an authorization server has no `registration_endpoint` (with no pre-registered client configured, or under strict conformance).

  The inspector's OAuth debugger now keeps those failures out of its error reporting. It is the server under test not offering dynamic client registration, not an MCPJam fault; the toast still shows it.

- [#5429](https://github.com/MCPJam/inspector/pull/5429) [`afd161a`](https://github.com/MCPJam/inspector/commit/afd161a67a0f3226f016a078dec68e5af6b93a80) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Rename the public `scenario` surface to **study**, and merge its two detail reads into one.

  The product has called this object a study since the create flow was rewritten; the API never followed. It does now, while the preview still makes a rename free. Storage is untouched — the Convex table is still `scenarios` and always will be, the way the `hosts` table stayed put when the public noun became `client`.

  **Operations.** 22 become 21. `list_scenarios` → `list_studies`, `publish_scenario` / `unpublish_scenario` → `publish_study` / `unpublish_study`, and every `*_user_testing_*` operation drops the prefix for `*_study*`. `get_scenario` and `get_user_testing_scenario` were two generations of one read and collapse into `get_study`, which returns the union: the execution settings the first served, plus the environment id and insights envelope the second added. Those last two depend on the caller, not the study, so a share-link visitor gets the settings without them — absent, never null.

  **Routes.** `/projects/{id}/scenarios` and `/projects/{id}/user-testing/scenarios/{scenarioId}` collapse into `/projects/{id}/studies` and `/projects/{id}/studies/{studyId}`; publishing moves to `/environments/{envId}/study`. Responses that named the owning id now say `studyId`.

  **SDK.** New `PlatformStudy*` types and `listStudies`…`rebindStudy` client methods.

  **CLI.** `cloud scenarios` and `cloud user-testing` merge into `cloud studies`, which answers to both old names. `--study` takes the id; `--scenario` still works and passing both is refused rather than resolved by precedence.

  Nothing is removed. Every old operation is still exported and still executable under its old name with its old input and its old DTO, calling its own old route — they are simply absent from the advertised catalog, so no surface can offer one. Every old route still answers, with its original body and a `Deprecation: true` header naming the successor. Both go at general availability.

  One behavior change worth calling out: `get_study` is no longer offered to the in-app assistant. `get_scenario` was, because it carried settings and no visitor content; the merged read carries an envelope that quotes real visitors, and the stricter half decides. `list_studies` is unaffected.

- [#5429](https://github.com/MCPJam/inspector/pull/5429) [`afd161a`](https://github.com/MCPJam/inspector/commit/afd161a67a0f3226f016a078dec68e5af6b93a80) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Rename the public `wave` noun to **swarm run**.

  The last of the three nouns the API never carried over from the product. A swarm run is the batch of sibling goal runs launched together — what the Swarms surface has called it since it shipped, and what its own `/swarms/:id` route already addresses. The API called it a wave.

  Storage does not move. The column is `swarmRunGroupId` and stays that; so does `swarmWaveInsights:*` upstream. Only the public name changes.

  **Operations.** `get_wave_insights`, `request_wave_insights` and `cancel_wave_insights` become `get_swarm_run_insights`, `request_swarm_run_insights` and `cancel_swarm_run_insights`. The selector is `swarmRun`, and `wave` is still accepted as its deprecated alias — passing both is refused rather than resolved by precedence.

  **Routes.** `/projects/{id}/waves/{waveId}/insights` becomes `/projects/{id}/swarm-runs/{swarmRunId}/insights` on all three methods. Responses say `swarmRunId`.

  **SDK.** New `PlatformSwarmRunInsights*` types and `getSwarmRunInsights` / `requestSwarmRunInsights` / `cancelSwarmRunInsights` client methods.

  **CLI.** `--swarm-run` replaces `--wave` on `cloud goals insights`, `request-insights` and `cancel-insights`; `--wave` still works, and passing both is refused.

  Nothing is removed. The old operations are still exported and still executable, calling their own old routes; the old routes still answer with `waveId` and a `Deprecation: true` header. Both go at general availability.

### Patch Changes

- [#5456](https://github.com/MCPJam/inspector/pull/5456) [`09814ca`](https://github.com/MCPJam/inspector/commit/09814cab7c0fd5c1b3ade2606499698214fb4f48) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Cut a fresh release of @mcpjam/inspector, @mcpjam/cli, and @mcpjam/sdk.

  This changeset carries no code changes. It ships the inspector and SDK work that has been waiting on main since the last release, and bumps @mcpjam/cli in the same run so the published CLI depends on the new @mcpjam/sdk instead of the previous one.

- [#5429](https://github.com/MCPJam/inspector/pull/5429) [`afd161a`](https://github.com/MCPJam/inspector/commit/afd161a67a0f3226f016a078dec68e5af6b93a80) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Rename the User Testing permalink's label from "Open scenario" to "Open study", matching what the product has called the object since the create flow was rewritten. The resource type key, the route it builds and every id stay exactly as they were, so a permalink minted before this change still resolves and any caller switching on the type is unaffected.

## 8.13.0

### Minor Changes

- [#5407](https://github.com/MCPJam/inspector/pull/5407) [`b0a1452`](https://github.com/MCPJam/inspector/commit/b0a1452e312b2f437012bddb728740e71db2a24c) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Report a rotated OAuth refresh token to the caller, via a new `onTokensRotated` option on an HTTP server config.

  Most authorization servers issue single-use refresh tokens, so the value passed as `refreshToken` is spent once it has been exchanged. The SDK kept the replacement in memory, which is invisible for the life of a connection and fatal beyond it: a CI job or any other long-lived caller configured from a secret authorized once and then failed, with nothing to say a credential had been silently replaced.

  `onTokensRotated` receives the replacement so it can be persisted back to wherever the original came from. It fires only when the token actually changed, and it is awaited before the connection completes, so a job that exits as soon as it is done still gets the write. A handler that throws or rejects never fails a connection that has already authorized.

  The documented behaviour in `docs/sdk/concepts/connecting-servers.mdx` was also corrected: it claimed the SDK "stores rotated refresh tokens" without saying that the store dies with the process.

## 8.12.0

### Minor Changes

- [#5338](https://github.com/MCPJam/inspector/pull/5338) [`331907a`](https://github.com/MCPJam/inspector/commit/331907a16a25617016f5e3743d48cee1bf6ddb63) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - `EvalSuite.runWithClient` accepts a list of saved clients. It runs the suite against each in parallel and uploads one run per client, grouped in MCPJam under one run number. Adds `runGroupId` to the reporting config. The evals GitHub Action now shows grouped runs as one table with a row per client and model.

- [#5359](https://github.com/MCPJam/inspector/pull/5359) [`2d59e6f`](https://github.com/MCPJam/inspector/commit/2d59e6ff815872a81070bcb8968e22ec146a29f8) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Swarm findings: add an `analysisUnavailable` coverage note, so a wave whose cause analysis never ran is distinguishable from one where the analysis ran and found nothing.

- [#5340](https://github.com/MCPJam/inspector/pull/5340) [`cc8f06a`](https://github.com/MCPJam/inspector/commit/cc8f06a844ee7243a6dbb2ac29bbc0a2b11bbf16) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Swarm findings: carry recorded session signals, a plain-language persona account and proposal verification counts on the wire. All three additions are optional, so existing payloads keep parsing unchanged.

### Patch Changes

- [#5390](https://github.com/MCPJam/inspector/pull/5390) [`99bc573`](https://github.com/MCPJam/inspector/commit/99bc573e213994c6aa46beb4dbf3ac88b56dfcf8) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Cut a fresh release of @mcpjam/inspector, @mcpjam/cli, and @mcpjam/sdk.

  This changeset carries no code changes. It ships the inspector and SDK work that has been waiting on main since the last release, and bumps @mcpjam/cli in the same run so the published CLI depends on the new @mcpjam/sdk instead of the previous one.

## 8.11.1

### Patch Changes

- [#5300](https://github.com/MCPJam/inspector/pull/5300) [`42c058f`](https://github.com/MCPJam/inspector/commit/42c058f0cd41078ee28533f0589bd0af3c7cbf7e) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Report the model on every iteration an `EvalSuite` or `EvalTest` run uploads. A run started with `runWithClient` showed an empty MODEL column, because only the `promptsToEvalResult` path stamped the provider and model that the run had already recorded. When a case fails in setup and never reaches the model, the run now names the model it was configured with — the saved client's, for a `runWithClient` run.

  Report per-step verdicts too (`metadata.stepResults`), the same rows the hosted runner writes. An SDK case whose tool call matched still read "0 of 1 assertion passed" on the Steps tab, with a grey unknown icon, because no step ever carried a verdict.

- [#5330](https://github.com/MCPJam/inspector/pull/5330) [`1ad2342`](https://github.com/MCPJam/inspector/commit/1ad2342d2c7bd7ec9ff4051ad1536dba1a37466f) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Cut a release of `@mcpjam/inspector`, `@mcpjam/cli`, and `@mcpjam/sdk` so the
  work already merged into main reaches npm. Version bump only — no code changes.

## 8.11.0

### Minor Changes

- [#5281](https://github.com/MCPJam/inspector/pull/5281) [`4311e1f`](https://github.com/MCPJam/inspector/commit/4311e1f0b008b28bb02405e9bc87ac5accd5cb6e) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Expose versioned, evidence-backed swarm journey findings through the SDK and API contract. Render persona and goal findings from the shared analysis output, disclose unread sessions, and avoid reassuring summaries when no model analysis ran.

## 8.10.1

### Patch Changes

- [#5290](https://github.com/MCPJam/inspector/pull/5290) [`dc212eb`](https://github.com/MCPJam/inspector/commit/dc212eb1b040c44e488203e2ef1a2bc8174e2876) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Keep a miscited Markdown case from failing the whole import, and give imported drafts their own review surface instead of listing them beside cases already in the suite. A blocked draft now names the missing field in a badge on its title, and importing clears a stale generation error that pointed at a setting import does not offer.

- [#5298](https://github.com/MCPJam/inspector/pull/5298) [`7032855`](https://github.com/MCPJam/inspector/commit/703285536746b2e05bc49e45dacabb3582e374e8) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Widget evidence too large to send inline now goes to storage, so an MCP Apps server can report its evals.

  Reporting a run embedded each widget snapshot's HTML in the request. A snapshot is a whole built app — a single-file bundle is commonly over half a megabyte — so one test case whose tool ran twice put more than 1MB on the wire and the upload failed with "Request body exceeds 1MB limit". Chunking could not save it: it splits between results, never inside one.

  Small widgets still ride along inline, in the one request they always did, because that is what lets a retry resend identical bytes. Only a result that would not fit offloads its HTML to blob storage first and sends the id instead. The offload happens once, before the retry loop, so retries stay byte-identical either way.

  The upload URL this path follows must now be https, or loopback — `npx convex dev` and a self-hosted deployment hand out `http://127.0.0.1`, and those still work. Anything else is refused rather than putting a built app on a cleartext wire.

## 8.10.0

### Minor Changes

- [#5264](https://github.com/MCPJam/inspector/pull/5264) [`07d7090`](https://github.com/MCPJam/inspector/commit/07d709022c9922891145ee14a9637e3f5b7461fd) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Tell agents and scripts when an included operation's usage limit lifts. The SDK adds `describePlatformRefusal` and `platformRefusalHint`, which read a `RATE_LIMITED` refusal's backend code, limit, retry time and whether credits would help. MCP tool errors, CLI errors and in-app agent tool errors now carry that and say when to retry, without suggesting a top-up. Generation copy now says the quota belongs to the organization, not the project, and description proposals no longer claim a generation quota. The insight getters explain `platform_cap_exceeded` and `platform_unavailable`.

- [#5248](https://github.com/MCPJam/inspector/pull/5248) [`b99eed6`](https://github.com/MCPJam/inspector/commit/b99eed6a297508c17f8fa19e78257d09361a9cb5) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Report swarm execution, goal grading, and advisory standard checks separately across the UI and platform API. Show shared run decisions, grading coverage, and session user-value chains while retaining persona-specific findings.

### Patch Changes

- [#5279](https://github.com/MCPJam/inspector/pull/5279) [`e059fd2`](https://github.com/MCPJam/inspector/commit/e059fd2d7bcc2753e2bbcc1ce004a824b009c320) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Stop an empty system prompt from failing every generation. A saved MCPJam client with no system prompt reads as `""`, and `runWithClient` passed it straight to the provider; Anthropic refuses an empty system block with `system: text content blocks must be non-empty`, so every case in the suite failed with a bare "Bad Request". `HostRunner` now treats an empty configured prompt as "none given" and uses its default, the same as it already did for a host snapshot.

## 8.9.0

### Minor Changes

- [#5102](https://github.com/MCPJam/inspector/pull/5102) [`930c5c8`](https://github.com/MCPJam/inspector/commit/930c5c8e6e17aa000e4c0eb99923b3447165000f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Use one versioned goal-completion judge contract across hosted evals and the SDK, with complete recorded traces, tool catalogs, runtime context and supported captured media. Add optional grading instructions, unscored evidence errors, durable per-iteration recovery, provenance and failed-only retries. Preserve custom judge definitions and existing explicit manual/off settings.

  Expose bounded judge backtests through the SDK, CLI and MCP, with draft/source-bound continuation and cached page retries. Deploy the paired optional backend schema and handlers before publishing writers or enabling automatic grading. Grading is controlled by the suite's own settings.

  **Data-egress change:** hosted v4 grading sends full recorded conversations and traces, tool schemas, runtime context and supported media bytes through OpenRouter to the selected model provider, with existing credential redaction. Review provider/data policies before enabling; explicit manual/off settings remain available on every suite.

- [#5216](https://github.com/MCPJam/inspector/pull/5216) [`755ab24`](https://github.com/MCPJam/inspector/commit/755ab2472b34973441a1352f4e57e93e51d6d0db) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Ground swarm personas in observed workspace entities and add optional prerequisite setup. Both run in the background with no UI: journeys created in the app enable setup, and API callers opt in with `setupWrites`. Setup evidence and readiness are recorded on the run, separately from graded sessions.

- [#5182](https://github.com/MCPJam/inspector/pull/5182) [`b5a74d7`](https://github.com/MCPJam/inspector/commit/b5a74d7f023a81d93d79622424d3c2af764269a8) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Drop the goal-completion judge's two operator deployment controls. Grading is on by default and is turned off through a suite's own judge settings, which every caller can already read and write.

  `GoalJudgePolicy` no longer reports `executionPaused`, the resolved judge on a suite response no longer carries that field, and `judge_execution_paused` leaves the judge error code contract. Both were produced only by backend environment variables that were never set on any deployment, so no stored verdict or suite carries either value. Readers that treated the field as optional need no change.

- [#5166](https://github.com/MCPJam/inspector/pull/5166) [`92d52c6`](https://github.com/MCPJam/inspector/commit/92d52c62b4f1e4b2c58cebd28a6bdd2a247cdc6f) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Add a `mcpjam/…` model provider so an eval can run on MCPJam-hosted inference
  with no provider key: `model: "mcpjam/anthropic/claude-sonnet-4.5"` bills the
  organization's credits and needs only `MCPJAM_API_KEY`. Exports
  `releaseMcpjamModelLeases` for suites built by hand; `EvalSuite.run` already
  calls it at teardown.

- [#5183](https://github.com/MCPJam/inspector/pull/5183) [`e2f341a`](https://github.com/MCPJam/inspector/commit/e2f341a76eb7c0cf07d409407c47922ea182827c) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Say generation and insights are included with MCPJam, not billed to the customer.

  Eight operations run a model whose cost is MCPJam's, not the organization's —
  eval-case generation, the description-rewrite proposal, persona and journey
  drafting, swarm wave insights, user-testing insights, and the two directory
  readiness starts with `includeLlmObservations`. Every surface told the customer
  otherwise: the MCP tool descriptions carried "COSTS MONEY", the CLI said
  "spends credits", the approval cards warned about money, and the docs said
  "SPENDS ORG CREDITS". For swarm wave insights and session clustering that copy
  was already wrong today.

  `risk` on those operations moves from `"spend"` to `"none"`, which is the single
  lever for the MCP tool surface (`operationDescription` appends its spend warning
  off that facet). What they actually consume is a bounded daily REQUEST quota —
  `insightsPerDay` for the insight operations, a per-project generation quota for
  the rest — so the copy now says "Included with MCPJam — no credits are consumed"
  and names the quota instead.

  They all stay GATED on the agent surface rather than deriving `direct` from the
  new risk: the quota is shared across the organization, and an agent that
  exhausts today's slice on its own initiative has taken something a person was
  going to use. Each is a named `TIER_EXCEPTIONS` entry with its reason, and
  `confirmSeverity` drops to `"none"` so no approval card claims a charge.

  Still customer-paid and unchanged: eval suite/case runs, `request_eval_run_judge`,
  the judge backtest, `start_eval_description_experiment`, journey launches and
  chat.

- [#5144](https://github.com/MCPJam/inspector/pull/5144) [`f702e88`](https://github.com/MCPJam/inspector/commit/f702e88d9f33ef57cba7873890e8fffa6f360a1c) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Export `assertCallToolResult` and `isCallToolResult` so a TypeScript caller can
  narrow what `executeTool` returns, and fix the README's first example, which did
  not type-check and asserted a result the everything server never sends.

- [#5171](https://github.com/MCPJam/inspector/pull/5171) [`8441b80`](https://github.com/MCPJam/inspector/commit/8441b80d2d6274e4bc60710c3738d3e8c8b96ef8) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Export `STANDARD_CHECK_NAME_BY_KIND`, the name a reader recognises each standard
  check by, keyed by the predicate kind that implements it. Derived from the
  catalog rather than restated beside it, so a renamed check cannot leave a stale
  title behind.

### Patch Changes

- [#5141](https://github.com/MCPJam/inspector/pull/5141) [`3edb6c1`](https://github.com/MCPJam/inspector/commit/3edb6c142c3389530f149f24d40b8faec6228e86) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Error surface: classify the OAuth consent state, and restyle the error card.

  A server that needs OAuth consent rendered as "Unknown error" with the advice to file an issue. The client's OAuth orchestrator returned a hand-written sentence for its `reauth_required` result, the server-state hook dispatched that bare string, and the describer matched nothing in it, so an expected one-click state fell into the `internal/unknown` bucket and displayed copy written for MCPJam engineers.

  The SDK gains an `auth/consent_required` catalog entry, at `warning` severity with a `user_config` origin, plus a message fallback matching MCPJam's own consent and reauthenticate wording so strings already persisted in client state classify too. The orchestrator now attaches the typed block to `reauth_required` and the hook forwards it through the connect-failure dispatch, so a live consent state never depends on the wording at all. The server card offers a Reconnect button for it.

  `ErrorCard` is restyled across all of its call sites. Severity is carried by one accent — the icon and a hairline left rule — over a neutral surface, replacing the filled colour panel. The collapsed face keeps the title, the one-line explanation, the fix, and Copy; "Learn more" moves into the details panel with the rest of the evidence. Inside that panel a single likely cause renders as a sentence rather than a one-item bullet, the raw-error row is dropped when it only repeats the headline, a raw code shows as a chip, and long raw text wraps on word boundaries instead of mid-word. For `internal/unknown` only, the catalog's developer-facing causes and next steps are suppressed and the title reads "Connection error" whenever raw text is present.

  The server connection card drops the red "Error" pill, which was the fourth red element announcing one failure and only toggled a disclosure the card already owns. "Failed (0)" now reads "Failed" until something has actually been retried, the OAuth step-failure line is no longer red, and the generic "Check troubleshooting" footer is hidden when an error card is present, since that card carries a docs link aimed at the specific error.

- [#5240](https://github.com/MCPJam/inspector/pull/5240) [`0c3472a`](https://github.com/MCPJam/inspector/commit/0c3472adaa04293c4480cdde1bbeb2c74020d180) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Make the redesigned Evaluate experience public and use evaluate-enabled only for legacy Evaluate access. SDK links open the exact suite, case, or run in the new experience. Old commit links open the unfiltered project run table, while other legacy links preserve their artifact context.

- [#5254](https://github.com/MCPJam/inspector/pull/5254) [`5dc148d`](https://github.com/MCPJam/inspector/commit/5dc148d2559f67332e6bb60cdd6f3f8f0da66275) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Cut a release of `@mcpjam/inspector`, `@mcpjam/cli`, and `@mcpjam/sdk` so the
  work already merged into main reaches npm. Version bump only — no code changes.

- [#5245](https://github.com/MCPJam/inspector/pull/5245) [`318f5f5`](https://github.com/MCPJam/inspector/commit/318f5f590b59d18a74ce2403ba7ea6ae51693515) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Cut a release of `@mcpjam/inspector`, `@mcpjam/cli`, and `@mcpjam/sdk` so the
  work already merged into main reaches npm. Version bump only — no code changes.
- Updated dependencies [[`930c5c8`](https://github.com/MCPJam/inspector/commit/930c5c8e6e17aa000e4c0eb99923b3447165000f)]:
  - @mcpjam/evaluators@0.3.0

## 8.8.0

### Minor Changes

- [#5065](https://github.com/MCPJam/inspector/pull/5065) [`1b7705b`](https://github.com/MCPJam/inspector/commit/1b7705b754c6cc22391d6bf45387911b74ec6397) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Evaluator definitions now emit `role: "required"` — the canonical spelling — instead of the legacy `"gating"`. Every identity is unchanged: `definitionHash` digests the role through a frozen `hashSpelling`, so the golden fixture's 63 pinned hex values did not move when emission flipped; only its 24 `role` strings did.

  What reaches the WIRE is decided per path, because the two upload paths carry different risk.

  The primary iteration payload (`/report`, `/runs/iterations`) is written in the legacy spelling unconditionally. It carries each iteration's `evaluationConfig` through `scoreMetadata` and is the payload almost every run sends; a backend that does not accept `required` there does not reject the upload, it quarantines every iteration as `score_integrity_invalid` and leaves the dashboard looking empty rather than broken. The two repositories deploy independently and "merged" is not "deployed", so that payload does not depend on asking: it is a stored contract, and a reader on the canonical vocabulary gets `required` from the read projection regardless.

  The optional case-run evaluations payload (`/runs/evaluations`) negotiates instead, because it already handshakes with the target. `capabilityAcceptsCanonicalRole` reads `vocabulary.values.role` off the suite capability — the value itself, never a version number or a field beside it — and `definitionsForDeployment` downgrades when a backend does not advertise it.

  Both are hash-neutral, so a run against an older backend files its rows under exactly the same digests as one against a newer backend.

  Readers take both spellings forever: a stored contract is historical evidence and is never rewritten.

- [#5065](https://github.com/MCPJam/inspector/pull/5065) [`1b7705b`](https://github.com/MCPJam/inspector/commit/1b7705b754c6cc22391d6bf45387911b74ec6397) Thanks [@chelojimenez](https://github.com/chelojimenez)! - An assertion's or judge's policy role can now be authored as `"required"`, the canonical spelling of `"gating"`. `assertion({ role })`, `judge({ role })`, `predicateScorer(rule, { role })`, `judgeScorer({ role })`, the suite-file loader (both dialects) and `ScorerRole` all accept it; `"gating"` keeps working and is what stored contracts and dialect-1 suite files say. The published JSON Schema widens the enum additively, so a dialect-1 file that used `"gating"` still validates.

  Every identity is unchanged, by construction rather than by luck. `definitionHash` emits the role through a frozen `hashSpelling`, so a definition's digest does not depend on which word it carries — every stored score row still joins to its definition, and `eval gate --baseline <run>` still resolves the scorer set it was pinned against. An authored `"required"` on a rule canonicalizes to the ABSENT field before the rule is digested for an anonymous id, which is the form Gate has always been written in; an explicit `role: "gating"` keeps its own existing id, because rotating that would orphan exactly the rows this change promises not to touch.

  Builders EMIT `"required"` — one build constant, `EMIT_CANONICAL_ROLE` — but the two upload paths answer differently, and the difference is deliberate.

  The PRIMARY iteration payload (`/report`, `/runs/iterations`) is FROZEN at `"gating"` unconditionally. It carries each iteration's `evaluationConfig` through `scoreMetadata`, it is the payload almost every run sends, and a target that has not deployed the canonical spelling does not reject a `required` role there — it quarantines every iteration of the run as `score_integrity_invalid`, leaving the dashboard empty rather than broken. Negotiating that would mean probing `/capabilities` before the first upload of every run, and a run whose probe was slow, cached, or answered by the wrong deployment would be exactly the run that got quarantined. The payload needs no canonical word anyway: it is a stored contract, and a reader on the canonical vocabulary gets `required` from the read projection regardless.

  The OPTIONAL case-run evaluations payload (`/runs/evaluations`) DOES negotiate, keeping `"required"` only when the target advertises `vocabulary.values.role` and downgrading otherwise — it already handshakes with the target for its own reasons, and its rows are advisory by construction.

  Both are hash-neutral, so rows file under the same digests either way.

  Every `role === "gating"` reader now goes through `isRequiredRole`, so a reader that forgot the new spelling cannot silently drop a rule out of the gating set.

- [#5043](https://github.com/MCPJam/inspector/pull/5043) [`ec2e893`](https://github.com/MCPJam/inspector/commit/ec2e893bb587e09b555dd911462051dc2556bea7) Thanks [@chelojimenez](https://github.com/chelojimenez)! - A failed eval connection now says why. The setup signal carries the producer's one-line reason (`StageSetupPhaseSignal.reasons`), which the analyzer copies into the Connection / Tool discovery row's `predicateReasons` so it renders on the run page, in the decision summary, the API, and the CLI — without a new stage reason or analyzer version. `describeError` accepts the parsed `WWW-Authenticate` challenge (`summarizeBearerChallenge`) and a refresh outcome, and the catalog gains `oauth/no_bearer_challenge`, `oauth/non_compliant_challenge`, `auth/insufficient_scope`, `auth/authorization_server_unreachable`, and `auth/proxy_rejected`. A token refresh that failed because MCPJam could not reach the authorization server is now attributed to us, never to the MCP server.

  Setup attribution uses explicit provenance from OAuth refresh, XAA minting, and authorization-required boundaries. Parsed challenge capture is isolated per server, never reads response bodies, and omits ambiguous observations. Missing Bearer challenges and HTML denials report uncertainty rather than assuming a server or proxy defect. Setup metadata keeps a 4 KiB UTF-8 budget and drops reasons before span references; no duplicate failure audit or persisted error-details payload is added.

- [#5022](https://github.com/MCPJam/inspector/pull/5022) [`20bf8ac`](https://github.com/MCPJam/inspector/commit/20bf8ac475f5493d58f5225e30a39da1c5dfb638) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Bound eval execution, reporting bodies, retries and streaming queues; preserve unacknowledged results and expose validated persistence receipts separately from verdicts. Add canonical execute/evaluator defaults, reported measurements, case-run advisory evaluations, declared variants and explicit subset gate scope, CI/run metadata, summaries and native Vitest lifecycle helpers.

  Deploy the paired backend expansion before publishing the SDK or enabling hosted backtests and explicit partial-run terminalization. Old and default-off backends continue accepting core SDK results: unsupported metadata and advisory persistence produce structured warnings, including in strict mode, without erasing acknowledged run persistence. Stale metadata capabilities followed by validation refusal retry once with unchanged run identity, evidence and policy and without optional metadata; hosted subset certification remains unavailable. Widget evidence stays inline until authenticated backend storage so retries keep stable content; oversized evidence is rejected. Cancellation remains cooperative for arbitrary caller code. Existing test/scorer imports and historical hashes remain compatible.

- [#5044](https://github.com/MCPJam/inspector/pull/5044) [`e75fae8`](https://github.com/MCPJam/inspector/commit/e75fae8564e44ed7dc8a205d225833e48f580ad1) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Read and write eval suite files in `schemaVersion: "2"`, which spells the
  configured count `iterations` and the case's rules `assertions`.

  The suite-file validator is now a discriminated union over two dialects.
  Dialect `"1"` is frozen: its zod shape, its published JSON Schema
  (`…/eval-suite/v1.json`) and its `repetitions` / `checks` (alias `assertions`)
  spellings do not change, so an older strict reader keeps validating exactly what
  it always did. Dialect `"2"` publishes its own document at
  `…/eval-suite/v2.json` (`evalSuiteFileV2JsonSchema`), has one word per field
  and no aliases, and refuses the dialect-1 spellings as unknown keys — the
  loader's finding says which dialect spells the field that way and offers both
  fixes, instead of a bare "Unrecognized key".

  The loader reads both dialects into one resolved view, and that view now uses
  the canonical word: `ResolvedEvalSuiteFile.defaults.repetitions` and
  `ResolvedEvalSuiteFileCase.repetitions` are renamed to `iterations`. This is a
  breaking change for code that reads the resolved shape directly; the authored
  shape (`EvalSuiteFile`, now `EvalSuiteFileV1 | EvalSuiteFileV2`) is unchanged
  for dialect 1. `serializeEvalSuiteFile` writes a file back in its own dialect
  and never upgrades one on its author's behalf.

  The CLI follows the resolved-shape rename internally; nothing it sends on the
  wire changes, and `eval export` still writes dialect 1.

- [#5050](https://github.com/MCPJam/inspector/pull/5050) [`4b83944`](https://github.com/MCPJam/inspector/commit/4b83944b232b74a0011c83c08899d386ae64862a) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `PlatformCapabilities.vocabulary` describes the eval vocabulary a deployment
  understands: the `version`, the evaluator and assertion kinds, and for each
  canonical field (`assertions`, `defaultAssertions`, `iterations`,
  `legacyIterations`) the legacy spellings a request sending
  `x-mcpjam-eval-vocabulary: 2` may still use. Absent on a deployment that
  predates the negotiation, which then speaks only vocabulary 1. Read the value;
  never infer support from a field's presence.

- [#4985](https://github.com/MCPJam/inspector/pull/4985) [`0be63d5`](https://github.com/MCPJam/inspector/commit/0be63d5a63c83fee879b414289e4d203a45fd27c) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add the canonical evaluator contract beside the score contract.

  An evaluator is an assertion or a judge, and both report one result shape. The
  new names are additive: `ScoreResult`, `Scorer`, `PREDICATE_STAGE` and the rest
  keep working, and the definitions underneath are the same objects with the same
  hash payload — so adopting the canonical vocabulary does not change what any
  existing suite grades or what identity its evaluators carry.

  `EvaluatorDefinition` and friends are type aliases, deliberately. Their runtime
  keys are the `definitionHash` payload, and renaming one would rotate every
  evaluator identity in every stored run while looking exactly like a changed
  configuration. `EvaluatorResult` is the one shape that genuinely renames fields
  — `value` becomes `score`, `rationale` becomes `explanation` — so it is a
  versioned projection with an exact inverse rather than an alias over a
  differently-shaped object.

  Three rules survive intact: `passed` stays derived from
  `score >= passThreshold`, a result that was not scored carries no `score` at
  all, and role and error policy stay on the definition where there is one copy
  of them. The canonical schema enforces them by projecting onto the score
  schema rather than restating them, because two implementations of "did this
  pass" is the disagreement the contract exists to prevent.

  `EvaluatorKind` is derived from `deterministic` rather than stored — storing it
  would add a twelfth field to the hash payload for a value already implied by one
  that is there.

- [#4986](https://github.com/MCPJam/inspector/pull/4986) [`17c5095`](https://github.com/MCPJam/inspector/commit/17c5095e752e8cbc91470cd3205fb1dac97c75d0) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add `assertion()`, `judge()` and `runEvaluators()`, plus the
  `@mcpjam/sdk/assertions` subpath.

  These are the canonical spellings of `predicateScorer`, `judgeScorer` and
  `runScorers`, and they build through the same functions rather than beside
  them. `assertion(rule)` produces the same definition as `predicateScorer(rule)`
  — same opaque id, same `implementationHash`, same `definitionHash` — which is
  what lets an author migrate one rule at a time without the run they compare
  against becoming a different run. The tests assert that equality directly
  rather than asserting the two look similar.

  `runEvaluators` accepts either vocabulary in one list and delegates to the
  existing bounded runner. It does not reimplement the per-evaluator timeout, the
  concurrency cap, or the rule that every failure lands as an error row rather
  than a low score: a second bounded runner would be a second place for "what
  happens when a judge hangs" to be answered, and the two answers would drift in
  the direction nobody tests.

  `@mcpjam/sdk/assertions` is a barrel over the existing library, not a move, and
  `@mcpjam/sdk/predicates` keeps working: the two subpaths are one library with
  two spellings. Imported from source they are the same module objects. In the
  published package they are not — `tsup` builds with `splitting: false`, so each
  subpath inlines its own copy and a consumer gets equal behaviour through
  separate function and schema instances. Import one subpath per consumer, and do
  not compare values across the two with `===` or `instanceof`.

  `assertion()` splits an `id` off before building the definition, so naming a
  rule does not change the digest of what that rule does. An unnamed assertion
  gets a content-derived id rather than a positional one, because a standalone
  evaluator has no position and two anonymous rules of the same type would
  otherwise collide in the snapshot.

- [#5070](https://github.com/MCPJam/inspector/pull/5070) [`bbfb7d2`](https://github.com/MCPJam/inspector/commit/bbfb7d2d4a43edb800ebf507b872c48bfd150281) Thanks [@chelojimenez](https://github.com/chelojimenez)! - One grading policy, read out of every contract that has ever expressed one.

  `@mcpjam/sdk/contract` gains `grading-policy.ts`: a canonical resolved model for what must pass, how much, how many times, and what counts as enough evidence to decide — plus pure adapters that normalize a suite file, a hosted suite (either storage shape) or a reported run onto it, and one write adapter that turns an edit back into the PATCH `settings` the hosted API already accepts. No wire field, enum or stored shape changes.

  The model carries the criterion **scope**, because `minimumAccuracy` and `passThreshold` are not one number in two units. Ten cases, nine always passing and one always failing: a 90% suite-wide threshold passes that run and a 0.9 per-case threshold fails it. Dividing the percent by 100 moves the bar for every suite with more than one case, so the scope travels with the threshold and `evalPassCriterionFraction` is the only conversion on the read path.

  A suite-wide criterion also carries its **population** and its **empty-population rate**, because there is no single legacy producer. Three ship, and they disagree in ways that decide runs: the hosted run finalizer measures iterations and rates an empty run `1`; the SDK ingestion path measures cases with a fan-out run's provider/model rows collapsed into one bucket, and rates an empty run `0`; the reporter's local fallback measures the results it was handed and also rates an empty run `0`. A new shared fixture corpus pins all three against the same runs, alongside the counterexample, the floor-versus-default-count contrast, omitted-versus-explicit-zero validity, held, cancelled and timed-out iterations, and every write-adapter refusal.

  `planEvalGradingPolicyEdit` is built for three properties. A threshold edit writes `minimumAccuracy` on a suite-wide policy and `passThreshold` on a per-case one, and never the `repetitions` + `passThreshold` pair that the route reads as an upgrade — so no edit migrates a suite as a side effect. An edit that restates what is already stored produces an empty patch, so a read-edit-write round trip cannot rotate a suite's `configRevision`. And an edit carrying a field the stored contract cannot express is refused whole, naming the operation that would express it, rather than dropping the field and reporting success.

  `SUITE_FILE_VALIDITY_DEFAULTS` and `SUITE_FILE_DEFAULT_COVERAGE` move into the contract layer and are re-exported from `suite-file-loader` under the same names and the same object identity. The loader now resolves validity through the shared resolver, so the file path and the hosted path cannot drift on the one rule that matters most here: omitting `minEligibleTrials` selects a STRICTER coverage rule, not a weaker one.

- [#5070](https://github.com/MCPJam/inspector/pull/5070) [`bbfb7d2`](https://github.com/MCPJam/inspector/commit/bbfb7d2d4a43edb800ebf507b872c48bfd150281) Thanks [@chelojimenez](https://github.com/chelojimenez)! - One authoring vocabulary for grading, shared by the app, the CLI and the docs.

  `@mcpjam/sdk/contract` gains `suite-grading-labels.ts`: the words every surface uses for the grading policy, following `decision-labels.ts` exactly — one `Object.freeze({…} satisfies Record<Enum, string>)` per vocabulary, so a member added to `grading-policy.ts` without words breaks the build rather than rendering a wire spelling in front of somebody about to edit a threshold. Four label tables used to disagree: the settings manifest, the review dialog's diff labels, revision history's unlisted-field labels and the rail. "Quality gate" named three different storage keys between them, and `matchOptions` read one way in the manifest and another in the dialog.

  **No label names a policy version, and a test asserts it on the strings themselves.** `legacy`, `v2`, `upgrade`, `migrate` and `deprecated` are all forbidden in the rendered words. A suite-wide suite is measured differently, not obsolete, and "legacy" told its owner a fact they cannot act on while hiding the one they must: a suite-wide threshold is one percentage over the whole run and a per-case threshold is a fraction over each case's own iterations. Ten cases, nine always passing and one always failing, passes a 90% suite-wide bar and fails a 0.9 per-case one.

  `EVAL_RUN_DECISION_VERDICT_SOURCE_LABELS` changes with it: `policyV2` renders as **per-case grading** and `legacy` as **suite accuracy threshold** — the criterion that decided the run, which is what a reader needs in order to trust the counts beside it. The wire spellings are untouched. This is a visible change to `decisionSummary` rendering in the CLI, the HTML report and the app, and to the `verdictSummaryUnavailable` sentence.

  Two composers, `describeEvalPassCriterion` and `describeEvalIterationRule`, exist because the facts are only meaningful together: a threshold without its units is ambiguous between the two scopes, and a suite-wide percentage without its population is ambiguous by a factor of the iteration count. Every surface that renders a criterion in prose goes through them rather than concatenating its own.

  `PlatformEvalSuiteSettings`'s documentation now says what each field measures rather than which policy version it belongs to, and `minimumIterations` is documented as a FLOOR that raises a case's own count where `verdictPolicyDefaults.repetitions` REPLACES it — a case at 7 resolves to 7 under a floor of 3 and to 3 under a default count of 3. The MCP tool descriptions for `update_eval_suite` and `get_eval_run` carry the same distinction, including the counterexample, because an agent reading "the v2 replacement for minimumAccuracy" would divide by 100.

- [#5070](https://github.com/MCPJam/inspector/pull/5070) [`bbfb7d2`](https://github.com/MCPJam/inspector/commit/bbfb7d2d4a43edb800ebf507b872c48bfd150281) Thanks [@chelojimenez](https://github.com/chelojimenez)! - The SDK reads one grading policy from a loaded suite file, a hosted suite, or a reported run.

  `grading-policy.ts` is the model and the pure adapters; it knows nothing about the suite-file loader's resolved view, the platform DTO, or what a PATCH body looks like. `eval-grading-policy.ts` is the seam that connects them, and it is where the two rules the contract cannot enforce on its own live: **reading a configuration never switches it**, and **an answer we cannot establish is refused rather than guessed**.

  `gradingPolicyFromLoadedSuiteFile` takes both halves of a load result, and the split is the point. Defaults come from the resolved view, because the documented defaults are part of the policy a run is decided against — validity going back through the loader's own `declareEvalSuiteFileValidity` so an omitted `minEligibleTrials` stays omitted and keeps selecting the stricter all-configured-attempted rule. Case overrides come from the **authored** file, because a resolved case always carries a count and a threshold: reading overrides from there would report every case as overriding and make a suite file's policy incomparable with a hosted suite's. Both suite-file dialects are read, so `repetitions` and `iterations` produce the same canonical count and the dialect-1 word never reaches the model. A disabled case keeps its override, because dropping it would change the policy the moment somebody re-enables the case.

  `gradingPolicyFromPlatformSuiteSettings` **refuses** a response from a deployment that reports neither `settings.policy` nor `settings.verdictPolicyVersion`. Such a deployment omits both on every suite, per-case ones included, so a suite-wide suite and a per-case suite are indistinguishable in its response — and reporting the suite-wide reading there would describe a stored `passThreshold: 0.9` as a 0.9% suite-wide bar, which an editor built on that reading would then write back as a percent. `GRADING_POLICY_READ_REFUSALS` names it as a capability answer ("this deployment cannot say"), never as a scope.

  `planPlatformSuiteGradingUpdate` is the only sanctioned way an edit reaches the hosted API from the SDK. It reads the current scope, preserves it, and writes the field and units that scope already uses, so editing an old suite's threshold needs no policy toggle and cannot migrate it. It always carries the `expectedRevisionNumber` it read when the deployment records revisions — even though the route only mandates a precondition for a quality-gate edit — because a threshold read, edited and written back without one silently overwrites whatever landed in between.

  `buildLocalFallbackResult` in the eval run reporter is now named as one of the three suite-wide producers, and spells `LEGACY_SUITE_WIDE_THRESHOLD_PERCENT` instead of a bare `?? 100`. Its arithmetic is deliberately unchanged: it still counts the results it was handed, one per iteration, and still rates an empty run `0` where the hosted finalizer rates the same empty run `1`. `gradingPolicyForReportedRun` requires the caller to say which producer it is holding, because the same `minimumPassRate` decides a three-case suite run five times each differently depending on whether the population is 3 or 15.

  `update_eval_suite` reads the current grading criterion before grading-field writes and uses the canonical planner’s refusals for incompatible iteration fields. It refuses implicit scope changes without rewriting callers’ wire fields. Scope changes remain API-only pending an explicit operation.

- [#5022](https://github.com/MCPJam/inspector/pull/5022) [`20bf8ac`](https://github.com/MCPJam/inspector/commit/20bf8ac475f5493d58f5225e30a39da1c5dfb638) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Extract the shared assertion, matcher and evaluator contracts into the dependency-light @mcpjam/evaluators package. Preserve SDK imports and historical definition hashes through compatibility exports. Add explicit message capture normalization and result adapters that preserve unscored outcomes.

- [#5022](https://github.com/MCPJam/inspector/pull/5022) [`20bf8ac`](https://github.com/MCPJam/inspector/commit/20bf8ac475f5493d58f5225e30a39da1c5dfb638) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add responseCloseTo, a bounded Unicode code point edit-distance assertion. Case and whitespace normalization are explicit; missing evidence and computation limits remain unscored errors. Hosted authoring must wait for the corresponding backend capability and runner deployment.

- [#5091](https://github.com/MCPJam/inspector/pull/5091) [`eeb5cfa`](https://github.com/MCPJam/inspector/commit/eeb5cfa33522128efd59f25fce1f42faf087613f) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `ExecutionBudgets`: one clock vocabulary for evals and swarms, plus the run-supervisor utilities that will consume it.

  Every timeout on the eval and swarm paths is a module constant today — the eval iteration cap, the eval run cap, the swarm's absence of any cap at all — and none of them is tunable or even _named_, so a timed-out unit can only report "aborted" and a reader cannot tell which clock fired. `@mcpjam/sdk/contract` now exports the shapes that fix that: an AUTHORED budget object where every field is optional, a RESOLVED one with the active runtime clocks and per-field provenance, and one pure `resolveExecutionBudgets` between them.

  Two rules the rest of the work leans on. **Refuse, don't clamp** — an authored value above its ceiling comes back as a violation naming the field, the value and the ceiling, so a run never executes with a different number from the one its author wrote. **One decision, persisted** — resolution happens once, at launch, and the result is frozen into the run snapshot, so editing a suite mid-run cannot move the clocks of a run already in flight. `{ authored: undefined }` yields the platform defaults, which is exactly what a run launched before budgets existed resolves to; no consumer needs a legacy branch.

  `composeAbortSignals` and `isNonRetryableMarkedError` are now exported too. The first is the signal plumbing the inspector's deadline helper composes with (and replaces a hand-rolled twin in the swarm runner); the second is the other half of the retry contract — `isRetryableTransientError` already consults that marker, and anything classifying on top of it must consult it on the ORIGINAL error, because the marking is a WeakSet keyed on object identity.

  The calibrated defaults are 6 minutes per turn and 30 minutes per eval run. Eval iteration remains 10 minutes. The resolved runtime shape omits the reserved `toolCallTimeoutMs` field until MCP manager integration is available; authored budgets and policy ceilings still validate it, and legacy snapshots remain readable.

- [#5015](https://github.com/MCPJam/inspector/pull/5015) [`27fcf49`](https://github.com/MCPJam/inspector/commit/27fcf497e4df2cfd46623a2b506df76b6dda2eff) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Automatically attach CI metadata to SDK eval uploads in GitHub Actions, GitLab CI, CircleCI, Buildkite, Jenkins, Vercel, and Netlify. Preserve explicit CI settings, support opting out with `ci: {}`, and retain the CI provider in incremental reporters.

- [#4984](https://github.com/MCPJam/inspector/pull/4984) [`5024abe`](https://github.com/MCPJam/inspector/commit/5024abe5999787203180b6d89c27f9dc0352dc37) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Identify the SDK in every platform request, and record the caller's user-agent.

  The SDK sent a `user-agent` only when the caller supplied one, and most callers
  do not — so the request logs cannot answer "who is on the SDK, and on which
  version?". That is not a gap in the telemetry: Axiom carries every request. It
  is a field nobody populated, and the cost is that decisions about this surface
  get argued from reasoning instead of settled from data.

  Outside a browser, `PlatformApiClient` now sends `mcpjam-sdk/<version>` by
  default, and the new `DEFAULT_PLATFORM_USER_AGENT` export holds that value.

  **This changes what goes on the wire for callers that already set `userAgent`.**
  ` mcpjam-sdk/<version>` is now appended to the value they supply, so the CLI
  sends `mcpjam-cli/5.7.1 mcpjam-sdk/8.7.1` instead of `mcpjam-cli/5.7.1`, and the
  MCP worker sends `mcpjam-mcp-worker/0.2.0 mcpjam-sdk/8.7.1` instead of
  `mcpjam-mcp-worker/0.2.0`. Any filter that matches the old string exactly, or
  anchors it at the end, stops matching. A consumer that bundles the SDK from
  source with no version injected reports `mcpjam-sdk/unknown`.

  In a browser page (a global `window` and `document`) nothing changes: no default
  is sent, and a supplied `userAgent` goes out unchanged. Chromium drops a
  script-set `User-Agent`, but Firefox sends it, and a page usually bundles the
  SDK from source, so a default there would log browser users as
  `mcpjam-sdk/unknown`. Node, Bun, Deno and Cloudflare Workers still send the
  default; they have `navigator` but no `document`.

  The inspector records the header on its request-log rows, sanitized and capped
  at 256 characters. It is a log field and nothing may branch on it: a user-agent
  is caller-supplied text, and this server already removed UA-derived attribution
  once for exactly that reason.

- [#5052](https://github.com/MCPJam/inspector/pull/5052) [`c0d47dc`](https://github.com/MCPJam/inspector/commit/c0d47dca5272a20da213fbde8f77786ee50168f7) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Let `PlatformApiClient` speak eval vocabulary 2.

  `new PlatformApiClient({ evalVocabulary: 2 })` sends `x-mcpjam-eval-vocabulary: 2`
  on every request, under which a case spells its rules `assertions`, its exact
  count `iterations` and the legacy floor `legacyIterations`, and the eval
  responses come back in the same spelling. `client.withEvalVocabulary(2)`
  derives that client from one you already hold — same credential, same base
  URL, same launch declaration, one header more — which is the step from
  "asked the deployment what it speaks" (`getProjectCapabilities().vocabulary`)
  to "speaks it". Opt in only when the deployment advertises version 2: a
  deployment that predates the negotiation ignores the header and answers in
  vocabulary 1. `extraHeaders` can neither set nor clear the header.

  The vocabulary-2 result shapes are typed: `PlatformEvalCaseV2`,
  `PlatformEvalSuiteSettingsV2`, `PlatformEvalSuiteDetailV2` and
  `PlatformEvalVerdictPolicyDefaultsV2`, each built on a shared `…Base` with
  the vocabulary-1 type. The eval methods keep their vocabulary-1 return types;
  a caller that opted in narrows. `EVAL_VOCABULARY_HEADER` is exported from
  `@mcpjam/sdk/platform`.

- [#5048](https://github.com/MCPJam/inspector/pull/5048) [`1722731`](https://github.com/MCPJam/inspector/commit/172273129dee99839cf7b26bbec5a091deb5ad56) Thanks [@chelojimenez](https://github.com/chelojimenez)! - `run_eval_suite` and `run_eval_case` now document `iterations` as the per-run
  count knob and `repetitions` as its legacy spelling.

  Both spellings were already accepted and both still fold onto the wire's
  `iterationOverride`, so no run behaves differently. What changes is the
  contract's own words: `iterations` is the canonical name of the configured
  count (`docs/evals-vocabulary-consolidation.md`), so it is declared first and
  carries the full description, and `repetitions` is described as its legacy
  spelling. Sending both is still a refusal rather than a precedence rule, now
  reported on the canonical path with one sentence shared by every surface:
  `Send iterations or repetitions, not both — they are two spellings of one field.`

- [#5088](https://github.com/MCPJam/inspector/pull/5088) [`e1e1954`](https://github.com/MCPJam/inspector/commit/e1e1954bbbd7d16446530cd371a7445e22568a14) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Add short display names to the standard check catalog while preserving criterion labels.

- [#5021](https://github.com/MCPJam/inspector/pull/5021) [`a108aa4`](https://github.com/MCPJam/inspector/commit/a108aa47c585e3f8f39b19120dcd5ae939dd4ec7) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Make standard UVC checks author real assertions, including six discovery checks over complete raw tool catalogs. Preserve duplicate declarations and output schemas before client filtering. Customized criteria remain enabled; cases can suppress inherited standard check families while preserving explicit case and step assertions.

  The analyzer advances to version 12. Deploy backend reader 12 before releasing the runner; deploy family-suppression writes and execution support before enabling inherited-family toggles.

- [#5022](https://github.com/MCPJam/inspector/pull/5022) [`20bf8ac`](https://github.com/MCPJam/inspector/commit/20bf8ac475f5493d58f5225e30a39da1c5dfb638) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Preview deterministic assertion and matcher changes against bounded stored run evidence, with authenticated API, SDK, CLI, MCP, and settings surfaces. Preserve original verdicts and identify missing evidence without scoring it as failure.

### Patch Changes

- [#5046](https://github.com/MCPJam/inspector/pull/5046) [`bd62190`](https://github.com/MCPJam/inspector/commit/bd62190692fb1ed9e665d8616c61d823a93ceedc) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Let the MCPJam GitHub Action identify SDK eval runs exactly so it can publish
  their stored case results without requiring run ids or comment code from users.

- [#5042](https://github.com/MCPJam/inspector/pull/5042) [`6b8a1fd`](https://github.com/MCPJam/inspector/commit/6b8a1fd20d7c0909dea78ea7e0bff316474d3581) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Display persisted eval execution clients across run history and comparisons, retain historical client/model matrix columns, and read models from persisted case snapshots. Expose client descriptors and case model attribution in the public API and SDK types, and accept host attachments when creating inline eval suites.

- [#5037](https://github.com/MCPJam/inspector/pull/5037) [`8007c4c`](https://github.com/MCPJam/inspector/commit/8007c4cd6c59e304b648cb43e5afa2b0bdd291cc) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Preserve Node 20.0–20.2 support when composing suite cancellation signals, clean up suite state after setup failures, and keep reporting cancellation independent from case execution.

- [#5010](https://github.com/MCPJam/inspector/pull/5010) [`8d91432`](https://github.com/MCPJam/inspector/commit/8d9143212768064412f8d35c7a7816df7159fe92) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Say "assertion" and "iteration" in two decision labels.

  `STAGE_REASON_LABELS.predicateFailed` was "a check on the result did not hold"
  and `FRICTION_NOT_MEASURED_REASON_LABELS.evidenceIncomplete` was "the evidence
  for this trial has a known hole". They are now "an assertion on the result did
  not hold" and "the evidence for this iteration has a known hole", which is the
  vocabulary the SDK itself already uses for `assertion()` and the one
  `EVAL_RUN_MEASUREMENT_UNIT_LABELS` already renders `measurementUnit: "trial"`
  as.

  Display strings only. The wire values `predicateFailed`, `evidenceIncomplete`
  and `measurementUnit: "trial"` are unchanged, and nothing that reads them
  changes behaviour.

  These labels are printed by every surface, so the forks pinned to them move in
  the same commit: `surface-core/src/copy.js`, the `user-value-chain-glossary`
  skill and its generated worker bundle, and the `openapi.json` descriptions the
  spec ratchet requires to quote them verbatim.

- [#5070](https://github.com/MCPJam/inspector/pull/5070) [`bbfb7d2`](https://github.com/MCPJam/inspector/commit/bbfb7d2d4a43edb800ebf507b872c48bfd150281) Thanks [@chelojimenez](https://github.com/chelojimenez)! - Document the eval-suite grading settings as named OpenAPI schemas, and the quality gate for the first time.

  `EvalSuiteDetail.settings` was an inline object, which put it out of reach of the spec↔SDK parity ratchet — that guard pairs SCHEMAS, so the one block describing how a suite is graded was described twice by hand with nothing comparing the two descriptions. It is now `EvalSuiteSettings` and `EvalSuiteSettingsV2`, paired against `PlatformEvalSuiteSettings` and `PlatformEvalSuiteSettingsV2`.

  The extraction immediately found the gap it exists to find: **`settings.qualityGate` has been on the SDK type and absent from the spec since it shipped.** It is now documented, with `SuiteGatePolicyV1` as its own schema — the baseline selector's three variants (including the reserved one, marked as reserved rather than looking available), the four conditions, and the note that an omitted condition is not evaluated at all rather than being a condition set to zero. `SuiteGatePolicyV1` is deliberately unpaired: its SDK twin is a zod-inferred type in the contract layer, not an interface in `platform/types.ts`, which is what the parity parser reads.

  Requiredness came out of the same pass. The extracted schemas now declare the four fields the DTO always emits, which the inline block never said, so a caller reading the spec learns that `judge` is always present and fully resolved rather than optional.

  Twenty-one field descriptions across the eval schemas move off "verdict policy v2" and onto what each field measures — which criterion decides a suite, which population a count is in, and the counterexample that stops the conversion: ten cases, nine always passing and one always failing, passes a 90% suite-wide bar and fails a 0.9 per-case one.

- [#5092](https://github.com/MCPJam/inspector/pull/5092) [`501b03e`](https://github.com/MCPJam/inspector/commit/501b03e9421366082db6582f71a2406def5231c3) Thanks [@ignaciojimenezr](https://github.com/ignaciojimenezr)! - Infer omitted eval reporting server names from resolved server replay configs, including connected MCP managers and agents. Preserve explicit server names and empty lists across one-shot, chunked, and streaming reports.

- Updated dependencies [[`20bf8ac`](https://github.com/MCPJam/inspector/commit/20bf8ac475f5493d58f5225e30a39da1c5dfb638), [`20bf8ac`](https://github.com/MCPJam/inspector/commit/20bf8ac475f5493d58f5225e30a39da1c5dfb638)]:
  - @mcpjam/evaluators@0.2.0

## Unreleased — Stage 5 Step 3 (eval reporter wire-sends hostConfig)

- Eval reporter now sends `{ hostConfig, hostConfigHash }` on `POST /sdk/v1/evals/runs/start` and `POST /sdk/v1/evals/report` when the backend advertises `evalsHostConfig` at `GET /sdk/v1/info`. Lazy capability probe is cached per `baseUrl` and **fail-safe to "no capability"** — any error (network / 404 / timeout / parse) makes the reporter omit `hostConfig` rather than fail the report.
- Source order for the run-level host snapshot: `iteration.hostSnapshot` → `executor.getHostSnapshot?.()` → `MCPJamReportingConfig.host`. Pass-1 homogeneity gate: send run-level only when all available iteration snapshots canonicalize to the same hash; heterogeneous runs omit the field (per-iteration wire support is a later stage).
- Old backends without the capability are unaffected — body shape stays the same.

## 1.12.0

### Stage 5 Step 1 — SDK helper for backend ingestion

- New helper `normalizeSdkEvalHostConfigForWire` exported from `@mcpjam/sdk/host-config/internal` (not the public barrel). Strips runtime-manager identifiers (`serverIds`, `optionalServerIds`, `serverConnectionOverrides`) so the SDK reporter and the `/sdk/v1/evals/*` ingestion route hash byte-identical wire shapes. Accepts both canonical `HostConfigInputV2` and public `HostJson` from `Host.toJSON()`. Pure, browser-safe, idempotent.

### Stage B — Canonicalizer tightening

- Deep-sort nested `clientCapabilities` / `hostContext` records (matches `*Override` + `mcpProfile`).
- Drop empty `allowFeatures` from canonical (matches sibling `openaiAppsOverrides`).
- `requireRecord` helper fails fast on missing required `clientCapabilities` / `hostContext` (replaces `?? {}` coalescing — surfaces caller bugs at canonicalize time).
- Drop `openaiAppsOverrides` when `compatRuntime.openaiApps === false` (the resolver ignores them anyway).
- Tightened the shared `isPlainObject` predicate with a prototype guard (`Object.prototype` or `null`) so `Date` / `Map` / `Set` / class instances no longer canonicalize to `{}`.
- Hash-neutral against all 15,389 prod `hostConfigs` rows at the time of release. Backend consumers should bump to `^1.12.0` to pick up the tightened behavior.

## 1.11.0 — Stage 4 (HostRunner rename + HostRuntime binding)

**Breaking changes** — major-style rename shipped under 1.11.0 because there were no public adopters at the time.

### Renamed surface

- `TestAgent` → `HostRunner` (class) and `TestAgentConfig` → `HostRunnerConfig`.
- `EvalAgent` → `HostExecutor` (interface). `HostRunner` and `HostRuntime` both implement it.
- `.prompt(message, options)` → `.run(message, options)` on `HostRunner`, `HostRuntime`, and the `HostExecutor` interface.
- `Host.addServer(id)` → `Host.requireServer(id)`.
- `Host.removeServer(id)` → `Host.removeRequiredServer(id)`.
- `EvalTest.run(agent, options)` / `EvalSuite.run(agent, options)` now take a `HostExecutor` (parameter renamed to `executor`).

No deprecation aliases. Pre-Stage-4 names are removed.

### `Host` becomes the primary spec

- `HostRunnerConfig.host` accepts `Host | HostInit | HostJson`. When supplied, the runner derives defaults for `model`, `systemPrompt`, `temperature`, and `injectOpenAiCompat` from the host snapshot (explicit fields still win).
- `HostRunnerConfig` is now a discriminated union: callers supply either a `host` (with optional `model`) **or** an explicit `model`. A config missing both is a compile-time error.
- `HostRunner` snapshots the host once at construction via `snapshotHostSource(...)`. A pre-snapshotted `HostJson` (e.g. one produced by `HostRuntime.run()`) passes through untouched — no double-snapshot. Post-construction mutations to the original `Host` do NOT affect the runner.
- New public accessors on `HostRunner`: `getHostSnapshot()`, `getHostPolicy()`.

### New: `HostRuntime` — live binding of a `Host` to a manager

- `host.withManager(manager, { apiKey, ...defaults })` returns a `HostRuntime`. `apiKey` lives on the runtime, not per-call.
- `HostRuntime.run(input, options?)`:
  - Snapshots the live `Host` on every call.
  - Validates required server ids against the manager (`assertHostServersKnown`).
  - Resolves the active tool set via `manager.getToolsForAiSdk(serverIds, { includeAppOnly: policy.respectToolVisibility === false })`.
  - Dynamically imports `HostRunner` and delegates execution.
- **Stateless across turns**: prior `PromptResult`s accumulate in `getPromptHistory()` for inspection but are NOT auto-replayed into the next turn. Multi-turn continuity stays explicit via `PromptOptions.context`.
- The `HostRuntimeManager` shape is structural (`hasServer` + `getToolsForAiSdk`); `MCPClientManager` satisfies it without a static dependency from the `host-config` bundle.
- `HostRuntime` lives in `sdk/src/host-config/` and stays browser-safe — the `HostRunner` import is dynamic, so bundlers can split it into a separate chunk.

### New: `host.run()` one-shot sugar

```ts
await host.run("write me a haiku", {
  apiKey: process.env.ANTHROPIC_API_KEY!,
  mcpClientManager,
});
```

Internally constructs a throwaway `HostRuntime` and delegates. No shared state across calls.

### New: `EvalTest` / `EvalSuite` stamp host-derived metadata

- When the executor implements `getHostSnapshot?.()`, `EvalTest` and `EvalSuite` derive a host metadata stamp (`buildHostSnapshotMetadata`) and additively merge it into each `EvalResultInput.metadata`. Existing keys (`retryCount`, `iterationNumber`, …) are never overwritten — conflicting host keys are namespaced under `host.<key>`.
- `MCPJamReportingConfig.host?: Host` field added. Wire-level `hostConfigHash` propagation is deferred to a follow-up stage; the field is accepted but not yet sent.

### Single-gated app-only filter + SDK-owned OpenAI-compat injection

- SEP-1865 `_meta.ui.visibility = ["app"]` filtering happens once at `HostRunner`'s tool-prep step, gated by `hostPolicy.respectToolVisibility !== false` (default = filter). The inline drop inside `convertToToolSet` is removed.
- The OpenAI Apps compat decision (`resolveOpenAiCompatForHostConfig`) is derived from the host snapshot by default and applied via the existing SDK `injectOpenAICompat` primitive on captured widget snapshots.

### Codemod for callers

```sh
sd 'TestAgent' 'HostRunner' $(rg -l 'TestAgent' sdk examples)
sd 'EvalAgent' 'HostExecutor' $(rg -l 'EvalAgent' sdk examples)
sd '\.prompt\(' '.run(' $(rg -l '\.prompt\(' sdk examples)
sd 'prompt: \(' 'run: (' $(rg -l 'prompt: \(' sdk examples)
```

(Object-literal mocks that wrote `prompt: async (...) => ...` need the same `prompt:` → `run:` rename; bare `prompt(` method declarations on interfaces likewise.)

### Inspector

No behavior changes. Imports of the Stage 3 helpers (`extractHostExecutionPolicy`, `applyVisibilityPolicyAndCountSignals`, `resolveOpenAiCompatForHostConfig`) move from the inspector's local re-export files to `@mcpjam/sdk/host-config/internal`. The inspector-only `host-execution-policy.ts` shim is deleted; `compat-runtime.ts` keeps only the Convex-bound `loadSuiteHostConfig`.
