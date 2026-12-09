# PostHog Instrumentation Review & Funnel Plan

> Source: static review of `client/src` `posthog.capture()` calls and `server/utils/log-events.ts` · mcpjam-inspector, July 2026

## At a glance

| Metric | Value |
| --- | --- |
| Client events captured | ~150 |
| Server events reaching PostHog | 0 (all typed server events go to Axiom) |
| Funnels measurable today | 5 |
| High-value instrumentation gaps | 4 |

## How tracking works today

All PostHog capture happens client-side via `posthog-js` (`client/src/lib/PosthogUtils.ts`). Autocapture pageviews are off (`capture_pageview: false`); coverage comes entirely from hand-placed `capture()` calls, mostly click-level (`*_button_clicked`, `*_tab_viewed`). Every event carries `platform` (web / mac / win / docker / npm), `environment`, and app `version` as super properties.

Identity is handled in `usePostHogIdentify`: the WorkOS user id for signed-in users and a cookie-backed guest id otherwise, with `person_profiles: "always"`, so guest-to-signup funnels stitch correctly across the identify boundary.

The server has a rich typed event system (`server/utils/log-events.ts`: `mcp.tool.execution.failed`, `tunnel.request`, `chat.session.persist.failed`, …) but those events go to **Axiom, not PostHog**. `posthog-node` is in `package.json` but is never imported — outcome data (did the tool call succeed? did the chat response complete?) lives in a different system than the funnel data.

## Event inventory by lifecycle stage

| Stage | Events available today | Quality |
| --- | --- | --- |
| First run / acquisition | `app_launched` (once per actor), `onboarding_first_run_eligible`, `onboarding_connect_excalidraw_auto` / `_clicked` / `_success` / `_error`, `onboarding_completed` | ✅ Strong — the guided Excalidraw path has attempt, success, and error events |
| Signup | `sign_up_button_clicked` (header, chat tab, app builder), `login_button_clicked`, `signup_occupation_submitted` (post-auth occupation gate) | ⚠️ Click is intent-only; `signup_occupation_submitted` is the best available "signup completed" proxy |
| Core value (connect + use) | `connecting_server` (servers tab, JSON import, server selector), `execute_tool` (tools sidebar, params panel), `send_message` (chat, with model props), `app_builder_tool_executed` (has `success` boolean), `view_tool_executed` | ⚠️ Attempts only — no generic connect-success event; `execute_tool` has no outcome |
| Depth features | Evals: `evaluate_tab_viewed`, `eval_suite_created`, `eval_suite_run_started`, `eval_test_case_run_completed`, `eval_generate_tests_completed` · Hosts: `client_created`, `client_config_saved` · Tunnels: `tunnel_created` / `_closed` / `_rotated` · Views, Skills, XAA flow, Chatboxes, MCPJam agent (`mcpjam_agent_response_finished` / `_error`) | ✅ Good coverage; eval and agent flows have real completion events |
| Collaboration | `share_dialog_opened`, `project_share_button_clicked`, `project_invite_sent`, `project_visibility_changed`, `project_member_removed` | ✅ Complete for a share funnel |
| Monetization | `billing_upsell_gate_viewed` (with `feature`, `current_plan`), `credit_topup_cta_clicked`, `credit_topup_checkout_started` / `_failed`, `credit_topup_return_success` / `_cancelled`, `credit_topup_receipt_opened` | ✅ Complete end-to-end, including Stripe return |
| Hosted chatbox surface | `chatbox_bootstrap_started` / `_silent_success` / `_silent_failure`, `interactive_signin_required`, persona/session generation events | ✅ Complete for the embed bootstrap funnel |

## The funnel plan — measurable today

All funnels should filter `environment = production` (dev events leaked into prod until the 2026-03-12 opt-out fix noted in `PosthogUtils.ts`) and can be split by the `platform` super property to separate hosted web from local installs.

### Funnel 1 · Guest activation (guided first run) — recommended north star

