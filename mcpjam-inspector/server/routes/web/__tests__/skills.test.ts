import { describe, it, expect, beforeEach, vi } from "vitest";
import { Hono } from "hono";

// Route-level tests for /api/web/skills/* (Convex-sourced). The cloud-skills
// SERVICE and the Convex-bearer exchange are mocked; these cover request
// parsing, success envelopes, and CloudSkillsError → HTTP status mapping.

vi.mock("../../../utils/v1-convex-token", () => ({
  getConvexBearerForRequest: vi.fn(async () => "convex-jwt"),
}));

vi.mock("../../../utils/computers/cloud-skills", () => {
  class CloudSkillsError extends Error {
    status: number;
    constructor(message: string, status = 500) {
      super(message);
      this.status = status;
    }
  }
  return {
    CloudSkillsError,
    MAX_SKILL_CONTENT_BYTES: 128 * 1024,
    listCloudSkills: vi.fn(),
    getCloudSkill: vi.fn(),
    createCloudSkill: vi.fn(),
    updateCloudSkill: vi.fn(),
    deleteCloudSkill: vi.fn(),
    promoteCloudSkill: vi.fn(),
    listCloudSkillVersions: vi.fn(),
    getCloudSkillVersion: vi.fn(),
    restoreCloudSkillVersion: vi.fn(),
    listCloudSkillFiles: vi.fn(),
    attachCloudSkillFiles: vi.fn(),
    removeCloudSkillFile: vi.fn(),
    readCloudSkillFile: vi.fn(),
  };
});

import skillsRouter from "../skills";
import {
  CloudSkillsError,
  listCloudSkills,
  getCloudSkill,
  createCloudSkill,
  updateCloudSkill,
  deleteCloudSkill,
  promoteCloudSkill,
  listCloudSkillVersions,
  getCloudSkillVersion,
  restoreCloudSkillVersion,
  listCloudSkillFiles,
  attachCloudSkillFiles,
  removeCloudSkillFile,
  readCloudSkillFile,
} from "../../../utils/computers/cloud-skills";

function createApp() {
  const app = new Hono();
  app.route("/api/web/skills", skillsRouter);
  return app;
}

