import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createTempRepo } from "../helpers/temp.js";
import * as gitModule from "../../src/core/git.js";
import * as proofSnapshotModule from "../../src/core/proof-snapshot.js";

vi.mock("../../src/core/git.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/core/git.js")>();
  return {
    ...actual,
    listChangedFiles: vi.fn(actual.listChangedFiles)
  };
});
vi.mock("../../src/core/proof-snapshot.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/core/proof-snapshot.js")>();
  return {
    ...actual,
    buildProofSnapshot: vi.fn(actual.buildProofSnapshot)
  };
});
import { refreshBaseframeResultIfPresent } from "../../src/commands/baseframe-result.js";
import { runFinalizeCommand } from "../../src/commands/finalize.js";
import { runHandoffCommand } from "../../src/commands/handoff.js";
import { runInitCommand } from "../../src/commands/init.js";
import { runReportCommand } from "../../src/commands/report.js";
import { runReplayCommand } from "../../src/commands/replay.js";
import { runResumeCommand } from "../../src/commands/resume.js";
import { runStartCommand } from "../../src/commands/start.js";
import { runStatusCommand } from "../../src/commands/status.js";
import { runVerifyCommand } from "../../src/commands/verify.js";
import { runCommand } from "../../src/core/process.js";
import type {
  AgentFlightSession,
  AgentLoopKitTaskContractV1,
  ProjScanAssessmentV1
} from "../../src/types/index.js";

const taskId = "auth-password-reset-20260626-01";

