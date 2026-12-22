import { expect, it } from "vitest";
import { payloadStringKind } from "../payload-string";

it.each([
  ["data:,plain%20text", "Data URI"],
  ["DATA:image/svg+xml;charset=utf-8,<svg/>", "Data URI"],
  ["data:image/png;base64,AAAA", "Data URI"],
  ["SGVsbG8=", "Base64"],
  ["QUJD1234".repeat(20), "Base64"],
  ["  <!DOCTYPE html><html></html>", "HTML"],
  ["<!-- header -->\n<div class='card'>Hi</div>", "HTML"],
  ["<IMG src='example.png'>", "HTML"],
  ["<?xml version='1.0'?>\n<svg viewBox='0 0 10 10'/>", "SVG"],
  ["<svg/>", "SVG"],
])("recognizes %s", (text, kind) => {
  expect(payloadStringKind(text)).toBe(kind);
});

it.each([
  "https://example.org/resource?content=SGVsbG8=",
  "ui://app/index.html",
  "data: not a URI",
  "some <b>inline</b> text",
  "<root>XML</root>",
  "<svgExample>text</svgExample>",
  "0123456789abcdef".repeat(16),
  "x".repeat(1024),
  "Large ordinary text. ".repeat(100),
  "2026-07-28",
  "plain",
])("keeps ordinary strings visible (%#)", (text) => {
  expect(payloadStringKind(text)).toBeNull();
});

it("uses explicit blob fields to recognize unpadded base64", () => {
  expect(payloadStringKind("QUJD", "blob")).toBe("Base64");
  expect(payloadStringKind("QUJD", "imageBase64")).toBe("Base64");
  expect(payloadStringKind("QUJD", "title")).toBeNull();
  expect(payloadStringKind("plain text", "blob")).toBeNull();
});