function post(
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = { authorization: "Bearer user-token" },
) {
  return createApp().request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

// Shaped like a Convex id: the routes refuse anything else before Convex.
const PROJECT_ID = "kd7a1b2c3d4e5f6g7h8i9j0k1l2m3n4p";
const SKILL_ID = "jh7a1b2c3d4e5f6g7h8i9j0k1l2m3n4p";
const VERSION_ID = "kn7a1b2c3d4e5f6g7h8i9j0k1l2m3n4p";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/web/skills/list", () => {
  it("answers a malformed project id with a 404 before calling Convex", async () => {
    const res = await post("/api/web/skills/list", { projectId: "badid" });
    expect(res.status).toBe(404);
    expect((await res.json()).message).toBe("Project not found");
    expect(vi.mocked(listCloudSkills)).not.toHaveBeenCalled();
  });

  it("returns the project's skills", async () => {
    vi.mocked(listCloudSkills).mockResolvedValue([
      {
        skillId: SKILL_ID,
        projectId: PROJECT_ID,
        name: "pdf",
        description: "d",
        sharing: "project",
        isOwner: false,
        aggregateHash: "h",
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    const res = await post("/api/web/skills/list", { projectId: PROJECT_ID });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skills[0].name).toBe("pdf");
    expect(vi.mocked(listCloudSkills)).toHaveBeenCalledWith(
      expect.objectContaining({
        authHeader: "convex-jwt",
        projectId: PROJECT_ID,
      }),
    );
  });

  it("rejects a missing projectId", async () => {
    const res = await post("/api/web/skills/list", {});
    expect(res.status).toBe(400);
  });
});

describe("POST /api/web/skills/create", () => {
  it("creates and returns the skill", async () => {
    vi.mocked(createCloudSkill).mockResolvedValue({
      skillId: "s2",
      projectId: PROJECT_ID,
      name: "greeter",
      description: "hi",
      sharing: "user",
      isOwner: true,
      content: "wave",
      aggregateHash: "h",
      createdAt: 1,
      updatedAt: 1,
    });
    const res = await post("/api/web/skills/create", {
      projectId: PROJECT_ID,
      name: "greeter",
      description: "hi",
      content: "wave",
      sharing: "user",
    });
    expect(res.status).toBe(200);
    expect((await res.json()).skill.skillId).toBe("s2");
  });

  it("maps an admin-gate (403) from the service", async () => {
    vi.mocked(createCloudSkill).mockRejectedValue(
      new CloudSkillsError("requires project admin", 403),
    );
    const res = await post("/api/web/skills/create", {
      projectId: PROJECT_ID,
      name: "team",
      description: "d",
      content: "c",
      sharing: "project",
    });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("FORBIDDEN");
  });
});

describe("POST /api/web/skills/create with raw skillMd", () => {
  const created = {
    skillId: "s3",
    projectId: PROJECT_ID,
    name: "git-helper",
    description: "Server-parsed description",
    sharing: "user" as const,
    isOwner: true,
    content: "Run git carefully.",
    aggregateHash: "h",
    createdAt: 1,
    updatedAt: 1,
  };

  it.each(["js", "javascript", "json"])(
    "rejects a file that selects the %s frontmatter engine",
    async (language) => {
      const res = await post("/api/web/skills/create", {
        projectId: PROJECT_ID,
        name: "sample",
        description: "example",
        content: "instructions",
        skillMd: `---${language}\n{"name":"sample","description":"example"}\n---\ninstructions`,
      });
      expect(res.status).toBe(400);
      expect(createCloudSkill).not.toHaveBeenCalled();
    },
  );

  it("parses skillMd server-side and forwards extraFrontmatter to createCloudSkill", async () => {
    vi.mocked(createCloudSkill).mockResolvedValue(created);
    const skillMd = [
      "---",
      "name: git-helper",
      "description: Server-parsed description",
      "license: MIT",
      "allowed-tools: Bash(git:*), Read",
      "---",
      "",
      "Run git carefully.",
    ].join("\n");
    const res = await post("/api/web/skills/create", {
      projectId: PROJECT_ID,
      name: "git-helper",
      // Client-sent fields are superseded by the server-side parse.
      description: "naive client parse",
      content: "naive client body",
      skillMd,
    });
    expect(res.status).toBe(200);
    expect(vi.mocked(createCloudSkill)).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: PROJECT_ID }),
      {
        name: "git-helper",
        description: "Server-parsed description",
        content: "Run git carefully.",
        extraFrontmatter: {
          license: "MIT",
          allowedTools: ["Bash(git:*)", "Read"],
        },
      },
    );
  });

  it("rejects a skillMd whose frontmatter name mismatches the provided name", async () => {
    const skillMd = [
      "---",
      "name: other-name",
      "description: d",
      "---",
      "",
      "body",
    ].join("\n");
    const res = await post("/api/web/skills/create", {
      projectId: PROJECT_ID,
      name: "git-helper",
      description: "d",
      content: "body",
      skillMd,
    });
    expect(res.status).toBe(400);
    expect((await res.json()).message).toMatch(/does not match/);
    expect(vi.mocked(createCloudSkill)).not.toHaveBeenCalled();
  });

  it("rejects an unparseable skillMd (missing description)", async () => {
    const skillMd = ["---", "name: git-helper", "---", "", "body"].join("\n");
    const res = await post("/api/web/skills/create", {
      projectId: PROJECT_ID,
      name: "git-helper",
      description: "d",
      content: "body",
      skillMd,
    });
    expect(res.status).toBe(400);
    expect(vi.mocked(createCloudSkill)).not.toHaveBeenCalled();
  });

  it("without skillMd, forwards the client fields unchanged (no extraFrontmatter)", async () => {
    vi.mocked(createCloudSkill).mockResolvedValue(created);
    const res = await post("/api/web/skills/create", {
      projectId: PROJECT_ID,
      name: "git-helper",
      description: "client description",
      content: "client body",
    });
    expect(res.status).toBe(200);
    expect(vi.mocked(createCloudSkill)).toHaveBeenCalledWith(
      expect.anything(),
      {
        name: "git-helper",
        description: "client description",
        content: "client body",
      },
    );
  });
});