describe("Baseframe command workflow", () => {
  it("starts from an AgentLoopKit task contract and persists integration context", async () => {
    const repoRoot = await createBaseframeCommandRepo();

    const start = await runStartCommand({
      repoRoot,
      fromTask: `.baseframe/evidence/${taskId}/agentloopkit-task.json`,
      now: new Date("2026-06-26T10:00:00.000Z"),
      git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, version: "4.5.0", warnings: [] },
        agentloopkit: { available: true, version: "0.35.2", warnings: [] }
      }
    });

    expect(start.output).toContain("AgentFlight started");
    expect(start.output).toContain("Task:\nImplement password reset");
    expect(start.output).toContain("Baseframe task:");
    expect(start.output).toContain(taskId);
    expect(start.output).toContain("agentflight verify -- npm run build");

    const session = JSON.parse(
      await readFile(join(repoRoot, ".agentflight", "current", "session.json"), "utf8")
    ) as AgentFlightSession;
    expect(session.baseframeIntegration).toMatchObject({
      schemaVersion: "1.0",
      taskId,
      expectedScope: {
        allowedPaths: ["src/auth/**", "tests/auth/**"],
        excludedPaths: ["package.json", "package-lock.json"]
      }
    });
    expect(session.verificationCommands).toEqual([
      "npm run typecheck",
      "npm test -- auth",
      "npm run build"
    ]);
  });

  it("preserves older start sessions without integration context", async () => {
    const repoRoot = await createBaseframeCommandRepo();

    await runStartCommand({
      repoRoot,
      task: "Standalone AgentFlight task",
      now: new Date("2026-06-26T10:00:00.000Z"),
      git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    const status = await runStatusCommand({
      repoRoot,
      changedFiles: ["README.md"],
      now: new Date("2026-06-26T10:05:00.000Z")
    });
    expect(status.output).toContain("AgentFlight status");
    expect(status.output).not.toContain("Repository Assessment");
  });

  it("refreshes Baseframe result after report generation and shows renderer sections", async () => {
    const repoRoot = await createStartedBaseframeRepo();

    const report = await runReportCommand({
      repoRoot,
      changedFiles: ["src/auth/reset.ts", "src/payments/card.ts"],
      now: new Date("2026-06-26T10:30:00.000Z")
    });
    const reportMarkdown = await readFile(report.reportPath, "utf8");
    expect(reportMarkdown).toContain("## Repository Assessment");
    expect(reportMarkdown).toContain("## Task Contract");
    expect(reportMarkdown).toContain("## Scope Adherence");
    expect(reportMarkdown).toContain("## Verification Gates");
    expect(reportMarkdown).toContain("## Review Focus");
    expect(reportMarkdown).toContain("## Proof Gaps");
    expect(reportMarkdown).toContain("## Readiness");
    expect(reportMarkdown).toContain("## Next Action");
    await expect(
      readFile(join(repoRoot, ".baseframe", "evidence", taskId, "agentflight-result.json"), "utf8")
    ).resolves.toContain('"kind": "agentflight-result"');

    const replay = await runReplayCommand({
      repoRoot,
      changedFiles: ["src/auth/reset.ts", "src/payments/card.ts"],
      now: new Date("2026-06-26T10:31:00.000Z")
    });
    const replayHtml = await readFile(replay.replayPath, "utf8");
    expect(replayHtml).toContain("Repository Assessment");
    expect(replayHtml).toContain("Verification Gates");
    expect(replayHtml).toContain("Scope Adherence");

    const resume = await runResumeCommand({
      repoRoot,
      changedFiles: ["src/auth/reset.ts", "src/payments/card.ts"],
      now: new Date("2026-06-26T10:32:00.000Z")
    });
    expect(resume.output).toContain("## Repository Assessment");
    expect(resume.output).toContain("## Verification Gates");
    expect(resume.output).toContain("## Next Action");

    const mergedResult = JSON.parse(
      await readFile(
        join(repoRoot, ".baseframe", "evidence", taskId, "agentflight-result.json"),
        "utf8"
      )
    );
    expect(mergedResult.artifacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "report" }),
        expect.objectContaining({ kind: "replay" }),
        expect.objectContaining({ kind: "resume" })
      ])
    );
  });

  it("keeps status read-only without writing or wiping agentflight-result.json artifacts", async () => {
    const repoRoot = await createStartedBaseframeRepo();
    const resultFile = join(repoRoot, ".baseframe", "evidence", taskId, "agentflight-result.json");

    await runStatusCommand({
      repoRoot,
      changedFiles: ["src/auth/reset.ts"],
      now: new Date("2026-06-26T10:05:00.000Z")
    });
    await expect(readFile(resultFile, "utf8")).rejects.toThrow();

    await runFinalizeCommand({
      repoRoot,
      changedFiles: ["src/auth/reset.ts"],
      now: new Date("2026-06-26T10:15:00.000Z")
    });
    const beforeStatus = await readFile(resultFile, "utf8");
    const parsedBefore = JSON.parse(beforeStatus);
    expect(parsedBefore.artifacts).toHaveLength(3);

    await runStatusCommand({
      repoRoot,
      changedFiles: ["src/auth/reset.ts"],
      now: new Date("2026-06-26T10:20:00.000Z")
    });
    const afterStatus = await readFile(resultFile, "utf8");
    expect(afterStatus).toBe(beforeStatus);
  });

  it("exits 1 from handoff when Baseframe readiness is not ready_for_review", async () => {
    const repoRoot = await createStartedBaseframeRepo();
    const handoff = await runHandoffCommand({
      repoRoot,
      changedFiles: ["docs/password-reset.md"],
      now: new Date("2026-06-26T10:15:00.000Z")
    });
    expect(handoff.exitCode).toBe(1);
    expect(handoff.output).toContain("Fix before sharing:");
    expect(handoff.output).toContain("Open first: report .agentflight/reports/");
    expect(handoff.output).not.toContain("Open first: handoff");
    expect(handoff.output).not.toContain("Share the local handoff packet for scoped review");
    expect(handoff.output).toContain("needs_verification");
  });

  it("refuses to record an accepted review receipt via handoff --accept when Baseframe readiness is not ready_for_review (AF-06)", async () => {
    const repoRoot = await createStartedBaseframeRepo();
    const handoff = await runHandoffCommand({
      repoRoot,
      changedFiles: ["docs/password-reset.md"],
      accept: true,
      now: new Date("2026-06-26T10:15:00.000Z")
    });

    expect(handoff.exitCode).toBe(1);
    expect(handoff.output).toContain("Review receipt not recorded:");
    expect(handoff.output).toContain("current Baseframe readiness is needs_verification");

    const session = JSON.parse(
      await readFile(join(repoRoot, ".agentflight", "current", "session.json"), "utf8")
    ) as AgentFlightSession;
    expect(session.reviewReceipts ?? []).toHaveLength(0);
  });

  it("finalizes the Baseframe result, writes workflow manifest, and prints AgentLoopKit reconciliation", async () => {
    const repoRoot = await createStartedBaseframeRepo();
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "run", "typecheck"],
      now: clock("2026-06-26T10:10:00.000Z"),
      commandRunner: async () => ({ stdout: "ok\n", stderr: "", exitCode: 0 })
    });
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "test", "--", "auth"],
      now: clock("2026-06-26T10:11:00.000Z"),
      commandRunner: async () => ({ stdout: "fail\n", stderr: "", exitCode: 1 })
    });

    const finalize = await runFinalizeCommand({
      repoRoot,
      changedFiles: ["src/auth/reset.ts", "src/payments/card.ts", "package.json"],
      now: new Date("2026-06-26T10:40:00.000Z")
    });

    expect(finalize.output).toContain("AgentFlight result written:");
    expect(finalize.output).toContain(`.baseframe/evidence/${taskId}/agentflight-result.json`);
    expect(finalize.output).toContain("agentloopkit check-gates");
    expect(finalize.output).toContain(`--baseframe-task-id ${taskId}`);
    expect(finalize.output).toContain(
      `--from-agentflight .baseframe/evidence/${taskId}/agentflight-result.json`
    );

    const result = JSON.parse(
      await readFile(
        join(repoRoot, ".baseframe", "evidence", taskId, "agentflight-result.json"),
        "utf8"
      )
    );
    expect(result.readiness).toBe("blocked_by_failed_verification");
    expect(result.gates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ gateId: "typecheck", status: "passed" }),
        expect.objectContaining({ gateId: "auth-tests", status: "failed" }),
        expect.objectContaining({ gateId: "build", status: "missing" })
      ])
    );
    expect(result.scopeDrift).toEqual(
      expect.arrayContaining([
        { path: "package.json", reason: "inside-excluded-scope" },
        { path: "src/payments/card.ts", reason: "outside-allowed-scope" }
      ])
    );

    const manifest = JSON.parse(
      await readFile(join(repoRoot, ".baseframe", "agent-workflow.json"), "utf8")
    );
    expect(manifest.schemaVersion).toBe("1.0");
    expect(manifest.taskId).toBe(taskId);
    expect(manifest.intent).toBe("Implement password reset");
    expect(manifest.createdAt).toBe("2026-06-26T09:00:00.000Z");
    expect(manifest.updatedAt).toBe("2026-06-26T10:40:00.000Z");
    expect(manifest.tools.projscan.status).toBe("completed");
    expect(manifest.tools.agentloopkit.status).toBe("active");
    expect(manifest.tools.agentflight).toMatchObject({
      status: "completed",
      resultPath: `.baseframe/evidence/${taskId}/agentflight-result.json`
    });
    expect(manifest.agentflight).toBeUndefined();
  });

  it("runs an end-to-end Baseframe fixture flow without runtime dependencies on sibling packages", async () => {
    const repoRoot = await createStartedBaseframeRepo();
    await writeFile(join(repoRoot, "src-auth-reset.marker"), "changed\n");

    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "run", "typecheck"],
      now: clock("2026-06-26T11:10:00.000Z"),
      commandRunner: async () => ({ stdout: "typecheck ok\n", stderr: "", exitCode: 0 })
    });
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "test", "--", "auth"],
      now: clock("2026-06-26T11:11:00.000Z"),
      commandRunner: async () => ({ stdout: "auth failed\n", stderr: "", exitCode: 1 })
    });

    await runFinalizeCommand({
      repoRoot,
      changedFiles: ["src/auth/reset.ts", "docs/password-reset.md"],
      now: new Date("2026-06-26T11:20:00.000Z")
    });

    const result = JSON.parse(
      await readFile(
        join(repoRoot, ".baseframe", "evidence", taskId, "agentflight-result.json"),
        "utf8"
      )
    );
    expect(result.schemaVersion).toBe("1.0");
    expect(result.kind).toBe("agentflight-result");
    expect(result.producer.name).toBe("agentflight");
    expect(result.taskId).toBe(taskId);
    expect(result.changedFiles).toEqual(["docs/password-reset.md", "src/auth/reset.ts"]);
    expect(result.scopeDrift).toEqual([
      { path: "docs/password-reset.md", reason: "outside-allowed-scope" }
    ]);
    expect(result.gates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ gateId: "typecheck", status: "passed" }),
        expect.objectContaining({ gateId: "auth-tests", status: "failed" }),
        expect.objectContaining({ gateId: "build", status: "missing" })
      ])
    );
    expect(result.reviewFocus).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "src/auth/reset.ts",
          sources: ["projscan", "agentloopkit", "agentflight"]
        })
      ])
    );
  });

  it("stabilizes changedFiles once across report, replay, resume, and agentflight-result.json in finalize (including baseRef)", async () => {
    const repoRoot = await createTempRepo();
    await mkdir(join(repoRoot, "src", "auth"), { recursive: true });
    await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const v = 1;\n");
    await writeFile(join(repoRoot, "ignored.log"), "initial\n");
    await runInitCommand({
      repoRoot,
      now: new Date("2026-06-26T09:55:00.000Z"),
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const configPath = join(repoRoot, ".agentflight", "config.json");
    const existingConfig = JSON.parse(await readFile(configPath, "utf8")) as Record<
      string,
      unknown
    >;
    await writeFile(
      configPath,
      `${JSON.stringify({ ...existingConfig, changedFileFilters: { ignore: ["*.log"] } }, null, 2)}\n`
    );
    await writeBaseframeFixtures(repoRoot);
    await writeWorkflowManifest(repoRoot);
    await runCommand("git", ["init", "-b", "main"], { cwd: repoRoot, timeoutMs: 30_000 });
    await runCommand("git", ["config", "user.email", "agentflight@example.invalid"], {
      cwd: repoRoot,
      timeoutMs: 30_000
    });
    await runCommand("git", ["config", "user.name", "AgentFlight Test"], {
      cwd: repoRoot,
      timeoutMs: 30_000
    });
    await runCommand("git", ["add", "."], { cwd: repoRoot, timeoutMs: 30_000 });
    await runCommand("git", ["commit", "-m", "Base commit"], {
      cwd: repoRoot,
      timeoutMs: 30_000
    });
    await runCommand("git", ["checkout", "-b", "feature/finalize-base"], {
      cwd: repoRoot,
      timeoutMs: 30_000
    });
    await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const v = 2;\n");
    await writeFile(join(repoRoot, "ignored.log"), "updated\n");
    await runCommand("git", ["add", "."], { cwd: repoRoot, timeoutMs: 30_000 });
    await runCommand("git", ["commit", "-m", "Feature commit"], {
      cwd: repoRoot,
      timeoutMs: 30_000
    });
    await runStartCommand({
      repoRoot,
      fromTask: `.baseframe/evidence/${taskId}/agentloopkit-task.json`,
      now: new Date("2026-06-26T10:00:00.000Z"),
      packageManager: "npm",
      tools: {
        projscan: { available: true, version: "4.5.0", warnings: [] },
        agentloopkit: { available: true, version: "0.35.2", warnings: [] }
      }
    });

    const listChangedFilesSpy = vi.mocked(gitModule.listChangedFiles);
    listChangedFilesSpy.mockClear();

    const finalize = await runFinalizeCommand({
      repoRoot,
      baseRef: "main",
      now: new Date("2026-06-26T10:40:00.000Z")
    });

    expect(listChangedFilesSpy).toHaveBeenCalledTimes(1);
    expect(listChangedFilesSpy).toHaveBeenCalledWith(repoRoot, { baseRef: "main" });

    const session = JSON.parse(
      await readFile(join(repoRoot, ".agentflight", "current", "session.json"), "utf8")
    ) as {
      id: string;
      events: Array<{
        type: string;
        metadata?: { readiness?: { changedFiles?: number } };
      }>;
    };
    const result = JSON.parse(await readFile(finalize.resultPath, "utf8"));
    expect(result.changedFiles).toEqual(["src/auth/reset.ts"]);

    const reportPath = join(repoRoot, ".agentflight", "reports", `${session.id}-proof.md`);
    const replayPath = join(repoRoot, ".agentflight", "reports", `${session.id}-replay.html`);
    const resumePath = join(repoRoot, ".agentflight", "reports", `${session.id}-resume.md`);

    const report = await readFile(reportPath, "utf8");
    const replay = await readFile(replayPath, "utf8");
    const resume = await readFile(resumePath, "utf8");

    expect(report).toContain("src/auth/reset.ts");
    expect(report).not.toContain("ignored.log");
    expect(replay).toContain("src/auth/reset.ts");
    expect(replay).not.toContain("ignored.log");
    expect(resume).toContain("src/auth/reset.ts");
    expect(resume).not.toContain("ignored.log");

    for (const eventType of ["report_generated", "replay_generated"]) {
      const event = session.events.find((item) => item.type === eventType);
      expect(event?.metadata?.readiness?.changedFiles).toBe(1);
    }
  }, 30_000);

  it("filters Baseframe suite evidence files out of changedFiles, reviewFocus, and proof snapshot during refresh", async () => {
    const repoRoot = await createStartedBaseframeRepo();
    await mkdir(join(repoRoot, "src", "auth"), { recursive: true });
    await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const v = 1;\n");
    const session = JSON.parse(
      await readFile(join(repoRoot, ".agentflight", "current", "session.json"), "utf8")
    ) as AgentFlightSession;

    const buildProofSnapshotSpy = vi.mocked(proofSnapshotModule.buildProofSnapshot);
    buildProofSnapshotSpy.mockClear();

    const result = await refreshBaseframeResultIfPresent({
      repoRoot,
      session,
      changedFiles: [
        "src/auth/reset.ts",
        `.baseframe/evidence/${taskId}/projscan-report.md`,
        `.baseframe/evidence/${taskId}/projscan-assessment.json`,
        `.baseframe/evidence/${taskId}/agentloopkit-task.json`
      ],
      now: new Date("2026-06-26T10:30:00.000Z"),
      write: false
    });

    expect(result).not.toBeNull();
    expect(result?.changedFiles).toEqual(["src/auth/reset.ts"]);
    expect(result?.scopeDrift).toEqual([]);
    expect(result?.reviewFocus.map((item) => item.path)).toEqual(["src/auth/reset.ts"]);
    expect(buildProofSnapshotSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        changedFiles: ["src/auth/reset.ts"],
        source: "git_status"
      })
    );
  });

  it("marks fallback proof snapshots as session_git or unavailable instead of git_status when git is missing or fails", async () => {
    const repoRoot = await createBaseframeCommandRepo();
    const taskPath = `.baseframe/evidence/${taskId}/agentloopkit-task.json`;
    const taskJson = JSON.parse(
      await readFile(join(repoRoot, taskPath), "utf8")
    ) as AgentLoopKitTaskContractV1;
    taskJson.acceptanceCriteria = [{ id: "ac-1", text: "Reset works.", status: "satisfied" }];
    taskJson.verificationGates = [
      {
        id: "typecheck",
        command: "npm run typecheck",
        reason: "TypeScript must compile.",
        required: true,
        status: "pending"
      }
    ];
    await writeFile(join(repoRoot, taskPath), `${JSON.stringify(taskJson, null, 2)}\n`);
    await mkdir(join(repoRoot, "src", "auth"), { recursive: true });
    await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const v = 2;\n");

    await runStartCommand({
      repoRoot,
      fromTask: taskPath,
      now: new Date("2026-06-26T10:00:00.000Z"),
      git: { branch: "main", commit: "abc123", dirty: true, changedFiles: ["src/auth/reset.ts"] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, version: "4.5.0", warnings: [] },
        agentloopkit: { available: true, version: "0.35.2", warnings: [] }
      }
    });

    const liveProofSnapshot = {
      schemaVersion: 1 as const,
      capturedAt: "2026-06-26T10:01:01.000Z",
      gitCommit: "abc123",
      source: "git_status" as const,
      changedFiles: ["src/auth/reset.ts"],
      hashAlgorithm: "sha256" as const,
      files: [
        { path: "src/auth/reset.ts", state: "present" as const, size: 10, sha256: "old-hash" }
      ],
      fingerprintHash: "old-fp"
    };
    const baseSession = JSON.parse(
      await readFile(join(repoRoot, ".agentflight", "current", "session.json"), "utf8")
    ) as AgentFlightSession;
    const sessionWithPassedGate: AgentFlightSession = {
      ...baseSession,
      verificationRuns: [
        {
          id: "run-1",
          command: "npm run typecheck",
          startedAt: "2026-06-26T10:01:00.000Z",
          finishedAt: "2026-06-26T10:01:01.000Z",
          durationMs: 1000,
          exitCode: 0,
          status: "passed",
          stdoutPath: ".agentflight/evidence/af-test/verification-1.stdout.txt",
          stderrPath: ".agentflight/evidence/af-test/verification-1.stderr.txt",
          proofSnapshot: liveProofSnapshot
        }
      ]
    };

    const buildProofSnapshotSpy = vi.mocked(proofSnapshotModule.buildProofSnapshot);
    const listChangedFilesSpy = vi.mocked(gitModule.listChangedFiles);

    // Case 1: .git is missing with non-empty session.git.changedFiles -> source: "session_git"
    buildProofSnapshotSpy.mockClear();
    listChangedFilesSpy.mockClear();
    const missingGitResult = await refreshBaseframeResultIfPresent({
      repoRoot,
      session: sessionWithPassedGate,
      now: new Date("2026-06-26T10:30:00.000Z"),
      write: false
    });
    expect(missingGitResult?.readiness).toBe("ready_for_review");
    expect(missingGitResult?.proofGaps.some((gap) => gap.message.includes("stale"))).toBe(false);
    expect(listChangedFilesSpy).not.toHaveBeenCalled();
    expect(buildProofSnapshotSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "session_git",
        unavailableReason: expect.stringContaining("Git metadata was not found")
      })
    );

    // Case 2: .git is missing with empty session.git.changedFiles -> source: "unavailable"
    buildProofSnapshotSpy.mockClear();
    const unavailableResult = await refreshBaseframeResultIfPresent({
      repoRoot,
      session: {
        ...sessionWithPassedGate,
        git: { ...sessionWithPassedGate.git, changedFiles: [] }
      },
      now: new Date("2026-06-26T10:31:00.000Z"),
      write: false
    });
    expect(unavailableResult?.readiness).toBe("ready_for_review");
    expect(buildProofSnapshotSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "unavailable",
        unavailableReason: expect.stringContaining("Git metadata was not found")
      })
    );

    // Case 3: .git exists but listChangedFiles throws -> source: "session_git"
    await mkdir(join(repoRoot, ".git"), { recursive: true });
    buildProofSnapshotSpy.mockClear();
    listChangedFilesSpy.mockRejectedValueOnce(new Error("git status failed"));
    const failedGitResult = await refreshBaseframeResultIfPresent({
      repoRoot,
      session: sessionWithPassedGate,
      now: new Date("2026-06-26T10:32:00.000Z"),
      write: false
    });
    expect(failedGitResult?.readiness).toBe("ready_for_review");
    expect(failedGitResult?.proofGaps.some((gap) => gap.message.includes("stale"))).toBe(false);
    expect(buildProofSnapshotSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "session_git",
        unavailableReason: expect.stringContaining("git status failed")
      })
    );
  });
});

