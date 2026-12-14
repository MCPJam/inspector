import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearImportDialogResume,
  readImportDialogResume,
  saveImportDialogResume,
} from "../import-dialog-resume";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const record = {
  suiteId: "suite",
  serverId: "srv_1",
  fileName: "cases.md",
  environmentId: "env_1",
};

describe("import dialog resume record", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it("reads back what was saved for the same suite, without the document", () => {
    saveImportDialogResume(record, NOW);

    expect(readImportDialogResume("suite", NOW + 1000)).toEqual(record);
    // Reading does not consume it, so a render may read twice.
    expect(readImportDialogResume("suite", NOW + 1000)).toEqual(record);
  });

  it("ignores a record for another suite", () => {
    saveImportDialogResume(record, NOW);

    expect(readImportDialogResume("other-suite", NOW)).toBeNull();
  });

  it("expires after 15 minutes", () => {
    saveImportDialogResume(record, NOW);

    expect(readImportDialogResume("suite", NOW + 15 * 60 * 1000)).toEqual(record);
    expect(readImportDialogResume("suite", NOW + 15 * 60 * 1000 + 1)).toBeNull();
  });

  it("is gone once cleared", () => {
    saveImportDialogResume(record, NOW);
    clearImportDialogResume();

    expect(readImportDialogResume("suite", NOW)).toBeNull();
  });

  it("ignores a malformed record", () => {
    window.sessionStorage.setItem("mcpjam-import-dialog-resume", "{not json");

    expect(readImportDialogResume("suite", NOW)).toBeNull();
  });

  it("does not throw when storage refuses", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });

    expect(() => saveImportDialogResume(record, NOW)).not.toThrow();
    expect(readImportDialogResume("suite", NOW)).toBeNull();
  });
});
