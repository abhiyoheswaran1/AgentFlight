import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTempRepo } from "../helpers/temp.js";
import {
  buildProofCalibration,
  loadProofCalibrationHistory
} from "../../src/core/proof-calibration.js";
import type { AgentFlightSession, ProofSnapshot, VerificationRun } from "../../src/types/index.js";

describe("proof calibration", () => {
  it("suggests proof commands from similar ready local handoffs when current proof is weaker", () => {
    const calibration = buildProofCalibration({
      currentSessionId: "af-current",
      changedFiles: ["src/auth/session.ts"],
      verificationRuns: [verificationRun("npm test", "passed")],
      verificationCommands: ["npm test", "npm run e2e:auth"],
      historicalSessions: [
        readySession({
          id: "af-auth-1",
          changedFiles: ["src/auth/session.ts"],
          commands: ["npm test", "npm run e2e:auth"]
        }),
        readySession({
          id: "af-auth-2",
          changedFiles: ["src/auth/password.ts"],
          commands: ["npm test", "npm run e2e:auth"]
        }),
        readySession({
          id: "af-docs",
          changedFiles: ["docs/usage.md"],
          commands: ["npm test"]
        })
      ]
    });

    expect(calibration).toMatchObject({
      state: "under_proven",
      similarReadySessions: 2,
      suggestions: [
        {
          status: "under_proven",
          category: "auth",
          suggestedCommand: "npm run e2e:auth",
          similarReadySessions: 2
        }
      ]
    });
    expect(calibration.summary).toContain("Similar local ready handoffs");
    expect(calibration.suggestions[0]?.message).toContain("auth changes");
    expect(calibration.suggestions[0]?.currentProof).toEqual(["npm test"]);
    expect(calibration.suggestions[0]?.historicalProof).toEqual(["npm run e2e:auth", "npm test"]);
  });

  it("stays quiet when there are not enough similar ready handoffs", () => {
    const calibration = buildProofCalibration({
      currentSessionId: "af-current",
      changedFiles: ["src/auth/session.ts"],
      verificationRuns: [verificationRun("npm test", "passed")],
      verificationCommands: ["npm test", "npm run e2e:auth"],
      historicalSessions: [
        readySession({
          id: "af-auth-1",
          changedFiles: ["src/auth/session.ts"],
          commands: ["npm test", "npm run e2e:auth"]
        })
      ]
    });

    expect(calibration).toMatchObject({
      state: "no_history",
      similarReadySessions: 1,
      suggestions: []
    });
  });

  it("does not suggest historical commands that are not configured for current proof", () => {
    const calibration = buildProofCalibration({
      currentSessionId: "af-current",
      changedFiles: ["src/auth/session.ts"],
      verificationRuns: [verificationRun("npm test", "passed")],
      verificationCommands: ["npm test"],
      historicalSessions: [
        readySession({
          id: "af-auth-1",
          changedFiles: ["src/auth/session.ts"],
          commands: ["npm test", "npm run e2e:auth"]
        }),
        readySession({
          id: "af-auth-2",
          changedFiles: ["src/auth/password.ts"],
          commands: ["npm test", "npm run e2e:auth"]
        })
      ]
    });

    expect(calibration).toMatchObject({
      state: "aligned",
      similarReadySessions: 2,
      suggestions: []
    });
  });

  it("prefers accepted receipt sessions over ready-only handoffs when calibrating proof", () => {
    const calibration = buildProofCalibration({
      currentSessionId: "af-current",
      changedFiles: ["src/auth/session.ts"],
      verificationRuns: [verificationRun("npm test", "passed")],
      verificationCommands: ["npm test", "npm run e2e:auth"],
      historicalSessions: [
        acceptedSession({
          id: "af-accepted-1",
          changedFiles: ["src/auth/session.ts"],
          commands: ["npm test"]
        }),
        acceptedSession({
          id: "af-accepted-2",
          changedFiles: ["src/auth/password.ts"],
          commands: ["npm test"]
        }),
        readySession({
          id: "af-ready-1",
          changedFiles: ["src/auth/session.ts"],
          commands: ["npm test", "npm run e2e:auth"]
        }),
        readySession({
          id: "af-ready-2",
          changedFiles: ["src/auth/password.ts"],
          commands: ["npm test", "npm run e2e:auth"]
        })
      ]
    });

    expect(calibration).toMatchObject({
      state: "aligned",
      similarReadySessions: 2,
      suggestions: []
    });
  });

  it("ignores verification runs recorded after an accepted handoff when calibrating proof", () => {
    const calibration = buildProofCalibration({
      currentSessionId: "af-current",
      changedFiles: ["src/auth/session.ts"],
      verificationRuns: [verificationRun("npm test", "passed")],
      verificationCommands: ["npm test", "npm run e2e:auth"],
      historicalSessions: [
        withPostReceiptRun(
          acceptedSession({
            id: "af-accepted-1",
            changedFiles: ["src/auth/session.ts"],
            commands: ["npm test"]
          }),
          "npm run e2e:auth"
        ),
        withPostReceiptRun(
          acceptedSession({
            id: "af-accepted-2",
            changedFiles: ["src/auth/password.ts"],
            commands: ["npm test"]
          }),
          "npm run e2e:auth"
        )
      ]
    });

    expect(calibration).toMatchObject({
      state: "aligned",
      similarReadySessions: 2,
      suggestions: []
    });
  });

  it("falls back to ready-only handoffs when accepted receipt history is sparse", () => {
    const calibration = buildProofCalibration({
      currentSessionId: "af-current",
      changedFiles: ["src/auth/session.ts"],
      verificationRuns: [verificationRun("npm test", "passed")],
      verificationCommands: ["npm test", "npm run e2e:auth"],
      historicalSessions: [
        acceptedSession({
          id: "af-accepted-1",
          changedFiles: ["src/auth/session.ts"],
          commands: ["npm test"]
        }),
        readySession({
          id: "af-ready-1",
          changedFiles: ["src/auth/session.ts"],
          commands: ["npm test", "npm run e2e:auth"]
        }),
        readySession({
          id: "af-ready-2",
          changedFiles: ["src/auth/password.ts"],
          commands: ["npm test", "npm run e2e:auth"]
        })
      ]
    });

    expect(calibration).toMatchObject({
      state: "under_proven",
      similarReadySessions: 3,
      suggestions: [
        {
          suggestedCommand: "npm run e2e:auth"
        }
      ]
    });
  });

  it("does not treat docs-only history as missing automated proof", () => {
    const calibration = buildProofCalibration({
      currentSessionId: "af-current",
      changedFiles: ["README.md"],
      verificationRuns: [verificationRun("npm run format:check", "passed")],
      verificationCommands: ["npm run format:check", "npm pack --dry-run"],
      historicalSessions: [
        readySession({
          id: "af-docs-1",
          changedFiles: ["README.md"],
          commands: ["npm run format:check", "npm pack --dry-run"]
        }),
        readySession({
          id: "af-docs-2",
          changedFiles: ["docs/usage.md"],
          commands: ["npm run format:check", "npm pack --dry-run"]
        })
      ]
    });

    expect(calibration).toMatchObject({
      state: "no_history",
      similarReadySessions: 0,
      suggestions: []
    });
  });

  it("loads only bounded local session metadata without copying evidence output", async () => {
    const repoRoot = await createTempRepo();
    const sessionsPath = join(repoRoot, ".agentflight", "sessions");
    const evidencePath = join(repoRoot, ".agentflight", "evidence", "af-auth-1");
    await mkdir(sessionsPath, { recursive: true });
    await mkdir(evidencePath, { recursive: true });
    await writeFile(join(evidencePath, "verification-1.stdout.txt"), "SECRET_STDOUT\n", "utf8");
    await writeFile(join(evidencePath, "verification-1.stderr.txt"), "SECRET_STDERR\n", "utf8");

    await writeSession(repoRoot, readySession({ id: "af-auth-1", commands: ["npm test"] }));
    await writeSession(repoRoot, readySession({ id: "af-auth-2", commands: ["npm test"] }));
    await writeSession(repoRoot, blockedSession({ id: "af-blocked", commands: ["npm test"] }));
    await writeSession(repoRoot, readySession({ id: "af-current", commands: ["npm test"] }));
    await writeFile(join(sessionsPath, "broken.json"), "{", "utf8");

    const history = await loadProofCalibrationHistory(repoRoot, {
      currentSessionId: "af-current",
      limit: 2
    });

    expect(history.sessions.map((session) => session.id)).toEqual(["af-auth-2", "af-auth-1"]);
    expect(history.skipped).toHaveLength(1);
    expect(JSON.stringify(history.sessions)).not.toContain("SECRET_STDOUT");
    expect(JSON.stringify(history.sessions)).not.toContain("SECRET_STDERR");
  });

  it("stops parsing session history after enough newest ready sessions are loaded", async () => {
    const repoRoot = await createTempRepo();
    const sessionsPath = join(repoRoot, ".agentflight", "sessions");
    await mkdir(sessionsPath, { recursive: true });

    await writeSession(
      repoRoot,
      readySession({ id: "af-20260614-120300-newest", commands: ["npm test"] })
    );
    await writeSession(
      repoRoot,
      readySession({ id: "af-20260614-120200-next", commands: ["npm test"] })
    );
    await writeFile(join(sessionsPath, "af-20260614-120100-broken.json"), "{", "utf8");

    const history = await loadProofCalibrationHistory(repoRoot, { limit: 2 });

    expect(history.sessions.map((session) => session.id)).toEqual([
      "af-20260614-120300-newest",
      "af-20260614-120200-next"
    ]);
    expect(history.skipped).toEqual([]);
  });

  it("skips valid-JSON but malformed session shapes (null, array, empty object, missing git) without crashing (AF-07)", async () => {
    const repoRoot = await createTempRepo();
    const sessionsPath = join(repoRoot, ".agentflight", "sessions");
    await mkdir(sessionsPath, { recursive: true });

    await writeFile(join(sessionsPath, "af-null.json"), "null\n", "utf8");
    await writeFile(join(sessionsPath, "af-array.json"), "[]\n", "utf8");
    await writeFile(join(sessionsPath, "af-empty.json"), "{}\n", "utf8");
    await writeFile(
      join(sessionsPath, "af-missing-git.json"),
      JSON.stringify({ id: "af-missing-git", task: { title: "Missing git" } }),
      "utf8"
    );
    await writeFile(
      join(sessionsPath, "af-null-run.json"),
      JSON.stringify({
        id: "af-null-run",
        git: { branch: "main", commit: "abc123", dirty: true, changedFiles: ["src/a.ts"] },
        verificationRuns: [null]
      }),
      "utf8"
    );
    await writeFile(
      join(sessionsPath, "af-bad-run-command.json"),
      JSON.stringify({
        id: "af-bad-run-command",
        git: { branch: "main", commit: "abc123", dirty: true, changedFiles: ["src/a.ts"] },
        verificationRuns: [{ status: "passed", command: 123 }]
      }),
      "utf8"
    );
    await writeFile(
      join(sessionsPath, "af-receipt-missing-snapshot.json"),
      JSON.stringify({
        id: "af-receipt-missing-snapshot",
        git: { branch: "main", commit: "abc123", dirty: true, changedFiles: ["src/a.ts"] },
        reviewReceipts: [{ decision: "accepted" }]
      }),
      "utf8"
    );
    await writeFile(
      join(sessionsPath, "af-null-event.json"),
      JSON.stringify({
        id: "af-null-event",
        git: { branch: "main", commit: "abc123", dirty: true, changedFiles: ["src/a.ts"] },
        events: [null]
      }),
      "utf8"
    );
    await writeSession(repoRoot, readySession({ id: "af-valid-1", commands: ["npm test"] }));

    const history = await loadProofCalibrationHistory(repoRoot);

    expect(history.sessions.map((s) => s.id)).toEqual(["af-valid-1"]);
    expect(history.skipped).toHaveLength(8);
  });

  it("excludes ready sessions overridden by a newer blocked or needs_changes receipt", async () => {
    const repoRoot = await createTempRepo();
    const sessionsPath = join(repoRoot, ".agentflight", "sessions");
    await mkdir(sessionsPath, { recursive: true });

    const blockedAfterReady = withReviewReceipt(
      readySession({ id: "af-blocked-receipt", commands: ["npm test", "npm run e2e:auth"] }),
      "blocked",
      "2026-06-14T12:20:00.000Z"
    );
    const needsChangesAfterReady = withReviewReceipt(
      readySession({
        id: "af-needs-changes-receipt",
        commands: ["npm test", "npm run e2e:auth"]
      }),
      "needs_changes",
      "2026-06-14T12:20:00.000Z"
    );
    const readyAfterBlocked = {
      ...withReviewReceipt(
        readySession({ id: "af-superseded-block", commands: ["npm test", "npm run e2e:auth"] }),
        "blocked",
        "2026-06-14T12:05:00.000Z"
      )
    };
    const validReady = readySession({
      id: "af-valid-ready",
      commands: ["npm test", "npm run e2e:auth"]
    });

    await writeSession(repoRoot, blockedAfterReady);
    await writeSession(repoRoot, needsChangesAfterReady);
    await writeSession(repoRoot, readyAfterBlocked);
    await writeSession(repoRoot, validReady);

    const history = await loadProofCalibrationHistory(repoRoot);
    expect(history.sessions.map((s) => s.id).sort()).toEqual([
      "af-superseded-block",
      "af-valid-ready"
    ]);

    const calibration = buildProofCalibration({
      currentSessionId: "af-current",
      changedFiles: ["src/auth/session.ts"],
      verificationRuns: [verificationRun("npm test", "passed")],
      verificationCommands: ["npm test", "npm run e2e:auth"],
      historicalSessions: [blockedAfterReady, needsChangesAfterReady, validReady]
    });
    expect(calibration).toMatchObject({
      state: "no_history",
      similarReadySessions: 1,
      suggestions: []
    });
  });
});

