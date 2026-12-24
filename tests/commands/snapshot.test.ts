import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runSnapshotCommand } from "../../src/commands/snapshot.js";
import { initAgentFlight } from "../../src/core/config.js";
import { runCommand } from "../../src/core/process.js";
import { startSession } from "../../src/core/session.js";
import { createTempRepo } from "../helpers/temp.js";

describe("snapshot command", () => {
  it("requires an active session", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });

    await expect(runSnapshotCommand({ repoRoot })).rejects.toThrow();
  });

  it("records a snapshot event with the supplied note", async () => {
    const repoRoot = await startedRepo();

    const result = await runSnapshotCommand({
      repoRoot,
      note: "Initial implementation completed",
      now: new Date("2026-06-13T12:30:00.000Z"),
      git: {
        branch: "main",
        commit: "abc123",
        dirty: true,
        changedFiles: ["docs/development/verification.md", "docs/roadmap.md"]
      }
    });

    expect(result.output).toContain("Snapshot recorded");
    expect(result.output).toContain("Initial implementation completed");
    expect(result.output).toContain("Risk: low");

    const current = JSON.parse(
      await readFile(join(repoRoot, ".agentflight", "current", "session.json"), "utf8")
    );
    const snapshot = current.events.find(
      (event: { type: string }) => event.type === "snapshot_created"
    );

    expect(snapshot).toMatchObject({
      type: "snapshot_created",
      timestamp: "2026-06-13T12:30:00.000Z",
      title: "Snapshot created",
      message: "Initial implementation completed",
      metadata: {
        git: {
          branch: "main",
          commit: "abc123",
          dirty: true,
          changedFiles: ["docs/development/verification.md", "docs/roadmap.md"]
        },
        risk: {
          level: "low",
          changedFiles: 2
        },
        verification: {
          passed: 0,
          failed: 0,
          readiness: "Not ready for review"
        }
      }
    });
  });

  it("excludes AgentFlight runtime artifacts from snapshot git and risk metadata", async () => {
    const repoRoot = await startedRepo();

    const result = await runSnapshotCommand({
      repoRoot,
      note: "Runtime files should not count",
      now: new Date("2026-06-13T12:45:00.000Z"),
      git: {
        branch: "main",
        commit: "abc123",
        dirty: true,
        changedFiles: [
          ".agentflight/current/session.json",
          ".agentflight/evidence/af-test/verification-1.stdout.txt",
          ".agentflight/reports/af-test-proof.md",
          ".agentflight/sessions/af-test.json",
          ".agentflight/config.json",
          "docs/roadmap.md"
        ]
      }
    });

    expect(result.output).toContain("Changed files: 2");
    expect(result.output).toContain("Risk: medium");

    const current = JSON.parse(
      await readFile(join(repoRoot, ".agentflight", "current", "session.json"), "utf8")
    );
    const snapshot = current.events.find(
      (event: { message?: string }) => event.message === "Runtime files should not count"
    );

    expect(snapshot.metadata.git).toMatchObject({
      dirty: true,
      changedFiles: [".agentflight/config.json", "docs/roadmap.md"]
    });
    expect(snapshot.metadata.risk).toMatchObject({
      level: "medium",
      changedFiles: 2
    });
  });

  it("preserves committed branch changedFiles and Baseframe scope drift on a --base session", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T11:00:00.000Z") });
    await writeFile(join(repoRoot, "README.md"), "base branch\n", "utf8");
    await runGit(repoRoot, ["init", "-b", "main"]);
    await runGit(repoRoot, ["config", "user.email", "agentflight@example.invalid"]);
    await runGit(repoRoot, ["config", "user.name", "AgentFlight Test"]);
    await runGit(repoRoot, [
      "add",
      "README.md",
      ".agentflight/.gitignore",
      ".agentflight/config.json"
    ]);
    await runGit(repoRoot, ["commit", "-m", "Base commit"]);
    const baseCommit = await runGitOutput(repoRoot, ["rev-parse", "--short", "HEAD"]);

    await runGit(repoRoot, ["checkout", "-b", "feat/base-snapshot"]);
    const taskId = "auth-base-snapshot-20260613-01";
    await startSession({
      repoRoot,
      task: "Branch snapshot scope drift",
      baseRef: "main",
      now: new Date("2026-06-13T11:30:00.000Z"),
      git: { branch: "feat/base-snapshot", commit: baseCommit, dirty: false, changedFiles: [] },
      packageManager: "npm",
      verificationCommands: ["npm test"],
      baseframeIntegration: {
        schemaVersion: "1.0",
        taskId,
        expectedScope: {
          allowedPaths: ["src/auth/**"],
          excludedPaths: []
        },
        requiredVerification: [],
        importedReviewFocus: []
      },
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    await mkdir(join(repoRoot, "src", "payments"), { recursive: true });
    await writeFile(join(repoRoot, "src", "payments", "card.ts"), "export const charge = 1;\n");
    await runGit(repoRoot, ["add", "src/payments/card.ts"]);
    await runGit(repoRoot, ["commit", "-m", "Committed branch edit outside allowed scope"]);
    const headCommit = await runGitOutput(repoRoot, ["rev-parse", "--short", "HEAD"]);

    const result = await runSnapshotCommand({
      repoRoot,
      note: "After committed branch edit",
      now: new Date("2026-06-13T12:00:00.000Z")
    });

    expect(result.output).toContain("Changed files: 1");
    expect(result.event.metadata?.git).toMatchObject({
      branch: "feat/base-snapshot",
      commit: headCommit,
      dirty: true,
      changedFiles: ["src/payments/card.ts"]
    });

    const baseframeResult = JSON.parse(
      await readFile(
        join(repoRoot, ".baseframe", "evidence", taskId, "agentflight-result.json"),
        "utf8"
      )
    );
    expect(baseframeResult.scopeDrift).toEqual([
      { path: "src/payments/card.ts", reason: "outside-allowed-scope" }
    ]);
  });
});

async function runGit(repoRoot: string, args: string[]): Promise<void> {
  const result = await runCommand("git", args, { cwd: repoRoot, timeoutMs: 10_000 });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
}

async function runGitOutput(repoRoot: string, args: string[]): Promise<string> {
  const result = await runCommand("git", args, { cwd: repoRoot, timeoutMs: 10_000 });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

async function startedRepo(): Promise<string> {
  const repoRoot = await createTempRepo();
  await initAgentFlight({ repoRoot, now: new Date("2026-06-13T11:00:00.000Z") });
  await startSession({
    repoRoot,
    task: "Capture snapshots",
    now: new Date("2026-06-13T11:30:00.000Z"),
    git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
    packageManager: "npm",
    verificationCommands: ["npm test"],
    tools: {
      projscan: { available: true, warnings: [] },
      agentloopkit: { available: true, warnings: [] }
    }
  });
  return repoRoot;
}
