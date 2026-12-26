import { constants } from "node:fs";
import { access, link, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";

export type SafeWriteStatus = "created" | "overwritten" | "skipped";

export interface SafeWriteResult {
  path: string;
  status: SafeWriteStatus;
}

export interface SafeWriteOptions {
  overwrite?: boolean;
}

export interface FileLockOptions {
  timeoutMs?: number;
  pollMs?: number;
  staleMs?: number;
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

export async function isPathWritable(path: string): Promise<boolean> {
  try {
    await access(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export async function ensureDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

export async function readJsonFile<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

export async function writeJsonFileSafe(
  path: string,
  value: unknown,
  options: SafeWriteOptions = {}
): Promise<SafeWriteResult> {
  return writeTextFileSafe(path, `${JSON.stringify(value, null, 2)}\n`, options);
}

export async function writeTextFileSafe(
  path: string,
  value: string,
  options: SafeWriteOptions = {}
): Promise<SafeWriteResult> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });

  const exists = await entryExists(path);
  if (exists && options.overwrite !== true) {
    return { path, status: "skipped" };
  }

  const tempPath = join(directory, `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
  if (options.overwrite !== true) {
    try {
      await writeFile(tempPath, value, "utf8");
      await link(tempPath, path);
      return { path, status: "created" };
    } catch (error) {
      if (isNodeError(error) && error.code === "EEXIST") {
        return { path, status: "skipped" };
      }
      if (isLinkUnsupportedError(error)) {
        const created = await tryWriteTextFileExclusive(path, value);
        return { path, status: created ? "created" : "skipped" };
      }
      throw error;
    } finally {
      await rm(tempPath, { force: true }).catch(() => undefined);
    }
  }

  try {
    await writeFile(tempPath, value, "utf8");
    await rename(tempPath, path);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }

  return { path, status: exists ? "overwritten" : "created" };
}

export async function tryWriteTextFileExclusive(path: string, value: string): Promise<boolean> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });

  try {
    await writeFile(path, value, { encoding: "utf8", flag: "wx" });
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") return false;
    throw error;
  }
}

const DEFAULT_STALE_LOCK_MS = 60_000;

export async function withFileLock<T>(
  lockPath: string,
  callback: () => Promise<T>,
  options: FileLockOptions = {}
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const pollMs = options.pollMs ?? 10;
  const staleMs = options.staleMs ?? DEFAULT_STALE_LOCK_MS;
  const startedAt = Date.now();
  const lockToken = `${process.pid} ${randomUUID()}\n`;

  while (!(await tryWriteTextFileExclusive(lockPath, lockToken))) {
    const recovered = await tryRecoverStaleLock(lockPath, staleMs);

    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error("Timed out waiting for AgentFlight local file lock.");
    }

    if (recovered) {
      await sleep(Math.min(pollMs, 1));
      continue;
    }

    await sleep(pollMs);
  }

  try {
    return await callback();
  } finally {
    await releaseOwnedLock(lockPath, lockToken);
  }
}

async function tryRecoverStaleLock(lockPath: string, staleMs: number): Promise<boolean> {
  let stats;
  try {
    stats = await lstat(lockPath);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return true;
    return false;
  }

  if (stats.isSymbolicLink() || !stats.isFile()) {
    return false;
  }

  let content: string;
  try {
    content = await readFile(lockPath, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return true;
    return false;
  }

  const pid = parseLockPid(content);
  const ageMs = Date.now() - stats.mtimeMs;
  const isStaleByAge = ageMs >= staleMs;
  const isStaleByPid = pid !== null && isProcessDead(pid);

  if (!isStaleByAge && !isStaleByPid) {
    return false;
  }

  // Re-verify lock identity right before moving it aside so we do not clobber a freshly acquired lock.
  try {
    const currentStats = await lstat(lockPath);
    if (
      currentStats.isSymbolicLink() ||
      !currentStats.isFile() ||
      currentStats.ino !== stats.ino ||
      currentStats.mtimeMs !== stats.mtimeMs
    ) {
      return false;
    }
    const stalePath = join(
      dirname(lockPath),
      `.${basename(lockPath)}.stale.${process.pid}.${randomUUID()}`
    );
    await rename(lockPath, stalePath);
    await rm(stalePath, { force: true });
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return true;
    return false;
  }
}

async function releaseOwnedLock(lockPath: string, lockToken: string): Promise<void> {
  try {
    const stats = await lstat(lockPath);
    if (!stats.isFile()) return;
    const current = await readFile(lockPath, "utf8");
    if (current !== lockToken) return;
    await rm(lockPath, { force: true });
  } catch {
    return;
  }
}

function parseLockPid(content: string): number | null {
  const match = /^\s*(\d+)\b/.exec(content);
  if (!match?.[1]) return null;
  const pid = Number(match[1]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function isProcessDead(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return isNodeError(error) && error.code === "ESRCH";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function entryExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

function isLinkUnsupportedError(error: unknown): boolean {
  return (
    isNodeError(error) &&
    (error.code === "EXDEV" || error.code === "EPERM" || error.code === "ENOTSUP")
  );
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}