describe("POST /api/web/skills/delete + /promote", () => {
  it("delete maps a 404 from the service", async () => {
    vi.mocked(deleteCloudSkill).mockRejectedValue(
      new CloudSkillsError("Skill not found", 404),
    );
    const res = await post("/api/web/skills/delete", {
      projectId: PROJECT_ID,
      skillId: SKILL_ID,
    });
    expect(res.status).toBe(404);
  });

  it("promote returns the shared skill", async () => {
    vi.mocked(promoteCloudSkill).mockResolvedValue({
      skillId: SKILL_ID,
      projectId: PROJECT_ID,
      name: "pdf",
      description: "d",
      sharing: "project",
      isOwner: false,
      content: "c",
      aggregateHash: "h",
      createdAt: 1,
      updatedAt: 1,
    });
    const res = await post("/api/web/skills/promote", {
      projectId: PROJECT_ID,
      skillId: SKILL_ID,
    });
    expect(res.status).toBe(200);
    expect((await res.json()).skill.sharing).toBe("project");
  });
});

describe("a malformed skillId", () => {
  // Convex rejects a non-id `skillId` before its handler runs, and production
  // redacts that rejection to "Server Error". The route has to answer first.
  const routes = [
    ["get", {}, getCloudSkill],
    ["versions/list", {}, listCloudSkillVersions],
    ["versions/get", { versionId: VERSION_ID }, getCloudSkillVersion],
    ["versions/restore", { versionId: VERSION_ID }, restoreCloudSkillVersion],
    ["update", { description: "d" }, updateCloudSkill],
    ["delete", {}, deleteCloudSkill],
    ["promote", {}, promoteCloudSkill],
    ["files/list", {}, listCloudSkillFiles],
    [
      "files/attach",
      { files: [{ path: "a.md", storageId: "st1", contentHash: "c1" }] },
      attachCloudSkillFiles,
    ],
    ["files/remove", { path: "a.md" }, removeCloudSkillFile],
    ["files/read", { path: "a.md" }, readCloudSkillFile],
  ] as const;

  it.each(routes)(
    "%s answers 404 without calling Convex",
    async (route, extra, service) => {
      for (const skillId of ["s1", `${SKILL_ID},${SKILL_ID}`]) {
        const res = await post(`/api/web/skills/${route}`, {
          projectId: PROJECT_ID,
          skillId,
          ...extra,
        });
        expect(res.status).toBe(404);
        expect((await res.json()).message).toBe("Skill not found");
      }
      expect(vi.mocked(service)).not.toHaveBeenCalled();
    },
  );
});

