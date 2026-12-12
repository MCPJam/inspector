import { render, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const toastWarning = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", () => ({ toast: { warning: toastWarning } }));

import {
  httpWarningsForFlow,
  httpWarningsForResponse,
  showHttpWarnings,
} from "../http-url-toast";

const https = "https://example.com/mcp";
const http = "http://example.com/mcp";

describe("OAuth HTTP warnings", () => {
  beforeEach(() => {
    sessionStorage.clear();
    toastWarning.mockClear();
  });

  it("checks the server even without resource metadata on 2025-03-26", () => {
    expect(httpWarningsForFlow({ serverUrl: http })).toEqual(["server"]);
  });

  it("distinguishes the advertised resource and issuer from the server URL", () => {
    expect(
      httpWarningsForFlow({
        serverUrl: https,
        resourceMetadata: { resource: http },
      }),
    ).toEqual(["resource"]);
    expect(
      httpWarningsForFlow({
        authorizationServerUrl: https,
        authorizationServerMetadata: { issuer: http, token_endpoint: https },
      }),
    ).toEqual(["issuer"]);
  });

  it("checks metadata requests, redirect targets and endpoint aliases", () => {
    expect(httpWarningsForFlow({ resourceMetadataUrl: http })).toEqual([
      "server",
    ]);
    expect(
      httpWarningsForFlow({
        authorizationServerUrl: http,
        authorizationServerMetadata: { issuer: https, token_endpoint: https },
      }),
    ).toEqual(["server"]);
    expect(
      httpWarningsForFlow({
        authorizationServerMetadata: {
          mtls_endpoint_aliases: { token_endpoint: http },
        },
      }),
    ).toEqual(["server"]);
    expect(
      httpWarningsForResponse(
        "request_authorization_server_metadata",
        https,
        http,
        200,
        { issuer: https },
      ),
    ).toEqual(["server"]);
  });

  it("reads fields from the matching discovery response even if validation rejects them", () => {
    const document = { resource: http, issuer: http };
    expect(
      httpWarningsForResponse(
        "request_resource_metadata",
        https,
        undefined,
        200,
        document,
      ),
    ).toEqual(["resource"]);
    expect(
      httpWarningsForResponse(
        "request_authorization_server_metadata",
        https,
        undefined,
        200,
        document,
      ),
    ).toEqual(["issuer"]);
    expect(
      httpWarningsForResponse(
        "request_authorization_server_metadata",
        https,
        undefined,
        404,
        document,
      ),
    ).toEqual([]);
  });

  it("never calls HTTPS, malformed or other schemes HTTP", () => {
    expect(
      httpWarningsForFlow({
        serverUrl: https,
        resourceMetadata: { resource: "urn:example" },
        authorizationServerMetadata: {
          authorization_endpoint: https,
          token_endpoint: "broken",
          issuer: "not a URL",
        },
      }),
    ).toEqual([]);
  });

  it("shows each linked warning once, in order, even across repeated discoveries", () => {
    const expected = [
      [
        "OAuth traffic on this server uses HTTP.",
        "Use HTTPS to keep tokens private.",
        "https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-13#section-1.5",
      ],
      [
        "The resource URL uses HTTP.",
        "The MCP server’s resource field must use HTTPS.",
        "https://www.rfc-editor.org/rfc/rfc9728.html#section-1.2",
      ],
      [
        "The issuer URL uses HTTP.",
        "The authorization server’s issuer field must use HTTPS.",
        "https://www.rfc-editor.org/rfc/rfc8414.html#section-2",
      ],
    ];
    showHttpWarnings(["server"]);
    showHttpWarnings(["server", "resource", "issuer"]);
    for (const [index, [title, description, href]] of expected.entries()) {
      expect(toastWarning).toHaveBeenCalledTimes(index + 1);
      const [message, options] = toastWarning.mock.calls[index];
      expect(message).toBe(title);
      const { container } = render(options.description as ReactElement);
      expect(container).toHaveTextContent(description);
      const link = within(container).getByRole("link", {
        name: "Read the spec",
      });
      expect(link).toHaveAttribute("href", href);
      expect(link).toHaveAttribute("target", "_blank");
      if (index === 0) options.onAutoClose();
      else options.onDismiss();
    }
    showHttpWarnings(["server", "resource", "issuer"]);
    expect(toastWarning).toHaveBeenCalledTimes(3);
  });

  it("deduplicates in memory when the tab blocks storage", () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    const get = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(blocked);
    const set = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(blocked);
    try {
      showHttpWarnings(["issuer"]);
      toastWarning.mock.calls[0][1].onDismiss();
      showHttpWarnings(["issuer"]);
      expect(toastWarning).toHaveBeenCalledTimes(1);
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });
});
