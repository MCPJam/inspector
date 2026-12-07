import { useMemo } from "react";
import { useQueries } from "convex/react";
import type {
  MockDefinition,
  ServerListing,
} from "@mcpjam/sdk/mocks/definition";
import { convexErrorCode } from "@/lib/convex-error";
import { getMockVersion, type MockVersionRow } from "./climb-api";

/** A version of a climb's mock as the page reads it. */
export type MockVersion = {
  mockId: string;
  name: string;
  version: number;
  definition: MockDefinition;
  /** The real server's listing saved with the version, when the viewer may read it. */
  listing?: ServerListing;
  /** `private` when another member saved the listing with their own credentials. */
  listingState: "saved" | "private" | "none";
};

export type MockVersions =
  | { status: "loading" }
  // The mock was deleted, which removes its versions with it.
  | { status: "deleted" }
  | { status: "error" }
  | { status: "ready"; first?: MockVersion; second?: MockVersion };

const DELETED = new Set(["MOCK_NOT_FOUND", "MOCK_VERSION_NOT_FOUND"]);

/** Which version of which mock to read; a round names both. */
export type VersionOf = { mockServerId: string; mockVersion: number };

function parse(row: MockVersionRow): MockVersion {
  return {
    mockId: row.mockId,
    name: row.name,
    version: row.version,
    definition: JSON.parse(row.definitionJson) as MockDefinition,
    ...(row.discovery
      ? { listing: JSON.parse(row.discovery.listingJson) as ServerListing }
      : {}),
    listingState: row.discovery
      ? "saved"
      : row.hasDiscovery
        ? "private"
        : "none",
  };
}

const failure = (error: Error): MockVersions => ({
  status: DELETED.has(convexErrorCode(error) ?? "") ? "deleted" : "error",
});

/** One version as `useQueries` answers it: absent until it loads, an Error if it failed. */
function versionOf(
  wanted: boolean,
  answer: unknown,
): MockVersion | undefined | "loading" | Error {
  if (!wanted) return undefined;
  if (answer instanceof Error) return answer;
  if (answer === undefined) return "loading";
  return parse(answer as MockVersionRow);
}

/**
 * Reads up to two versions of a climb's mock, such as a round's and the one it
 * was compared with. A failed read comes back as a value rather than a throw,
 * so a mock deleted since shows as deleted here instead of breaking the page.
 */
export function useMockVersions(
  first?: VersionOf,
  second?: VersionOf,
): MockVersions {
  const firstId = first?.mockServerId;
  const firstVersion = first?.mockVersion;
  const secondId = second?.mockServerId;
  const secondVersion = second?.mockVersion;
  const queries = useMemo(() => {
    const wanted: Record<
      string,
      { query: typeof getMockVersion; args: { mockId: string; version: number } }
    > = {};
    if (firstId !== undefined && firstVersion !== undefined) {
      wanted.first = {
        query: getMockVersion,
        args: { mockId: firstId, version: firstVersion },
      };
    }
    if (secondId !== undefined && secondVersion !== undefined) {
      wanted.second = {
        query: getMockVersion,
        args: { mockId: secondId, version: secondVersion },
      };
    }
    return wanted;
  }, [firstId, firstVersion, secondId, secondVersion]);
  const answers = useQueries(queries);
  const firstAnswer = answers.first;
  const secondAnswer = answers.second;

  return useMemo((): MockVersions => {
    const one = versionOf("first" in queries, firstAnswer);
    const two = versionOf("second" in queries, secondAnswer);
    if (one instanceof Error) return failure(one);
    if (two instanceof Error) return failure(two);
    if (one === "loading" || two === "loading") return { status: "loading" };
    return { status: "ready", first: one, second: two };
  }, [queries, firstAnswer, secondAnswer]);
}
