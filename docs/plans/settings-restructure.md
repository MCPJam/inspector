# Full-screen settings restructure with TDD

## Goal

Make settings easy to scan through a dedicated full-screen shell with grouped left navigation, Back, search, and organization/project selectors.

**This is primarily a navigation restructure.** Preserve existing content, cards, descriptions, provider ordering, controls, permissions, and save behavior except for the explicitly listed changes.

Use the Attio reference for the navigation structure and MCPJam’s existing design system for styling.

## Navigation and content placement

```text
← Back to app

Settings
⌕ Search settings…

PERSONAL
  Appearance
  API Keys
  About

ORGANIZATION
  [Organization selector ▾]
  General
  Members
  Sharing
  BYOK
  Integrations
  Billing & Usage
  Audit log

PROJECT
  [Project selector ▾]
  General
  Members & sharing
  Secrets
```

Group labels are non-clickable. Each item opens its content on the right.

| Destination | Existing content carried over |
|---|---|
| Personal → Appearance | Theme controls |
| Personal → API Keys | Key listing, creation, reveal-once, and revocation |
| Personal → About | App version |
| Organization → General | Leave/delete organization controls |
| Organization → Members | Invitations, pending members, roles, ownership transfer, seat-payment flows |
| Organization → Sharing | Sharing policy controls |
| Organization → BYOK | Provider configuration, custom providers, model-usage breakdown |
| Organization → Integrations | GitHub Checks, Slack, Discord, and Observability cards and detail screens |
| Organization → Billing & Usage | Credits, purchases, auto-top-up UI, spend budget, charges, subscription, plans |
| Organization → Audit log | Activity, CSV export, entitlement messaging |
| Project → General | Name, icon, description, retired API-key guidance, Test identity defaults, deletion |
| Project → Members & sharing | Project membership and sharing controls |
| Project → Secrets | Personal and project-shared secrets |

Retain the existing organization name/logo header and editing controls across organization pages. Remove only its horizontal navigation strip.

## Explicit changes and exclusions

### Navigation and layout changes

- Replace the product sidebar and global header with a full-screen settings shell.
- Hide the visible agent dock without terminating its work.
- Replace both horizontal settings navigation strips with grouped left navigation.
- Split existing composite pages according to the mapping above.
- Add Back, global settings search, and organization/project selectors.
- Use a 256px desktop rail with independent navigation and content scrolling.
- Below 768px, use a settings-menu drawer containing navigation and search.
- Preserve application providers, server connections, and running work when switching shells.

### Label changes

- Navigation label **Models → BYOK**.
- Navigation label **Billing → Billing & Usage**.
- Add **Personal**, **Organization**, and **Project** group labels.
- Preserve existing internal headings and descriptions.

### Small content interactions included

- Make Test identity defaults expandable within Project General, initially collapsed. Search targeting this section expands it.
- Retain retired project API-key guidance and add a direct link to Personal → API Keys.

### Explicitly excluded

- No new BYOK explanatory copy, provider search, configured-first grouping, or provider-row redesign.
- No conversion of cards into divider-based sections.
- No new page descriptions.
- No relocation of organization branding edits exclusively to General.
- No new backend capabilities or changes to billing, credit, or provider-routing behavior.

## Implementation and behavior

### Shared navigation model

Create a settings manifest containing stable destination IDs, group, label, route builder, search aliases, optional section targets, and existing visibility rules.

Use it for left navigation, search, and active-page resolution. Refactor existing page bodies while retaining their hooks, mutations, dialogs, validation, and error handling.

### Routes and compatibility

- Keep `/settings` for Appearance; add `/settings/about`.
- Preserve API Keys and Integrations routes.
- Keep `/organizations/:orgId` for General; add `members`, `sharing`, and `audit-log`.
- Preserve `/models` and `/billing` URLs while displaying BYOK and Billing & Usage.
- Keep `/project-settings` for Project General; add `members` and `secrets` subroutes using existing project context.
- Preserve integration detail URLs and internal tabs. Highlight Integrations while viewing a service.
- Preserve callbacks, checkout parameters, and integration `?tab=` state.
- Legacy Budget links open Billing & Usage at the spend-budget section.
- Update route registration, navigation helpers, surface metadata, and the no-router fallback together.