function readySession(options: {
  id: string;
  changedFiles?: string[];
  commands: string[];
}): AgentFlightSession {
  return session({
    ...options,
    readinessState: "ready_for_review"
  });
}

function acceptedSession(options: {
  id: string;
  changedFiles?: string[];
  commands: string[];
}): AgentFlightSession {
  const base = readySession(options);
  const changedFiles = options.changedFiles ?? ["src/auth/session.ts"];
  return {
    ...base,
    reviewReceipts: [
      {
        id: `receipt-${options.id}`,
        decision: "accepted",
        recordedAt: "2026-06-14T12:20:00.000Z",
        summary: "Accepted local handoff.",
        snapshot: {
          branch: "main",
          gitCommit: "abc123",
          changedFiles,
          readinessState: "ready_for_review",
          verificationPassed: options.commands.length,
          verificationFailed: 0,
          artifactPath: `.agentflight/reports/${options.id}-handoff.md`,
          proofSnapshot: proofSnapshot(changedFiles)
        }
      }
    ]
  };
}

function withReviewReceipt(
  session: AgentFlightSession,
  decision: "blocked" | "needs_changes",
  recordedAt: string
): AgentFlightSession {
  const changedFiles = session.git.changedFiles;
  return {
    ...session,
    reviewReceipts: [
      {
        id: `receipt-${session.id}`,
        decision,
        recordedAt,
        summary: `Reviewer marked handoff as ${decision}.`,
        snapshot: {
          branch: "main",
          gitCommit: "abc123",
          changedFiles,
          readinessState: "ready_for_review",
          verificationPassed: session.verificationRuns?.length ?? 0,
          verificationFailed: 0,
          artifactPath: `.agentflight/reports/${session.id}-handoff.md`,
          proofSnapshot: proofSnapshot(changedFiles)
        }
      }
    ]
  };
}

