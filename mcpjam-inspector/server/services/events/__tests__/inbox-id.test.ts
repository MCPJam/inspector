import { expect, it } from "vitest";
import {
  isInboxId,
  randomInboxId,
  relayInboxId,
  type RelayScope,
} from "../inbox-id.js";

const KEY = "relay-inbox-key-0123456789abcdef0123456789";
const SCOPES: RelayScope[] = ["feed", "run"];
/** Parts that run together under a plain join, whatever the separator. */
const PARTS = ["", "a", "b", "a:b", ":", ",", '","', '"', "\n", "a\nb", "é"];

/** Every owner these parts can make. Random pairs almost never clash. */
const owners = SCOPES.flatMap((scope) =>
  PARTS.flatMap((userId) =>
    PARTS.flatMap((projectId) =>
      PARTS.map((sessionId) => ({ scope, userId, projectId, sessionId })),
    ),
  ),
);

it("gives each person, project, session and scope an inbox of its own", () => {
  const ids = owners.map((owner) => relayInboxId(owner, KEY));
  expect(new Set(ids).size).toBe(owners.length);
  // The inbox Worker refuses any other shape.
  expect(ids.every(isInboxId)).toBe(true);
  // A later call finds the same inbox again.
  expect(owners.map((owner) => relayInboxId(owner, KEY))).toEqual(ids);
});

it("needs the key to compute an inbox id", () => {
  const ids = new Set(owners.map((owner) => relayInboxId(owner, KEY)));
  expect(owners.some((owner) => ids.has(relayInboxId(owner, `${KEY}!`)))).toBe(
    false,
  );
});

it("makes session ids the relay accepts", () => {
  const ids = Array.from({ length: 200 }, randomInboxId);
  expect(ids.every(isInboxId)).toBe(true);
  expect(new Set(ids).size).toBe(ids.length);
});
