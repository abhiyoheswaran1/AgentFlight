import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runHistoryCommand } from "../../src/commands/history.js";
import { initAgentFlight } from "../../src/core/config.js";
import { runCommand } from "../../src/core/process.js";
import { buildProofSnapshot } from "../../src/core/proof-snapshot.js";
import {
  addReviewReceipt,
  addSessionEvent,
  appendVerificationRun,
  saveSession,
  startSession
} from "../../src/core/session.js";
import { createTempRepo } from "../helpers/temp.js";

describe("history command", () => {
  it("lists recent sessions newest first with current marker and local artifact paths", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });

    const older = await startSession({
      repoRoot,
      task: "Older review",
      now: new Date("2026-06-13T10:00:00.000Z"),
      git: { branch: "main", commit: "older", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const newer = await startSession({
      repoRoot,
      task: "Newer review",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "feature/history", commit: "newer", dirty: true, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    const newerWithPassingProof = await appendVerificationRun(repoRoot, newer.session, {
      command: "npm test",
      status: "passed",
      exitCode: 0,
      startedAt: "2026-06-13T11:01:00.000Z",
      finishedAt: "2026-06-13T11:02:00.000Z",
      durationMs: 60_000,
      stdoutPath: ".agentflight/evidence/newer.stdout.txt",
      stderrPath: ".agentflight/evidence/newer.stderr.txt"
    });
    const newerWithFailedProof = await appendVerificationRun(repoRoot, newerWithPassingProof, {
      command: "npm run lint",
      status: "failed",
      exitCode: 1,
      startedAt: "2026-06-13T11:03:00.000Z",
      finishedAt: "2026-06-13T11:04:00.000Z",
      durationMs: 60_000,
      stdoutPath: ".agentflight/evidence/newer-lint.stdout.txt",
      stderrPath: ".agentflight/evidence/newer-lint.stderr.txt",
      outputExcerpt: "lint failed"
    });
    const newerWithProof = await appendVerificationRun(repoRoot, newerWithFailedProof, {
      command: "npm run lint",
      status: "passed",
      exitCode: 0,
      startedAt: "2026-06-13T11:04:30.000Z",
      finishedAt: "2026-06-13T11:05:00.000Z",
      durationMs: 30_000,
      stdoutPath: ".agentflight/evidence/newer-lint-fixed.stdout.txt",
      stderrPath: ".agentflight/evidence/newer-lint-fixed.stderr.txt"
    });
    await saveSession(
      repoRoot,
      addSessionEvent(newerWithProof, {
        type: "report_generated",
        timestamp: "2026-06-13T11:06:00.000Z",
        title: "Report generated",
        metadata: {
          path: `.agentflight/reports/${newer.session.id}-proof.md`,
          readiness: {
            state: "ready_for_review",
            label: "Ready for review",
            riskLevel: "medium",
            changedFiles: 1,
            verificationPassed: 2,
            verificationFailed: 1
          }
        }
      })
    );
    await mkdir(join(repoRoot, ".agentflight", "reports"), { recursive: true });
    await writeFile(
      join(repoRoot, ".agentflight", "reports", `${newer.session.id}-proof.md`),
      "# proof",
      "utf8"
    );
    await writeFile(
      join(repoRoot, ".agentflight", "reports", `${newer.session.id}-replay.html`),
      "<!doctype html>",
      "utf8"
    );
    await writeFile(
      join(repoRoot, ".agentflight", "reports", `${newer.session.id}-handoff.md`),
      "AgentFlight handoff",
      "utf8"
    );
    await writeFile(
      join(repoRoot, ".agentflight", "reports", `${newer.session.id}-resume.md`),
      "Continue this AgentFlight-recorded coding session safely.",
      "utf8"
    );

    const history = await runHistoryCommand({ repoRoot, limit: 5 });
    const latestBlock = history.output.slice(
      history.output.indexOf("Latest action:"),
      history.output.indexOf("Recent sessions:")
    );

    expect(history.output).toContain("AgentFlight history");
    expect(history.output).toContain("Latest action:");
    expect(history.output).toContain(
      `Open first: handoff .agentflight/reports/${newer.session.id}-handoff.md`
    );
    expect(history.output).toContain("Task: Newer review");
    expect(latestBlock).toContain(
      "Recorded readiness: Ready for review (risk medium, 1 changed file)"
    );
    expect(history.output.indexOf("Latest action:")).toBeLessThan(
      history.output.indexOf("Recent sessions:")
    );
    expect(history.output.indexOf("Newer review")).toBeLessThan(
      history.output.indexOf("Older review")
    );
    expect(history.output).toContain("[current]");
    expect(history.output).toContain("feature/history");
    expect(history.output).toContain("Verification: 2 passed, 1 failed (0 unresolved, 1 resolved)");
    expect(history.output).toContain(
      "Recorded readiness: Ready for review (risk medium, 1 changed file)"
    );
    expect(history.output).toContain(
      `Handoff: .agentflight/reports/${newer.session.id}-handoff.md`
    );
    expect(history.output).toContain(`Resume: .agentflight/reports/${newer.session.id}-resume.md`);
    expect(history.output).toContain(
      `Open first: handoff .agentflight/reports/${newer.session.id}-handoff.md`
    );
    expect(history.output).toContain(`Report: .agentflight/reports/${newer.session.id}-proof.md`);
    expect(history.output).toContain(
      `Replay: .agentflight/reports/${newer.session.id}-replay.html`
    );
    expect(history.output).toContain("Start only: no verification or review artifacts recorded.");
    expect(history.output).not.toContain(repoRoot);
    expect(history.output).toContain(older.session.id);
  });

  it("shows local review receipt summaries and current/stale state in history", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });
    await writeFile(join(repoRoot, "README.md"), "accepted handoff\n", "utf8");
    const receiptSnapshot = await buildProofSnapshot({
      repoRoot,
      changedFiles: ["README.md"],
      capturedAt: "2026-06-13T11:30:00.000Z",
      gitCommit: "abc123"
    });
    const started = await startSession({
      repoRoot,
      task: "Accepted review",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "main", commit: "abc123", dirty: true, changedFiles: ["README.md"] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await saveSession(
      repoRoot,
      addReviewReceipt(started.session, {
        decision: "accepted",
        recordedAt: "2026-06-13T11:30:00.000Z",
        summary: "Accepted local handoff.",
        snapshot: {
          branch: "main",
          gitCommit: "abc123",
          changedFiles: ["README.md"],
          readinessState: "ready_for_review",
          verificationPassed: 0,
          verificationFailed: 0,
          artifactPath: `.agentflight/reports/${started.session.id}-handoff.md`,
          proofSnapshot: receiptSnapshot
        }
      })
    );

    const currentHistory = await runHistoryCommand({ repoRoot });

    expect(currentHistory.output).toContain(
      "Review receipt: accepted (current) at 2026-06-13T11:30:00.000Z"
    );
    expect(currentHistory.output).toContain("Accepted local handoff.");

    await writeFile(join(repoRoot, "README.md"), "changed after acceptance\n", "utf8");
    const staleHistory = await runHistoryCommand({ repoRoot });

    expect(staleHistory.output).toContain(
      "Review receipt: accepted (stale) at 2026-06-13T11:30:00.000Z"
    );
  });

  it("marks current accepted receipts stale when new files are added after acceptance", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });
    await writeFile(join(repoRoot, "README.md"), "accepted handoff\n", "utf8");
    await initializeGitRepo(repoRoot);
    const receiptSnapshot = await buildProofSnapshot({
      repoRoot,
      changedFiles: ["README.md"],
      capturedAt: "2026-06-13T11:30:00.000Z",
      gitCommit: "abc123"
    });
    const started = await startSession({
      repoRoot,
      task: "Accepted review with later file",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "main", commit: "abc123", dirty: true, changedFiles: ["README.md"] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await saveSession(
      repoRoot,
      addReviewReceipt(started.session, {
        decision: "accepted",
        recordedAt: "2026-06-13T11:30:00.000Z",
        summary: "Accepted local handoff.",
        snapshot: {
          branch: "main",
          gitCommit: "abc123",
          changedFiles: ["README.md"],
          readinessState: "ready_for_review",
          verificationPassed: 0,
          verificationFailed: 0,
          artifactPath: `.agentflight/reports/${started.session.id}-handoff.md`,
          proofSnapshot: receiptSnapshot
        }
      })
    );
    await mkdir(join(repoRoot, "docs"), { recursive: true });
    await writeFile(join(repoRoot, "docs", "new-guide.md"), "new after acceptance\n", "utf8");

    const history = await runHistoryCommand({ repoRoot });

    expect(history.output).toContain(
      "Review receipt: accepted (stale) at 2026-06-13T11:30:00.000Z"
    );
  });

  it("marks current accepted receipts stale on --base branches when committed files change after acceptance", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });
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

    await runGit(repoRoot, ["checkout", "-b", "feat/history-base"]);
    await mkdir(join(repoRoot, "docs"), { recursive: true });
    await writeFile(join(repoRoot, "docs", "guide.md"), "v1\n", "utf8");
    await runGit(repoRoot, ["add", "docs/guide.md"]);
    await runGit(repoRoot, ["commit", "-m", "First branch commit"]);

    const receiptSnapshot = await buildProofSnapshot({
      repoRoot,
      changedFiles: ["docs/guide.md"],
      capturedAt: "2026-06-13T11:30:00.000Z",
      gitCommit: "commit1"
    });
    const started = await startSession({
      repoRoot,
      task: "Accepted base-ref branch review",
      baseRef: "main",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: {
        branch: "feat/history-base",
        commit: "commit1",
        dirty: false,
        changedFiles: ["docs/guide.md"]
      },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await saveSession(
      repoRoot,
      addReviewReceipt(started.session, {
        decision: "accepted",
        recordedAt: "2026-06-13T11:30:00.000Z",
        summary: "Accepted local branch handoff.",
        snapshot: {
          branch: "feat/history-base",
          gitCommit: "commit1",
          changedFiles: ["docs/guide.md"],
          readinessState: "ready_for_review",
          verificationPassed: 0,
          verificationFailed: 0,
          artifactPath: `.agentflight/reports/${started.session.id}-handoff.md`,
          proofSnapshot: receiptSnapshot
        }
      })
    );

    const beforeEdit = await runHistoryCommand({ repoRoot });
    expect(beforeEdit.output).toContain(
      "Review receipt: accepted (current) at 2026-06-13T11:30:00.000Z"
    );

    await writeFile(join(repoRoot, "docs", "later.md"), "committed after acceptance\n", "utf8");
    await runGit(repoRoot, ["add", "docs/later.md"]);
    await runGit(repoRoot, ["commit", "-m", "Committed change after acceptance"]);

    const afterCommit = await runHistoryCommand({ repoRoot });
    expect(afterCommit.output).toContain(
      "Review receipt: accepted (stale) at 2026-06-13T11:30:00.000Z"
    );
  });

  it("compacts non-current start-only sessions without hiding them", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });

    const abandoned = await startSession({
      repoRoot,
      task: "Abandoned start only",
      now: new Date("2026-06-13T10:00:00.000Z"),
      git: { branch: "main", commit: "abandoned", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const current = await startSession({
      repoRoot,
      task: "Current start only",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "main", commit: "current", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    const history = await runHistoryCommand({ repoRoot, limit: 2 });
    const currentBlock = history.output.slice(
      history.output.indexOf("Current start only"),
      history.output.indexOf("Abandoned start only")
    );
    const abandonedBlock = history.output.slice(history.output.indexOf("Abandoned start only"));

    expect(currentBlock).toContain(`[current] ${current.session.task.title}`);
    expect(currentBlock).toContain("Open first: none yet");
    expect(history.output).toContain("Next: run agentflight verify, then agentflight handoff");
    expect(abandonedBlock).toContain("Abandoned start only");
    expect(abandonedBlock).toContain(abandoned.session.id);
    expect(abandonedBlock).toContain("Start only: no verification or review artifacts recorded.");
    expect(abandonedBlock).not.toContain("Handoff: missing");
    expect(abandonedBlock).not.toContain("Report: missing");
    expect(abandonedBlock).not.toContain("Replay: missing");
    expect(abandonedBlock).not.toContain("Resume: missing");
  });

  it("recommends which existing artifact to open first", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });

    const unknown = await startSession({
      repoRoot,
      task: "Unknown readiness",
      now: new Date("2026-06-13T10:00:00.000Z"),
      git: { branch: "main", commit: "unknown", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const blocked = await startSession({
      repoRoot,
      task: "Blocked readiness",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "main", commit: "blocked", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const ready = await startSession({
      repoRoot,
      task: "Ready readiness",
      now: new Date("2026-06-13T12:00:00.000Z"),
      git: { branch: "main", commit: "ready", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    await writeReportReviewSummary(repoRoot, blocked.session.id, {
      state: "blocked_by_failed_verification",
      label: "Blocked by failed verification"
    });
    await writeReportReviewSummary(repoRoot, ready.session.id, {
      state: "ready_for_review",
      label: "Ready for review"
    });
    await writeArtifact(repoRoot, unknown.session.id, "handoff.md", "AgentFlight handoff");
    await writeArtifact(repoRoot, blocked.session.id, "proof.md", "# proof");
    await writeArtifact(repoRoot, ready.session.id, "handoff.md", "AgentFlight handoff");
    await writeArtifact(repoRoot, ready.session.id, "proof.md", "# proof");
    await writeArtifact(repoRoot, ready.session.id, "replay.html", "<!doctype html>");

    const history = await runHistoryCommand({ repoRoot, limit: 5 });

    expect(history.output).toContain("Ready readiness");
    expect(history.output).toContain(
      `Open first: handoff .agentflight/reports/${ready.session.id}-handoff.md`
    );
    expect(history.output).toContain("Blocked readiness");
    expect(history.output).toContain(
      `Open first: report .agentflight/reports/${blocked.session.id}-proof.md`
    );
    expect(history.output).toContain("Unknown readiness");
    expect(history.output).toContain(
      `Open first: handoff .agentflight/reports/${unknown.session.id}-handoff.md`
    );
  });

  it("guides the current latest session to proof before handoff when no artifacts or verification exist yet", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });

    const older = await startSession({
      repoRoot,
      task: "Older with replay",
      now: new Date("2026-06-13T10:00:00.000Z"),
      git: { branch: "main", commit: "older", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await writeReportReviewSummary(repoRoot, older.session.id, {
      state: "ready_for_review",
      label: "Ready for review"
    });
    await writeArtifact(repoRoot, older.session.id, "replay.html", "<!doctype html>");
    const current = await startSession({
      repoRoot,
      task: "Current no artifacts",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "main", commit: "current", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    const history = await runHistoryCommand({ repoRoot, limit: 2 });
    const latestBlock = history.output.slice(
      history.output.indexOf("Latest action:"),
      history.output.indexOf("Recent sessions:")
    );

    expect(latestBlock).toContain("Open first: none yet");
    expect(latestBlock).toContain("Next: run agentflight verify, then agentflight handoff");
    expect(latestBlock).toContain(
      `Previous artifact: replay .agentflight/reports/${older.session.id}-replay.html`
    );
    expect(latestBlock).toContain("Recorded readiness: not recorded");
    expect(latestBlock).toContain("Task: Current no artifacts");
    expect(history.output).toContain(
      `Open first: replay .agentflight/reports/${older.session.id}-replay.html`
    );
    expect(history.output).toContain(`[current] ${current.session.task.title}`);
  });

  it("guides the current latest session to handoff when verification exists but no artifacts exist yet", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });

    const older = await startSession({
      repoRoot,
      task: "Older with replay",
      now: new Date("2026-06-13T10:00:00.000Z"),
      git: { branch: "main", commit: "older", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await writeReportReviewSummary(repoRoot, older.session.id, {
      state: "ready_for_review",
      label: "Ready for review"
    });
    await writeArtifact(repoRoot, older.session.id, "replay.html", "<!doctype html>");
    const current = await startSession({
      repoRoot,
      task: "Current verified no artifacts",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "main", commit: "current", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await appendVerificationRun(repoRoot, current.session, {
      command: "npm test",
      status: "passed",
      exitCode: 0,
      startedAt: "2026-06-13T11:01:00.000Z",
      finishedAt: "2026-06-13T11:02:00.000Z",
      durationMs: 60_000,
      stdoutPath: ".agentflight/evidence/current.stdout.txt",
      stderrPath: ".agentflight/evidence/current.stderr.txt"
    });

    const history = await runHistoryCommand({ repoRoot, limit: 2 });
    const latestBlock = history.output.slice(
      history.output.indexOf("Latest action:"),
      history.output.indexOf("Recent sessions:")
    );

    expect(latestBlock).toContain("Open first: none yet");
    expect(latestBlock).toContain("Next: run agentflight handoff");
    expect(latestBlock).not.toContain("Next: run agentflight verify, then agentflight handoff");
    expect(latestBlock).toContain(
      `Previous artifact: replay .agentflight/reports/${older.session.id}-replay.html`
    );
    expect(latestBlock).toContain("Recorded readiness: not recorded");
    expect(latestBlock).toContain("Task: Current verified no artifacts");
    expect(history.output).toContain("Verification: 1 passed, 0 failed");
    expect(history.output).toContain(`[current] ${current.session.task.title}`);
  });

  it("filters sessions by task text before applying the display limit", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });

    const auth = await startSession({
      repoRoot,
      task: "Fix auth callback",
      now: new Date("2026-06-13T10:00:00.000Z"),
      git: { branch: "main", commit: "auth", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await writeReportReviewSummary(repoRoot, auth.session.id, {
      state: "ready_for_review",
      label: "Ready for review"
    });
    await writeArtifact(repoRoot, auth.session.id, "handoff.md", "AgentFlight handoff");
    await startSession({
      repoRoot,
      task: "Update docs",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "main", commit: "docs", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    const history = await runHistoryCommand({ repoRoot, limit: 1, task: "AUTH" });

    expect(history.output).toContain("Filters:");
    expect(history.output).toContain("Task contains: AUTH");
    expect(history.output).toContain("Fix auth callback");
    expect(history.output).toContain(
      `Open first: handoff .agentflight/reports/${auth.session.id}-handoff.md`
    );
    expect(history.output).not.toContain("Update docs");
  });

  it("filters sessions by recorded readiness state aliases", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });

    const ready = await startSession({
      repoRoot,
      task: "Ready session",
      now: new Date("2026-06-13T10:00:00.000Z"),
      git: { branch: "main", commit: "ready", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const blocked = await startSession({
      repoRoot,
      task: "Blocked session",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "main", commit: "blocked", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const needsVerification = await startSession({
      repoRoot,
      task: "Needs proof session",
      now: new Date("2026-06-13T12:00:00.000Z"),
      git: { branch: "main", commit: "needs", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await writeReportReviewSummary(repoRoot, ready.session.id, {
      state: "ready_for_review",
      label: "Ready for review"
    });
    await writeReportReviewSummary(repoRoot, blocked.session.id, {
      state: "blocked_by_failed_verification",
      label: "Blocked by failed verification"
    });
    await writeReportReviewSummary(repoRoot, needsVerification.session.id, {
      state: "needs_verification",
      label: "Needs verification"
    });
    await writeArtifact(repoRoot, ready.session.id, "handoff.md", "AgentFlight handoff");
    await writeArtifact(repoRoot, blocked.session.id, "proof.md", "# proof");

    const unknown = await startSession({
      repoRoot,
      task: "Unknown prior session",
      now: new Date("2026-06-13T13:00:00.000Z"),
      git: { branch: "main", commit: "unknown", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const current = await startSession({
      repoRoot,
      task: "Current session",
      now: new Date("2026-06-13T14:00:00.000Z"),
      git: { branch: "main", commit: "current", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    const readyHistory = await runHistoryCommand({ repoRoot, state: "ready" });
    expect(readyHistory.output).toContain("State: ready");
    expect(readyHistory.output).toContain("Ready session");
    expect(readyHistory.output).not.toContain("Blocked session");
    expect(readyHistory.output).not.toContain("Needs proof session");

    const hyphenReadyHistory = await runHistoryCommand({ repoRoot, state: "ready-for-review" });
    expect(hyphenReadyHistory.output).toContain("Ready session");
    expect(hyphenReadyHistory.output).not.toContain("Blocked session");

    const blockedHistory = await runHistoryCommand({ repoRoot, state: "blocked" });
    expect(blockedHistory.output).toContain("Blocked session");
    expect(blockedHistory.output).not.toContain("Ready session");

    const needsHistory = await runHistoryCommand({ repoRoot, state: "needs_verification" });
    expect(needsHistory.output).toContain("Needs proof session");
    expect(needsHistory.output).not.toContain("Blocked session");

    const unknownHistory = await runHistoryCommand({ repoRoot, state: "unknown" });
    expect(unknownHistory.output).toContain("Unknown prior session");
    expect(unknownHistory.output).toContain("Current session");
    expect(unknownHistory.output).not.toContain("Ready session");

    const currentHistory = await runHistoryCommand({ repoRoot, state: "current" });
    expect(currentHistory.output).toContain(`[current] ${current.session.task.title}`);
    expect(currentHistory.output).not.toContain(unknown.session.task.title);
  });

  it("shows a clear empty result while preserving malformed-session reporting", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });
    await startSession({
      repoRoot,
      task: "Fix auth callback",
      now: new Date("2026-06-13T10:00:00.000Z"),
      git: { branch: "main", commit: "auth", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await writeFile(join(repoRoot, ".agentflight", "sessions", "broken.json"), "{", "utf8");

    const history = await runHistoryCommand({ repoRoot, task: "billing" });

    expect(history.output).toContain("No AgentFlight sessions matched the history filters.");
    expect(history.output).toContain("Task contains: billing");
    expect(history.output).toContain("Run agentflight history without filters");
    expect(history.output).toContain("Skipped malformed sessions:");
    expect(history.output).toContain("- .agentflight/sessions/broken.json");
    expect(history.output).not.toContain(repoRoot);
  });

  it("rejects invalid history state filters", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });

    for (const state of ["shipped", "", "   "]) {
      await expect(runHistoryCommand({ repoRoot, state })).rejects.toThrow(
        "History state filter must be one of: ready, blocked, needs_verification, unknown, current."
      );
    }
  });

  it("skips schema-corrupted session files without crashing", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });

    await writeFile(
      join(repoRoot, ".agentflight", "sessions", "missing-task-title.json"),
      JSON.stringify({
        id: "af-20260613-100000-missing-title",
        startedAt: "2026-06-13T10:00:00.000Z",
        task: {},
        git: {}
      }),
      "utf8"
    );
    await writeFile(
      join(repoRoot, ".agentflight", "sessions", "missing-receipt-snapshot.json"),
      JSON.stringify({
        id: "af-20260613-100500-bad-receipt",
        startedAt: "2026-06-13T10:05:00.000Z",
        task: { title: "Auth callback fix" },
        git: { branch: "main", commit: "abc", dirty: false, changedFiles: [] },
        reviewReceipts: [
          {
            id: "receipt-1",
            decision: "accepted",
            recordedAt: "2026-06-13T10:06:00.000Z",
            summary: "Looks good"
          }
        ]
      }),
      "utf8"
    );

    const history = await runHistoryCommand({ repoRoot, task: "auth" });

    expect(history.output).toContain("No AgentFlight sessions matched the history filters.");
    expect(history.output).toContain("Skipped malformed sessions:");
    expect(history.output).toContain("- .agentflight/sessions/missing-receipt-snapshot.json");
    expect(history.output).toContain("- .agentflight/sessions/missing-task-title.json");
    expect(history.output).not.toContain(repoRoot);
  });

  it("summarizes malformed session files without crashing", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });
    await writeFile(join(repoRoot, ".agentflight", "sessions", "broken.json"), "{", "utf8");

    const history = await runHistoryCommand({ repoRoot });

    expect(history.output).toContain("No AgentFlight sessions recorded yet.");
    expect(history.output).toContain("Skipped malformed sessions:");
    expect(history.output).toContain("- .agentflight/sessions/broken.json");
    expect(history.output).not.toContain(repoRoot);
  });

  it("caps malformed session path output", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });

    for (const file of ["broken-a.json", "broken-b.json", "broken-c.json", "broken-d.json"]) {
      await writeFile(join(repoRoot, ".agentflight", "sessions", file), "{", "utf8");
    }

    const history = await runHistoryCommand({ repoRoot });

    expect(history.output).toContain("- .agentflight/sessions/broken-a.json");
    expect(history.output).toContain("- .agentflight/sessions/broken-b.json");
    expect(history.output).toContain("- .agentflight/sessions/broken-c.json");
    expect(history.output).not.toContain("- .agentflight/sessions/broken-d.json");
    expect(history.output).toContain("... 1 more malformed session file omitted.");
    expect(history.output).not.toContain(repoRoot);
  });

  it("handles empty local history", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });

    const history = await runHistoryCommand({ repoRoot });

    expect(history.output).toContain("No AgentFlight sessions recorded yet.");
    expect(history.output).toContain("Run agentflight start --task");
  });

  it("rejects invalid history limits", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T09:00:00.000Z") });

    for (const limit of [Number.NaN, 0, -1, 1.5]) {
      await expect(runHistoryCommand({ repoRoot, limit })).rejects.toThrow(
        "History limit must be a positive integer."
      );
    }
  });
});

async function initializeGitRepo(repoRoot: string): Promise<void> {
  await runGit(repoRoot, ["init"]);
  await runGit(repoRoot, ["config", "user.email", "agentflight@example.invalid"]);
  await runGit(repoRoot, ["config", "user.name", "AgentFlight Test"]);
  await runGit(repoRoot, ["add", "README.md", ".agentflight/config.json"]);
  await runGit(repoRoot, ["commit", "-m", "Initial test state"]);
}

async function runGit(repoRoot: string, args: string[]): Promise<void> {
  const result = await runCommand("git", args, { cwd: repoRoot, timeoutMs: 10_000 });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
}

async function writeReportReviewSummary(
  repoRoot: string,
  sessionId: string,
  readiness: { state: string; label: string }
): Promise<void> {
  const sessionPath = join(repoRoot, ".agentflight", "sessions", `${sessionId}.json`);
  const session = JSON.parse(await readFile(sessionPath, "utf8"));

  await saveSession(
    repoRoot,
    addSessionEvent(session, {
      type: "report_generated",
      timestamp: "2026-06-13T12:30:00.000Z",
      title: "Report generated",
      metadata: {
        path: `.agentflight/reports/${sessionId}-proof.md`,
        readiness: {
          state: readiness.state,
          label: readiness.label,
          riskLevel: "medium",
          changedFiles: 1,
          verificationPassed: 1,
          verificationFailed: readiness.state === "ready_for_review" ? 0 : 1
        }
      }
    })
  );
}

async function writeArtifact(
  repoRoot: string,
  sessionId: string,
  suffix: "handoff.md" | "proof.md" | "replay.html",
  content: string
): Promise<void> {
  await mkdir(join(repoRoot, ".agentflight", "reports"), { recursive: true });
  await writeFile(
    join(repoRoot, ".agentflight", "reports", `${sessionId}-${suffix}`),
    content,
    "utf8"
  );
}
