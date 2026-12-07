import {
  MCPAuthError,
  MCPClientManager,
  LogLevelMetaClient,
  TraceContextMetaClient,
} from "../src/mcp-client-manager";
import {
  ProtocolError,
  SdkError,
  SdkErrorCode,
} from "@modelcontextprotocol/client";
import { realpathSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  everythingServerConfig,
  startMockHttpServer,
  startMockStreamableHttpServer,
  MOCK_TOOLS,
  MOCK_RESOURCES,
  MOCK_PROMPTS,
} from "./mock-servers";

function seedRegisteredServer(
  manager: MCPClientManager,
  serverId: string,
  config: Record<string, unknown>,
  timeout = 1000
): void {
  (manager as any).registeredServers.set(serverId, {
    config,
    timeout,
  });
}

function seedLiveState(
  manager: MCPClientManager,
  serverId: string,
  liveState: Record<string, unknown>
): void {
  (manager as any).liveClientStates.set(serverId, liveState);
}

function extractSingleText(result: unknown): string {
  return (result as any).content[0].text;
}

function buildInlineCwdServerScript(): string {
  const sdkCjsRoot = path.dirname(
    require.resolve("@modelcontextprotocol/sdk/package.json")
  );
  const serverIndexPath = JSON.stringify(
    path.join(sdkCjsRoot, "server", "index.js")
  );
  const serverStdioPath = JSON.stringify(
    path.join(sdkCjsRoot, "server", "stdio.js")
  );
  const typesPath = JSON.stringify(path.join(sdkCjsRoot, "types.js"));

  return `
    const { Server } = require(${serverIndexPath});
    const { StdioServerTransport } = require(${serverStdioPath});
    const {
      CallToolRequestSchema,
      ListToolsRequestSchema
    } = require(${typesPath});

    const server = new Server(
      { name: "cwd-test-server", version: "1.0.0" },
      { capabilities: { tools: {} } }
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "cwd",
          description: "Returns the current working directory",
          inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false
          }
        }
      ]
    }));

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      if (request.params.name !== "cwd") {
        return {
          content: [{ type: "text", text: "unknown tool" }],
          isError: true
        };
      }

      return {
        content: [{ type: "text", text: process.cwd() }]
      };
    });

    server.connect(new StdioServerTransport()).catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `;
}

function buildInlineStderrFloodServerScript(): string {
  const sdkCjsRoot = path.dirname(
    require.resolve("@modelcontextprotocol/sdk/package.json")
  );
  const serverIndexPath = JSON.stringify(
    path.join(sdkCjsRoot, "server", "index.js")
  );
  const serverStdioPath = JSON.stringify(
    path.join(sdkCjsRoot, "server", "stdio.js")
  );
  const typesPath = JSON.stringify(path.join(sdkCjsRoot, "types.js"));

  return `
    const { Server } = require(${serverIndexPath});
    const { StdioServerTransport } = require(${serverStdioPath});
    const {
      CallToolRequestSchema,
      ListToolsRequestSchema
    } = require(${typesPath});

    const server = new Server(
      { name: "stderr-flood-server", version: "1.0.0" },
      { capabilities: { tools: {} } }
    );

    const floodChunk = "x".repeat(64 * 1024);
    const flood = setInterval(() => {
      for (let i = 0; i < 8; i += 1) {
        process.stderr.write(floodChunk);
      }
    }, 10);

    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "ping",
          description: "Responds even while stderr is noisy",
          inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false
          }
        }
      ]
    }));

    server.setRequestHandler(CallToolRequestSchema, async () => ({
      content: [{ type: "text", text: "pong" }]
    }));

    server.connect(new StdioServerTransport()).catch((error) => {
      console.error(error);
      process.exit(1);
    });

    process.on("exit", () => clearInterval(flood));
  `;
}

