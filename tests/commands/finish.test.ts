import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createCli } from "../../src/cli.js";
import { runFinishCommand } from "../../src/commands/finish.js";
import { runInitCommand } from "../../src/commands/init.js";
import { runStartCommand } from "../../src/commands/start.js";
import { runVerifyCommand } from "../../src/commands/verify.js";
import { runCommand } from "../../src/core/process.js";
import { appendReviewReceipt, appendSessionEvent } from "../../src/core/session.js";
import { readCurrentSession } from "../../src/commands/status.js";
import { runFinalizeCommand } from "../../src/commands/finalize.js";
import type { ReviewPassportV1 } from "../../src/types/index.js";
import { createTempRepo } from "../helpers/temp.js";

const taskId = "auth-password-reset-20260626-01";

describe("finish command", () => {
  it("writes a Review Passport and review artifacts for a standalone session", async () => {
    const repoRoot = await createStartedRepo("Update docs");

    const finish = await runFinishCommand({
      repoRoot,
      changedFiles: ["README.md"],
      now: new Date("2026-06-27T21:30:00.000Z"),
      producerVersion: "0.15.0"
    });

    expect(finish.output).toContain("AgentFlight finish");
    expect(finish.output).toContain("Readiness:");
    expect(finish.output.match(/^Next action:/gm)).toHaveLength(1);
    expect(finish.output).toContain(
      "Share the Review Passport and handoff packet for scoped review."
    );
    expect(finish.output).not.toContain(
      "Run agentflight handoff to generate the local review packet."
    );
    expect(finish.output).toContain("Review Passport:");
    expect(finish.output).toContain(".agentflight/reports/");
    expect(finish.output).toContain(
      "Local only: no upload, no telemetry, no automatic PR comment."
    );
    expect(finish.passportPath).toContain("-review-passport.json");
    expect(finish.exitCode).toBe(0);

    const passport = JSON.parse(await readFile(finish.passportPath, "utf8")) as ReviewPassportV1;
    expect(passport.kind).toBe("agentflight-review-passport");
    expect(passport.producer.version).toBe("0.15.0");
    expect(passport.session.task).toBe("Update docs");
    expect(passport.changedFiles).toEqual(["README.md"]);
    expect(passport.artifacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "passport-json" }),
        expect.objectContaining({ kind: "passport-markdown" }),
        expect.objectContaining({ kind: "handoff" }),
        expect.objectContaining({ kind: "report" }),
        expect.objectContaining({ kind: "replay" }),
        expect.objectContaining({ kind: "resume" })
      ])
    );
    await expect(readFile(finish.passportMarkdownPath, "utf8")).resolves.toContain(
      "# AgentFlight Review Passport"
    );
    await expect(
      readFile(join(repoRoot, ".agentflight", "current", "handoff.md"), "utf8")
    ).resolves.toContain("AgentFlight handoff");
  });

  it("finalizes Baseframe evidence and links it from the Review Passport", async () => {
    const repoRoot = await createStartedBaseframeRepo();
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "run", "typecheck"],
      now: clock("2026-06-27T21:10:00.000Z"),
      commandRunner: async () => ({ stdout: "ok\n", stderr: "", exitCode: 0 })
    });

    const finish = await runFinishCommand({
      repoRoot,
      changedFiles: ["src/auth/reset.ts", "docs/password-reset.md"],
      now: new Date("2026-06-27T21:30:00.000Z"),
      producerVersion: "0.15.0"
    });

    expect(finish.output).toContain("Baseframe result:");
    expect(finish.output).toContain(`.baseframe/evidence/${taskId}/agentflight-result.json`);
    expect(finish.output).toContain("agentloopkit check-gates");
    expect(finish.exitCode).toBe(1);

    const resultPath = join(repoRoot, ".baseframe", "evidence", taskId, "agentflight-result.json");
    await expect(readFile(resultPath, "utf8")).resolves.toContain('"kind": "agentflight-result"');
    const passport = JSON.parse(await readFile(finish.passportPath, "utf8")) as ReviewPassportV1;
    expect(passport.baseframe).toMatchObject({
      taskId,
      readiness: "needs_verification",
      resultPath: `.baseframe/evidence/${taskId}/agentflight-result.json`
    });
    expect(passport.artifacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "baseframe-result",
          path: `.baseframe/evidence/${taskId}/agentflight-result.json`
        })
      ])
    );
    const manifest = JSON.parse(
      await readFile(join(repoRoot, ".baseframe", "agent-workflow.json"), "utf8")
    );
    expect(manifest.schemaVersion).toBe("1.0");
    expect(manifest.taskId).toBe(taskId);
    expect(manifest.tools.agentflight).toMatchObject({
      status: "completed",
      resultPath: `.baseframe/evidence/${taskId}/agentflight-result.json`
    });
    expect(manifest.agentflight).toBeUndefined();

    const session = JSON.parse(
      await readFile(join(repoRoot, ".agentflight", "current", "session.json"), "utf8")
    ) as { events: Array<{ type: string }> };
    expect(session.events.filter((event) => event.type === "report_generated")).toHaveLength(1);
    expect(session.events.filter((event) => event.type === "replay_generated")).toHaveLength(1);
    expect(session.events.filter((event) => event.type === "resume_generated")).toHaveLength(1);
    expect(
      session.events.filter((event) => event.type === "baseframe_result_generated")
    ).toHaveLength(1);
  });

  it("exits 1 when Baseframe readiness is not ready_for_review even for docs-only changes", async () => {
    const repoRoot = await createStartedBaseframeRepo();

    const finish = await runFinishCommand({
      repoRoot,
      changedFiles: ["docs/password-reset.md"],
      now: new Date("2026-06-27T21:30:00.000Z"),
      producerVersion: "0.16.1"
    });

    expect(finish.exitCode).toBe(1);
    expect(finish.output).not.toContain("Readiness:\nReady for review");
    expect(finish.output).toContain("Readiness:\nNeeds verification");
    expect(finish.output).not.toContain("Blocking signals:\n- none");
    expect(finish.output).toContain("Required verification gate is missing:");
    expect(finish.output).not.toContain(
      "Share the Review Passport and handoff packet for scoped review."
    );

    const passport = JSON.parse(await readFile(finish.passportPath, "utf8")) as ReviewPassportV1;
    expect(passport.readiness.state).toBe("needs_verification");
    expect(passport.proofGaps.some((gap) => gap.severity === "blocking")).toBe(true);
  });

  it("surfaces blocked review receipt in finish readiness, blocking signals, and next action (AF-06)", async () => {
    const repoRoot = await createStartedRepo("Update docs with blocker");
    const session = await readCurrentSession(repoRoot);
    await appendReviewReceipt(repoRoot, session, {
      decision: "blocked",
      recordedAt: new Date("2026-06-27T21:20:00.000Z"),
      summary: "Reviewer recorded a blocker.",
      snapshot: {
        branch: "main",
        gitCommit: "abc123",
        changedFiles: ["README.md"],
        readinessState: "ready_for_review",
        verificationPassed: 0,
        verificationFailed: 0
      }
    });

    const finish = await runFinishCommand({
      repoRoot,
      changedFiles: ["README.md"],
      now: new Date("2026-06-27T21:30:00.000Z"),
      producerVersion: "0.16.3"
    });

    expect(finish.exitCode).toBe(1);
    expect(finish.output).toContain("Readiness:\nNot ready for review");
    expect(finish.output).not.toContain("Blocking signals:\n- none");
    expect(finish.output).toContain("Local review recorded a blocker.");
    expect(finish.output).toContain("Resolve the blocker before trusting this handoff.");
  });

  it("keeps generated Baseframe output out of scope drift during finish", async () => {
    const repoRoot = await createStartedGitBaseframeRepo();
    await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const reset = false;\n");
    await writeFile(join(repoRoot, "docs", "password-reset.md"), "changed docs\n");
    await writeFile(
      join(repoRoot, "package.json"),
      `${JSON.stringify({ scripts: { typecheck: "echo ok" }, private: true }, null, 2)}\n`
    );

    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "run", "typecheck"],
      now: clock("2026-06-27T21:10:00.000Z"),
      commandRunner: async () => ({ stdout: "ok\n", stderr: "", exitCode: 0 })
    });

    const finish = await runFinishCommand({
      repoRoot,
      now: new Date("2026-06-27T21:30:00.000Z"),
      producerVersion: "0.15.0"
    });

    expect(finish.exitCode).toBe(1);
    const result = JSON.parse(
      await readFile(
        join(repoRoot, ".baseframe", "evidence", taskId, "agentflight-result.json"),
        "utf8"
      )
    );
    expect(result.changedFiles).toEqual([
      "docs/password-reset.md",
      "package.json",
      "src/auth/reset.ts"
    ]);
    expect(result.scopeDrift).toEqual([
      { path: "docs/password-reset.md", reason: "outside-allowed-scope" },
      { path: "package.json", reason: "inside-excluded-scope" }
    ]);
    expect(result.artifacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "report" }),
        expect.objectContaining({ kind: "replay" }),
        expect.objectContaining({ kind: "resume" })
      ])
    );
    const passport = JSON.parse(await readFile(finish.passportPath, "utf8")) as ReviewPassportV1;
    expect(passport.changedFiles).toEqual(result.changedFiles);
    expect(passport.baseframe?.scopeDrift).toEqual(result.scopeDrift);
  }, 30_000);

  it("exposes finish in CLI help", () => {
    expect(createCli().helpInformation()).toContain(
      "finish [options]               Generate the local Review Passport"
    );
  });

  it("exits 1 with blocked_by_failed_verification when a verification run fails", async () => {
    const repoRoot = await createStartedRepo("Update docs with failing check");
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "test"],
      now: clock("2026-06-27T21:10:00.000Z"),
      commandRunner: async () => ({ stdout: "fail\n", stderr: "boom\n", exitCode: 1 })
    });

    const finish = await runFinishCommand({
      repoRoot,
      changedFiles: ["README.md"],
      now: new Date("2026-06-27T21:30:00.000Z"),
      producerVersion: "0.16.3"
    });

    expect(finish.exitCode).toBe(1);
    const passport = JSON.parse(await readFile(finish.passportPath, "utf8")) as ReviewPassportV1;
    expect(passport.readiness.state).toBe("blocked_by_failed_verification");
    expect(passport.verification.failed).toBe(1);
    expect(passport.verification.unresolvedFailed).toBe(1);
  });

  it("resolves a prior failed verification run when a rerun passes", async () => {
    const repoRoot = await createStartedRepo("Update docs after fixing check");
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "test"],
      now: clock("2026-06-27T21:10:00.000Z"),
      commandRunner: async () => ({ stdout: "fail\n", stderr: "boom\n", exitCode: 1 })
    });
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "test"],
      now: clock("2026-06-27T21:15:00.000Z"),
      commandRunner: async () => ({ stdout: "ok\n", stderr: "", exitCode: 0 })
    });

    const finish = await runFinishCommand({
      repoRoot,
      changedFiles: ["README.md"],
      now: new Date("2026-06-27T21:30:00.000Z"),
      producerVersion: "0.16.3"
    });

    expect(finish.exitCode).toBe(0);
    const passport = JSON.parse(await readFile(finish.passportPath, "utf8")) as ReviewPassportV1;
    expect(passport.readiness.state).toBe("ready_for_review");
    expect(passport.verification.passed).toBe(1);
    expect(passport.verification.failed).toBe(1);
    expect(passport.verification.unresolvedFailed).toBe(0);
    expect(passport.verification.resolvedFailed).toBe(1);
  });

  it("exits 1 with incomplete-verification blocking proof gap for dangling verification_started in standalone and Baseframe sessions", async () => {
    const standaloneRepo = await createStartedRepo("Update docs with incomplete check");
    const standaloneSession = await readCurrentSession(standaloneRepo);
    await appendSessionEvent(standaloneRepo, standaloneSession, {
      type: "verification_started",
      timestamp: new Date("2026-06-27T21:12:00.000Z"),
      title: "Verification started",
      metadata: { command: "npm test" }
    });

    const standaloneFinish = await runFinishCommand({
      repoRoot: standaloneRepo,
      changedFiles: ["README.md"],
      now: new Date("2026-06-27T21:30:00.000Z"),
      producerVersion: "0.16.3"
    });
    expect(standaloneFinish.exitCode).toBe(1);
    const standalonePassport = JSON.parse(
      await readFile(standaloneFinish.passportPath, "utf8")
    ) as ReviewPassportV1;
    expect(standalonePassport.proofGaps).toContainEqual(
      expect.objectContaining({
        id: "incomplete-verification",
        severity: "blocking",
        suggestedCommand: "npm test"
      })
    );
    expect(standalonePassport.readiness.state).toBe("needs_verification");

    const baseframeRepo = await createStartedBaseframeRepo();
    await runVerifyCommand({
      repoRoot: baseframeRepo,
      commandArgs: ["npm", "run", "typecheck"],
      now: clock("2026-06-27T21:06:00.000Z"),
      commandRunner: async () => ({ stdout: "ok\n", stderr: "", exitCode: 0 })
    });
    await runVerifyCommand({
      repoRoot: baseframeRepo,
      commandArgs: ["npm", "run", "build"],
      now: clock("2026-06-27T21:07:00.000Z"),
      commandRunner: async () => ({ stdout: "ok\n", stderr: "", exitCode: 0 })
    });
    const baseframeSession = await readCurrentSession(baseframeRepo);
    await appendSessionEvent(baseframeRepo, baseframeSession, {
      type: "verification_started",
      timestamp: new Date("2026-06-27T21:12:00.000Z"),
      title: "Verification started",
      metadata: { command: "npm test -- auth" }
    });

    const baseframeFinish = await runFinishCommand({
      repoRoot: baseframeRepo,
      changedFiles: ["src/auth/reset.ts"],
      now: new Date("2026-06-27T21:30:00.000Z"),
      producerVersion: "0.16.3"
    });
    expect(baseframeFinish.exitCode).toBe(1);
    const baseframePassport = JSON.parse(
      await readFile(baseframeFinish.passportPath, "utf8")
    ) as ReviewPassportV1;
    expect(baseframePassport.proofGaps).toContainEqual(
      expect.objectContaining({
        id: "incomplete-verification",
        severity: "blocking",
        suggestedCommand: "npm test -- auth"
      })
    );
    expect(baseframePassport.baseframe?.readiness).toBe("blocked_by_failed_verification");
    expect(baseframePassport.proofGaps).toContainEqual(
      expect.objectContaining({
        severity: "blocking",
        message: expect.stringContaining(
          "Required verification gate is incomplete: npm test -- auth"
        )
      })
    );
  });

  it("detects stale verification proof during finish when a verified file changes afterwards", async () => {
    const repoRoot = await createStartedGitBaseframeRepo();
    await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const reset = false;\n");
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "run", "typecheck"],
      now: clock("2026-06-27T21:10:00.000Z"),
      commandRunner: async () => ({ stdout: "ok\n", stderr: "", exitCode: 0 })
    });
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "test", "--", "auth"],
      now: clock("2026-06-27T21:11:00.000Z"),
      commandRunner: async () => ({ stdout: "ok\n", stderr: "", exitCode: 0 })
    });
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "run", "build"],
      now: clock("2026-06-27T21:12:00.000Z"),
      commandRunner: async () => ({ stdout: "ok\n", stderr: "", exitCode: 0 })
    });

    // Edit the changed file after verification passed.
    await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const reset = 'stale';\n");

    const finish = await runFinishCommand({
      repoRoot,
      now: new Date("2026-06-27T21:30:00.000Z"),
      producerVersion: "0.16.3"
    });

    expect(finish.exitCode).toBe(1);
    const passport = JSON.parse(await readFile(finish.passportPath, "utf8")) as ReviewPassportV1;
    expect(passport.readiness.state).toBe("needs_verification");
    expect(passport.proofGaps).toContainEqual(
      expect.objectContaining({
        id: "stale-verification-proof",
        severity: "blocking"
      })
    );
    expect(passport.proofGaps).toContainEqual(
      expect.objectContaining({
        severity: "blocking",
        message: expect.stringContaining("stale")
      })
    );
    expect(passport.baseframe?.readiness).toBe("needs_verification");
  }, 30_000);

  it("propagates explicit baseRef and inherited start baseRef across finish and finalize on a clean branch", async () => {
    const repoRoot = await createTempRepo();
    await mkdir(join(repoRoot, "src", "auth"), { recursive: true });
    await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const reset = true;\n");
    await runInitCommand({
      repoRoot,
      now: new Date("2026-06-27T21:00:00.000Z"),
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await copyFixture(
      "tests/fixtures/baseframe/agentloopkit-task.json",
      join(repoRoot, ".baseframe", "evidence", taskId, "agentloopkit-task.json")
    );
    await copyFixture(
      "tests/fixtures/baseframe/projscan-assessment.json",
      join(repoRoot, ".baseframe", "evidence", taskId, "projscan-assessment.json")
    );
    await writeFile(
      join(repoRoot, ".baseframe", "agent-workflow.json"),
      `${JSON.stringify(
        { projscan: { status: "completed" }, agentloopkit: { status: "active" } },
        null,
        2
      )}\n`
    );
    await initializeGitRepo(repoRoot);
    await runGit(repoRoot, ["branch", "-M", "main"]);
    await runGit(repoRoot, ["checkout", "-b", "feature/base-propagation"]);
    await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const reset = false;\n");
    await runGit(repoRoot, ["add", "src/auth/reset.ts"]);
    await runGit(repoRoot, ["commit", "-m", "Committed branch change"]);

    // First verify inherited baseRef from start --base.
    await runStartCommand({
      repoRoot,
      fromTask: `.baseframe/evidence/${taskId}/agentloopkit-task.json`,
      baseRef: "main",
      now: new Date("2026-06-27T21:05:00.000Z"),
      packageManager: "npm",
      tools: {
        projscan: { available: true, version: "4.5.0", warnings: [] },
        agentloopkit: { available: true, version: "0.44.0", warnings: [] }
      }
    });
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "run", "typecheck"],
      now: clock("2026-06-27T21:10:00.000Z"),
      commandRunner: async () => ({ stdout: "ok\n", stderr: "", exitCode: 0 })
    });
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "test", "--", "auth"],
      now: clock("2026-06-27T21:11:00.000Z"),
      commandRunner: async () => ({ stdout: "ok\n", stderr: "", exitCode: 0 })
    });
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "run", "build"],
      now: clock("2026-06-27T21:12:00.000Z"),
      commandRunner: async () => ({ stdout: "ok\n", stderr: "", exitCode: 0 })
    });

    const inheritedFinish = await runFinishCommand({
      repoRoot,
      now: new Date("2026-06-27T21:30:00.000Z"),
      producerVersion: "0.16.3"
    });
    const inheritedPassport = JSON.parse(
      await readFile(inheritedFinish.passportPath, "utf8")
    ) as ReviewPassportV1;
    const inheritedResult = JSON.parse(
      await readFile(
        join(repoRoot, ".baseframe", "evidence", taskId, "agentflight-result.json"),
        "utf8"
      )
    );
    expect(inheritedPassport.changedFiles).toEqual(["src/auth/reset.ts"]);
    expect(inheritedResult.changedFiles).toEqual(["src/auth/reset.ts"]);

    const inheritedFinalize = await runFinalizeCommand({
      repoRoot,
      now: new Date("2026-06-27T21:35:00.000Z")
    });
    const finalizedResult = JSON.parse(await readFile(inheritedFinalize.resultPath, "utf8"));
    expect(finalizedResult.changedFiles).toEqual(["src/auth/reset.ts"]);

    // Verify explicit baseRef override also scopes finish and finalize to branch diff.
    await runStartCommand({
      repoRoot,
      fromTask: `.baseframe/evidence/${taskId}/agentloopkit-task.json`,
      now: new Date("2026-06-27T21:40:00.000Z"),
      packageManager: "npm",
      tools: {
        projscan: { available: true, version: "4.5.0", warnings: [] },
        agentloopkit: { available: true, version: "0.44.0", warnings: [] }
      }
    });
    const explicitFinish = await runFinishCommand({
      repoRoot,
      baseRef: "main",
      now: new Date("2026-06-27T21:45:00.000Z"),
      producerVersion: "0.16.3"
    });
    const explicitPassport = JSON.parse(
      await readFile(explicitFinish.passportPath, "utf8")
    ) as ReviewPassportV1;
    expect(explicitPassport.changedFiles).toEqual(["src/auth/reset.ts"]);

    const explicitFinalize = await runFinalizeCommand({
      repoRoot,
      baseRef: "main",
      now: new Date("2026-06-27T21:46:00.000Z")
    });
    const explicitResult = JSON.parse(await readFile(explicitFinalize.resultPath, "utf8"));
    expect(explicitResult.changedFiles).toEqual(["src/auth/reset.ts"]);
  }, 30_000);
});

