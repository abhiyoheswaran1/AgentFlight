import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTempRepo } from "../helpers/temp.js";
import { detectPackageManager, readPackageJson } from "../../src/core/project.js";
import { detectVerificationCommands } from "../../src/core/verification.js";

describe("project helpers", () => {
  describe("readPackageJson", () => {
    it("returns an empty object when package.json is missing, corrupt, or non-object", async () => {
      for (const content of [null, "{not json", "null", "[]", '"text"', "42"]) {
        const repoRoot = await createTempRepo();
        if (content !== null) {
          await writeFile(join(repoRoot, "package.json"), content, "utf8");
        }
        await expect(readPackageJson(repoRoot)).resolves.toEqual({});
      }
    });

    it("ignores non-object scripts and filters non-string or blank script entries", async () => {
      const repoRoot = await createTempRepo();
      await writeFile(join(repoRoot, "package.json"), JSON.stringify({ scripts: ["invalid"] }));
      await expect(readPackageJson(repoRoot)).resolves.toEqual({});

      await writeFile(
        join(repoRoot, "package.json"),
        JSON.stringify({
          scripts: {
            test: "   ",
            typecheck: 123,
            lint: null,
            build: "tsc -p tsconfig.build.json"
          }
        })
      );
      const pkg = await readPackageJson(repoRoot);
      expect(pkg).toEqual({ scripts: { build: "tsc -p tsconfig.build.json" } });
      expect(detectVerificationCommands(pkg)).toEqual(["npm run build"]);
    });
  });

  describe("detectPackageManager", () => {
    it.each([
      ["package-lock.json", "npm"],
      ["pnpm-lock.yaml", "pnpm"],
      ["yarn.lock", "yarn"],
      ["bun.lockb", "bun"],
      ["bun.lock", "bun"]
    ])("detects %s as %s", async (lockfile, expected) => {
      const repoRoot = await createTempRepo();
      await writeFile(join(repoRoot, lockfile), "", "utf8");
      await expect(detectPackageManager(repoRoot)).resolves.toBe(expected);
    });

    it("falls back to package.json#packageManager when no lockfile is present", async () => {
      const cases = [
        ["npm@10.8.0", "npm"],
        ["pnpm@9.1.0", "pnpm"],
        ["yarn@4.5.0+sha256.deadbeef", "yarn"],
        ["bun@1.1.20", "bun"],
        ["custom@1.0.0", "npm"]
      ] as const;

      for (const [field, expected] of cases) {
        const repoRoot = await createTempRepo();
        await writeFile(
          join(repoRoot, "package.json"),
          JSON.stringify({ packageManager: field }),
          "utf8"
        );
        await expect(detectPackageManager(repoRoot)).resolves.toBe(expected);
      }
    });

    it("returns npm for plain or corrupt package.json and null for an empty directory", async () => {
      const emptyDir = await createTempRepo();
      await expect(detectPackageManager(emptyDir)).resolves.toBeNull();

      const plainPkg = await createTempRepo();
      await writeFile(join(plainPkg, "package.json"), "{}", "utf8");
      await expect(detectPackageManager(plainPkg)).resolves.toBe("npm");

      const nullPkg = await createTempRepo();
      await writeFile(join(nullPkg, "package.json"), "null", "utf8");
      await expect(detectPackageManager(nullPkg)).resolves.toBe("npm");
    });
  });
});
