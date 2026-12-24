import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildProofSnapshot,
  compareProofSnapshotToCurrent
} from "../../src/core/proof-snapshot.js";
import { createTempRepo } from "../helpers/temp.js";

describe("proof snapshots", () => {
  it("builds deterministic source-free fingerprints for changed files", async () => {
    const repoRoot = await createTempRepo();
    await mkdir(join(repoRoot, "src"), { recursive: true });
    await writeFile(join(repoRoot, "src", "alpha.ts"), "const secret = 'alpha';\n", "utf8");
    await writeFile(join(repoRoot, "src", "beta.ts"), "const secret = 'beta';\n", "utf8");

    const first = await buildProofSnapshot({
      repoRoot,
      changedFiles: ["src/beta.ts", "src/alpha.ts"],
      capturedAt: "2026-06-21T12:00:00.000Z",
      gitCommit: "abc123"
    });
    const second = await buildProofSnapshot({
      repoRoot,
      changedFiles: ["src/alpha.ts", "src/beta.ts"],
      capturedAt: "2026-06-21T12:00:00.000Z",
      gitCommit: "abc123"
    });

    expect(first.fingerprintHash).toBe(second.fingerprintHash);
    expect(first.changedFiles).toEqual(["src/alpha.ts", "src/beta.ts"]);
    expect(first.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "src/alpha.ts",
          state: "present",
          size: "const secret = 'alpha';\n".length
        }),
        expect.objectContaining({
          path: "src/beta.ts",
          state: "present",
          size: "const secret = 'beta';\n".length
        })
      ])
    );

    const serialized = JSON.stringify(first);
    expect(serialized).not.toContain("const secret");
    expect(serialized).not.toContain("alpha';");
    expect(serialized).not.toContain("beta';");
  });

  it("detects when a file changes after proof was captured", async () => {
    const repoRoot = await createTempRepo();
    await mkdir(join(repoRoot, "src"), { recursive: true });
    await writeFile(join(repoRoot, "src", "proof.ts"), "export const value = 1;\n", "utf8");
    const proof = await buildProofSnapshot({
      repoRoot,
      changedFiles: ["src/proof.ts"],
      capturedAt: "2026-06-21T12:00:00.000Z",
      gitCommit: "abc123"
    });

    await writeFile(join(repoRoot, "src", "proof.ts"), "export const value = 2;\n", "utf8");
    const current = await buildProofSnapshot({
      repoRoot,
      changedFiles: ["src/proof.ts"],
      capturedAt: "2026-06-21T12:05:00.000Z",
      gitCommit: "abc123"
    });

    const comparison = compareProofSnapshotToCurrent(proof, current);

    expect(comparison.current).toBe(false);
    expect(comparison.staleFiles).toEqual(["src/proof.ts"]);
    expect(comparison.reason).toContain("changed after proof was captured");
  });

  it("marks newly changed files as stale when they were absent from proof", async () => {
    const repoRoot = await createTempRepo();
    await mkdir(join(repoRoot, "src"), { recursive: true });
    await writeFile(join(repoRoot, "src", "covered.ts"), "export const covered = true;\n", "utf8");
    const proof = await buildProofSnapshot({
      repoRoot,
      changedFiles: ["src/covered.ts"],
      capturedAt: "2026-06-21T12:00:00.000Z",
      gitCommit: "abc123"
    });

    await writeFile(join(repoRoot, "src", "new.ts"), "export const newer = true;\n", "utf8");
    const current = await buildProofSnapshot({
      repoRoot,
      changedFiles: ["src/covered.ts", "src/new.ts"],
      capturedAt: "2026-06-21T12:05:00.000Z",
      gitCommit: "abc123"
    });

    const comparison = compareProofSnapshotToCurrent(proof, current);

    expect(comparison.current).toBe(false);
    expect(comparison.staleFiles).toEqual(["src/new.ts"]);
  });

  it("represents deleted and unreadable files without crashing", async () => {
    const repoRoot = await createTempRepo();
    await mkdir(join(repoRoot, "src"), { recursive: true });
    await writeFile(join(repoRoot, "src", "deleted.ts"), "gone\n", "utf8");
    await writeFile(join(repoRoot, "src", "unreadable.ts"), "locked\n", "utf8");
    await rm(join(repoRoot, "src", "deleted.ts"));
    await chmod(join(repoRoot, "src", "unreadable.ts"), 0o000);

    try {
      const snapshot = await buildProofSnapshot({
        repoRoot,
        changedFiles: ["src/deleted.ts", "src/unreadable.ts"],
        capturedAt: "2026-06-21T12:00:00.000Z",
        gitCommit: "abc123"
      });

      expect(snapshot.files).toContainEqual(
        expect.objectContaining({
          path: "src/deleted.ts",
          state: "deleted"
        })
      );
      expect(snapshot.files).toContainEqual(
        expect.objectContaining({
          path: "src/unreadable.ts",
          state: expect.stringMatching(/present|unreadable/)
        })
      );
    } finally {
      await chmod(join(repoRoot, "src", "unreadable.ts"), 0o600).catch(() => undefined);
      await readFile(join(repoRoot, "src", "unreadable.ts"), "utf8").catch(() => undefined);
    }
  });

  it("rejects escaping paths and hashes symlink targets without dereferencing external files (AF-04)", async () => {
    const repoRoot = await createTempRepo();
    const outsideRoot = await createTempRepo();
    const outsideSecret = join(outsideRoot, "secret.txt");
    await writeFile(outsideSecret, "TOP_SECRET_V1\n", "utf8");
    await mkdir(join(repoRoot, "src"), { recursive: true });
    await symlink(outsideSecret, join(repoRoot, "src", "external-link.txt"));
    await symlink(
      join(outsideRoot, "does-not-exist.txt"),
      join(repoRoot, "src", "broken-link.txt")
    );

    const first = await buildProofSnapshot({
      repoRoot,
      changedFiles: [
        "../outside.txt",
        outsideSecret,
        "src/external-link.txt",
        "src/broken-link.txt"
      ],
      capturedAt: "2026-06-21T12:00:00.000Z",
      gitCommit: "abc123"
    });

    expect(first.files).toContainEqual(
      expect.objectContaining({
        path: "../outside.txt",
        state: "unreadable"
      })
    );
    expect(first.files).toContainEqual(
      expect.objectContaining({
        path: outsideSecret,
        state: "unreadable"
      })
    );
    const brokenEntry = first.files.find((entry) => entry.path === "src/broken-link.txt");
    expect(brokenEntry?.state).toBe("present");
    expect(brokenEntry?.sha256).toMatch(/^[a-f0-9]{64}$/);

    // Changing external file contents must NOT change the symlink fingerprint because external files are not dereferenced.
    await writeFile(outsideSecret, "TOP_SECRET_V2_DIFFERENT_LENGTH\n", "utf8");
    const second = await buildProofSnapshot({
      repoRoot,
      changedFiles: ["src/external-link.txt"],
      capturedAt: "2026-06-21T12:05:00.000Z",
      gitCommit: "abc123"
    });
    const firstExternal = first.files.find((entry) => entry.path === "src/external-link.txt");
    const secondExternal = second.files.find((entry) => entry.path === "src/external-link.txt");
    expect(secondExternal).toEqual(firstExternal);
  });

  it("detects disappeared files and never treats unreadable files as equal (AF-08)", async () => {
    const repoRoot = await createTempRepo();
    await mkdir(join(repoRoot, "src"), { recursive: true });
    await writeFile(join(repoRoot, "src", "a.ts"), "export const a = 1;\n", "utf8");
    await writeFile(join(repoRoot, "src", "b.ts"), "export const b = 1;\n", "utf8");

    const proof = await buildProofSnapshot({
      repoRoot,
      changedFiles: ["src/a.ts", "src/b.ts"],
      capturedAt: "2026-06-21T12:00:00.000Z",
      gitCommit: "abc123"
    });
    const current = await buildProofSnapshot({
      repoRoot,
      changedFiles: ["src/a.ts"],
      capturedAt: "2026-06-21T12:05:00.000Z",
      gitCommit: "abc123"
    });

    const disappeared = compareProofSnapshotToCurrent(proof, current);
    expect(disappeared.current).toBe(false);
    expect(disappeared.staleFiles).toEqual(["src/b.ts"]);

    const unreadableProof = {
      ...proof,
      changedFiles: ["../escape.ts"],
      files: [{ path: "../escape.ts", state: "unreadable" as const, reason: "unsafe" }]
    };
    const unreadableComparison = compareProofSnapshotToCurrent(unreadableProof, unreadableProof);
    expect(unreadableComparison.current).toBe(false);
    expect(unreadableComparison.staleFiles).toEqual(["../escape.ts"]);
  });
});