describe("MCPClientManager", () => {
  describe("constructor", () => {
    it("should create an instance with empty config", () => {
      const manager = new MCPClientManager();
      expect(manager).toBeInstanceOf(MCPClientManager);
      expect(manager.listServers()).toEqual([]);
    });

    it("should create an instance with options", () => {
      const manager = new MCPClientManager(
        {},
        {
          defaultClientName: "test-client",
          defaultClientVersion: "2.0.0",
          defaultTimeout: 5000,
        }
      );
      expect(manager).toBeInstanceOf(MCPClientManager);
    });

    it("lazyConnect skips eager connect so listServers is empty until connectToServer", () => {
      const manager = new MCPClientManager(
        {
          pending: {
            url: "http://127.0.0.1:9/mcp",
            timeout: 1000,
          },
        },
        { lazyConnect: true }
      );
      expect(manager.listServers()).toEqual([]);
      expect(manager.getConnectionStatus("pending")).toBe("disconnected");
    });
  });

  describe("STDIO server", () => {
    let manager: MCPClientManager;

    beforeAll(async () => {
      manager = new MCPClientManager();
      await manager.connectToServer("everything", everythingServerConfig());
    }, 60000);

    afterAll(async () => {
      await manager.disconnectAllServers();
    });

    it("should connect to server-everything via STDIO", () => {
      expect(manager.getConnectionStatus("everything")).toBe("connected");
    }, 30000);

    it("should list tools from server-everything", async () => {
      const result = await manager.listTools("everything");
      expect(result.tools.length).toBeGreaterThan(0);
      expect(result.tools.some((t) => t.name === "echo")).toBe(true);
    }, 30000);

    it("should execute the echo tool", async () => {
      const result = await manager.executeTool("everything", "echo", {
        message: "Hello, world!",
      });

      expect((result as any).content[0].text).toBe("Echo: Hello, world!");
    }, 30000);

    it("should list resources", async () => {
      const result = await manager.listResources("everything");
      expect(result.resources.length).toBeGreaterThan(0);
    }, 30000);

    it("should list prompts", async () => {
      const result = await manager.listPrompts("everything");
      expect(result.prompts.length).toBeGreaterThan(0);
    }, 30000);

    it("should disconnect from server", async () => {
      expect(manager.getConnectionStatus("everything")).toBe("connected");

      await manager.disconnectServer("everything");

      expect(manager.getConnectionStatus("everything")).toBe("disconnected");
      expect(manager.hasServer("everything")).toBe(true);
      expect(manager.listServers()).toContain("everything");
    }, 30000);
  });

  describe("STDIO transport hardening", () => {
    let manager: MCPClientManager;
    const inheritedEnvKey = "MCPJAM_TEST_INHERITED_ENV";
    const overrideEnvKey = "MCPJAM_TEST_OVERRIDE_ENV";
    let previousInheritedEnv: string | undefined;
    let previousOverrideEnv: string | undefined;

    beforeEach(() => {
      previousInheritedEnv = process.env[inheritedEnvKey];
      previousOverrideEnv = process.env[overrideEnvKey];
      manager = new MCPClientManager();
    });

    afterEach(async () => {
      await manager.disconnectAllServers();
      if (previousInheritedEnv === undefined) {
        delete process.env[inheritedEnvKey];
      } else {
        process.env[inheritedEnvKey] = previousInheritedEnv;
      }
      if (previousOverrideEnv === undefined) {
        delete process.env[overrideEnvKey];
      } else {
        process.env[overrideEnvKey] = previousOverrideEnv;
      }
    });

    it("inherits parent process env for stdio servers", async () => {
      process.env[inheritedEnvKey] = "from-parent";

      await manager.connectToServer("env-inherit", everythingServerConfig());

      const result = await manager.executeTool("env-inherit", "get-env", {});
      const env = JSON.parse(extractSingleText(result));

      expect(env[inheritedEnvKey]).toBe("from-parent");
    }, 30000);

    it("lets explicit stdio env override inherited parent values", async () => {
      process.env[overrideEnvKey] = "from-parent";

      await manager.connectToServer(
        "env-override",
        everythingServerConfig({
          env: {
            [overrideEnvKey]: "from-config",
          },
        })
      );

      const result = await manager.executeTool("env-override", "get-env", {});
      const env = JSON.parse(extractSingleText(result));

      expect(env[overrideEnvKey]).toBe("from-config");
    }, 30000);

    it("passes cwd to stdio child processes", async () => {
      const cwd = mkdtempSync(path.join(tmpdir(), "mcpjam-cwd-test-"));
      const resolvedCwd = realpathSync(cwd);

      try {
        await manager.connectToServer("cwd-server", {
          command: process.execPath,
          args: [
            "-e",
            buildInlineCwdServerScript(),
          ],
          cwd,
        });

        const result = await manager.executeTool("cwd-server", "cwd", {});
        expect(extractSingleText(result)).toBe(resolvedCwd);
      } finally {
        // Windows refuses to remove a directory that a live process runs in.
        await manager.disconnectServer("cwd-server");
        rmSync(cwd, { recursive: true, force: true });
      }
    }, 15000);

    it("surfaces startup stderr when a stdio server fails to initialize", async () => {
      await expect(
        manager.connectToServer("stderr-failure", {
          command: process.execPath,
          args: [
            "-e",
            'console.error("stdio startup failed"); process.exit(1);',
          ],
          stderr: "pipe",
          timeout: 1000,
        })
      ).rejects.toThrow(/stdio startup failed/);
    }, 10000);

    it("keeps stdio server context for silent initialization failures", async () => {
      // stdio now auto-negotiates the era (always on), so a silent server
      // times out during the `server/discover` probe rather than the plain
      // initialize — the "via stdio" server context is still preserved.
      await expect(
        manager.connectToServer("silent-timeout", {
          command: process.execPath,
          args: [
            "-e",
            "setInterval(() => {}, 1000);",
          ],
          stderr: "pipe",
          timeout: 200,
        })
      ).rejects.toThrow(
        /Failed to connect to MCP server "silent-timeout" via stdio: Version negotiation probe timed out/
      );
    }, 10000);

    it("adds admission wait to the hard timeout but still reports the server timeout", async () => {
      const startedAt = Date.now();
      await expect(
        manager.connectToServer("queued-timeout", {
          command: process.execPath,
          args: ["-e", "setInterval(() => {}, 1000);"],
          stderr: "pipe",
          timeout: 200,
          admissionWaitMs: 600,
        })
      ).rejects.toThrow(/timed out/);
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(750);
      expect(manager.getServerConfig("queued-timeout")?.timeout).toBe(200);
    }, 10000);

    it("keeps draining stderr after startup for noisy stdio servers", async () => {
      await manager.connectToServer("stderr-flood", {
        command: process.execPath,
        args: [
          "-e",
          buildInlineStderrFloodServerScript(),
        ],
        stderr: "pipe",
        timeout: 5000,
      });

      await new Promise((resolve) => setTimeout(resolve, 250));

      const result = await manager.executeTool("stderr-flood", "ping", {});
      expect(extractSingleText(result)).toBe("pong");
    }, 15000);
  });

  describe("HTTP server", () => {
    let manager: MCPClientManager;
    let serverUrl: string;
    let stopServer: () => Promise<void>;

    beforeAll(async () => {
      const result = await startMockHttpServer();
      serverUrl = result.url;
      stopServer = result.stop;
      manager = new MCPClientManager();
      await manager.connectToServer("http-server", {
        url: serverUrl,
        preferSSE: true,
      });
    });

    afterAll(async () => {
      await manager.disconnectAllServers();
      await stopServer();
    });

    it("should connect to HTTP server via SSE", async () => {
      expect(manager.getConnectionStatus("http-server")).toBe("connected");
    }, 10000);

    it("should list tools from HTTP server", async () => {
      const result = await manager.listTools("http-server");
      expect(result.tools.length).toBe(MOCK_TOOLS.length);
      expect(result.tools.map((t) => t.name)).toEqual(
        MOCK_TOOLS.map((t) => t.name)
      );
    }, 10000);

    it("should execute the echo tool via HTTP", async () => {
      const result = await manager.executeTool("http-server", "echo", {
        message: "Hello from HTTP!",
      });

      expect((result as any).content[0].text).toBe("Echo: Hello from HTTP!");
    }, 10000);

    it("should execute the add tool via HTTP", async () => {
      const result = await manager.executeTool("http-server", "add", {
        a: 10,
        b: 20,
      });

      expect((result as any).content[0].text).toBe("Result: 30");
    }, 10000);

    it("should list resources from HTTP server", async () => {
      const result = await manager.listResources("http-server");
      expect(result.resources.length).toBe(MOCK_RESOURCES.length);
    }, 10000);

    it("should read a resource from HTTP server", async () => {
      const result = await manager.readResource("http-server", {
        uri: "test://resource/1",
      });

      expect((result as any).contents[0].text).toBe(
        "This is the content of test resource 1"
      );
    }, 10000);

    it("should list prompts from HTTP server", async () => {
      const result = await manager.listPrompts("http-server");
      expect(result.prompts.length).toBe(MOCK_PROMPTS.length);
    }, 10000);

    it("should get a prompt from HTTP server", async () => {
      const result = await manager.getPrompt("http-server", {
        name: "simple_prompt",
      });

      expect((result as any).messages[0].content.text).toBe(
        "This is a simple prompt message"
      );
    }, 10000);

    it("should support accessToken in config", async () => {
      const isolated = await startMockHttpServer();
      const authManager = new MCPClientManager();

      try {
        await authManager.connectToServer("http-server-auth", {
          url: isolated.url,
          accessToken: "test-bearer-token",
          preferSSE: true,
        });

        expect(authManager.getConnectionStatus("http-server-auth")).toBe(
          "connected"
        );
        expect(authManager.getServerReplayConfigs()).toEqual([
          {
            serverId: "http-server-auth",
            url: isolated.url,
            accessToken: "test-bearer-token",
            preferSSE: true,
          },
        ]);
      } finally {
        await authManager.disconnectAllServers();
        await isolated.stop();
      }
    }, 15000);

    it("keeps a config's credential headers out of the HTTP exchange log", async () => {
      const isolated = await startMockHttpServer();
      const exchanges: unknown[] = [];
      const logManager = new MCPClientManager();

      try {
        await logManager.connectToServer("http-server-log", {
          url: isolated.url,
          requestInit: {
            headers: { "X-Tenant-Key": "tok_EFTW41_SECRET_tenant" },
          },
          credentialHeaderNames: ["X-Tenant-Key"],
          httpLogger: (exchange) => exchanges.push(exchange),
          preferSSE: true,
        });

        expect(exchanges.length).toBeGreaterThan(0);
        expect(JSON.stringify(exchanges)).toContain('"x-tenant-key":"<redacted>"');
        expect(JSON.stringify(exchanges)).not.toContain("tok_EFTW41_SECRET");
      } finally {
        await logManager.disconnectAllServers();
        await isolated.stop();
      }
    }, 15000);

    it("skips non-replayable HTTP configs with custom request state", () => {
      const replayManager = new MCPClientManager();
      seedRegisteredServer(replayManager, "custom-http", {
        url: "https://example.com/mcp",
        accessToken: "at_test",
        requestInit: {
          headers: {
            "X-Custom": "1",
          },
        },
      });

      expect(replayManager.getServerReplayConfigs()).toEqual([]);
    });

    it("never writes a credential the MCPJam backend delivered into a replay config", () => {
      const replayManager = new MCPClientManager();
      seedRegisteredServer(replayManager, "delivered-http", {
        url: "https://example.com/mcp",
        credentialSource: "mcpjam-backend",
        requestInit: {
          headers: { Authorization: "Bearer tok_EFTW41_SECRET_replay" },
        },
      });
      seedRegisteredServer(replayManager, "refreshed-http", {
        url: "https://example.com/mcp",
        credentialSource: "mcpjam-backend",
        accessToken: "tok_EFTW41_SECRET_refreshed",
      });

      expect(replayManager.getServerReplayConfigs()).toEqual([]);
    });

    it("returns tokenless replay configs for public HTTP servers with empty headers", () => {
      const replayManager = new MCPClientManager();
      seedRegisteredServer(replayManager, "public-http", {
        url: "https://example.com/mcp",
        requestInit: {
          headers: {},
        },
        preferSSE: true,
      });

      expect(replayManager.getServerReplayConfigs()).toEqual([
        {
          serverId: "public-http",
          url: "https://example.com/mcp",
          preferSSE: true,
        },
      ]);
    });

    it("skips stdio servers when building replay configs", () => {
      const replayManager = new MCPClientManager();
      seedRegisteredServer(replayManager, "stdio-server", {
        command: "node",
        args: ["server.js"],
      });

      expect(replayManager.getServerReplayConfigs()).toEqual([]);
    });

    it("skips HTTP configs with unsupported requestInit options", () => {
      const replayManager = new MCPClientManager();
      seedRegisteredServer(replayManager, "request-http", {
        url: "https://example.com/mcp",
        requestInit: {
          method: "POST",
        },
      });

      expect(replayManager.getServerReplayConfigs()).toEqual([]);
    });

    it("extracts bearer auth from requestInit headers for replay configs", () => {
      const replayManager = new MCPClientManager();
      seedRegisteredServer(replayManager, "header-http", {
        url: "https://example.com/mcp",
        requestInit: {
          headers: {
            Authorization: "Bearer at_from_headers",
          },
        },
      });

      expect(replayManager.getServerReplayConfigs()).toEqual([
        {
          serverId: "header-http",
          url: "https://example.com/mcp",
          accessToken: "at_from_headers",
        },
      ]);
    });

    it("preserves refresh-token replay configs without live client state", () => {
      const replayManager = new MCPClientManager();
      seedRegisteredServer(replayManager, "oauth-refresh", {
        url: "https://example.com/mcp",
        refreshToken: "rt_test",
        clientId: "client_id",
      });

      expect(replayManager.getServerReplayConfigs()).toEqual([
        {
          serverId: "oauth-refresh",
          url: "https://example.com/mcp",
          refreshToken: "rt_test",
          clientId: "client_id",
        },
      ]);
    });
  });

  describe("HTTP server (streamable)", () => {
    let manager: MCPClientManager;
    let serverUrl: string;
    let stopServer: () => Promise<void>;

    beforeAll(async () => {
      const result = await startMockStreamableHttpServer();
      serverUrl = result.url;
      stopServer = result.stop;
      manager = new MCPClientManager();
      await manager.connectToServer("http-localhost", {
        url: serverUrl,
      });
    });

    afterAll(async () => {
      await manager.disconnectAllServers();
      await stopServer();
    });

    it("should connect to localhost via streamable HTTP", async () => {
      expect(manager.getConnectionStatus("http-localhost")).toBe("connected");
    }, 10000);

    it("should list tools via streamable HTTP", async () => {
      const result = await manager.listTools("http-localhost");
      expect(result.tools.length).toBe(MOCK_TOOLS.length);
    }, 10000);

    it("should execute tools via streamable HTTP", async () => {
      const result = await manager.executeTool("http-localhost", "greet", {
        name: "MCP",
      });

      expect((result as any).content[0].text).toBe("Hello, MCP!");
    }, 10000);
  });


  it("lets a Streamable HTTP handshake outwait the normal connect cap when queued", async () => {
    const server = await startMockStreamableHttpServer();
    const manager = new MCPClientManager();
    try {
      await manager.connectToServer("queued-http", {
        url: server.url,
        mcpProtocolVersion: "2025-06-18",
        disableSseFallback: true,
        timeout: 1000,
        admissionWaitMs: 3500,
        baseFetch: async (input, init) => {
          if (
            typeof init?.body === "string" &&
            JSON.parse(init.body).method === "initialize"
          ) {
            await new Promise((resolve) => setTimeout(resolve, 3200));
            init.signal?.throwIfAborted();
          }
          return fetch(input, init);
        },
      });
      expect(manager.getConnectionStatus("queued-http")).toBe("connected");
    } finally {
      await manager.disconnectAllServers();
      server.server.closeAllConnections();
      await server.stop();
    }
  }, 10_000);

  describe("error handling", () => {
    let manager: MCPClientManager;

    beforeEach(() => {
      manager = new MCPClientManager();
    });

    afterEach(async () => {
      await manager.disconnectAllServers();
    });

    it("should throw when accessing unknown server", async () => {
      await expect(manager.listTools("unknown")).rejects.toThrow(
        'Unknown MCP server "unknown"'
      );
    });

    it("should return undefined for unknown server client", () => {
      expect(manager.getClient("unknown")).toBeUndefined();
    });

    it("should return undefined for unknown server config", () => {
      expect(manager.getServerConfig("unknown")).toBeUndefined();
    });

    it("should throw when connecting to already connected server", async () => {
      await manager.connectToServer("duplicate", everythingServerConfig());

      await expect(
        manager.connectToServer("duplicate", everythingServerConfig())
      ).rejects.toThrow('MCP server "duplicate" is already connected');
    }, 30000);

    it("preserves server inventory after a failed connect attempt", async () => {
      await expect(
        manager.connectToServer("failing-http", {
          url: "http://127.0.0.1:9/mcp",
          timeout: 250,
        })
      ).rejects.toThrow();

      expect(manager.hasServer("failing-http")).toBe(true);
      expect(manager.listServers()).toContain("failing-http");
      expect(manager.getConnectionStatus("failing-http")).toBe("disconnected");
    });
  });

  describe("retry support", () => {
    let manager: MCPClientManager;

    beforeEach(() => {
      manager = new MCPClientManager(
        {},
        {
          lazyConnect: true,
          retryPolicy: {
            retries: 1,
            retryDelayMs: 0,
          },
        }
      );
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      await manager.disconnectAllServers();
    });

    it("retries direct connectToServer calls on transient failures", async () => {
      const client = {} as any;
      const connectSpy = jest
        .spyOn(manager as any, "connectToServerOnce")
        .mockRejectedValueOnce(
          Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })
        )
        .mockResolvedValueOnce(client);

      await expect(
        manager.connectToServer("retry-connect", {
          command: "node",
          args: ["server.js"],
        })
      ).resolves.toBe(client);

      expect(connectSpy).toHaveBeenCalledTimes(2);
      expect(manager.hasServer("retry-connect")).toBe(true);
    });

    it("shares the retried direct connect promise across concurrent callers", async () => {
      const client = {} as any;
      const connectSpy = jest
        .spyOn(manager as any, "connectToServerOnce")
        .mockRejectedValueOnce(
          Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })
        )
        .mockResolvedValueOnce(client);

      const first = manager.connectToServer("retry-shared", {
        command: "node",
        args: ["server.js"],
      });
      const second = manager.connectToServer("retry-shared", {
        command: "node",
        args: ["server.js"],
      });

      await expect(Promise.all([first, second])).resolves.toEqual([
        client,
        client,
      ]);

      expect(connectSpy).toHaveBeenCalledTimes(2);
    });

    it("does not retry direct connectToServer calls on auth errors", async () => {
      const connectSpy = jest
        .spyOn(manager as any, "connectToServerOnce")
        .mockRejectedValue(new MCPAuthError("Unauthorized", 401));

      await expect(
        manager.connectToServer("auth-connect", {
          command: "node",
          args: ["server.js"],
        })
      ).rejects.toThrow("Unauthorized");

      expect(connectSpy).toHaveBeenCalledTimes(1);
    });

    it("stops direct connect retries after disconnect during backoff", async () => {
      manager = new MCPClientManager(
        {},
        {
          lazyConnect: true,
          retryPolicy: {
            retries: 1,
            retryDelayMs: 25,
          },
        }
      );

      const connectSpy = jest
        .spyOn(manager as any, "connectToServerOnce")
        .mockRejectedValue(
          Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })
        );

      const promise = manager.connectToServer("retry-disconnect", {
        command: "node",
        args: ["server.js"],
      });

      await new Promise((resolve) => setTimeout(resolve, 5));
      await manager.disconnectServer("retry-disconnect");

      await expect(promise).rejects.toThrow(
        'MCP server "retry-disconnect" was disconnected.'
      );
      expect(connectSpy).toHaveBeenCalledTimes(1);
    });

    it("retries read operations as a single ensureConnected plus RPC budget", async () => {
      const fakeClient = {
        listTools: jest
          .fn()
          .mockRejectedValueOnce(
            Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })
          )
          .mockResolvedValueOnce({ tools: [] }),
      };

      seedRegisteredServer(manager, "retry-read", {
        command: "node",
        args: ["server.js"],
      });

      const connectSpy = jest
        .spyOn(manager as any, "connectToServerOnce")
        .mockImplementation(async (serverId: string) => {
          seedLiveState(manager, serverId, { client: fakeClient });
          return fakeClient as any;
        });

      await expect(manager.listTools("retry-read")).resolves.toEqual({
        tools: [],
      });

      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(fakeClient.listTools).toHaveBeenCalledTimes(2);
    });

    it("retries pingServer using the original transport error details", async () => {
      const fakeClient = {
        ping: jest
          .fn()
          .mockRejectedValueOnce(
            Object.assign(new Error("server unavailable"), {
              statusCode: 503,
            })
          )
          .mockResolvedValueOnce(undefined),
      };

      seedRegisteredServer(manager, "retry-ping", {
        command: "node",
        args: ["server.js"],
      });
      seedLiveState(manager, "retry-ping", { client: fakeClient });

      await expect(manager.pingServer("retry-ping")).resolves.toBeUndefined();

      expect(fakeClient.ping).toHaveBeenCalledTimes(2);
    });

    it("drops the connection when a ping gets no answer in time", async () => {
      // 2025 revisions, basic/utilities/ping.mdx: "Timeouts SHOULD be treated
      // as connection failures".
      const timeout = Object.assign(new Error("Request timed out"), {
        code: "REQUEST_TIMEOUT",
      });
      const fakeClient = {
        ping: jest.fn().mockRejectedValue(timeout),
        close: jest.fn().mockResolvedValue(undefined),
      };

      seedRegisteredServer(manager, "ping-timeout", {
        url: new URL("https://example.test/mcp"),
      });
      seedLiveState(manager, "ping-timeout", { client: fakeClient });
      expect(manager.getConnectionStatus("ping-timeout")).toBe("connected");
      const connectSpy = jest
        .spyOn(manager as any, "connectToServerOnce")
        .mockRejectedValue(timeout);

      await expect(manager.pingServer("ping-timeout")).rejects.toBe(timeout);

      expect(fakeClient.close).toHaveBeenCalledTimes(1);
      expect(manager.getConnectionStatus("ping-timeout")).toBe("disconnected");
      connectSpy.mockRestore();
    });

    it("does not send the retry ping on the connection that timed out", async () => {
      const timeout = Object.assign(new Error("Request timed out"), {
        code: "REQUEST_TIMEOUT",
      });
      const staleClient = {
        ping: jest.fn().mockRejectedValue(timeout),
        close: jest.fn().mockResolvedValue(undefined),
      };
      const freshClient = {
        ping: jest.fn().mockResolvedValue(undefined),
        close: jest.fn().mockResolvedValue(undefined),
      };

      seedRegisteredServer(manager, "ping-timeout-retry", {
        url: new URL("https://example.test/mcp"),
      });
      seedLiveState(manager, "ping-timeout-retry", { client: staleClient });
      const connectSpy = jest
        .spyOn(manager as any, "connectToServerOnce")
        .mockImplementation(async (serverId: string) => {
          seedLiveState(manager, serverId, { client: freshClient });
          return freshClient as any;
        });

      await expect(
        manager.pingServer("ping-timeout-retry")
      ).resolves.toBeUndefined();

      expect(staleClient.ping).toHaveBeenCalledTimes(1);
      expect(staleClient.close).toHaveBeenCalledTimes(1);
      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(freshClient.ping).toHaveBeenCalledTimes(1);
      expect(freshClient.close).not.toHaveBeenCalled();
      connectSpy.mockRestore();
    });

    it("leaves a newer connection open when an old ping times out", async () => {
      const timeout = Object.assign(new Error("Request timed out"), {
        code: "REQUEST_TIMEOUT",
      });
      const newerClient = {
        ping: jest.fn().mockResolvedValue(undefined),
        close: jest.fn().mockResolvedValue(undefined),
      };
      const oldClient = {
        ping: jest.fn().mockImplementation(async () => {
          // Another call replaced the connection while this ping was waiting.
          seedLiveState(manager, "ping-timeout-stale", { client: newerClient });
          throw timeout;
        }),
        close: jest.fn().mockResolvedValue(undefined),
      };

      seedRegisteredServer(manager, "ping-timeout-stale", {
        url: new URL("https://example.test/mcp"),
      });
      seedLiveState(manager, "ping-timeout-stale", { client: oldClient });

      // The retry ping goes to the newer connection and is answered.
      await expect(
        manager.pingServer("ping-timeout-stale")
      ).resolves.toBeUndefined();

      expect(oldClient.ping).toHaveBeenCalledTimes(1);
      expect(newerClient.close).not.toHaveBeenCalled();
      expect(manager.getConnectionStatus("ping-timeout-stale")).toBe(
        "connected"
      );
    });

    it("keeps the connection when a ping fails for another reason", async () => {
      const refused = Object.assign(new Error("Method not found"), {
        code: -32601,
      });
      const fakeClient = { ping: jest.fn().mockRejectedValue(refused) };

      seedRegisteredServer(manager, "ping-refused", {
        url: new URL("https://example.test/mcp"),
      });
      seedLiveState(manager, "ping-refused", { client: fakeClient });

      await expect(manager.pingServer("ping-refused")).rejects.toBe(refused);

      expect(manager.getConnectionStatus("ping-refused")).toBe("connected");
    });

    it("keeps the connection when the server answers a ping with -32001", async () => {
      // -32001 from the server is its own JSON-RPC error, not our timeout:
      // the server did answer.
      const serverError = Object.assign(new Error("Request timed out"), {
        code: -32001,
      });
      const fakeClient = {
        ping: jest.fn().mockRejectedValue(serverError),
        close: jest.fn().mockResolvedValue(undefined),
      };

      seedRegisteredServer(manager, "ping-32001", {
        url: new URL("https://example.test/mcp"),
      });
      seedLiveState(manager, "ping-32001", { client: fakeClient });

      await expect(manager.pingServer("ping-32001")).rejects.toBe(serverError);

      expect(fakeClient.close).not.toHaveBeenCalled();
      expect(manager.getConnectionStatus("ping-32001")).toBe("connected");
    });

    it("keeps the connection when the caller's own signal ends the ping", async () => {
      // The caller's deadline fires while the ping waits. It rejects with a
      // `TimeoutError`, and only `signal.aborted` tells it from our timeout.
      const signal = AbortSignal.timeout(20);
      const fakeClient = {
        ping: jest.fn().mockImplementation(
          () =>
            new Promise((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason));
            })
        ),
        close: jest.fn().mockResolvedValue(undefined),
      };

      seedRegisteredServer(manager, "ping-caller-abort", {
        url: new URL("https://example.test/mcp"),
      });
      seedLiveState(manager, "ping-caller-abort", { client: fakeClient });

      await expect(
        manager.pingServer("ping-caller-abort", { signal })
      ).rejects.toBeDefined();
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(fakeClient.ping).toHaveBeenCalledTimes(1);
      expect(signal.reason.name).toBe("TimeoutError");
      expect(fakeClient.close).not.toHaveBeenCalled();
      expect(manager.getConnectionStatus("ping-caller-abort")).toBe(
        "connected"
      );
    });

    it("keeps the connection when the modern server/discover probe times out", async () => {
      const timeout = Object.assign(new Error("Request timed out"), {
        code: "REQUEST_TIMEOUT",
      });
      const fakeClient = {
        getProtocolEra: jest.fn().mockReturnValue("modern"),
        discover: jest.fn().mockRejectedValue(timeout),
        ping: jest.fn(),
      };

      seedRegisteredServer(manager, "modern-ping-timeout", {
        url: new URL("https://example.test/mcp"),
      });
      seedLiveState(manager, "modern-ping-timeout", { client: fakeClient });

      await expect(manager.pingServer("modern-ping-timeout")).rejects.toBe(
        timeout
      );

      expect(manager.getConnectionStatus("modern-ping-timeout")).toBe(
        "connected"
      );
    });

    it("probes with server/discover instead of ping on a modern-era connection", async () => {
      // `ping` was removed from the 2026-07-28 vocabulary — the upstream
      // client throws MethodNotSupportedByProtocolVersion rather than send it
      // on a modern-classified connection. The modern liveness probe is
      // `server/discover`; the ping contract's EmptyResult is preserved.
      const fakeClient = {
        getProtocolEra: jest.fn().mockReturnValue("modern"),
        discover: jest.fn().mockResolvedValue({ supportedVersions: ["2026-07-28"] }),
        ping: jest.fn(),
      };

      seedRegisteredServer(manager, "modern-ping", {
        url: new URL("https://example.test/mcp"),
      });
      seedLiveState(manager, "modern-ping", { client: fakeClient });

      await expect(manager.pingServer("modern-ping")).resolves.toEqual({});

      expect(fakeClient.discover).toHaveBeenCalledTimes(1);
      expect(fakeClient.ping).not.toHaveBeenCalled();
    });

    it("falls back to ping when a modern-shaped client lacks discover", async () => {
      // Test doubles / non-upstream adapters may not carry `discover` — the
      // probe must not become a TypeError.
      const fakeClient = {
        getProtocolEra: jest.fn().mockReturnValue("modern"),
        ping: jest.fn().mockResolvedValue({}),
      };

      seedRegisteredServer(manager, "modern-noprobe", {
        url: new URL("https://example.test/mcp"),
      });
      seedLiveState(manager, "modern-noprobe", { client: fakeClient });

      await expect(manager.pingServer("modern-noprobe")).resolves.toEqual({});
      expect(fakeClient.ping).toHaveBeenCalledTimes(1);
    });

    it("still falls back to ping when a discover-less client is wrapped in the meta decorators", async () => {
      // The decorators must propagate `discover` ABSENCE, not synthesize a
      // stub — otherwise `pingServer` sees a truthy `discover` on the
      // outermost client, sends nothing, and reports a healthy connection
      // without any wire traffic.
      const fakeClient = {
        getProtocolEra: jest.fn().mockReturnValue("modern"),
        ping: jest.fn().mockResolvedValue({}),
      };
      const decorated = new TraceContextMetaClient(
        new LogLevelMetaClient(fakeClient as any, () => undefined),
        () => undefined
      );
      expect(decorated.discover).toBeUndefined();

      seedRegisteredServer(manager, "modern-decorated-noprobe", {
        url: new URL("https://example.test/mcp"),
      });
      seedLiveState(manager, "modern-decorated-noprobe", { client: decorated });

      await expect(
        manager.pingServer("modern-decorated-noprobe")
      ).resolves.toEqual({});
      expect(fakeClient.ping).toHaveBeenCalledTimes(1);
    });

    it("retries read operations without tearing down an existing live session", async () => {
      const fakeClient = {
        listTools: jest
          .fn()
          .mockRejectedValueOnce(
            Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })
          )
          .mockResolvedValueOnce({ tools: [] }),
      };

      seedRegisteredServer(manager, "retry-live-read", {
        command: "node",
        args: ["server.js"],
      });
      seedLiveState(manager, "retry-live-read", { client: fakeClient });

      const destroySpy = jest.spyOn(manager as any, "destroyLiveState");

      await expect(manager.listTools("retry-live-read")).resolves.toEqual({
        tools: [],
      });

      expect(fakeClient.listTools).toHaveBeenCalledTimes(2);
      expect(destroySpy).not.toHaveBeenCalled();
    });

    it("refreshes once on 401, strips stale Authorization headers, and rebuilds the connection", async () => {
      const unauthorized = Object.assign(new Error("HTTP 401"), {
        statusCode: 401,
      });
      const fakeTransport = {
        close: jest.fn().mockResolvedValue(undefined),
      };
      const fakeClient = {
        close: jest.fn().mockResolvedValue(undefined),
        listTools: jest
          .fn()
          .mockRejectedValueOnce(unauthorized)
          .mockResolvedValueOnce({ tools: [] }),
      };
      const onUnauthorized = jest
        .fn()
        .mockResolvedValue({ accessToken: "new-access-token" });

      seedRegisteredServer(manager, "hosted-oauth", {
        url: "https://example.com/mcp",
        accessToken: "old-access-token",
        requestInit: {
          headers: {
            Authorization: "Bearer stale-header-token",
            "X-Test": "1",
          },
        },
        onUnauthorized,
      });
      seedLiveState(manager, "hosted-oauth", {
        client: fakeClient,
        transport: fakeTransport,
      });

      const connectSpy = jest
        .spyOn(manager as any, "connectToServerOnce")
        .mockImplementation(async (serverId: string) => {
          seedLiveState(manager, serverId, { client: fakeClient });
          return fakeClient as any;
        });

      await expect(manager.listTools("hosted-oauth")).resolves.toEqual({
        tools: [],
      });

      expect(onUnauthorized).toHaveBeenCalledTimes(1);
      expect(fakeClient.listTools).toHaveBeenCalledTimes(2);
      expect(fakeClient.close).toHaveBeenCalledTimes(1);
      expect(fakeTransport.close).toHaveBeenCalledTimes(1);
      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect((manager.getServerConfig("hosted-oauth") as any).accessToken).toBe(
        "new-access-token"
      );
      expect(
        (manager.getServerConfig("hosted-oauth") as any).requestInit.headers
      ).toEqual({ "X-Test": "1" });
    });

    it("surfaces a second 401 after the one refresh retry", async () => {
      const unauthorized = Object.assign(new Error("HTTP 401"), {
        statusCode: 401,
      });
      const fakeClient = {
        listTools: jest.fn().mockRejectedValue(unauthorized),
      };
      const onUnauthorized = jest
        .fn()
        .mockResolvedValue({ accessToken: "new-access-token" });

      seedRegisteredServer(manager, "hosted-oauth-second-401", {
        url: "https://example.com/mcp",
        accessToken: "old-access-token",
        onUnauthorized,
      });
      seedLiveState(manager, "hosted-oauth-second-401", { client: fakeClient });
      jest
        .spyOn(manager as any, "connectToServerOnce")
        .mockImplementation(async (serverId: string) => {
          seedLiveState(manager, serverId, { client: fakeClient });
          return fakeClient as any;
        });

      await expect(manager.listTools("hosted-oauth-second-401")).rejects.toThrow(
        "HTTP 401"
      );

      expect(onUnauthorized).toHaveBeenCalledTimes(1);
      expect(fakeClient.listTools).toHaveBeenCalledTimes(2);
    });

    it("surfaces onUnauthorized failures instead of the original 401", async () => {
      const unauthorized = Object.assign(new Error("HTTP 401"), {
        statusCode: 401,
      });
      const refreshError = Object.assign(new Error("refresh_token_invalid"), {
        code: "refresh_token_invalid",
      });
      const fakeClient = {
        listTools: jest.fn().mockRejectedValue(unauthorized),
      };
      const onUnauthorized = jest.fn().mockRejectedValue(refreshError);

      seedRegisteredServer(manager, "hosted-oauth-refresh-fails", {
        url: "https://example.com/mcp",
        accessToken: "old-access-token",
        onUnauthorized,
      });
      seedLiveState(manager, "hosted-oauth-refresh-fails", {
        client: fakeClient,
      });

      let caughtError: unknown;
      try {
        await manager.listTools("hosted-oauth-refresh-fails");
      } catch (error) {
        caughtError = error;
      }

      expect(caughtError).toBe(refreshError);
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
      expect(fakeClient.listTools).toHaveBeenCalledTimes(1);
    });

    it("does not refresh on 403 authorization failures", async () => {
      const forbidden = Object.assign(new Error("HTTP 403"), {
        statusCode: 403,
      });
      const fakeClient = {
        listTools: jest.fn().mockRejectedValue(forbidden),
      };
      const onUnauthorized = jest
        .fn()
        .mockResolvedValue({ accessToken: "new-access-token" });

      seedRegisteredServer(manager, "hosted-oauth-403", {
        url: "https://example.com/mcp",
        accessToken: "old-access-token",
        onUnauthorized,
      });
      seedLiveState(manager, "hosted-oauth-403", { client: fakeClient });

      await expect(manager.listTools("hosted-oauth-403")).rejects.toThrow(
        "HTTP 403"
      );

      expect(onUnauthorized).not.toHaveBeenCalled();
      expect(fakeClient.listTools).toHaveBeenCalledTimes(1);
    });

    it("dedupes parallel 401 refreshes for one server", async () => {
      const unauthorized = Object.assign(new Error("HTTP 401"), {
        statusCode: 401,
      });
      const abortController = new AbortController();
      let resolveRefresh: (value: { accessToken: string }) => void = () => {};
      const refreshPromise = new Promise<{ accessToken: string }>((resolve) => {
        resolveRefresh = resolve;
      });
      const onUnauthorized = jest.fn().mockReturnValue(refreshPromise);

      seedRegisteredServer(manager, "hosted-oauth-parallel", {
        url: "https://example.com/mcp",
        accessToken: "old-access-token",
        onUnauthorized,
      });
      const first = (manager as any).refreshAccessTokenAfterUnauthorized(
        "hosted-oauth-parallel",
        unauthorized,
        abortController.signal
      );
      const second = (manager as any).refreshAccessTokenAfterUnauthorized(
        "hosted-oauth-parallel",
        unauthorized,
        abortController.signal
      );

      expect(onUnauthorized).toHaveBeenCalledTimes(1);

      resolveRefresh({ accessToken: "new-access-token" });
      await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
      expect(
        (manager.getServerConfig("hosted-oauth-parallel") as any).accessToken
      ).toBe("new-access-token");
    });

    it("does not use onUnauthorized for refreshToken configs", async () => {
      const unauthorized = Object.assign(new Error("HTTP 401"), {
        statusCode: 401,
      });
      const fakeClient = {
        listTools: jest.fn().mockRejectedValue(unauthorized),
      };
      const onUnauthorized = jest
        .fn()
        .mockResolvedValue({ accessToken: "new-access-token" });

      seedRegisteredServer(manager, "refresh-token-config", {
        url: "https://example.com/mcp",
        refreshToken: "stored-refresh-token",
        clientId: "client-id",
        onUnauthorized,
      });
      seedLiveState(manager, "refresh-token-config", { client: fakeClient });

      await expect(manager.listTools("refresh-token-config")).rejects.toThrow(
        "HTTP 401"
      );

      expect(onUnauthorized).not.toHaveBeenCalled();
      expect(fakeClient.listTools).toHaveBeenCalledTimes(1);
    });

    it("cancels a connect when the client closes during the handshake", async () => {
      const fakeTransport = {
        close: jest.fn().mockResolvedValue(undefined),
      };

      const connectViaStdioSpy = jest
        .spyOn(manager as any, "connectViaStdio")
        .mockImplementation(
          async (
            _serverId: string,
            client: { onclose?: () => void },
            _config: unknown,
            _timeout: number,
            _state: unknown
          ) => {
            client.onclose?.();
            return fakeTransport as any;
          }
        );

      await expect(
        manager.connectToServer("closed-during-connect", {
          command: "node",
          args: ["server.js"],
        })
      ).rejects.toThrow(
        'MCP server "closed-during-connect" connection was cancelled.'
      );

      expect(connectViaStdioSpy).toHaveBeenCalledTimes(1);
      expect(fakeTransport.close).toHaveBeenCalled();
      expect(manager.getConnectionStatus("closed-during-connect")).toBe(
        "disconnected"
      );
      expect(manager.getClient("closed-during-connect")).toBeUndefined();
    });

    it("does not retry read operations after the caller aborts during backoff", async () => {
      manager = new MCPClientManager(
        {},
        {
          lazyConnect: true,
          retryPolicy: {
            retries: 1,
            retryDelayMs: 25,
          },
        }
      );

      const abortController = new AbortController();
      const fakeClient = {
        listTools: jest
          .fn()
          .mockRejectedValueOnce(
            Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })
          )
          .mockResolvedValueOnce({ tools: [] }),
      };

      seedRegisteredServer(manager, "retry-read-abort", {
        command: "node",
        args: ["server.js"],
      });

      const connectSpy = jest
        .spyOn(manager as any, "connectToServerOnce")
        .mockImplementation(async (serverId: string) => {
          seedLiveState(manager, serverId, { client: fakeClient });
          return fakeClient as any;
        });

      const promise = manager.listTools("retry-read-abort", undefined, {
        signal: abortController.signal,
      });
      setTimeout(() => abortController.abort(new Error("Request cancelled")), 5);

      await expect(promise).rejects.toThrow("Request cancelled");
      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(fakeClient.listTools).toHaveBeenCalledTimes(1);
    });

    it("stops read retries after disconnect during backoff", async () => {
      manager = new MCPClientManager(
        {},
        {
          lazyConnect: true,
          retryPolicy: {
            retries: 1,
            retryDelayMs: 25,
          },
        }
      );

      const fakeClient = {
        listTools: jest
          .fn()
          .mockRejectedValueOnce(
            Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })
          )
          .mockResolvedValueOnce({ tools: [] }),
      };

      seedRegisteredServer(manager, "retry-read-disconnect", {
        command: "node",
        args: ["server.js"],
      });
      seedLiveState(manager, "retry-read-disconnect", { client: fakeClient });

      const promise = manager.listTools("retry-read-disconnect");

      await new Promise((resolve) => setTimeout(resolve, 5));
      await manager.disconnectServer("retry-read-disconnect");

      await expect(promise).rejects.toThrow(
        'MCP server "retry-read-disconnect" was disconnected.'
      );
      expect(fakeClient.listTools).toHaveBeenCalledTimes(1);
    });

    it("keeps executeTool single-shot by default", async () => {
      const fakeClient = {
        callTool: jest
          .fn()
          .mockRejectedValue(
            Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })
          ),
      };

      seedRegisteredServer(manager, "tool-default", {
        command: "node",
        args: ["server.js"],
      });
      seedLiveState(manager, "tool-default", { client: fakeClient });

      await expect(
        manager.executeTool("tool-default", "echo", { message: "hello" })
      ).rejects.toThrow("timed out");

      expect(fakeClient.callTool).toHaveBeenCalledTimes(1);
    });

    it("retries executeTool only when explicit retry options are provided", async () => {
      const fakeClient = {
        callTool: jest
          .fn()
          .mockRejectedValueOnce(
            Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })
          )
          .mockResolvedValueOnce({
            content: [{ type: "text", text: "ok" }],
          }),
      };

      seedRegisteredServer(manager, "tool-retry", {
        command: "node",
        args: ["server.js"],
      });
      seedLiveState(manager, "tool-retry", { client: fakeClient });

      const connectSpy = jest
        .spyOn(manager as any, "connectToServerOnce")
        .mockImplementation(async (serverId: string) => {
          seedLiveState(manager, serverId, { client: fakeClient });
          return fakeClient as any;
        });

      await expect(
        manager.executeTool(
          "tool-retry",
          "echo",
          { message: "hello" },
          {
            retry: {
              retries: 1,
              retryDelayMs: 0,
            },
          }
        )
      ).resolves.toEqual({
        content: [{ type: "text", text: "ok" }],
      });

      expect(fakeClient.callTool).toHaveBeenCalledTimes(2);
      expect(connectSpy).not.toHaveBeenCalled();
    });

    it("does not retry executeTool after the caller aborts during backoff", async () => {
      const abortController = new AbortController();
      const fakeClient = {
        callTool: jest
          .fn()
          .mockRejectedValueOnce(
            Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })
          )
          .mockResolvedValueOnce({
            content: [{ type: "text", text: "ok" }],
          }),
      };

      seedRegisteredServer(manager, "tool-retry-abort", {
        command: "node",
        args: ["server.js"],
      });
      seedLiveState(manager, "tool-retry-abort", { client: fakeClient });

      const connectSpy = jest
        .spyOn(manager as any, "connectToServerOnce")
        .mockImplementation(async (serverId: string) => {
          seedLiveState(manager, serverId, { client: fakeClient });
          return fakeClient as any;
        });

      const promise = manager.executeTool(
        "tool-retry-abort",
        "echo",
        { message: "hello" },
        {
          request: {
            signal: abortController.signal,
          },
          retry: {
            retries: 1,
            retryDelayMs: 25,
          },
        }
      );
      setTimeout(
        () => abortController.abort(new Error("Tool request cancelled")),
        5
      );

      await expect(promise).rejects.toThrow("Tool request cancelled");
      expect(fakeClient.callTool).toHaveBeenCalledTimes(1);
      expect(connectSpy).toHaveBeenCalledTimes(0);
    });

    it("treats legacy request options with a task field as request options", async () => {
      const fakeClient = {
        callTool: jest.fn().mockResolvedValue({
          content: [{ type: "text", text: "ok" }],
        }),
        request: jest.fn(),
      };

      seedRegisteredServer(manager, "legacy-request-options", {
        command: "node",
        args: ["server.js"],
      });
      seedLiveState(manager, "legacy-request-options", { client: fakeClient });

      await expect(
        manager.executeTool(
          "legacy-request-options",
          "echo",
          { message: "hello" },
          {
            timeout: 500,
            task: { ttl: 60 },
          } as any
        )
      ).resolves.toEqual({
        content: [{ type: "text", text: "ok" }],
      });

      expect(fakeClient.callTool).toHaveBeenCalledTimes(1);
      expect(fakeClient.callTool.mock.calls[0]?.[1]).toMatchObject({
        timeout: 500,
        task: { ttl: 60 },
      });
      expect(fakeClient.request).not.toHaveBeenCalled();
    });
  });

  describe("best-effort schema lookups", () => {
    // Before a modern tools/call the manager reads the tool's schema with a
    // tools/list. A miss degrades into the call. A lookup that timed out,
    // was cancelled or lost its connection must stop the call instead.
    let manager: MCPClientManager;

    beforeEach(() => {
      manager = new MCPClientManager();
    });

    afterEach(async () => {
      await manager.disconnectAllServers();
    });

    function seedModernServer(
      lookupError: Error,
      config: Record<string, unknown>
    ) {
      const client = {
        getProtocolEra: jest.fn().mockReturnValue("modern"),
        listTools: jest.fn().mockRejectedValue(lookupError),
        callTool: jest.fn().mockResolvedValue({ content: [] }),
        requestWithSchema: jest.fn().mockResolvedValue({ content: [] }),
        close: jest.fn().mockResolvedValue(undefined),
      };
      seedRegisteredServer(manager, "lookup", {
        url: new URL("https://example.test/mcp"),
        ...config,
      });
      seedLiveState(manager, "lookup", { client });
      return client;
    }

    describe.each([
      ["plain", { mirrorToolParamHeaders: false }, "callTool"],
      ["MRTR", {}, "requestWithSchema"],
    ] as const)("%s tools/call", (path, config, send) => {
      function executeTool() {
        if (path === "MRTR") {
          manager.setMrtrInputCollector("lookup", async () => {
            throw new Error("the tool does not ask for input");
          });
        }
        return manager.executeTool("lookup", "echo", {});
      }

      // What the upstream client raises itself: string codes, never a number.
      it.each([SdkErrorCode.RequestTimeout, SdkErrorCode.ConnectionClosed])(
        "does not send the call after the client's %s",
        async (code) => {
          const error = new SdkError(code, "The request ended on this side");
          const client = seedModernServer(error, config);

          await expect(executeTool()).rejects.toBe(error);
          expect(client[send]).not.toHaveBeenCalled();
        }
      );

      // A numeric code is a JSON-RPC error answer: the server did answer.
      it.each([-32001, -32000])(
        "still sends the call when the server answers %i",
        async (code) => {
          const client = seedModernServer(
            new ProtocolError(code, "Server error"),
            config
          );

          await expect(executeTool()).resolves.toMatchObject({ content: [] });
          expect(client[send]).toHaveBeenCalledTimes(1);
        }
      );
    });

    // The hosted path builds a leg's headers with these, then sends the leg.
    describe("hosted leg headers", () => {
      const refused = {
        error: new ProtocolError(-32020, "Header mismatch"),
        headers: {},
      };
      const headersAfterMismatch = () =>
        manager.mrtrToolParamHeadersAfterMismatch(
          "lookup",
          "echo",
          {},
          refused
        );

      it.each([SdkErrorCode.RequestTimeout, SdkErrorCode.ConnectionClosed])(
        "are not built after the client's %s",
        async (code) => {
          const error = new SdkError(code, "The request ended on this side");
          seedModernServer(error, {});

          await expect(
            manager.mrtrToolParamHeaders("lookup", "echo", {})
          ).rejects.toBe(error);
          await expect(headersAfterMismatch()).rejects.toBe(error);
        }
      );

      it.each([-32001, -32000])(
        "come back empty when the server answers %i",
        async (code) => {
          seedModernServer(new ProtocolError(code, "Server error"), {});

          await expect(
            manager.mrtrToolParamHeaders("lookup", "echo", {})
          ).resolves.toEqual({});
          await expect(headersAfterMismatch()).resolves.toBeUndefined();
        }
      );
    });
  });
});
