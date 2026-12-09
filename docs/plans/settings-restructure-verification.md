# Settings restructure verification

Implemented September 12, 2026, against `settings-restructure.md`.

## Follow-up feedback

The subsequent browser review supersedes the original mobile/default-page requirements:

- The settings sidebar stays visible at every width; the drawer/menu toggle is removed.
- Profile is first and is the default at `/settings`. The existing `/profile` entry opens the same settings shell. Appearance moves to `/settings/appearance`.
- Existing name, email, profile image upload, and About me controls are reused, with a visible Change photo button.
- Retired project-key guidance is shortened to one sentence and a real Manage API keys hyperlink.
- XAA test identity defaults remain in Project General with a bordered expand button, chevron, and a short project-scope explanation.

Follow-up validation: 268 tests pass across 10 affected suites; design drift and whitespace checks pass. Browser-verified at the reported 723px viewport, including Profile and expanding the identity controls. Client typecheck still reports only the unrelated errors listed below.

## Delivered

- Persistent app-level settings navigation with Personal, Organization, and Project groups; 256px desktop rail; mobile drawer; independent content scrolling.
- Personal Appearance and About pages; separate organization General, Members, Sharing, and Audit log pages; separate project General, Members & sharing, and Secrets pages.
- Existing BYOK, billing, integration, and API-key content retained. Organization branding remains above organization content, including integration pages. Existing in-progress billing changes were preserved.
- Shared destination and search manifest, static aliases, permission/availability filtering, keyboard search, section targets, and target focus. Integration search uses existing availability checks and never reads secret values or billing/member records.
- Organization and project selectors use URL-driven context reconciliation; local projects use the existing switch operation. Cross-organization projects are filtered from the selector.
- Back records the last app location in session storage and falls back to the selected context's home. Settings navigation does not replace the recorded return location.
- Draft guards cover navigation, query changes, Back, context switching, and pending saves. Provider dialogs, project identity, secrets, spend budgets, GitHub configuration, observability, API-key creation, and editable branding register their drafts.
- Legacy Budget URLs redirect to Billing & Usage with the spend-budget target. Existing integration URLs, callback paths, and unrelated query parameters remain supported. Route registration, surface metadata, and no-router dispatch were updated together.
- Test identity defaults are initially collapsed and expand when searched. Retired project-key guidance links directly to Personal API Keys.
- The agent dock is hidden in settings; its runtime and app providers remain mounted.

## Automated verification

Before implementation: 408 passed; one existing failure in `CreditTopupDialog.test.tsx`, test `auto-selects the first preset without surfacing fee or credited dollar amounts`. Its expected credit-description text does not match the existing working-tree copy.

Final combined regression: **603 passed, one unchanged baseline failure**, across 45 files. Includes settings navigation, organization permissions and billing flows, project settings and secrets, integration callbacks, observability, API keys, billing cards, route/surface coverage, and the existing eval settings draft suite.

The dedicated API-key hook and sign-in return-path suites also pass: 13 tests across two files. Total verified: **616 passed, one unchanged baseline failure**, across 47 files.

New behavior tests cover grouped navigation, route compatibility, search aliases and visibility, keyboard operation, query preservation, section focus, Back, draft cancellation/discard, pending saves, drawer dismissal, legacy Budget targeting, page separation, collapsed identity defaults, and preserving mounted content across chrome changes.

`npm run design:check` passes. `git diff --check` passes.

## Browser verification

Checked the running local app in desktop and mobile layouts, in light and dark themes. Restored the original light theme and reset the temporary viewport override.

Verified Appearance, About, BYOK, Integrations, project identity search/expansion, drawer dismissal, focus, the preserved organization branding and provider order, About refresh, and browser Back/Forward. Also entered a temporary unsaved identity draft: cancelling navigation preserved it; confirming discarded it. No identity changes were saved.

## Remaining validation constraints

- `npm run design:lint` cannot run because `designmd` is not installed in the available environment.
- Client type checking is blocked by pre-existing errors in unrelated untracked work: missing `EvidenceSessions` export and an implicit `any` in `findings-evidence-sessions.tsx`, and an unresolved `@/components/ui/button` import in `xray-snapshot-view.tsx`. No errors are reported in the settings changes.
- Live external checkout and installation flows were not executed. Their existing automated suites were run; no purchases, invitations, key creation, or external installation changes were made during browser verification.
- Multi-organization switching was covered by automated navigation tests; the browser session offered one organization.

## Attio reference refinement

The persistent rail now uses compact icon navigation, an icon-only Back control beside Settings, and an inset search icon. Profile uses a prominent photo action followed by labeled Name, read-only Email address, and About me fields. Name and About me save through the existing mutations, with draft protection, pending state, validation, and retryable errors.

Verified the 723px dark-theme layout in the browser without changing profile data. All 19 focused profile, settings rail, and manifest tests pass. Design token synchronization and diff whitespace checks pass; the same unrelated Swarms/Xray type errors remain.
