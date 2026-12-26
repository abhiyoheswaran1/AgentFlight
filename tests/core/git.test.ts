import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getGitInfo, listChangedFiles, parseGitStatusFiles } from "../../src/core/git.js";
import { runCommand, type CommandRunner } from "../../src/core/process.js";
import { createTempRepo } from "../helpers/temp.js";

describe("git status parsing", () => {
  it("preserves filenames from porcelain status output", () => {
    expect(parseGitStatusFiles("?? README.md\n M src/cli.ts\nR  old.ts -> new.ts\n")).toEqual([
      "README.md",
      "src/cli.ts",
      "new.ts"
    ]);
  });

  it("handles arrows in non-rename paths, preserves trailing spaces, and unquotes C-escaped porcelain paths", () => {
    const output = [
      " M docs/a -> b.md",
      " M src/trailing space.ts ",
      " M src/ leading space.ts",
      ' M "src/caf\\303\\251.ts"',
      'R  "old -> name.ts" -> "new caf\\303\\251.ts"',
      'C  src/orig.ts -> "src/with \\"quotes\\" and \\\\slash.ts"',
      " M docs/crlf.md\r"
    ].join("\n");

    expect(parseGitStatusFiles(output)).toEqual([
      "docs/a -> b.md",
      "src/trailing space.ts ",
      "src/ leading space.ts",
      "src/café.ts",
      "new café.ts",
      'src/with "quotes" and \\slash.ts',
      "docs/crlf.md"
    ]);
  });

  it("filters AgentFlight runtime paths from changed files while keeping config and user files", async () => {
    const run: CommandRunner = async () => ({
      exitCode: 0,
      stdout: [
        "?? .agentflight/current/session.json",
        "?? .agentflight/evidence/af-test/verification-1.stdout.txt",
        "?? .agentflight/reports/af-test-proof.md",
        "?? .agentflight/sessions/af-test.json",
        "?? .agentflight/config.json",
        " M src/auth/reset.ts"
      ].join("\n"),
      stderr: ""
    });

    await expect(listChangedFiles("/repo", run)).resolves.toEqual([
      ".agentflight/config.json",
      "src/auth/reset.ts"
    ]);
  });

  it("filters AgentLoopKit evidence paths from changed files while keeping contracts visible", async () => {
    const run: CommandRunner = async () => ({
      exitCode: 0,
      stdout: [
        " M .agentloop/state.json",
        "?? .agentloop/reports/2026-06-19-verification-report.md",
        "?? .agentloop/handoffs/2026-06-19-pr-summary.md",
        "?? .agentloop/runs/2026-06-19-handoff/metadata.json",
        "?? .agentloop/tasks/2026-06-19-implementation.md",
        "?? .agentloop/policies/security.md",
        " M src/auth/reset.ts"
      ].join("\n"),
      stderr: ""
    });

    await expect(listChangedFiles("/repo", run)).resolves.toEqual([
      ".agentloop/tasks/2026-06-19-implementation.md",
      ".agentloop/policies/security.md",
      "src/auth/reset.ts"
    ]);
  });

  it("throws an actionable error when git status cannot list changed files", async () => {
    const run: CommandRunner = async () => ({
      exitCode: 128,
      stdout: "",
      stderr: "fatal: not a git repository"
    });

    await expect(listChangedFiles("/repo", run)).rejects.toThrow(
      "Unable to inspect changed files with git status"
    );
    await expect(listChangedFiles("/repo", run)).rejects.toThrow("fatal: not a git repository");
  });

  it("treats a repo with only AgentFlight runtime artifacts as clean for session analysis", async () => {
    const run: CommandRunner = async (command, args) => {
      if (args.includes("branch")) {
        return { exitCode: 0, stdout: "main\n", stderr: "" };
      }
      if (args.includes("rev-parse")) {
        return { exitCode: 0, stdout: "abc123\n", stderr: "" };
      }
      return {
        exitCode: 0,
        stdout: [
          "?? .agentflight/current/session.json",
          "?? .agentflight/evidence/af-test/verification-1.stdout.txt",
          "?? .agentflight/reports/af-test-proof.md",
          "?? .agentflight/sessions/af-test.json"
        ].join("\n"),
        stderr: ""
      };
    };

    await expect(getGitInfo("/repo", run)).resolves.toMatchObject({
      branch: "main",
      commit: "abc123",
      dirty: false,
      changedFiles: []
    });
  });

  it("parses NUL-delimited -z porcelain status with spaces, renames, copies, and non-ASCII paths", () => {
    const zOutput = [
      "?? file with spaces.ts",
      "R  src/new café.ts",
      "src/old name.ts",
      "C  src/copied file.ts",
      "src/original file.ts",
      ' M src/quoted "name".ts',
      ""
    ].join("\0");

    expect(parseGitStatusFiles(zOutput)).toEqual([
      "file with spaces.ts",
      "src/new café.ts",
      "src/copied file.ts",
      'src/quoted "name".ts'
    ]);
  });

  it("inspects real git repos with spaces, renames, non-ASCII filenames, and --base diffs", async () => {
    const repoRoot = await createTempRepo();
    const git = async (args: string[]) => {
      const result = await runCommand("git", args, { cwd: repoRoot, timeoutMs: 30_000 });
      if (result.exitCode !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
      }
    };

    await git(["init"]);
    await git(["config", "user.email", "agentflight@example.invalid"]);
    await git(["config", "user.name", "AgentFlight Test"]);
    await writeFile(join(repoRoot, "base.txt"), "base\n");
    await writeFile(join(repoRoot, "old name.txt"), "old\n");
    await git(["add", "."]);
    await git(["commit", "-m", "Initial commit"]);
    await git(["branch", "-M", "main"]);
    await git(["checkout", "-b", "feature/pr-gate"]);

    await writeFile(join(repoRoot, "committed feature.ts"), "export const ok = true;\n");
    await git(["add", "committed feature.ts"]);
    await git(["commit", "-m", "Add committed change"]);

    // Clean worktree: default listChangedFiles is empty, but baseRef sees the committed file.
    await expect(listChangedFiles(repoRoot)).resolves.toEqual([]);
    await expect(listChangedFiles(repoRoot, { baseRef: "main" })).resolves.toEqual([
      "committed feature.ts"
    ]);

    // Add working-tree rename + non-ASCII + space filename.
    await git(["mv", "old name.txt", "new café.txt"]);
    await writeFile(join(repoRoot, "untracked space file.txt"), "hello\n");

    const workingTree = await listChangedFiles(repoRoot);
    expect(workingTree).toContain("new café.txt");
    expect(workingTree).toContain("untracked space file.txt");
    expect(workingTree).not.toContain("old name.txt");

    const combined = await listChangedFiles(repoRoot, { baseRef: "main" });
    expect(combined).toEqual(
      expect.arrayContaining(["committed feature.ts", "new café.txt", "untracked space file.txt"])
    );

    await expect(listChangedFiles(repoRoot, { baseRef: "--exec=evil" })).rejects.toThrow(
      "Invalid git base ref"
    );

    // Ensure a tracked file named like the revision range does not cause git diff ambiguity.
    await writeFile(join(repoRoot, "main...HEAD"), "ambiguous filename\n");
    await git(["add", "main...HEAD"]);
    await git(["commit", "-m", "Add file matching baseRef...HEAD"]);

    await expect(listChangedFiles(repoRoot, { baseRef: "main" })).resolves.toEqual(
      expect.arrayContaining([
        "committed feature.ts",
        "main...HEAD",
        "new café.txt",
        "untracked space file.txt"
      ])
    );
  });
});