function withPostReceiptRun(session: AgentFlightSession, command: string): AgentFlightSession {
  const changedFiles = session.git.changedFiles;
  return {
    ...session,
    verificationRuns: [
      ...(session.verificationRuns ?? []),
      verificationRun(command, "passed", {
        startedAt: "2026-06-14T12:25:00.000Z",
        finishedAt: "2026-06-14T12:25:05.000Z",
        proofSnapshot: proofSnapshot(changedFiles)
      })
    ]
  };
}

function blockedSession(options: {
  id: string;
  changedFiles?: string[];
  commands: string[];
}): AgentFlightSession {
  return session({
    ...options,
    readinessState: "needs_verification"
  });
}

function session(options: {
  id: string;
  changedFiles?: string[];
  commands: string[];
  readinessState: "ready_for_review" | "needs_verification";
}): AgentFlightSession {
  const changedFiles = options.changedFiles ?? ["src/auth/session.ts"];
  return {
    id: options.id,
    task: { title: options.id },
    startedAt: `2026-06-14T12:${options.id.endsWith("2") ? "02" : "01"}:00.000Z`,
    repoRoot: "/repo",
    git: { branch: "main", commit: "abc123", dirty: true, changedFiles },
    packageManager: "npm",
    verificationCommands: options.commands,
    verificationRuns: options.commands.map((command) =>
      verificationRun(command, "passed", {
        proofSnapshot: proofSnapshot(changedFiles)
      })
    ),
    events: [
      {
        id: `evt-${options.id}-report`,
        type: "report_generated",
        timestamp: "2026-06-14T12:10:00.000Z",
        title: "Report generated",
        metadata: {
          path: `.agentflight/reports/${options.id}-proof.md`,
          readiness: {
            state: options.readinessState,
            label:
              options.readinessState === "ready_for_review"
                ? "Ready for review"
                : "Needs verification",
            riskLevel: "high",
            changedFiles: changedFiles.length,
            verificationPassed: options.commands.length,
            verificationFailed: 0
          }
        }
      }
    ],
    tools: {
      projscan: { available: false, warnings: [] },
      agentloopkit: { available: false, warnings: [] }
    }
  };
}

