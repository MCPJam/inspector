import { describe, expect, it } from "vitest";
import {
  ProtocolError,
  SdkError,
  SdkErrorCode,
} from "@modelcontextprotocol/client";
import { isMethodUnavailableError } from "../src/mcp-client-manager/error-utils";
describe("method absence classification", () => {
  it("does not hide malformed or unhandled modern results as an empty catalog", () => {
    for (const type of ["tools/list", "input_required"]) {
      const error = new SdkError(
        SdkErrorCode.UnsupportedResultType,
        `Unsupported result type '${type}' for tools/list`
      );
      expect(isMethodUnavailableError(error, "tools/list")).toBe(false);
    }
    expect(
      isMethodUnavailableError(
        new Error("Unsupported result type 'future' for tools/list"),
        "tools/list"
      )
    ).toBe(false);
    expect(
      isMethodUnavailableError(
        new SdkError(
          SdkErrorCode.InvalidResult,
          "Unsupported field in tools/list result"
        ),
        "tools/list"
      )
    ).toBe(false);
  });
  it("keeps genuine unsupported-method handling", () => {
    expect(
      isMethodUnavailableError(
        new Error("Method not found: tools/list"),
        "tools/list"
      )
    ).toBe(true);
    expect(
      isMethodUnavailableError(
        new Error("Server does not support resources/list"),
        "resources/list"
      )
    ).toBe(true);
  });
});

describe("method absence by JSON-RPC code", () => {
  it("reads -32601 as an absent method whatever the message says", () => {
    const noSuchMethod = Object.assign(new Error("No such method"), {
      code: -32601,
    });
    expect(isMethodUnavailableError(noSuchMethod, "resources/list")).toBe(true);
  });

  it("does not read another code with a plain message as an absent method", () => {
    const internal = Object.assign(new Error("Something broke"), {
      code: -32603,
    });
    expect(isMethodUnavailableError(internal, "resources/list")).toBe(false);
  });
});

describe("a JSON-RPC answer is decided by its code", () => {
  it("does not read -32603 as an absent method, even when it says unsupported", () => {
    const error = new ProtocolError(-32603, "Unsupported database version");
    expect(isMethodUnavailableError(error, "resources/list")).toBe(false);
  });

  it("reads a -32601 ProtocolError as an absent method", () => {
    const error = new ProtocolError(-32601, "No such method");
    expect(isMethodUnavailableError(error, "resources/list")).toBe(true);
  });
});

describe("the code is read before the message text", () => {
  it("reads a -32601 that mentions an unsupported result type as an absent method", () => {
    const error = new ProtocolError(-32601, "Unsupported result type");
    expect(isMethodUnavailableError(error, "resources/list")).toBe(true);
  });
});