async function createStartedBaseframeRepo(): Promise<string> {
  const repoRoot = await createBaseframeCommandRepo();
  await runStartCommand({
    repoRoot,
    fromTask: `.baseframe/evidence/${taskId}/agentloopkit-task.json`,
    now: new Date("2026-06-26T10:00:00.000Z"),
    git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
    packageManager: "npm",
    tools: {
      projscan: { available: true, version: "4.5.0", warnings: [] },
      agentloopkit: { available: true, version: "0.35.2", warnings: [] }
    }
  });
  return repoRoot;
}

async function createBaseframeCommandRepo(): Promise<string> {
  const repoRoot = await createTempRepo();
  await runInitCommand({
    repoRoot,
    now: new Date("2026-06-26T09:00:00.000Z"),
    tools: {
      projscan: { available: true, version: "4.5.0", warnings: [] },
      agentloopkit: { available: true, version: "0.35.2", warnings: [] }
    }
  });
  await writeBaseframeFixtures(repoRoot);
  await writeWorkflowManifest(repoRoot);
  return repoRoot;
}

async function writeBaseframeFixtures(repoRoot: string): Promise<void> {
  const evidenceDir = join(repoRoot, ".baseframe", "evidence", taskId);
  await mkdir(evidenceDir, { recursive: true });
  const assessment = JSON.parse(
    await readFile("tests/fixtures/baseframe/projscan-assessment.json", "utf8")
  ) as ProjScanAssessmentV1;
  const task = JSON.parse(
    await readFile("tests/fixtures/baseframe/agentloopkit-task.json", "utf8")
  ) as AgentLoopKitTaskContractV1;
  await writeFile(
    join(evidenceDir, "projscan-assessment.json"),
    `${JSON.stringify(assessment, null, 2)}\n`
  );
  await writeFile(
    join(evidenceDir, "agentloopkit-task.json"),
    `${JSON.stringify(task, null, 2)}\n`
  );
}

async function writeWorkflowManifest(repoRoot: string): Promise<void> {
  const manifestPath = join(repoRoot, ".baseframe", "agent-workflow.json");
  await mkdir(dirname(manifestPath), { recursive: true });
  await writeFile(
    manifestPath,
    `${JSON.stringify(
      {
        schemaVersion: "1.0",
        taskId,
        intent: "Implement password reset",
        createdAt: "2026-06-26T09:00:00.000Z",
        updatedAt: "2026-06-26T09:10:00.000Z",
        tools: {
          projscan: {
            status: "completed",
            assessmentPath: `.baseframe/evidence/${taskId}/projscan-assessment.json`
          },
          agentloopkit: {
            status: "active",
            taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
          }
        }
      },
      null,
      2
    )}\n`
  );
}

function clock(iso: string): () => Date {
  let current = Date.parse(iso);
  return () => {
    const next = new Date(current);
    current += 1000;
    return next;
  };
}
