import { describe, expect, it } from "vitest";
import {
  rawObjectKeys,
  repeatedKeys,
} from "../../src/mcp-conformance/raw-json-keys.js";

const PATH = ["result", "inputRequests"] as const;

describe("rawObjectKeys", () => {
  it("lists the keys as written, a repeated key once per time", () => {
    const text = '{"result":{"inputRequests":{"a":1,"b":2,"a":3}}}';
    expect(rawObjectKeys(text, PATH)).toEqual(["a", "b", "a"]);
  });

  it("decodes escapes, so two spellings of one key are one key", () => {
    const text = '{"result":{"inputRequests":{"name":{},"n\\u0061me":{}}}}';
    expect(rawObjectKeys(text, PATH)).toEqual(["name", "name"]);
  });

  it("does not count keys inside the values", () => {
    const text =
      '{"result":{"inputRequests":{"a":{"a":1,"x":{"a":2}},"b":[{"a":3}]}}}';
    expect(rawObjectKeys(text, PATH)).toEqual(["a", "b"]);
  });

  it("reads past strings that hold quotes, braces and colons", () => {
    const text =
      '{"id":"x\\"}{:","result":{"note":"\\"inputRequests\\":{","inputRequests":{"k\\"}":0}}}';
    expect(rawObjectKeys(text, PATH)).toEqual(['k"}']);
  });

  it("follows a repeated key on the path to its last value, as JSON.parse does", () => {
    const text =
      '{"result":{"inputRequests":{"old":1},"inputRequests":{"new":1}}}';
    expect(rawObjectKeys(text, PATH)).toEqual(["new"]);
  });

  it("allows whitespace between tokens", () => {
    const text =
      '\n { "result" : {\r\n\t"inputRequests" : { "a" : [ 1 , 2 ] , "b" : null } } }\n';
    expect(rawObjectKeys(text, PATH)).toEqual(["a", "b"]);
  });

  it("lists no keys for an empty object", () => {
    expect(rawObjectKeys('{"result":{"inputRequests":{}}}', PATH)).toEqual([]);
  });

  it("is undefined when the path does not lead to an object", () => {
    expect(rawObjectKeys('{"result":{}}', PATH)).toBeUndefined();
    expect(
      rawObjectKeys('{"result":{"inputRequests":[]}}', PATH)
    ).toBeUndefined();
    expect(rawObjectKeys('{"result":7}', PATH)).toBeUndefined();
    expect(rawObjectKeys("[1]", PATH)).toBeUndefined();
  });

  it("is undefined for text that is not JSON", () => {
    expect(rawObjectKeys('{"result":{"inputRequests":{"a"', PATH)).toBe(
      undefined
    );
    expect(rawObjectKeys('{"result" {}}', PATH)).toBeUndefined();
    expect(rawObjectKeys("", PATH)).toBeUndefined();
  });
});

describe("repeatedKeys", () => {
  it("counts only the keys written more than once", () => {
    expect(repeatedKeys(["a", "b", "a", "c", "a", "b"])).toEqual(
      new Map([
        ["a", 3],
        ["b", 2],
      ])
    );
    expect(repeatedKeys(["a", "b"]).size).toBe(0);
  });
});
