"""OAuth client emulation through the driver, from both APIs: compiling a
profile, planning completion-safe redirects, and running the headless
preflight over real HTTP against the OAuth fixture (an MCP endpoint behind a
DCR authorization server on another loopback origin).
"""

from __future__ import annotations

from typing import Any

import pytest

from modes import Api

CALLBACK = "http://127.0.0.1:41234/callback"
FIXTURE_KEY = {"header_name": "X-Fixture-Key", "value": "fixture-key"}


def verified(value: Any) -> dict[str, Any]:
    return {"status": "verified", "value": value, "source": "https://example.com/capture", "captured_at": "2026-01-01"}


def profile(**fields: Any) -> dict[str, Any]:
    return {"profile_version": 2, **fields}


@pytest.fixture(params=["async", "sync"])
def api(request: pytest.FixtureRequest) -> Api:
    return Api(request.param)


async def preflight(api: Api, fixtures: dict[str, str], emulation: Any, **extra: Any) -> dict[str, Any]:
    config = {
        "server_url": fixtures["oauth"],
        "emulation": emulation,
        "callback_url": CALLBACK,
        "allow_private_metadata_fetch": True,
        **extra,
    }
    return await api.call(api.ns.run_emulated_oauth_preflight, config)


async def test_a_profile_compiles_to_a_ladder_from_snake_case_keys(api: Api) -> None:
    derived = await api.call(
        api.ns.derive_oauth_emulation,
        profile(
            auth_model=verified(["api-key", "oauth2-cimd", "oauth2-dcr"]),
            dcr_identity=verified({"client_name": "Acme Desktop", "redirect_uris": ["acme://callback"]}),
            oauth_spec_version={"status": "unverifiable", "reason": "closed-source client"},
        ),
    )

    assert derived["authAttempts"] == [
        {"kind": "api-key"},
        {"kind": "oauth", "registrationPreference": ["cimd", "dcr"]},
    ]
    assert derived["emulation"]["dcrClientName"] == "Acme Desktop"
    assert derived["capturedRedirectUris"] == ["acme://callback"]
    assert derived["coverage"]["authModel"] == "modeled"
    assert derived["coverage"]["oauthSpecVersion"] == "not_modeled"
    assert derived["coverageSummary"] == "partial"


async def test_a_version_one_profile_compiles_too(api: Api) -> None:
    derived = await api.call(api.ns.derive_oauth_emulation, {"profile_version": 1, "auth_model": verified(["none"])})
    assert derived["authAttempts"] == [{"kind": "none"}]


async def test_redirects_append_the_callback_and_declare_it(api: Api) -> None:
    plan = await api.call(
        api.ns.plan_completion_safe_redirects,
        {"captured_redirect_uris": ["cursor://anysphere.cursor-retrieval/callback"], "callback_url": CALLBACK},
    )
    assert plan["registrationRedirectUris"] == ["cursor://anysphere.cursor-retrieval/callback", CALLBACK]
    assert plan["authorizationRedirectUri"] == CALLBACK
    assert [divergence["kind"] for divergence in plan["divergences"]] == ["redirect-uri-appended"]


async def test_only_a_structured_400_invalid_redirect_uri_counts(api: Api) -> None:
    check = api.ns.is_invalid_redirect_uri_rejection
    assert await api.call(check, {"status": 400, "body": {"error": "invalid_redirect_uri"}}) is True
    assert await api.call(check, {"status": 400, "body": {"error": "invalid_client_metadata"}}) is False
    assert await api.call(check, {"status": 401, "body": {"error": "invalid_redirect_uri"}}) is False


async def test_a_dcr_client_completes_with_a_headless_consent(api: Api, fixtures: dict[str, str]) -> None:
    emulation = await api.call(api.ns.derive_oauth_emulation, profile(auth_model=verified(["oauth2-dcr"])))
    seen: list[dict[str, Any]] = []

    def consent(request: dict[str, Any]) -> dict[str, str]:
        seen.append(request)
        return {"code": "fixture-code"}

    result = await preflight(api, fixtures, emulation, complete_authorization=consent)

    assert result["outcome"] == "completed"
    assert result["sideEffects"] == {"dcrRegistrations": 1, "tokensIssued": 1}
    assert result["credentials"]["accessToken"] == "emulated-access-token"
    assert result["comparison"] == "not_compared"
    assert [(attempt["kind"], attempt["status"]) for attempt in result["attempts"]] == [("oauth", "ok")]
    assert seen[0]["callbackUrl"] == CALLBACK
    assert seen[0]["authorizationUrl"].startswith("http://127.0.0.1:")


async def test_without_a_consent_handler_the_run_stops_at_the_redirect(api: Api, fixtures: dict[str, str]) -> None:
    emulation = await api.call(api.ns.derive_oauth_emulation, profile(auth_model=verified(["oauth2-dcr"])))
    result = await preflight(api, fixtures, emulation)

    assert result["outcome"] == "stopped_at_redirect"
    assert "redirect_uri=" in result["authorizationUrl"]
    assert "accessToken" not in result.get("credentials", {})


async def test_a_static_credential_rung_runs_before_oauth(api: Api, fixtures: dict[str, str]) -> None:
    emulation = await api.call(api.ns.derive_oauth_emulation, profile(auth_model=verified(["api-key", "oauth2-dcr"])))
    result = await preflight(api, fixtures, emulation, static_credential=FIXTURE_KEY)

    assert result["outcome"] == "static_credential_ok"
    assert [(attempt["kind"], attempt["status"]) for attempt in result["attempts"]] == [("api-key", "ok")]
    assert result["sideEffects"] == {"dcrRegistrations": 0, "tokensIssued": 0}


async def test_a_request_executor_answers_every_request(api: Api, fixtures: dict[str, str]) -> None:
    emulation = await api.call(api.ns.derive_oauth_emulation, profile(auth_model=verified(["api-key"])))
    requests: list[dict[str, Any]] = []

    def execute(request: dict[str, Any]) -> dict[str, Any]:
        requests.append(request)
        body = {"jsonrpc": "2.0", "id": 1, "result": {"protocolVersion": "2025-11-25", "capabilities": {}}}
        headers = {"content-type": "application/json"}
        return {"status": 200, "statusText": "OK", "headers": headers, "body": body, "ok": True}

    result = await preflight(
        api,
        fixtures,
        emulation,
        server_url="https://mcp.example.com/mcp",
        static_credential=FIXTURE_KEY,
        request_executor=execute,
    )

    assert result["outcome"] == "static_credential_ok"
    assert [request["url"] for request in requests] == ["https://mcp.example.com/mcp"]
    assert requests[0]["headers"]["X-Fixture-Key"] == "fixture-key"
    assert requests[0]["body"]["method"] == "initialize"
