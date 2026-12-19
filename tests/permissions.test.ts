import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePermissionRules, runSettings } from "../src/permissions.js";

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agy-permissions-"));
  path = join(dir, "settings.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("parsePermissionRules", () => {
  test("keeps the non-empty lists, trimmed", () => {
    expect(parsePermissionRules(undefined)).toBeUndefined();
    expect(parsePermissionRules({ allow: [] })).toBeUndefined();
    expect(parsePermissionRules({ allow: [" command(git) "], deny: ["command(sudo)"] })).toEqual({
      allow: ["command(git)"],
      deny: ["command(sudo)"],
    });
  });

  test("rejects anything else by name", () => {
    for (const value of [
      "command(git)",
      ["command(git)"],
      { allow: "command(git)" },
      { allow: [""] },
      { allow: [3] },
      { always: ["command(git)"] },
    ]) {
      expect(() => parsePermissionRules(value)).toThrow('option "permissions"');
    }
  });
});

describe("runSettings", () => {
  test("adds nothing without plugin rules", () => {
    expect(runSettings(undefined, path)).toEqual({});
  });

  test("adds the plugin's rules to the user's and keeps the user's other keys", () => {
    writeFileSync(
      path,
      JSON.stringify({
        model: "x",
        permissions: {
          allow: ["command(ls)", "command(git)"],
          deny: ["command(sudo)"],
          V2Migrated: false,
        },
      }),
    );
    expect(
      runSettings({ allow: ["command(git)", "command(bun)"], ask: ["command(rm)"] }, path),
    ).toEqual({
      settings: {
        permissions: {
          allow: ["command(ls)", "command(git)", "command(bun)"],
          deny: ["command(sudo)"],
          ask: ["command(rm)"],
          V2Migrated: false,
        },
      },
    });
  });

  test("uses the plugin's rules alone when the user has no settings file", () => {
    expect(runSettings({ allow: ["command(bun)"] }, path)).toEqual({
      settings: { permissions: { allow: ["command(bun)"] } },
    });
  });

  test("leaves the rules out, with a warning, when the user's file cannot be read", () => {
    writeFileSync(path, "{ not json");
    const out = runSettings({ allow: ["command(bun)"] }, path);
    expect(out.settings).toBeUndefined();
    expect(out.warning).toContain("were not applied");
    expect(out.warning).toContain(path);

    writeFileSync(path, JSON.stringify({ permissions: ["command(ls)"] }));
    expect(runSettings({ allow: ["command(bun)"] }, path).warning).toContain('"permissions"');
  });
});