async function writeSession(repoRoot: string, session: AgentFlightSession): Promise<void> {
  await writeFile(
    join(repoRoot, ".agentflight", "sessions", `${session.id}.json`),
    `${JSON.stringify(session, null, 2)}\n`,
    "utf8"
  );
}

function verificationRun(
  command: string,
  status: "passed" | "failed",
  overrides: Partial<VerificationRun> = {}
): VerificationRun {
  return {
    command,
    startedAt: "2026-06-14T12:01:00.000Z",
    finishedAt: "2026-06-14T12:01:05.000Z",
    durationMs: 5000,
    exitCode: status === "passed" ? 0 : 1,
    status,
    stdoutPath: `.agentflight/evidence/af-auth-1/verification-1.stdout.txt`,
    stderrPath: `.agentflight/evidence/af-auth-1/verification-1.stderr.txt`,
    ...overrides
  };
}

function proofSnapshot(changedFiles: string[]): ProofSnapshot {
  return {
    schemaVersion: 1,
    capturedAt: "2026-06-14T12:01:05.000Z",
    gitCommit: "abc123",
    source: "git_status",
    changedFiles,
    hashAlgorithm: "sha256",
    files: changedFiles.map((file) => ({
      path: file,
      state: "present",
      size: 1,
      sha256: `${file}-hash`
    })),
    fingerprintHash: changedFiles.join("|")
  };
}
