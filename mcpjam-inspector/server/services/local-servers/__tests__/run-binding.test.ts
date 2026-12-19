import { describe, expect, it } from "vitest";
import {
  bindLocalServers,
  localBindingsOfRun,
  pairServerNames,
  refuseLocalReplay,
} from "../run-binding";

describe("bindLocalServers", () => {
  const launch = {
    serverIds: ["saved_echo", "saved_docs"],
    serverNames: ["echo", "docs"],
    environmentId: "env_1",
  };

  it("swaps the named server for the local row and keeps every name", () => {
    const bound = bindLocalServers([{ name: "ECHO", serverId: "local_echo" }], launch);
    expect(bound).toEqual({
      serverIds: ["local_echo", "saved_docs"],
      serverNames: ["echo", "docs"],
      environmentId: "env_1",
    });
    expect(launch.serverIds).toEqual(["saved_echo", "saved_docs"]);
  });

  it("leaves a launch with no bindings alone", () => {
    expect(bindLocalServers(undefined, launch)).toBe(launch);
  });

  it("refuses a name the suite doesn't use, listing the ones it does", () => {
    expect(() =>
      bindLocalServers([{ name: "nope", serverId: "x" }], launch),
    ).toThrow(/no server named "nope". Its servers are: echo, docs/);
  });

  it("adds a server the suite declares but the project hasn't saved", () => {
    const fileSuite = {
      serverIds: ["saved_docs"],
      serverNames: ["docs"],
      suite: { environment: { servers: ["docs", "Echo"] } },
      environmentLaunch: undefined,
    };
    expect(
      bindLocalServers([{ name: "echo", serverId: "local_echo" }], fileSuite),
    ).toMatchObject({
      serverIds: ["saved_docs", "local_echo"],
      serverNames: ["docs", "Echo"],
    });
  });

  it("keeps an environment's set closed to names it doesn't hold", () => {
    expect(() =>
      bindLocalServers([{ name: "echo", serverId: "local_echo" }], {
        serverIds: ["saved_docs"],
        serverNames: ["docs"],
        suite: { environment: { servers: ["echo"] } },
        environmentLaunch: { environmentId: "env_1" },
      }),
    ).toThrow(/no server named "echo". Its servers are: docs/);
  });
});

describe("pairServerNames", () => {
  it("pairs ids with names in order and needs one name each", () => {
    expect(pairServerNames(["a", "b"], ["one", "two"])).toEqual([
      { serverName: "one", projectServerId: "a" },
      { serverName: "two", projectServerId: "b" },
    ]);
    expect(() => pairServerNames(["a"], undefined)).toThrow(/name for each/);
  });
});

describe("a rerun or replay of a local run", () => {
  const run = {
    localServers: [{ name: "echo" }],
    configSnapshot: {
      environment: {
        serverBindings: [
          { serverName: "echo", projectServerId: "local_echo" },
          { serverName: "docs", projectServerId: "saved_docs" },
        ],
      },
    },
  };

  it("reruns against the same local rows", () => {
    expect(localBindingsOfRun(run, ["saved_echo", "saved_docs"])).toEqual([
      { name: "echo", serverId: "local_echo" },
    ]);
  });

  it("leaves a local Inspector's own servers alone: they are the suite's", () => {
    expect(localBindingsOfRun(run, ["local_echo", "saved_docs"])).toBeUndefined();
    expect(localBindingsOfRun({}, ["saved_echo"])).toBeUndefined();
  });

  it("refuses a replay by naming the machine's servers", () => {
    expect(() => refuseLocalReplay([{ name: "echo" }])).toThrow(
      /used "echo" on a member's own machine/,
    );
    expect(() => refuseLocalReplay(undefined)).not.toThrow();
  });
});
