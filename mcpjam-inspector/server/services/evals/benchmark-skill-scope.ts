import { isDeepStrictEqual } from "node:util";
import type { MCPClientManager } from "@mcpjam/sdk";
import { canonicalDigest } from "@mcpjam/sdk/contract";
import {
  mockSignInAddressOf,
  mockTransportOf,
  servedMockVersion,
} from "../../utils/mock-servers.js";
import {
  getManagerConnections,
  managerAccountsAtRun,
} from "../../utils/mcp-connections.js";
import { serverSkillsActive } from "../../utils/server-skills.js";
import type { PreviewSkillEvidence } from "./preview-skill-turn.js";

/** The runner gets the target from the approved selection, never from the dial config.
 * Convex checks the endpoint digest or mock version in the Benchmark input hash
 * before returning the cell. The catalog alone cannot grant access. */
export interface BenchmarkSkillAccess {
  environmentId: string;
  target: { endpointDigest: string } | { mockVersion: number };
  authorize: () => Promise<void>;
}

export interface BenchmarkSkillScope {
  version: 1;
  environmentId: string;
  serverId: string;
  accountRef: string;
  excludedUris: string[];
  discovery: "complete";
  skills: Array<{
    uri: string;
    manifestDigest: string;
    metadataDigest: string;
    files: Array<{ uri: string; digest: string; size?: number }>;
  }>;
}

export class BenchmarkSkillRefusal extends Error {
  constructor(
    message: string,
    readonly evidence?: PreviewSkillEvidence,
  ) {
    super(message);
  }
}

// A bearer header or XAA token need not have a stored connection ID. Check
// the actual dial configuration as well as the member's current grant.
export function assertBenchmarkSkillTarget(
  manager: MCPClientManager,
  serverId: string,
  target: BenchmarkSkillAccess["target"],
) {
  const config = manager.getServerConfig(serverId);
  if (config?.url && target) {
    let hasHeaders = false;
    new Headers(config.requestInit?.headers).forEach(() => {
      hasHeaders = true;
    });
    if ("mockVersion" in target) {
      // The private in-process transport authenticates with an internal grant.
      // A mock with a user's own login is a different authority.
      if (mockTransportOf(config) && !mockSignInAddressOf(config)) return;
    } else if (
      !mockTransportOf(config) &&
      !config.accessToken &&
      !config.refreshToken &&
      !config.authProvider &&
      // Delivered tokens and stored headers are injected inside baseFetch.
      !config.credentialSource &&
      config.credentialHeaderNames === undefined &&
      !hasHeaders &&
      canonicalDigest({ url: String(config.url), authMethod: "none" }) ===
        target.endpointDigest
    )
      return;
  }
  throw new BenchmarkSkillRefusal(
    "Review the Benchmark server and its connection.",
  );
}

export function benchmarkSkillConnection(
  manager: MCPClientManager,
  serverId: string,
  access: BenchmarkSkillAccess,
  signal?: AbortSignal,
) {
  const check = async () => {
    signal?.throwIfAborted();
    try {
      await access.authorize();
    } catch {
      signal?.throwIfAborted();
      throw new BenchmarkSkillRefusal(
        "Review Benchmark access before running again.",
      );
    }
    signal?.throwIfAborted();
    assertBenchmarkSkillTarget(manager, serverId, access.target);
    const accounts = managerAccountsAtRun(manager);
    if (
      accounts.length !== 1 ||
      accounts[0].serverId !== serverId ||
      accounts[0].connectionIds.length ||
      getManagerConnections(manager)?.[serverId] ||
      ("mockVersion" in access.target &&
        servedMockVersion(manager.getServerConfig(serverId)) !==
          access.target.mockVersion) ||
      !manager.hasServer(serverId) ||
      !serverSkillsActive(manager, serverId)
    ) {
      throw new BenchmarkSkillRefusal(
        "Review the Benchmark server and its skill support.",
      );
    }
  };
  return {
    check,
    async readFresh(uri: string) {
      await check();
      let result;
      try {
        result = await manager.readResource(
          serverId,
          { uri },
          {
            cacheMode: "bypass",
            signal,
          },
        );
      } catch {
        signal?.throwIfAborted();
        throw new BenchmarkSkillRefusal(
          "The Benchmark skill file could not be read.",
        );
      }
      await check();
      if (result.contents.length !== 1 || result.contents[0]?.uri !== uri)
        throw new BenchmarkSkillRefusal(
          "The server returned an unexpected skill resource.",
        );
      return result;
    },
  };
}

function byUri(a: { uri: string }, b: { uri: string }) {
  return a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0;
}

/** Convert only complete, sanitized observations into approval input. */
export function benchmarkScopeFromEvidence(
  environmentId: string,
  serverId: string,
  excludedUris: readonly string[],
  evidence: PreviewSkillEvidence,
  approved?: BenchmarkSkillScope,
): BenchmarkSkillScope {
  function incomplete(): never {
    throw new BenchmarkSkillRefusal(
      "The server skill list is incomplete. Check the connection and request a new plan.",
      evidence,
    );
  }
  // The evidence writer compares the full ordered files with the approved list.
  for (const skill of evidence.skills) skill.files.sort(byUri);
  evidence.skills.sort(byUri);
  if (evidence.discovery !== "complete") incomplete();
  const scope: BenchmarkSkillScope = {
    version: 1,
    environmentId,
    serverId,
    accountRef: "server:" + serverId,
    discovery: "complete",
    excludedUris: [...excludedUris].sort(),
    skills: evidence.skills.map(
      ({ uri, metadataDigest, manifestDigest, files }) => ({
        uri,
        manifestDigest,
        metadataDigest: metadataDigest ?? incomplete(),
        files: files.map(({ uri, digest, size }) => ({
          uri,
          digest: digest ?? incomplete(),
          ...(size !== undefined && { size }),
        })),
      }),
    ),
  };
  if (Buffer.byteLength(JSON.stringify(scope)) > 64 * 1024)
    throw new BenchmarkSkillRefusal(
      "The skill list exceeds the Benchmark review limit.",
    );
  if (approved && !isDeepStrictEqual(scope, approved)) {
    throw new BenchmarkSkillRefusal(
      "The server skills changed after approval. Request a new Benchmark plan.",
      evidence,
    );
  }
  return scope;
}
