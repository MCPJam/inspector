import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { detectEvalGitMetadata } from "../src/eval-git.js";
import { prepareReportingConfig } from "../src/eval-reporting-config.js";

describe("bounded git provenance", () => {
  it("observes commits and dirty changes afresh, including detached HEAD and non-repositories", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "eval-git-"));
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    try {
      expect(await detectEvalGitMetadata({ cwd })).toEqual({});
      git("init", "-b", "main");
      git("config", "user.email", "tests@example.test");
      git("config", "user.name", "Tests");
      await writeFile(join(cwd, "a"), "one");
      git("add", "a");
      git("commit", "-m", "one");
      const first = await detectEvalGitMetadata({ cwd });
      expect(first).toMatchObject({
        branch: "main",
        dirty: false,
        commitSha: git("rev-parse", "HEAD"),
      });
      await writeFile(join(cwd, "a"), "two");
      expect((await detectEvalGitMetadata({ cwd })).dirty).toBe(true);
      git("add", "a");
      git("commit", "-m", "two");
      expect((await detectEvalGitMetadata({ cwd })).commitSha).not.toBe(
        first.commitSha
      );
      git("checkout", "--detach");
      expect((await detectEvalGitMetadata({ cwd })).branch).toBeUndefined();
      const controller = new AbortController();
      controller.abort();
      expect(
        await detectEvalGitMetadata({ cwd, signal: controller.signal })
      ).toEqual({});
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("runs git discovery when reporting auth comes from getAuth without an API key", async () => {
    const prevApiKey = process.env.MCPJAM_API_KEY;
    const prevGitAutodetect = process.env.MCPJAM_GIT_AUTODETECT;
    const prevCiAutodetect = process.env.MCPJAM_CI_AUTODETECT;
    delete process.env.MCPJAM_API_KEY;
    delete process.env.MCPJAM_GIT_AUTODETECT;
    delete process.env.MCPJAM_CI_AUTODETECT;
    try {
      const prepared = await prepareReportingConfig({
        suiteName: "OAuth local upload",
        getAuth: async () => "oauth-access-token",
      } as Parameters<typeof prepareReportingConfig>[0]);
      expect(prepared.ci?.commitSha).toMatch(/^[a-f\d]{40}$/i);
    } finally {
      if (prevApiKey !== undefined) process.env.MCPJAM_API_KEY = prevApiKey;
      if (prevGitAutodetect !== undefined)
        process.env.MCPJAM_GIT_AUTODETECT = prevGitAutodetect;
      if (prevCiAutodetect !== undefined)
        process.env.MCPJAM_CI_AUTODETECT = prevCiAutodetect;
    }
  });
});