describe("POST /api/web/skills/versions/*", () => {
  const VERSION = {
    versionId: VERSION_ID,
    versionNumber: 1,
    versionHash: "h1",
    contentHash: "c1",
    name: "pdf",
    description: "d",
    fileCount: 0,
    isCurrent: true,
    createdByUserId: "u1",
    createdAt: 1,
  };

  it("lists a skill's revisions", async () => {
    vi.mocked(listCloudSkillVersions).mockResolvedValue([VERSION]);
    const res = await post("/api/web/skills/versions/list", {
      projectId: PROJECT_ID,
      skillId: SKILL_ID,
    });
    expect(res.status).toBe(200);
    expect((await res.json()).versions[0].versionNumber).toBe(1);
    expect(vi.mocked(listCloudSkillVersions)).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: PROJECT_ID }),
      SKILL_ID,
    );
  });

  it("returns one revision in full", async () => {
    vi.mocked(getCloudSkillVersion).mockResolvedValue({
      ...VERSION,
      content: "body",
      files: [{ path: "scripts/run.py", size: 10, contentHash: "f1" }],
    });
    const res = await post("/api/web/skills/versions/get", {
      projectId: PROJECT_ID,
      skillId: SKILL_ID,
      versionId: VERSION_ID,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.version.content).toBe("body");
    expect(body.version.files).toHaveLength(1);
    expect(vi.mocked(getCloudSkillVersion)).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: PROJECT_ID }),
      { skillId: SKILL_ID, versionId: VERSION_ID },
    );
  });

  it("restores a revision", async () => {
    vi.mocked(restoreCloudSkillVersion).mockResolvedValue({
      skillId: SKILL_ID,
      projectId: PROJECT_ID,
      name: "pdf",
      description: "d",
      sharing: "project",
      isOwner: false,
      content: "restored",
      aggregateHash: "h",
      createdAt: 1,
      updatedAt: 2,
    });
    const res = await post("/api/web/skills/versions/restore", {
      projectId: PROJECT_ID,
      skillId: SKILL_ID,
      versionId: VERSION_ID,
    });
    expect(res.status).toBe(200);
    expect((await res.json()).skill.content).toBe("restored");
  });

  it("rejects a missing, null or empty versionId without calling upstream", async () => {
    // An empty string is the one that matters in practice: a picker or URL
    // param can produce it, and `z.string().min(1)` is what stops it reaching
    // Convex as a lookup for a version nobody named.
    for (const [route, mock] of [
      ["get", getCloudSkillVersion],
      ["restore", restoreCloudSkillVersion],
    ] as const) {
      for (const versionId of [undefined, null, ""]) {
        const res = await post(`/api/web/skills/versions/${route}`, {
          projectId: PROJECT_ID,
          skillId: SKILL_ID,
          ...(versionId === undefined ? {} : { versionId }),
        });
        expect(res.status).toBe(400);
        expect(vi.mocked(mock)).not.toHaveBeenCalled();
      }
    }
  });

  it("answers a malformed versionId with 404 without calling Convex", async () => {
    // Convex validates `versionId` as `v.id(...)` and production redacts the
    // rejection to "Server Error", which the route would answer as a 500.
    for (const [route, mock] of [
      ["get", getCloudSkillVersion],
      ["restore", restoreCloudSkillVersion],
    ] as const) {
      for (const versionId of ["v1", `${VERSION_ID},${VERSION_ID}`]) {
        const res = await post(`/api/web/skills/versions/${route}`, {
          projectId: PROJECT_ID,
          skillId: SKILL_ID,
          versionId,
        });
        expect(res.status).toBe(404);
        expect((await res.json()).message).toBe("Skill version not found");
      }
      expect(vi.mocked(mock)).not.toHaveBeenCalled();
    }
  });

  it("rejects a missing, null or empty skillId without calling upstream", async () => {
    for (const skillId of [undefined, null, ""]) {
      const res = await post("/api/web/skills/versions/list", {
        projectId: PROJECT_ID,
        ...(skillId === undefined ? {} : { skillId }),
      });
      expect(res.status).toBe(400);
      expect(vi.mocked(listCloudSkillVersions)).not.toHaveBeenCalled();
    }
  });

  it("maps an upstream failure to its status", async () => {
    vi.mocked(listCloudSkillVersions).mockRejectedValue(
      new CloudSkillsError("Skill not found", 404),
    );
    const res = await post("/api/web/skills/versions/list", {
      projectId: PROJECT_ID,
      skillId: SKILL_ID,
    });
    expect(res.status).toBe(404);
  });
});

describe("POST /api/web/skills/create — folder-import draft", () => {
  const CREATED = {
    skillId: "s2",
    projectId: PROJECT_ID,
    name: "greeter",
    description: "hi",
    sharing: "user" as const,
    isOwner: true,
    content: "c",
    aggregateHash: "h",
    createdAt: 1,
    updatedAt: 1,
  };

  it("forwards importPending so the attach commits the single v1", async () => {
    vi.mocked(createCloudSkill).mockResolvedValue(CREATED);
    const res = await post("/api/web/skills/create", {
      projectId: PROJECT_ID,
      name: "greeter",
      description: "hi",
      content: "c",
      importPending: true,
    });
    expect(res.status).toBe(200);
    expect(vi.mocked(createCloudSkill)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ importPending: true }),
    );
  });

  it("omits it entirely for an ordinary create, preserving legacy behavior", async () => {
    vi.mocked(createCloudSkill).mockResolvedValue(CREATED);
    await post("/api/web/skills/create", {
      projectId: PROJECT_ID,
      name: "greeter",
      description: "hi",
      content: "c",
    });
    const [, data] = vi.mocked(createCloudSkill).mock.calls[0]!;
    expect(data).not.toHaveProperty("importPending");
  });
});
