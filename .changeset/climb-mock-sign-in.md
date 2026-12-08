---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
---

Climbs on a mock that asks for sign-in. `submit_climb_round` refuses a round before its run starts while the mock has a sign-in fault on (`CLIMB_MOCK_FAULTS_ON`) or asks for sign-in differently from the baseline round's version (`CLIMB_SIGN_IN_CHANGED`). When the run is refused because your sign-in to the mock is missing, lacks a scope or uses an account that can't be used (409 `CONFLICT`, with the refusal in `details.code` and the account's state in `details.account`), the error's `details.signInUrl` opens the climb page where you sign in. `getClimb` and `get_climb` take an optional mock and return it with its sign-in, and the CLI adds `mcpjam cloud climbs get --mock <mock>`.
