import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTempRepo } from "../helpers/temp.js";
import { runHistoryCommand } from "../../src/commands/history.js";
import { initAgentFlight } from "../../src/core/config.js";
import {
  addSessionEvent,
  addReviewReceipt,
  appendReviewReceipt,
  appendSessionEvent,
  appendVerificationRun,
  buildSessionRecord,
  getLatestReviewReceipt,
  getReviewReceipts,
  getSessionEvents,
  getVerificationRuns,
  listSessionSummaries,
  saveSession,
  startSession
} from "../../src/core/session.js";

describe("session records", () => {
  it("builds deterministic human-readable session metadata", () => {
    const session = buildSessionRecord({
      repoRoot: "/workspace/agentflight",
      task: "Add password reset flow",
      now: new Date("2026-06-13T12:34:56.000Z"),
      git: {
        branch: "main",
        commit: "abc123",
        dirty: true,
        changedFiles: ["src/auth/reset.ts"]
      },
      packageManager: "npm",
      repoSummary: "TypeScript CLI"
    });

    expect(session.id).toBe("af-20260613-123456-add-password-reset-flow");
    expect(session.task.title).toBe("Add password reset flow");
    expect(session.git.branch).toBe("main");
    expect(session.git.dirty).toBe(true);
    expect(session.packageManager).toBe("npm");
    expect(session.repoSummary).toBe("TypeScript CLI");
    expect(session.verificationRuns).toEqual([]);
    const events = session.events ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      id: "evt-20260613-123456-session-started-001",
      type: "session_started",
      timestamp: "2026-06-13T12:34:56.000Z",
      title: "Session started"
    });
  });

  it("treats v0.1 sessions without verificationRuns or events as empty arrays", () => {
    const oldSession = {
      id: "af-old",
      task: { title: "Old session" },
      startedAt: "2026-06-13T12:00:00.000Z",
      repoRoot: "/workspace/agentflight",
      git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
      packageManager: "npm",
      verificationCommands: ["npm test"],
      tools: {
        projscan: { available: false, warnings: [] },
        agentloopkit: { available: false, warnings: [] }
      }
    };

    expect(getVerificationRuns(oldSession)).toEqual([]);
    expect(getSessionEvents(oldSession)).toEqual([]);
    expect(getReviewReceipts(oldSession)).toEqual([]);
    expect(getLatestReviewReceipt(oldSession)).toBeNull();
  });

  it("adds local review receipts without changing captured verification runs", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });
    const result = await startSession({
      repoRoot,
      task: "Receipt session",
      now: new Date("2026-06-13T12:34:56.000Z"),
      git: { branch: "main", commit: "abc123", dirty: true, changedFiles: ["src/auth/reset.ts"] },
      packageManager: "npm",
      verificationCommands: ["npm test"],
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const withRun = {
      ...result.session,
      verificationRuns: [
        {
          command: "npm test",
          startedAt: "2026-06-13T12:35:00.000Z",
          finishedAt: "2026-06-13T12:35:01.000Z",
          durationMs: 1000,
          exitCode: 0,
          status: "passed" as const,
          stdoutPath: ".agentflight/evidence/verification-1.stdout.txt",
          stderrPath: ".agentflight/evidence/verification-1.stderr.txt"
        }
      ]
    };

    const withReceipt = addReviewReceipt(withRun, {
      decision: "accepted",
      recordedAt: "2026-06-13T12:40:00.000Z",
      summary: "Accepted local handoff.",
      snapshot: {
        branch: "main",
        gitCommit: "abc123",
        changedFiles: ["src/auth/reset.ts"],
        readinessState: "ready_for_review",
        verificationPassed: 1,
        verificationFailed: 0,
        artifactPath: ".agentflight/reports/af-receipt-session-handoff.md"
      }
    });

    expect(getVerificationRuns(withReceipt)).toEqual(withRun.verificationRuns);
    expect(getReviewReceipts(withReceipt)).toHaveLength(1);
    expect(getLatestReviewReceipt(withReceipt)).toMatchObject({
      id: "receipt-20260613-124000-accepted-001",
      decision: "accepted",
      recordedAt: "2026-06-13T12:40:00.000Z",
      summary: "Accepted local handoff.",
      snapshot: {
        changedFiles: ["src/auth/reset.ts"],
        readinessState: "ready_for_review",
        verificationPassed: 1,
        verificationFailed: 0
      }
    });
    expect(getSessionEvents(withReceipt).at(-1)).toMatchObject({
      type: "review_receipt_recorded",
      title: "Review receipt recorded",
      metadata: {
        decision: "accepted",
        artifactPath: ".agentflight/reports/af-receipt-session-handoff.md"
      }
    });
  });

  it("persists appended local review receipts to the session and current pointer", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });
    const result = await startSession({
      repoRoot,
      task: "Persist receipt",
      now: new Date("2026-06-13T12:34:56.000Z"),
      git: { branch: "main", commit: "abc123", dirty: true, changedFiles: ["README.md"] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    await appendReviewReceipt(repoRoot, result.session, {
      decision: "accepted",
      recordedAt: "2026-06-13T12:45:00.000Z",
      summary: "Accepted docs handoff.",
      snapshot: {
        branch: "main",
        gitCommit: "abc123",
        changedFiles: ["README.md"],
        readinessState: "ready_for_review",
        verificationPassed: 0,
        verificationFailed: 0
      }
    });

    await expect(
      readFile(join(repoRoot, ".agentflight", "sessions", `${result.session.id}.json`), "utf8")
    ).resolves.toContain("Accepted docs handoff.");
    await expect(
      readFile(join(repoRoot, ".agentflight", "current", "session.json"), "utf8")
    ).resolves.toContain("review_receipt_recorded");
  });

  it("writes session, current pointer, and handoff files", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });

    const result = await startSession({
      repoRoot,
      task: "Dogfood AgentFlight MVP",
      now: new Date("2026-06-13T12:34:56.000Z"),
      git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
      packageManager: "npm",
      verificationCommands: ["npm run typecheck", "npm test", "npm run build"],
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    expect(result.session.id).toBe("af-20260613-123456-dogfood-agentflight-mvp");
    await expect(
      readFile(join(repoRoot, ".agentflight", "sessions", `${result.session.id}.json`), "utf8")
    ).resolves.toContain("Dogfood AgentFlight MVP");
    await expect(
      readFile(join(repoRoot, ".agentflight", "current", "session.json"), "utf8")
    ).resolves.toContain("session_started");
    await expect(
      readFile(join(repoRoot, ".agentflight", "current", "handoff.md"), "utf8")
    ).resolves.toContain("Suggested proof");
  });

  it("escapes unsafe Markdown text in initial handoff files", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });

    await startSession({
      repoRoot,
      task: "Review <script>alert('x')</script>\n## injected heading",
      now: new Date("2026-06-13T12:34:56.000Z"),
      git: {
        branch: "feature/<unsafe>",
        commit: "abc<123>",
        dirty: true,
        changedFiles: ["README.md"]
      },
      packageManager: "npm",
      verificationCommands: [`npm test -- --grep "auth <session>"`],
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    const handoff = await readFile(join(repoRoot, ".agentflight", "current", "handoff.md"), "utf8");

    expect(handoff).toContain("Review &lt;script&gt;alert('x')&lt;/script&gt; ## injected heading");
    expect(handoff).toContain("Git branch: feature/&lt;unsafe&gt;");
    expect(handoff).toContain(`- npm test -- --grep "auth &lt;session&gt;"`);
    expect(handoff).not.toContain("<script>");
    expect(handoff).not.toContain("\n## injected heading");
  });

  it("lists valid session summaries newest first and reports malformed files", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });

    const older = await startSession({
      repoRoot,
      task: "Older task",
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
      task: "Newer task",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "feature/history", commit: "newer", dirty: true, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    await writeFile(join(repoRoot, ".agentflight", "sessions", "broken.json"), "{", "utf8");

    const history = await listSessionSummaries(repoRoot);

    expect(history.sessions.map((session) => session.id)).toEqual([
      newer.session.id,
      older.session.id
    ]);
    expect(history.sessions[0]).toMatchObject({
      taskTitle: "Newer task",
      startedAt: "2026-06-13T11:00:00.000Z",
      branch: "feature/history",
      verificationPassed: 0,
      verificationFailed: 0
    });
    expect(history.skipped).toHaveLength(1);
    expect(history.skipped[0]?.path).toContain("broken.json");
  });

  it("extracts latest recorded artifact readiness from report and replay events", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });

    const result = await startSession({
      repoRoot,
      task: "Review recorded readiness",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const withReport = addSessionEvent(result.session, {
      type: "report_generated",
      timestamp: "2026-06-13T11:05:00.000Z",
      title: "Report generated",
      metadata: {
        path: ".agentflight/reports/af-test-proof.md",
        readiness: {
          state: "needs_verification",
          label: "Needs verification",
          riskLevel: "medium",
          changedFiles: 2,
          verificationPassed: 0,
          verificationFailed: 0
        }
      }
    });
    const withReplay = addSessionEvent(withReport, {
      type: "replay_generated",
      timestamp: "2026-06-13T11:06:00.000Z",
      title: "Replay generated",
      metadata: {
        path: ".agentflight/reports/af-test-replay.html",
        readiness: {
          state: "ready_for_review",
          label: "Ready for review",
          riskLevel: "low",
          changedFiles: 1,
          verificationPassed: 1,
          verificationFailed: 0
        }
      }
    });
    await saveSession(repoRoot, withReplay);

    const history = await listSessionSummaries(repoRoot);

    expect(history.sessions[0]?.latestReview).toEqual({
      state: "ready_for_review",
      label: "Ready for review",
      riskLevel: "low",
      changedFiles: 1,
      verificationPassed: 1,
      verificationFailed: 0,
      artifactPath: ".agentflight/reports/af-test-replay.html",
      generatedAt: "2026-06-13T11:06:00.000Z"
    });
  });

  it("preserves clean-worktree readiness from artifact metadata", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });

    const result = await startSession({
      repoRoot,
      task: "Clean readiness",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await saveSession(
      repoRoot,
      addSessionEvent(result.session, {
        type: "report_generated",
        timestamp: "2026-06-13T11:05:00.000Z",
        title: "Report generated",
        metadata: {
          path: ".agentflight/reports/af-test-proof.md",
          readiness: {
            state: "clean_worktree",
            label: "Clean worktree",
            riskLevel: "unknown",
            changedFiles: 0,
            verificationPassed: 1,
            verificationFailed: 0
          }
        }
      })
    );

    const history = await listSessionSummaries(repoRoot);

    expect(history.sessions[0]?.latestReview).toMatchObject({
      state: "clean_worktree",
      label: "Clean worktree",
      riskLevel: "unknown",
      changedFiles: 0,
      verificationPassed: 1,
      verificationFailed: 0
    });
  });

  it("prefers review-ready artifact metadata over later clean-worktree metadata", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });

    const result = await startSession({
      repoRoot,
      task: "Prefer review artifact",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const withReadyReplay = addSessionEvent(result.session, {
      type: "replay_generated",
      timestamp: "2026-06-13T11:05:00.000Z",
      title: "Replay generated",
      metadata: {
        path: ".agentflight/reports/af-test-replay.html",
        readiness: {
          state: "ready_for_review",
          label: "Ready for review",
          riskLevel: "medium",
          changedFiles: 2,
          verificationPassed: 1,
          verificationFailed: 0
        }
      }
    });
    const withCleanReport = addSessionEvent(withReadyReplay, {
      type: "report_generated",
      timestamp: "2026-06-13T11:10:00.000Z",
      title: "Report generated",
      metadata: {
        path: ".agentflight/reports/af-test-proof.md",
        readiness: {
          state: "clean_worktree",
          label: "Clean worktree",
          riskLevel: "none",
          changedFiles: 0,
          verificationPassed: 1,
          verificationFailed: 0
        }
      }
    });
    await saveSession(repoRoot, withCleanReport);

    const history = await listSessionSummaries(repoRoot);

    expect(history.sessions[0]?.latestReview).toEqual({
      state: "ready_for_review",
      label: "Ready for review",
      riskLevel: "medium",
      changedFiles: 2,
      verificationPassed: 1,
      verificationFailed: 0,
      artifactPath: ".agentflight/reports/af-test-replay.html",
      generatedAt: "2026-06-13T11:05:00.000Z"
    });
  });

  it("ignores malformed artifact readiness metadata in session summaries", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });

    const result = await startSession({
      repoRoot,
      task: "Malformed recorded readiness",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await saveSession(
      repoRoot,
      addSessionEvent(result.session, {
        type: "report_generated",
        timestamp: "2026-06-13T11:05:00.000Z",
        title: "Report generated",
        metadata: {
          path: ".agentflight/reports/af-test-proof.md",
          readiness: {
            state: "ready_for_review",
            label: "Ready for review",
            riskLevel: "low",
            changedFiles: "one",
            verificationPassed: 1,
            verificationFailed: 0
          }
        }
      })
    );

    const history = await listSessionSummaries(repoRoot);

    expect(history.sessions[0]?.latestReview).toBeUndefined();
  });

  it("disambiguates colliding session IDs instead of skipping writes or desyncing current session", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });
    const sameNow = new Date("2026-06-13T12:34:56.000Z");
    const common = {
      repoRoot,
      task: "Same second task",
      now: sameNow,
      git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    };

    const first = await startSession(common);
    const second = await startSession(common);
    const third = await startSession(common);

    expect(first.session.id).toBe("af-20260613-123456-same-second-task");
    expect(second.session.id).toBe("af-20260613-123456-same-second-task-2");
    expect(third.session.id).toBe("af-20260613-123456-same-second-task-3");

    const current = JSON.parse(
      await readFile(join(repoRoot, ".agentflight", "current", "session.json"), "utf8")
    );
    expect(current.id).toBe(third.session.id);

    for (const started of [first, second, third]) {
      const persisted = JSON.parse(await readFile(started.sessionPath, "utf8"));
      expect(persisted.id).toBe(started.session.id);
    }
  });

  it("does not overwrite current/session.json when updating an older session after a newer session started (AF-14)", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });

    const older = await startSession({
      repoRoot,
      task: "Older active task",
      now: new Date("2026-06-13T12:01:00.000Z"),
      git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const newer = await startSession({
      repoRoot,
      task: "Newer active task",
      now: new Date("2026-06-13T12:02:00.000Z"),
      git: { branch: "main", commit: "def456", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    await appendSessionEvent(repoRoot, older.session, {
      type: "snapshot_created",
      timestamp: "2026-06-13T12:03:00.000Z",
      title: "Late event on older session"
    });

    const current = JSON.parse(
      await readFile(join(repoRoot, ".agentflight", "current", "session.json"), "utf8")
    ) as { id: string };
    expect(current.id).toBe(newer.session.id);

    const persistedOlder = JSON.parse(await readFile(older.sessionPath, "utf8")) as {
      events: Array<{ title: string }>;
    };
    expect(persistedOlder.events.some((e) => e.title === "Late event on older session")).toBe(true);
  });

  it("skips sessions with non-string startedAt and sorts invalid startedAt deterministically", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });

    const older = await startSession({
      repoRoot,
      task: "Older valid session",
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
      task: "Newer valid session",
      now: new Date("2026-06-13T11:00:00.000Z"),
      git: { branch: "main", commit: "newer", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    const invalidDateSession = {
      ...older.session,
      id: "af-20260613-invalid-date",
      task: { title: "Invalid date string" },
      startedAt: "not-a-valid-date"
    };
    await writeFile(
      join(repoRoot, ".agentflight", "sessions", "af-20260613-invalid-date.json"),
      JSON.stringify(invalidDateSession, null, 2),
      "utf8"
    );

    const missingStartedAtSession = {
      ...older.session,
      id: "af-20260613-missing-started-at",
      task: { title: "Missing startedAt" },
      startedAt: undefined
    };
    await writeFile(
      join(repoRoot, ".agentflight", "sessions", "af-20260613-missing-started-at.json"),
      JSON.stringify(missingStartedAtSession, null, 2),
      "utf8"
    );

    const history = await listSessionSummaries(repoRoot);

    expect(history.sessions.map((session) => session.id)).toEqual([
      newer.session.id,
      older.session.id,
      "af-20260613-invalid-date"
    ]);
    expect(history.skipped).toEqual([
      expect.objectContaining({
        path: expect.stringContaining("af-20260613-missing-started-at.json")
      })
    ]);
  });

  it("recovers and repairs corrupt or non-object session files while rejecting unsafe ids", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });
    const started = await startSession({
      repoRoot,
      task: "Recover corrupt session",
      now: new Date("2026-06-13T12:34:56.000Z"),
      git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    for (const payload of ["{", "null", "[]", JSON.stringify({ id: started.session.id })]) {
      await writeFile(started.sessionPath, payload, "utf8");
      const updated = await appendSessionEvent(repoRoot, started.session, {
        type: "snapshot_created",
        timestamp: "2026-06-13T12:35:00.000Z",
        title: `Recovered from ${payload}`
      });
      const persisted = JSON.parse(await readFile(started.sessionPath, "utf8")) as {
        id: string;
        events: Array<{ title: string }>;
      };
      expect(persisted.id).toBe(started.session.id);
      expect(updated.events?.at(-1)?.title).toBe(`Recovered from ${payload}`);
      expect(persisted.events.at(-1)?.title).toBe(`Recovered from ${payload}`);
    }

    await writeFile(started.sessionPath, JSON.stringify({ id: "../evil" }), "utf8");
    await expect(
      appendSessionEvent(repoRoot, started.session, {
        type: "snapshot_created",
        timestamp: "2026-06-13T12:36:00.000Z",
        title: "Should reject unsafe id"
      })
    ).rejects.toThrow("Unsafe AgentFlight session id in local session metadata.");
  });

  it("skips malformed session shapes and unsafe ids in listSessionSummaries and history filtering", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });
    const valid = await startSession({
      repoRoot,
      task: "Auth valid session",
      now: new Date("2026-06-13T12:00:00.000Z"),
      git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const sessionsDir = join(repoRoot, ".agentflight", "sessions");
    await writeFile(
      join(sessionsDir, "missing-task-title.json"),
      JSON.stringify({
        id: "af-20260613-missing-title",
        startedAt: "2026-06-13T12:00:00.000Z",
        task: {},
        git: {}
      }),
      "utf8"
    );
    await writeFile(
      join(sessionsDir, "bad-events.json"),
      JSON.stringify({
        id: "af-20260613-bad-events",
        startedAt: "2026-06-13T12:00:00.000Z",
        task: { title: "Bad events" },
        git: {},
        events: "bad"
      }),
      "utf8"
    );
    await writeFile(
      join(sessionsDir, "unsafe-id.json"),
      JSON.stringify({
        id: "../evil",
        startedAt: "2026-06-13T12:00:00.000Z",
        task: { title: "Unsafe id" },
        git: {}
      }),
      "utf8"
    );

    const summaries = await listSessionSummaries(repoRoot);
    expect(summaries.sessions.map((session) => session.id)).toEqual([valid.session.id]);
    expect(summaries.skipped.map((item) => item.path)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("missing-task-title.json"),
        expect.stringContaining("bad-events.json"),
        expect.stringContaining("unsafe-id.json")
      ])
    );

    const history = await runHistoryCommand({ repoRoot, task: "auth" });
    expect(history.output).toContain(valid.session.id);
  });

  it("repairs corrupt current/session.json with unsafe or empty id on saveSession", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });
    const started = await startSession({
      repoRoot,
      task: "Repair current pointer",
      now: new Date("2026-06-13T12:34:56.000Z"),
      git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    for (const corrupt of ['{"id":"../evil"}', '{"id":""}']) {
      await writeFile(started.currentSessionPath, corrupt, "utf8");
      await saveSession(repoRoot, started.session);
      const current = JSON.parse(await readFile(started.currentSessionPath, "utf8")) as {
        id: string;
      };
      expect(current.id).toBe(started.session.id);
    }
  });

  it("rejects saving a session with an unsafe id", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });
    const session = {
      ...buildSessionRecord({
        repoRoot,
        task: "Unsafe save",
        now: new Date("2026-06-13T12:34:56.000Z"),
        git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
        packageManager: "npm"
      }),
      id: "../escape"
    };

    await expect(saveSession(repoRoot, session)).rejects.toThrow(
      "Unsafe AgentFlight session id in local session metadata."
    );
  });

  it("persists baseRef across appendSessionEvent and appendVerificationRun", async () => {
    const repoRoot = await createTempRepo();
    await initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") });
    const started = await startSession({
      repoRoot,
      task: "Persist baseRef",
      baseRef: "origin/main",
      now: new Date("2026-06-13T12:34:56.000Z"),
      git: { branch: "feature/test", commit: "abc123", dirty: false, changedFiles: [] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    const afterEvent = await appendSessionEvent(repoRoot, started.session, {
      type: "snapshot_created",
      timestamp: "2026-06-13T12:35:00.000Z",
      title: "Snapshot"
    });
    expect(afterEvent.baseRef).toBe("origin/main");

    const afterRun = await appendVerificationRun(repoRoot, afterEvent, {
      command: "npm test",
      startedAt: "2026-06-13T12:36:00.000Z",
      finishedAt: "2026-06-13T12:36:01.000Z",
      durationMs: 1000,
      exitCode: 0,
      status: "passed",
      stdoutPath: ".agentflight/evidence/v1.stdout.txt",
      stderrPath: ".agentflight/evidence/v1.stderr.txt"
    });
    expect(afterRun.baseRef).toBe("origin/main");

    const persisted = JSON.parse(await readFile(started.sessionPath, "utf8")) as {
      baseRef?: string;
    };
    expect(persisted.baseRef).toBe("origin/main");
  });
});