### Back and context switching

- Record the last non-settings in-app location on entry. Settings navigation does not overwrite it.
- Back returns there when valid for the selected context; otherwise use the current context’s existing default hub.
- Reuse existing organization/project switching logic.
- Retain the equivalent settings page after switching when available; otherwise open that scope’s General page.
- Never show a project from another organization under the selected organization.
- Guard dirty forms before navigation, Back, and context changes. Cancelling preserves both draft and context; extend the existing guard beyond pathname-only detection where necessary.

### Global settings search

- Search static page names, control labels, and curated aliases locally.
- Never search secrets, key values, member records, or billing data.
- Show results beneath search with their group and destination.
- Rank exact labels first, then prefixes, then keyword matches.
- Support arrow keys, Enter, Escape, and an empty-result state.
- Use stable `?setting=` targets to navigate, scroll, and focus the relevant section while preserving unrelated parameters.
- Include aliases such as “models” → BYOK, “invite” → Members, and “spend limit” → Billing & Usage.
- Respect permissions and feature flags, including existing upgrade surfaces without exposing hidden features.
- On mobile, close the drawer after selection and focus the destination.

### Existing behavior preserved

Maintain guest, personal-organization, hosted, local-project, entitlement, and feature-flag behavior. Preserve mandatory billing notices and payment flows.

Auto-top-up remains explicitly unavailable until its backend is connected. Spend budgets remain separate from automatic purchases. BYOK usage retains its current meaning and access restrictions.

## TDD implementation and testing plan

### Working method

For each behavioral slice:

1. Write a meaningful regression or acceptance test and confirm it fails for the intended missing behavior.
2. Implement the smallest change that passes.
3. Refactor with tests green.
4. Run the affected existing suites before moving to the next slice.

Do not add tests that merely duplicate implementation details or snapshot every CSS class. Use browser checks for visual layout.

### Baseline

Before editing, run the relevant existing organization, project, settings-navigation, integrations, API-key, and billing suites. Record pre-existing failures separately.

### Test-first implementation sequence

| Slice | Required coverage |
|---|---|
| Navigation model and routes | Grouping, labels, active destinations, new routes, existing URL compatibility, feature visibility |
| Full-screen shell | Settings chrome selection, Back destination and fallback, preservation of app state and running work |
| Page separation | Every existing section appears at its mapped destination; existing controls, permissions, and mutations still work |
| Context switching | Correct organization/project scope, equivalent-page retention, unavailable-page fallback, no cross-organization project mismatch |
| Dirty-form protection | Cancel preserves draft and context; confirmed departure discards the intended draft; pending saves remain handled correctly |
| Search | Labels, aliases, ranking, keyboard controls, empty results, permission filtering, query preservation, section focus |
| Project General | Test identity starts collapsed, expands from search, and retains existing save behavior |
| Mobile navigation | Drawer operation, dismissal after navigation, and correct focus handling |

### Regression and browser verification

- Run the affected suites after each slice and the combined regression suites at completion.
- Verify direct links, refresh, browser Back/Forward, integration callbacks, checkout returns, and legacy Budget links.
- Check desktop and mobile layouts in light and dark themes.
- Check keyboard navigation, focus visibility, scrolling, and drawer behavior.
- Confirm the preserved cards, descriptions, provider ordering, and organization branding controls have not been unintentionally redesigned.
- Run design-token drift and lint checks. Report unavailable tooling separately.

### Completion criteria

Every existing setting remains reachable with its original permissions and behavior. Users can scan settings by scope and locate narrower controls through search. Relevant automated tests pass, browser verification is complete, and any pre-existing failures or blocked checks are explicitly reported.
