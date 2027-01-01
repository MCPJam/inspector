import { expect, it } from "vitest";
import { errorMessage } from "../error-message";

it.each([
  [new TypeError("offline"), "offline"],
  [new Error(""), ""],
  ["plain", "plain"],
  [{ message: "not an Error" }, "[object Object]"],
  [undefined, "undefined"],
  [null, "null"],
])("words %j", (thrown, text) => {
  expect(errorMessage(thrown)).toBe(text);
});
