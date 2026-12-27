/**
 * People debug enterprise sign-in from this list, so each claim is judged by
 * itself: every way it can be right, odd or wrong, two claims at a time.
 */
import { expect, it } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import { lintIdJag, type IdJagLintStatus } from "../idjag-lint";

const NOW = 1_750_000_000;
const MINUTE = 60;
const HEADER = { alg: "RS256", typ: "oauth-id-jag+jwt" };
const PAYLOAD = {
  iss: "https://idp.example.com",
  sub: "user-1",
  aud: "https://as.example.com",
  resource: "https://mcp.example.com",
  client_id: "client-abc",
  jti: "id-1",
  iat: NOW,
  exp: NOW + 5 * MINUTE,
  email: "user@example.com",
};
const CONTEXT = {
  expectedIssuer: PAYLOAD.iss,
  expectedAudience: PAYLOAD.aud,
  expectedResource: PAYLOAD.resource,
  expectedClientId: PAYLOAD.client_id,
  nowSeconds: NOW,
};

type Change = {
  row: string;
  status: IdJagLintStatus | "no row";
  claims: Record<string, unknown>;
  /** What the row shows, when it is not the claim itself. */
  shows?: string;
  /** Right or wrong only against the configured flow. */
  configured?: boolean;
};
const missing = (row: string, status: IdJagLintStatus): Change[] =>
  [undefined, null, "", "  ", 7, {}].map((value) => ({
    row,
    status,
    claims: { [row]: value },
  }));
const other = (row: string): Change => ({
  row,
  status: "fail",
  claims: { [row]: "https://other.example" },
  configured: true,
});
const time = (row: string, value: unknown, status: IdJagLintStatus) => ({
  row,
  status,
  claims: { [row]: value },
  shows:
    typeof value === "number" && Math.abs(value) < 8.64e12
      ? new Date(value * 1000).toISOString()
      : undefined,
});
const SAML = { format: "saml-nameid", issuer: "idp", nameid: "n-1" };
const subId = (value: unknown, shows?: string): Change => ({
  row: "sub_id",
  status: shows ? "pass" : "fail",
  claims: { sub_id: value },
  shows,
});

const CHANGES: Change[] = [
  { row: "sub_id", status: "no row", claims: {} },
  ...["iss", "sub", "aud", "client_id"].flatMap((row) => missing(row, "fail")),
  ...["resource", "jti"].flatMap((row) => missing(row, "warn")),
  ...["iss", "aud", "resource", "client_id"].map(other),
  { row: "aud", status: "fail", claims: { aud: [PAYLOAD.aud] } },
  ...[undefined, "soon", null].flatMap((value) => [
    time("iat", value, "fail"),
    time("exp", value, "fail"),
  ]),
  time("iat", NOW + MINUTE, "pass"),
  time("iat", NOW + MINUTE + 1, "warn"),
  // Past what a Date can hold. A broken token must not crash the page.
  time("iat", 1e19, "warn"),
  time("iat", 8.64e12 + 1, "warn"),
  time("iat", -1e19, "pass"),
  time("exp", 1e19, "warn"),
  time("exp", NOW, "fail"),
  time("exp", NOW + 1, "pass"),
  time("exp", NOW + 15 * MINUTE, "pass"),
  time("exp", NOW + 15 * MINUTE + 1, "warn"),
  {
    row: "subject_resolution",
    status: "warn",
    claims: { email: " " },
    shows: "(absent)",
  },
  {
    row: "subject_resolution",
    status: "pass",
    claims: { email: undefined, aud_sub: "as-1" },
    shows: "aud_sub: as-1",
  },
  {
    row: "subject_resolution",
    status: "pass",
    claims: { aud_sub: "as-1" },
    shows: "email: user@example.com, aud_sub: as-1",
  },
  subId(SAML, "format: saml-nameid, issuer: idp"),
  subId(
    { ...SAML, sp_name_qualifier: "as", nameid_format: "persistent" },
    "format: saml-nameid, issuer: idp, sp_name_qualifier: as",
  ),
  ...[null, "opaque", {}, [SAML]].map((value) => subId(value)),
  ...[
    { format: "oauth-sub" },
    { issuer: undefined },
    { nameid: " " },
    { sp_name_qualifier: 5 },
    { nameid_format: "" },
  ].map((broken) => subId({ ...SAML, ...broken })),
];

const shown = (value: unknown) =>
  value === undefined
    ? "(absent)"
    : typeof value === "string"
      ? value
      : JSON.stringify(value);

it("judges each claim on its own, whatever is wrong with the others", async () => {
  await checkProperty(
    (draw) => {
      const [first, second] = [draw.pick(CHANGES), draw.pick(CHANGES)];
      if (first.row === second.row) return draw.skip();
      const configured = draw.choice(1) === 0;
      const verdicts = lintIdJag(
        HEADER,
        { ...PAYLOAD, ...first.claims, ...second.claims },
        configured ? CONTEXT : { nowSeconds: NOW },
      );
      for (const change of [first, second]) {
        const { row, claims } = change;
        const verdict = verdicts.find((item) => item.id === row);
        const status =
          change.configured && !configured ? "pass" : change.status;
        draw.note(`${row} ${JSON.stringify(claims)}: ${verdict?.status}`);
        if ((verdict?.status ?? "no row") !== status)
          return `${row}: ${status}`;
        const expected = change.shows ?? shown(claims[row]);
        if (verdict && verdict.actual !== expected) return "it shows the value";
      }
      const rest = verdicts.filter(
        ({ id }) => id !== first.row && id !== second.row,
      );
      if (rest.some(({ status }) => status !== "pass")) {
        return "no other row changes";
      }
      if (new Set(verdicts.map(({ id }) => id)).size !== verdicts.length) {
        return "a claim has one row";
      }
      const rows = verdicts.length - (verdicts.some(isSubId) ? 1 : 0);
      if (rows !== 10) return "every required and recommended claim has a row";
    },
    { everyCase: true, maxCases: 20_000 },
  );
});

const isSubId = ({ id }: { id: string }) => id === "sub_id";

it("fails or warns on everything when there is no token to read", () => {
  const verdicts = lintIdJag(null, null, CONTEXT);
  expect(verdicts).toHaveLength(10);
  expect(verdicts.filter(({ status }) => status === "pass")).toEqual([]);
});