1. `app_launched` — new distinct_id = new visitor
2. `onboarding_first_run_eligible` — first-run guest, auto-connect began
3. `onboarding_connect_excalidraw_success` — demo server connected
4. `send_message` OR `execute_tool` — first real interaction (aha moment)
5. `sign_up_button_clicked` — conversion intent
6. `signup_occupation_submitted` — signup completed *(proxy)*

This is the cleanest funnel in the product today — every step already exists and the guest-to-user identity stitch works. Recommended as the primary weekly-review funnel.

### Funnel 2 · Core activation (own server)

1. `app_launched` — session start
2. `connecting_server` — user attempts to add their own server *(intent-only, see gap 1)*
3. `execute_tool` OR `send_message` — used the server
4. `eval_suite_created` OR `client_created` OR `tunnel_created` — adopted a depth feature

Exclude the Excalidraw demo when defining "own server": `connecting_server` from `location = json_import_modal | servers_tab | active_server_selector` is user-initiated; onboarding auto-connect fires its own event instead. Caveat: step 2 measures attempts, not successful connections.

### Funnel 3 · Evals adoption

1. `evaluate_tab_viewed` — discovered the feature
2. `eval_suite_created` — carries `num_test_cases`, `num_models`, `num_servers`
3. `eval_suite_run_started` — ran it
4. `eval_test_case_run_completed` — got results back

### Funnel 4 · Monetization

1. `billing_upsell_gate_viewed` — hit a paywall (has `feature` + `current_plan` props)
2. `credit_topup_cta_clicked` — engaged with upsell
3. `credit_topup_checkout_started` — entered Stripe checkout
4. `credit_topup_return_success` — paid

Break down step 1 by the `feature` property to see which gates actually convert. `credit_topup_return_cancelled` and `credit_topup_checkout_failed` give the drop-off reasons.

### Funnel 5 · Collaboration / expansion

1. `project_share_button_clicked` OR `share_dialog_opened` — share intent
2. `project_invite_sent` — invite delivered
3. `app_launched` (invitee) — invitee arrives; join via new distinct_id in project *(proxy)*

### Suggested headline metrics

- **Activation rate** — % of new actors who reach `execute_tool` or `send_message` within their first day (Funnel 1 steps 1→4, Funnel 2 steps 1→3).
- **Weekly active core users** — unique users firing `execute_tool`, `send_message`, or `eval_suite_run_started` per week.
- **Guest→signup conversion** — Funnel 1 steps 4→6.
- **Paywall conversion** — Funnel 4 steps 1→4, broken down by `feature`.

## Gaps that limit what the funnels can say

| # | Gap | Impact | Fix |
| --- | --- | --- | --- |
| 1 | No generic server-connect success/failure event — `connecting_server` fires on click only; only the onboarding Excalidraw path has `_success` / `_error` | Funnel 2 measures intent, not activation; connect failures (the #1 first-session drop-off risk for an MCP inspector) are invisible | Add `server_connected` with `success`, `transport`, `oauth_used`, `is_first_server` |
| 2 | `execute_tool` has no outcome — failures only reach Axiom via `mcp.tool.execution.failed` | Can't distinguish "tried a tool" from "tool worked"; `app_builder_tool_executed` already has a `success` boolean, the main tools tab doesn't | Mirror the app-builder pattern: add `success`/`errorType` to `execute_tool` |
| 3 | No explicit signup-completed event — `sign_up_button_clicked` is intent; `signup_occupation_submitted` only fires if the occupation gate is shown | Funnel 1's last step undercounts if any signup path skips the gate | Capture `sign_up_completed` on first authenticated identify |
| 4 | Main chat has no response-completion event — `send_message` fires on submit; only the MCPJam agent panel tracks `_response_finished` / `_response_error` | Can't measure chat success rate or model-level failure on the primary surface | Add `chat_response_completed` with `success` + model props |

## Data hygiene for any PostHog query

- Always filter `environment = production` — dev events flowed into prod PostHog until the 2026-03-12 `opt_out_capturing_by_default` fix.
- Exclude the Excalidraw demo server when measuring "own server" adoption.
- Web-platform numbers are deflated by ad blockers; local installs (npm/mac/win) are not.
