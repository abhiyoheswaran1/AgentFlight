import { chmod, lstat, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTempRepo } from "../helpers/temp.js";
import {
  ensureDir,
  isPathWritable,
  pathExists,
  readJsonFile,
  withFileLock,
  writeJsonFileSafe,
  writeTextFileSafe
} from "../../src/core/fs-safe.js";

describe("safe file writes", () => {
  it("does not overwrite JSON files unless explicitly allowed", async () => {
    const repoRoot = await createTempRepo();
    const target = join(repoRoot, "config.json");

    await expect(writeJsonFileSafe(target, { value: "first" })).resolves.toMatchObject({
      status: "created"
    });

    await expect(writeJsonFileSafe(target, { value: "second" })).resolves.toMatchObject({
      status: "skipped"
    });

    expect(JSON.parse(await readFile(target, "utf8"))).toEqual({ value: "first" });

    await expect(
      writeJsonFileSafe(target, { value: "second" }, { overwrite: true })
    ).resolves.toMatchObject({ status: "overwritten" });

    expect(JSON.parse(await readFile(target, "utf8"))).toEqual({ value: "second" });
  });

  it("creates parent directories for text writes", async () => {
    const repoRoot = await createTempRepo();
    const target = join(repoRoot, "nested", "handoff.md");

    await expect(writeTextFileSafe(target, "hello")).resolves.toMatchObject({
      status: "created"
    });

    expect(await readFile(target, "utf8")).toBe("hello");
  });

  it("checks write permission instead of only existence", async () => {
    const repoRoot = await createTempRepo();
    const target = join(repoRoot, ".agentflight");
    await ensureDir(target);
    await chmod(target, 0o555);

    try {
      await expect(isPathWritable(target)).resolves.toBe(false);
    } finally {
      await chmod(target, 0o755);
    }
  });

  it("keeps JSON readable while overwrite writes are in flight", async () => {
    const repoRoot = await createTempRepo();
    const target = join(repoRoot, ".agentflight", "current", "session.json");

    await writeJsonFileSafe(target, { version: 0, payload: "a".repeat(512_000) });

    let reading = true;
    const parseErrors: string[] = [];
    const reader = (async () => {
      while (reading) {
        try {
          await readJsonFile(target);
        } catch (error) {
          parseErrors.push(error instanceof Error ? error.message : String(error));
        }
      }
    })();

    for (let index = 1; index <= 40; index += 1) {
      await writeJsonFileSafe(
        target,
        { version: index, payload: String(index % 10).repeat(1_500_000) },
        { overwrite: true }
      );
    }

    reading = false;
    await reader;

    expect(parseErrors).toEqual([]);
  });

  it("recovers stale locks left behind by a dead PID (AF-03)", async () => {
    const repoRoot = await createTempRepo();
    const lockPath = join(repoRoot, ".agentflight", "sessions", "stale.lock");
    await ensureDir(join(repoRoot, ".agentflight", "sessions"));
    // PID 999999 is not a running process (ESRCH)
    await writeFile(lockPath, "999999\n", "utf8");

    const ran = await withFileLock(
      lockPath,
      async () => {
        return "recovered";
      },
      { timeoutMs: 1000, pollMs: 10 }
    );

    expect(ran).toBe("recovered");
    await expect(pathExists(lockPath)).resolves.toBe(false);
  });

  it("times out cleanly on a dangling symlink lock instead of looping forever", async () => {
    const repoRoot = await createTempRepo();
    const lockPath = join(repoRoot, ".agentflight", "sessions", "dangling.lock");
    const targetPath = join(repoRoot, ".agentflight", "sessions", "missing-target");
    await ensureDir(join(repoRoot, ".agentflight", "sessions"));
    await symlink(targetPath, lockPath);

    const startedAt = Date.now();
    await expect(
      withFileLock(lockPath, async () => "should-not-run", { timeoutMs: 80, pollMs: 10 })
    ).rejects.toThrow("Timed out waiting for AgentFlight local file lock.");
    expect(Date.now() - startedAt).toBeLessThan(1000);

    const stats = await lstat(lockPath);
    expect(stats.isSymbolicLink()).toBe(true);
  });

  it("does not follow or remove a symlink lock pointing to a dead-PID file", async () => {
    const repoRoot = await createTempRepo();
    const lockPath = join(repoRoot, ".agentflight", "sessions", "symlink.lock");
    const targetPath = join(repoRoot, ".agentflight", "sessions", "target-file");
    await ensureDir(join(repoRoot, ".agentflight", "sessions"));
    await writeFile(targetPath, "999999\n", "utf8");
    await symlink(targetPath, lockPath);

    await expect(
      withFileLock(lockPath, async () => "should-not-run", { timeoutMs: 80, pollMs: 10 })
    ).rejects.toThrow("Timed out waiting for AgentFlight local file lock.");

    const stats = await lstat(lockPath);
    expect(stats.isSymbolicLink()).toBe(true);
    expect(await readFile(targetPath, "utf8")).toBe("999999\n");
  });

  it("does not remove a lock replaced by another owner or changed to a non-regular entry", async () => {
    const repoRoot = await createTempRepo();
    const sessionsDir = join(repoRoot, ".agentflight", "sessions");
    await ensureDir(sessionsDir);

    // Replaced by another owner
    const replacedLock = join(sessionsDir, "replaced.lock");
    await withFileLock(replacedLock, async () => {
      await writeFile(replacedLock, "other-owner-token\n", "utf8");
    });
    expect(await readFile(replacedLock, "utf8")).toBe("other-owner-token\n");

    // Converted to a directory
    const dirLock = join(sessionsDir, "dir.lock");
    await withFileLock(dirLock, async () => {
      await rm(dirLock, { force: true });
      await ensureDir(dirLock);
    });
    expect((await lstat(dirLock)).isDirectory()).toBe(true);

    // Converted to a symlink
    const symlinkLock = join(sessionsDir, "symlink-release.lock");
    const targetFile = join(sessionsDir, "symlink-release-target");
    await withFileLock(symlinkLock, async () => {
      const token = await readFile(symlinkLock, "utf8");
      await writeFile(targetFile, token, "utf8");
      await rm(symlinkLock, { force: true });
      await symlink(targetFile, symlinkLock);
    });
    expect((await lstat(symlinkLock)).isSymbolicLink()).toBe(true);
    expect(await pathExists(targetFile)).toBe(true);

    // Made unreadable (skip if running as root where mode 0o000 is still readable)
    if (process.getuid?.() !== 0) {
      const unreadableLock = join(sessionsDir, "unreadable.lock");
      try {
        await withFileLock(unreadableLock, async () => {
          await chmod(unreadableLock, 0o000);
        });
        expect(await pathExists(unreadableLock)).toBe(true);
      } finally {
        await chmod(unreadableLock, 0o600).catch(() => undefined);
      }
    }
  });

  it("serializes concurrent withFileLock callers with zero overlap", async () => {
    const repoRoot = await createTempRepo();
    const lockPath = join(repoRoot, ".agentflight", "sessions", "contended.lock");
    await ensureDir(join(repoRoot, ".agentflight", "sessions"));

    let active = 0;
    let maxActive = 0;
    const completed: number[] = [];

    await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        withFileLock(
          lockPath,
          async () => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await new Promise((resolve) => setTimeout(resolve, 15));
            completed.push(index);
            active -= 1;
          },
          { timeoutMs: 2000, pollMs: 5 }
        )
      )
    );

    expect(maxActive).toBe(1);
    expect(completed).toHaveLength(6);
    await expect(pathExists(lockPath)).resolves.toBe(false);
  });

  it("rejects with timeout when a lock is held by a live PID within staleMs", async () => {
    const repoRoot = await createTempRepo();
    const lockPath = join(repoRoot, ".agentflight", "sessions", "active.lock");
    await ensureDir(join(repoRoot, ".agentflight", "sessions"));
    await writeFile(lockPath, `${process.pid}\n`, "utf8");

    await expect(
      withFileLock(lockPath, async () => "should-not-run", {
        timeoutMs: 80,
        pollMs: 10,
        staleMs: 60_000
      })
    ).rejects.toThrow("Timed out waiting for AgentFlight local file lock.");
  });

  it("recovers an expired lock owned by a live PID when age exceeds staleMs", async () => {
    const repoRoot = await createTempRepo();
    const lockPath = join(repoRoot, ".agentflight", "sessions", "expired.lock");
    await ensureDir(join(repoRoot, ".agentflight", "sessions"));
    await writeFile(lockPath, `${process.pid}\n`, "utf8");
    const past = new Date(Date.now() - 5_000);
    await utimes(lockPath, past, past);

    const result = await withFileLock(lockPath, async () => "stale-recovered", {
      timeoutMs: 500,
      pollMs: 10,
      staleMs: 1_000
    });

    expect(result).toBe("stale-recovered");
    await expect(pathExists(lockPath)).resolves.toBe(false);
  });

  it("allows only one concurrent writeTextFileSafe caller to create when overwrite is false", async () => {
    const repoRoot = await createTempRepo();
    const target = join(repoRoot, "race.txt");

    const results = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        writeTextFileSafe(target, `payload-${index}`, { overwrite: false })
      )
    );

    const created = results.filter((entry) => entry.status === "created");
    const skipped = results.filter((entry) => entry.status === "skipped");
    expect(created).toHaveLength(1);
    expect(skipped).toHaveLength(11);

    const winningIndex = results.findIndex((entry) => entry.status === "created");
    expect(await readFile(target, "utf8")).toBe(`payload-${winningIndex}`);
  });

  it("skips a dangling symlink when overwrite is false", async () => {
    const repoRoot = await createTempRepo();
    const target = join(repoRoot, "dangling-write");
    const missing = join(repoRoot, "missing-write-target");
    await symlink(missing, target);

    await expect(writeTextFileSafe(target, "hello", { overwrite: false })).resolves.toEqual({
      path: target,
      status: "skipped"
    });

    expect((await lstat(target)).isSymbolicLink()).toBe(true);
    await expect(pathExists(missing)).resolves.toBe(false);
  });
});