async function createStartedRepo(task: string): Promise<string> {
  const repoRoot = await createTempRepo();
  await runInitCommand({
    repoRoot,
    now: new Date("2026-06-27T21:00:00.000Z"),
    tools: {
      projscan: { available: true, warnings: [] },
      agentloopkit: { available: true, warnings: [] }
    }
  });
  await runStartCommand({
    repoRoot,
    task,
    now: new Date("2026-06-27T21:05:00.000Z"),
    git: { branch: "main", commit: "abc123", dirty: true, changedFiles: ["README.md"] },
    packageManager: "npm",
    tools: {
      projscan: { available: true, warnings: [] },
      agentloopkit: { available: true, warnings: [] }
    }
  });
  return repoRoot;
}

async function createStartedBaseframeRepo(): Promise<string> {
  const repoRoot = await createTempRepo();
  await runInitCommand({
    repoRoot,
    now: new Date("2026-06-27T21:00:00.000Z"),
    tools: {
      projscan: { available: true, warnings: [] },
      agentloopkit: { available: true, warnings: [] }
    }
  });
  await copyFixture(
    "tests/fixtures/baseframe/agentloopkit-task.json",
    join(repoRoot, ".baseframe", "evidence", taskId, "agentloopkit-task.json")
  );
  await copyFixture(
    "tests/fixtures/baseframe/projscan-assessment.json",
    join(repoRoot, ".baseframe", "evidence", taskId, "projscan-assessment.json")
  );
  await writeFile(
    join(repoRoot, ".baseframe", "agent-workflow.json"),
    `${JSON.stringify(
      {
        projscan: { status: "completed" },
        agentloopkit: { status: "active" }
      },
      null,
      2
    )}\n`
  );
  await runStartCommand({
    repoRoot,
    fromTask: `.baseframe/evidence/${taskId}/agentloopkit-task.json`,
    now: new Date("2026-06-27T21:05:00.000Z"),
    git: { branch: "main", commit: "abc123", dirty: true, changedFiles: ["src/auth/reset.ts"] },
    packageManager: "npm",
    tools: {
      projscan: { available: true, version: "4.5.0", warnings: [] },
      agentloopkit: { available: true, version: "0.44.0", warnings: [] }
    }
  });
  return repoRoot;
}

