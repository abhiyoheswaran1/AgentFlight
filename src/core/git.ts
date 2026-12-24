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
    ["diff", "--name-only", "-z", `${normalizedBaseRef}...HEAD`],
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

export function parseGitStatusFiles(output: string): string[] {
  if (output.includes("\0")) {
    return parseGitStatusZFiles(output);
  }
  return output
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const pathPart = line.slice(3).trim();
      const renameMatch = /.+ -> (.+)$/.exec(pathPart);
      if (renameMatch?.[1]) return renameMatch[1];
      return pathPart;
    })
    .filter(Boolean);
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
