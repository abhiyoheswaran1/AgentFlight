import { join } from "node:path";
import type { CommandRunner } from "./process.js";
import { runCommand } from "./process.js";
import type { GitInfo } from "../types/index.js";
import { filterBuiltInRuntimePaths } from "./changed-files.js";
import { pathExists } from "./fs-safe.js";

export async function getRepositoryRoot(
  cwd: string,
  run: CommandRunner = runCommand
): Promise<string> {
  const result = await run("git", ["rev-parse", "--show-toplevel"], { cwd, timeoutMs: 10_000 });
  return result.exitCode === 0 && result.stdout.trim() ? result.stdout.trim() : cwd;
}

export async function getCurrentGitCommit(
  repoRoot: string,
  run: CommandRunner = runCommand
): Promise<string | null> {
  if (!(await pathExists(join(repoRoot, ".git")))) {
    return null;
  }
  const result = await run("git", ["rev-parse", "--short", "HEAD"], {
    cwd: repoRoot,
    timeoutMs: 10_000
  });
  return result.exitCode === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

export function normalizeGitBaseRef(baseRef: string): string {
  const trimmed = baseRef.trim();
  if (!trimmed || trimmed.startsWith("-") || /[\s\0]/.test(trimmed)) {
    throw new Error(`Invalid git base ref: "${baseRef}".`);
  }
  return trimmed;
}

export interface ListChangedFilesOptions {
  baseRef?: string | undefined;
  run?: CommandRunner | undefined;
}

export async function getGitInfo(
  repoRoot: string,
  run: CommandRunner = runCommand
): Promise<GitInfo> {
  const [branch, commit, status] = await Promise.all([
    run("git", ["branch", "--show-current"], { cwd: repoRoot, timeoutMs: 10_000 }),
    run("git", ["rev-parse", "--short", "HEAD"], { cwd: repoRoot, timeoutMs: 10_000 }),
    run("git", ["status", "--porcelain", "-uall", "-z"], { cwd: repoRoot, timeoutMs: 10_000 })
  ]);

  const changedFiles =
    status.exitCode === 0 ? filterBuiltInRuntimePaths(parseGitStatusFiles(status.stdout)) : [];

  return {
    branch: branch.exitCode === 0 && branch.stdout.trim() ? branch.stdout.trim() : null,
    commit: commit.exitCode === 0 && commit.stdout.trim() ? commit.stdout.trim() : null,
    dirty: changedFiles.length > 0,
    changedFiles
  };
}

export async function listChangedFiles(
  repoRoot: string,
  optionsOrRun?: CommandRunner | ListChangedFilesOptions
): Promise<string[]> {
  const run = typeof optionsOrRun === "function" ? optionsOrRun : (optionsOrRun?.run ?? runCommand);
  const baseRef = typeof optionsOrRun === "function" ? undefined : optionsOrRun?.baseRef;

  const statusResult = await run("git", ["status", "--porcelain", "-uall", "-z"], {
    cwd: repoRoot,
    timeoutMs: 10_000
  });
  if (statusResult.exitCode !== 0) {
    throw new Error(
      `Unable to inspect changed files with git status: ${formatGitFailure(statusResult, "git status")}`
    );
  }
  const workingTreeFiles = parseGitStatusFiles(statusResult.stdout);

  if (baseRef === undefined) {
    return filterBuiltInRuntimePaths(workingTreeFiles);
  }

  const normalizedBaseRef = normalizeGitBaseRef(baseRef);
  const diffResult = await run(
    "git",
    ["diff", "--name-only", "-z", `${normalizedBaseRef}...HEAD`, "--"],
    {
      cwd: repoRoot,
      timeoutMs: 10_000
    }
  );
  if (diffResult.exitCode !== 0) {
    throw new Error(
      `Unable to inspect changed files against base ref "${normalizedBaseRef}" with git diff: ${formatGitFailure(diffResult, "git diff")}`
    );
  }
  const committedFiles = parseGitDiffFiles(diffResult.stdout);
  return filterBuiltInRuntimePaths(uniquePreserveOrder([...committedFiles, ...workingTreeFiles]));
}

const gitSimpleEscapeBytes: Record<string, number> = {
  a: 0x07,
  b: 0x08,
  t: 0x09,
  n: 0x0a,
  v: 0x0b,
  f: 0x0c,
  r: 0x0d,
  '"': 0x22,
  "\\": 0x5c
};

export function parseGitStatusFiles(output: string): string[] {
  if (output.includes("\0")) {
    return parseGitStatusZFiles(output);
  }
  return output
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.trim().length > 0 && line.length >= 4)
    .map((line) => {
      const status = line.slice(0, 2);
      const pathPart = line.slice(3);
      return parseGitPorcelainPath(pathPart, status.includes("R") || status.includes("C"));
    })
    .filter(Boolean);
}

function parseGitPorcelainPath(rawPath: string, isRenameOrCopy: boolean): string {
  if (!isRenameOrCopy) {
    return unquoteGitPath(rawPath);
  }

  if (rawPath.startsWith('"')) {
    const endQuoteIndex = findClosingGitQuote(rawPath);
    if (endQuoteIndex !== -1 && rawPath.startsWith(" -> ", endQuoteIndex + 1)) {
      return unquoteGitPath(rawPath.slice(endQuoteIndex + 5));
    }
    return unquoteGitPath(rawPath);
  }

  const arrowIndex = rawPath.indexOf(" -> ");
  if (arrowIndex !== -1) {
    return unquoteGitPath(rawPath.slice(arrowIndex + 4));
  }

  return unquoteGitPath(rawPath);
}

function findClosingGitQuote(value: string): number {
  for (let index = 1; index < value.length; index += 1) {
    const char = value[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === '"') {
      return index;
    }
  }
  return -1;
}

function unquoteGitPath(value: string): string {
  if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) {
    return value;
  }

  const inner = value.slice(1, -1);
  const bytes: number[] = [];

  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index]!;
    if (char === "\\" && index + 1 < inner.length) {
      const next = inner[index + 1]!;
      const octal = inner.slice(index + 1, index + 4);
      if (/^[0-7]{3}$/.test(octal)) {
        bytes.push(Number.parseInt(octal, 8));
        index += 3;
        continue;
      }

      const escapedByte = gitSimpleEscapeBytes[next];
      if (escapedByte !== undefined) {
        bytes.push(escapedByte);
        index += 1;
        continue;
      }

      bytes.push(...Buffer.from(next, "utf8"));
      index += 1;
      continue;
    }

    bytes.push(...Buffer.from(char, "utf8"));
  }

  return Buffer.from(bytes).toString("utf8");
}

function parseGitStatusZFiles(output: string): string[] {
  const entries = output.split("\0");
  const files: string[] = [];

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry || entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const pathPart = entry.slice(3);
    if (pathPart) files.push(pathPart);
    if (status.includes("R") || status.includes("C")) {
      index += 1;
    }
  }

  return files;
}

function parseGitDiffFiles(output: string): string[] {
  if (output.includes("\0")) {
    return output.split("\0").filter(Boolean);
  }
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function uniquePreserveOrder(files: string[]): string[] {
  return [...new Set(files)];
}

function formatGitFailure(result: { stdout: string; stderr: string }, commandName: string): string {
  return (result.stderr || result.stdout || `${commandName} exited without output`).trim();
}