async function createStartedGitBaseframeRepo(): Promise<string> {
  const repoRoot = await createTempRepo();
  await runInitCommand({
    repoRoot,
    now: new Date("2026-06-27T21:00:00.000Z"),
    tools: {
      projscan: { available: true, warnings: [] },
      agentloopkit: { available: true, warnings: [] }
    }
  });
  await copyFixture(
    "tests/fixtures/baseframe/agentloopkit-task.json",
    join(repoRoot, ".baseframe", "evidence", taskId, "agentloopkit-task.json")
  );
  await copyFixture(
    "tests/fixtures/baseframe/projscan-assessment.json",
    join(repoRoot, ".baseframe", "evidence", taskId, "projscan-assessment.json")
  );
  await writeFile(
    join(repoRoot, ".baseframe", "agent-workflow.json"),
    `${JSON.stringify(
      {
        projscan: { status: "completed" },
        agentloopkit: { status: "active" }
      },
      null,
      2
    )}\n`
  );
  await mkdir(join(repoRoot, "src", "auth"), { recursive: true });
  await mkdir(join(repoRoot, "docs"), { recursive: true });
  await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const reset = true;\n");
  await writeFile(join(repoRoot, "docs", "password-reset.md"), "initial docs\n");
  await writeFile(
    join(repoRoot, "package.json"),
    `${JSON.stringify({ scripts: { typecheck: "echo ok" } }, null, 2)}\n`
  );
  await initializeGitRepo(repoRoot);
  await runStartCommand({
    repoRoot,
    fromTask: `.baseframe/evidence/${taskId}/agentloopkit-task.json`,
    now: new Date("2026-06-27T21:05:00.000Z"),
    packageManager: "npm",
    tools: {
      projscan: { available: true, version: "4.5.0", warnings: [] },
      agentloopkit: { available: true, version: "0.44.0", warnings: [] }
    }
  });
  return repoRoot;
}

async function initializeGitRepo(repoRoot: string): Promise<void> {
  await runGit(repoRoot, ["init"]);
  await runGit(repoRoot, ["config", "user.email", "agentflight@example.invalid"]);
  await runGit(repoRoot, ["config", "user.name", "AgentFlight Test"]);
  await runGit(repoRoot, ["add", "."]);
  await runGit(repoRoot, ["commit", "-m", "Initial test state"]);
}

async function runGit(repoRoot: string, args: string[]): Promise<void> {
  const result = await runCommand("git", args, { cwd: repoRoot, timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
}

async function copyFixture(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  await writeFile(to, await readFile(from, "utf8"));
}

function clock(iso: string): () => Date {
  return () => new Date(iso);
}
