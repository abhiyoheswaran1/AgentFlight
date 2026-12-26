import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTempRepo } from "../helpers/temp.js";
import {
  buildAgentFlightResult,
  createAgentFlightResult,
  detectScopeDrift,
  formatAgentLoopKitReconciliationCommand,
  matchVerificationGates,
  loadBaseframeIntegrationContext,
  updateBaseframeWorkflowManifest
} from "../../src/core/baseframe.js";
import { buildSessionRecord } from "../../src/core/session.js";
import type {
  AgentFlightSession,
  AgentLoopKitTaskContractV1,
  ProjScanAssessmentV1,
  VerificationRun
} from "../../src/types/index.js";

const taskId = "auth-password-reset-20260626-01";

describe("Baseframe integration contracts", () => {
  it("loads valid AgentLoopKit and ProjScan contracts into session context", async () => {
    const repoRoot = await createBaseframeFixtureRepo();

    const context = await loadBaseframeIntegrationContext({
      repoRoot,
      taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
    });

    expect(context).toEqual({
      schemaVersion: "1.0",
      taskId,
      projscanAssessmentPath: `.baseframe/evidence/${taskId}/projscan-assessment.json`,
      agentloopkitTaskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`,
      expectedScope: {
        allowedPaths: ["src/auth/**", "tests/auth/**"],
        excludedPaths: ["package.json", "package-lock.json"]
      },
      requiredVerification: [
        {
          id: "typecheck",
          command: "npm run typecheck",
          reason: "TypeScript must compile.",
          required: true
        },
        {
          id: "auth-tests",
          command: "npm test -- auth",
          reason: "Authentication tests must pass.",
          required: true
        },
        {
          id: "build",
          command: "npm run build",
          reason: "Package build must succeed.",
          required: true
        }
      ],
      importedReviewFocus: [
        {
          path: "src/auth/reset.ts",
          priority: "high",
          reasons: ["authentication-sensitive change", "token lifecycle"],
          source: "projscan"
        },
        {
          path: "src/auth/reset.ts",
          priority: "high",
          reasons: ["acceptance-critical implementation file"],
          source: "agentloopkit"
        }
      ]
    });
  });

  it("fails clearly when task IDs conflict", async () => {
    const repoRoot = await createBaseframeFixtureRepo({
      assessment: { taskId: "different-task" }
    });

    await expect(
      loadBaseframeIntegrationContext({
        repoRoot,
        taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
      })
    ).rejects.toThrow(
      'Baseframe task ID mismatch: AgentLoopKit "auth-password-reset-20260626-01" does not match ProjScan "different-task".'
    );
  });

  it("rejects malformed schemas and unsafe local paths", async () => {
    const repoRoot = await createBaseframeFixtureRepo({
      task: { schemaVersion: "2.0" } as unknown as Partial<AgentLoopKitTaskContractV1>
    });

    await expect(
      loadBaseframeIntegrationContext({
        repoRoot,
        taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
      })
    ).rejects.toThrow('Invalid AgentLoopKit task contract: expected schemaVersion "1.0".');

    await expect(
      loadBaseframeIntegrationContext({
        repoRoot,
        taskPath: "../outside/agentloopkit-task.json"
      })
    ).rejects.toThrow("Unsafe Baseframe path");
  });

  it("rejects unsafe traversal and absolute paths inside contract path lists", async () => {
    const repoWithTraversal = await createBaseframeFixtureRepo({
      task: {
        scope: {
          allowedPaths: ["../outside/**"],
          reviewFirst: [],
          excludedPaths: []
        }
      }
    });
    await expect(
      loadBaseframeIntegrationContext({
        repoRoot: repoWithTraversal,
        taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
      })
    ).rejects.toThrow("Unsafe Baseframe path in AgentLoopKit scope.allowedPaths");

    const repoWithAbsolute = await createBaseframeFixtureRepo({
      task: {
        scope: {
          allowedPaths: ["src/auth/**"],
          reviewFirst: [],
          excludedPaths: ["/etc/passwd"]
        }
      }
    });
    await expect(
      loadBaseframeIntegrationContext({
        repoRoot: repoWithAbsolute,
        taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
      })
    ).rejects.toThrow("Unsafe Baseframe path in AgentLoopKit scope.excludedPaths");
  });

  it("formats AgentLoopKit reconciliation commands with --baseframe-task-id", () => {
    const command = formatAgentLoopKitReconciliationCommand(
      taskId,
      `.baseframe/evidence/${taskId}/agentflight-result.json`
    );
    expect(command).toContain(`--baseframe-task-id ${taskId}`);
    expect(command).not.toContain(`--task ${taskId}`);
    expect(command).toContain(
      `--from-agentflight .baseframe/evidence/${taskId}/agentflight-result.json`
    );
  });

  it("matches zero-directory **/ globs in scope drift detection", () => {
    expect(
      detectScopeDrift({
        changedFiles: ["src/index.ts", "src/auth/reset.ts", ".env", "config/.env"],
        allowedPaths: ["src/**/*.ts"],
        excludedPaths: ["**/*.env"]
      })
    ).toEqual([
      { path: ".env", reason: "inside-excluded-scope", severity: "blocking" },
      { path: "config/.env", reason: "inside-excluded-scope", severity: "blocking" }
    ]);
  });

  it("computes Baseframe result without writing to disk via buildAgentFlightResult", async () => {
    const repoRoot = await createBaseframeFixtureRepo();
    const context = await loadBaseframeIntegrationContext({
      repoRoot,
      taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
    });
    const session = buildBaseframeSession(repoRoot, context);

    const result = await buildAgentFlightResult({
      repoRoot,
      session,
      changedFiles: ["src/auth/reset.ts"],
      now: new Date("2026-06-26T11:00:00.000Z")
    });

    expect(result.kind).toBe("agentflight-result");
    await expect(
      readFile(join(repoRoot, ".baseframe", "evidence", taskId, "agentflight-result.json"), "utf8")
    ).rejects.toThrow();
  });

  it("detects allowed, outside-scope, excluded, unclassified, and runtime-filtered paths deterministically", () => {
    expect(
      detectScopeDrift({
        changedFiles: [
          "src/auth/reset.ts",
          "src/payments/card.ts",
          "package.json",
          ".agentflight/current/session.json",
          ".agentflight/config.json"
        ],
        allowedPaths: ["src/auth/**"],
        excludedPaths: ["package.json"]
      })
    ).toEqual([
      {
        path: ".agentflight/config.json",
        reason: "outside-allowed-scope",
        severity: "warning"
      },
      {
        path: "package.json",
        reason: "inside-excluded-scope",
        severity: "blocking"
      },
      {
        path: "src/payments/card.ts",
        reason: "outside-allowed-scope",
        severity: "warning"
      }
    ]);

    expect(
      detectScopeDrift({
        changedFiles: ["README.md"],
        allowedPaths: [],
        excludedPaths: []
      })
    ).toEqual([{ path: "README.md", reason: "unclassified", severity: "warning" }]);
  });

  it("matches verification gates exactly or by normalized whitespace only", () => {
    const runs: VerificationRun[] = [
      verificationRun("run-1", "npm    run typecheck", "passed"),
      verificationRun("run-2", "npm test -- auth", "failed"),
      verificationRun("run-3", "npm test -- auth", "passed"),
      verificationRun("run-4", "npm run lint", "failed")
    ];

    expect(
      matchVerificationGates({
        gates: [
          gate("typecheck", "npm run typecheck"),
          gate("auth-tests", "npm test -- auth"),
          gate("build", "npm run build"),
          gate("lint", "npm run lint"),
          gate("unit", "npm test -- unit", false)
        ],
        runs,
        events: [
          {
            id: "evt-1",
            type: "verification_started",
            timestamp: "2026-06-26T10:10:00.000Z",
            title: "Verification started",
            metadata: { command: "npm run build" }
          }
        ]
      })
    ).toEqual([
      {
        gateId: "typecheck",
        command: "npm run typecheck",
        status: "passed",
        matchingVerificationRunId: "run-1"
      },
      {
        gateId: "auth-tests",
        command: "npm test -- auth",
        status: "passed",
        matchingVerificationRunId: "run-3"
      },
      {
        gateId: "build",
        command: "npm run build",
        status: "incomplete"
      },
      {
        gateId: "lint",
        command: "npm run lint",
        status: "failed",
        matchingVerificationRunId: "run-4"
      },
      {
        gateId: "unit",
        command: "npm test -- unit",
        status: "skipped"
      }
    ]);
  });

  it("computes unified readiness and writes AgentFlight result artifacts", async () => {
    const repoRoot = await createBaseframeFixtureRepo();
    const context = await loadBaseframeIntegrationContext({
      repoRoot,
      taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
    });
    const session = buildBaseframeSession(repoRoot, context);

    const result = await createAgentFlightResult({
      repoRoot,
      session,
      changedFiles: ["src/auth/reset.ts", "package.json", "src/payments/card.ts"],
      now: new Date("2026-06-26T11:00:00.000Z"),
      artifacts: [
        { kind: "report", path: ".agentflight/reports/af-proof.md" },
        { kind: "replay", path: ".agentflight/reports/af-replay.html" },
        { kind: "resume", path: ".agentflight/reports/af-resume.md" }
      ]
    });

    expect(result).toMatchObject({
      schemaVersion: "1.0",
      kind: "agentflight-result",
      taskId,
      readiness: "blocked_by_failed_verification",
      source: {
        projscanAssessmentPath: `.baseframe/evidence/${taskId}/projscan-assessment.json`,
        agentloopkitTaskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
      },
      changedFiles: ["package.json", "src/auth/reset.ts", "src/payments/card.ts"]
    });
    expect(result.scopeDrift).toEqual([
      { path: "package.json", reason: "inside-excluded-scope" },
      { path: "src/payments/card.ts", reason: "outside-allowed-scope" }
    ]);
    expect(result.gates).toEqual([
      {
        gateId: "typecheck",
        command: "npm run typecheck",
        status: "passed",
        verificationRunId: "run-1"
      },
      {
        gateId: "auth-tests",
        command: "npm test -- auth",
        status: "failed",
        verificationRunId: "run-2"
      },
      { gateId: "build", command: "npm run build", status: "missing" }
    ]);
    expect(result.proofGaps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "warning",
          message: 'Acceptance criterion "Reset tokens expire safely." is still pending.'
        }),
        expect.objectContaining({
          severity: "blocking",
          message: "Required verification gate failed: npm test -- auth"
        }),
        expect.objectContaining({
          severity: "blocking",
          message: "Excluded path changed: package.json"
        })
      ])
    );
    expect(result.reviewFocus[0]).toMatchObject({
      path: "src/auth/reset.ts",
      priority: "high",
      sources: ["projscan", "agentloopkit", "agentflight"]
    });

    const artifact = JSON.parse(
      await readFile(
        join(repoRoot, ".baseframe", "evidence", taskId, "agentflight-result.json"),
        "utf8"
      )
    );
    expect(artifact.kind).toBe("agentflight-result");
    expect(artifact.taskId).toBe(taskId);
  });

  it("blocks readiness when ProjScan reports a blocking finding", async () => {
    const repoRoot = await createBaseframeFixtureRepo({
      assessment: {
        verdict: "block",
        summary: "Blocking repository assessment.",
        risks: [
          {
            id: "risk-blocking-auth",
            severity: "blocking",
            category: "auth",
            message: "Reset token handling is unsafe.",
            files: ["src/auth/reset.ts"]
          }
        ]
      },
      task: {
        acceptanceCriteria: [
          {
            id: "ac-reset-email",
            text: "Users can request a password reset email.",
            status: "satisfied"
          }
        ]
      }
    });
    const context = await loadBaseframeIntegrationContext({
      repoRoot,
      taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
    });
    const session = {
      ...buildBaseframeSession(repoRoot, context),
      verificationRuns: [
        verificationRun("run-1", "npm run typecheck", "passed"),
        verificationRun("run-2", "npm test -- auth", "passed"),
        verificationRun("run-3", "npm run build", "passed")
      ]
    };

    const result = await createAgentFlightResult({
      repoRoot,
      session,
      changedFiles: ["src/auth/reset.ts"],
      now: new Date("2026-06-26T11:30:00.000Z")
    });

    expect(result.readiness).toBe("not_ready_for_review");
    expect(result.proofGaps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "blocking",
          message: "ProjScan blocked this task: Blocking repository assessment."
        }),
        expect.objectContaining({
          severity: "blocking",
          message: "ProjScan blocking finding risk-blocking-auth: Reset token handling is unsafe."
        })
      ])
    );
  });

  it("updates the workflow manifest under tools.agentflight while preserving other suite sections", async () => {
    const repoRoot = await createTempRepo();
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

    const updatedAt = new Date("2026-06-26T11:00:00.000Z");
    await updateBaseframeWorkflowManifest({
      repoRoot,
      taskId,
      resultPath: `.baseframe/evidence/${taskId}/agentflight-result.json`,
      version: "0.16.1",
      now: updatedAt
    });

    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    expect(manifest).toEqual({
      schemaVersion: "1.0",
      taskId,
      intent: "Implement password reset",
      createdAt: "2026-06-26T09:00:00.000Z",
      updatedAt: "2026-06-26T11:00:00.000Z",
      tools: {
        projscan: {
          status: "completed",
          assessmentPath: `.baseframe/evidence/${taskId}/projscan-assessment.json`
        },
        agentloopkit: {
          status: "active",
          taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
        },
        agentflight: {
          status: "completed",
          resultPath: `.baseframe/evidence/${taskId}/agentflight-result.json`,
          version: "0.16.1"
        }
      }
    });
    expect(manifest.agentflight).toBeUndefined();
  });

  it("resets stale task fields in the workflow manifest when switching to a different taskId", async () => {
    const repoRoot = await createTempRepo();
    const manifestPath = join(repoRoot, ".baseframe", "agent-workflow.json");
    await mkdir(dirname(manifestPath), { recursive: true });
    await writeFile(
      manifestPath,
      `${JSON.stringify(
        {
          schemaVersion: "1.0",
          taskId: "previous-task",
          intent: "Old intent",
          createdAt: "2026-06-01T00:00:00.000Z",
          updatedAt: "2026-06-01T00:00:00.000Z",
          tools: {
            projscan: { status: "completed", assessmentPath: ".baseframe/evidence/old/p.json" }
          }
        },
        null,
        2
      )}\n`
    );

    const now = new Date("2026-06-26T12:00:00.000Z");
    await updateBaseframeWorkflowManifest({
      repoRoot,
      taskId,
      resultPath: `.baseframe/evidence/${taskId}/agentflight-result.json`,
      version: "0.16.1",
      intent: "Implement password reset",
      now
    });

    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    expect(manifest).toEqual({
      schemaVersion: "1.0",
      taskId,
      intent: "Implement password reset",
      createdAt: "2026-06-26T12:00:00.000Z",
      updatedAt: "2026-06-26T12:00:00.000Z",
      tools: {
        agentflight: {
          status: "completed",
          resultPath: `.baseframe/evidence/${taskId}/agentflight-result.json`,
          version: "0.16.1"
        }
      }
    });
  });

  it("allows ready_for_review when acceptance criteria are pending human review, and still blocks failed criteria", async () => {
    const repoRoot = await createBaseframeFixtureRepo({
      task: {
        acceptanceCriteria: [
          {
            id: "AC-1",
            text: "All verification checks pass.",
            status: "pending"
          }
        ],
        verificationGates: [
          {
            id: "typecheck",
            command: "npm run typecheck",
            reason: "TypeScript must compile.",
            required: true,
            status: "pending"
          }
        ]
      }
    });
    const context = await loadBaseframeIntegrationContext({
      repoRoot,
      taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
    });
    const session: AgentFlightSession = {
      ...buildBaseframeSession(repoRoot, context),
      verificationRuns: [verificationRun("run-1", "npm run typecheck", "passed")]
    };

    const pendingResult = await createAgentFlightResult({
      repoRoot,
      session,
      changedFiles: ["src/auth/reset.ts"],
      now: new Date("2026-06-26T11:30:00.000Z")
    });

    expect(pendingResult.readiness).toBe("ready_for_review");
    expect(pendingResult.proofGaps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "warning",
          message: 'Acceptance criterion "All verification checks pass." is still pending.'
        })
      ])
    );

    const failedRepoRoot = await createBaseframeFixtureRepo({
      task: {
        acceptanceCriteria: [
          {
            id: "AC-1",
            text: "All verification checks pass.",
            status: "failed"
          }
        ],
        verificationGates: [
          {
            id: "typecheck",
            command: "npm run typecheck",
            reason: "TypeScript must compile.",
            required: true,
            status: "pending"
          }
        ]
      }
    });
    const failedContext = await loadBaseframeIntegrationContext({
      repoRoot: failedRepoRoot,
      taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
    });
    const failedSession: AgentFlightSession = {
      ...buildBaseframeSession(failedRepoRoot, failedContext),
      verificationRuns: [verificationRun("run-1", "npm run typecheck", "passed")]
    };

    const failedResult = await createAgentFlightResult({
      repoRoot: failedRepoRoot,
      session: failedSession,
      changedFiles: ["src/auth/reset.ts"],
      now: new Date("2026-06-26T11:30:00.000Z")
    });

    expect(failedResult.readiness).toBe("not_ready_for_review");
  });

  it("marks a gate incomplete when an incomplete rerun starts after an earlier passing run (AF-02)", () => {
    const runs: VerificationRun[] = [
      verificationRun("run-1", "npm run typecheck", "passed"),
      verificationRun("run-2", "npm test -- auth", "passed")
    ];

    const matched = matchVerificationGates({
      gates: [gate("typecheck", "npm run typecheck"), gate("auth-tests", "npm test -- auth")],
      runs,
      events: [
        {
          id: "evt-rerun",
          type: "verification_started",
          timestamp: "2026-06-26T10:30:00.000Z",
          title: "Verification started",
          metadata: { command: "npm test -- auth" }
        }
      ]
    });

    expect(matched).toEqual([
      {
        gateId: "typecheck",
        command: "npm run typecheck",
        status: "passed",
        matchingVerificationRunId: "run-1"
      },
      {
        gateId: "auth-tests",
        command: "npm test -- auth",
        status: "incomplete"
      }
    ]);
  });

  it("returns needs_verification and blocking stale-proof gap when files change after required gate passed (AF-02)", async () => {
    const repoRoot = await createBaseframeFixtureRepo({
      task: {
        acceptanceCriteria: [{ id: "ac-1", text: "Password reset works.", status: "satisfied" }],
        verificationGates: [
          {
            id: "typecheck",
            command: "npm run typecheck",
            reason: "TypeScript must compile.",
            required: true,
            status: "pending"
          }
        ]
      }
    });
    const context = await loadBaseframeIntegrationContext({
      repoRoot,
      taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
    });
    const session: AgentFlightSession = {
      ...buildBaseframeSession(repoRoot, context),
      verificationRuns: [
        {
          ...verificationRun("run-1", "npm run typecheck", "passed"),
          proofSnapshot: {
            schemaVersion: 1,
            capturedAt: "2026-06-26T10:01:01.000Z",
            gitCommit: "abc123",
            source: "git_status",
            changedFiles: ["src/auth/reset.ts"],
            hashAlgorithm: "sha256",
            files: [{ path: "src/auth/reset.ts", state: "present", size: 10, sha256: "old-hash" }],
            fingerprintHash: "old-fp"
          }
        }
      ]
    };

    const result = await buildAgentFlightResult({
      repoRoot,
      session,
      changedFiles: ["src/auth/reset.ts"],
      currentProofSnapshot: {
        schemaVersion: 1,
        capturedAt: "2026-06-26T11:00:00.000Z",
        gitCommit: "abc123",
        source: "git_status",
        changedFiles: ["src/auth/reset.ts"],
        hashAlgorithm: "sha256",
        files: [{ path: "src/auth/reset.ts", state: "present", size: 12, sha256: "new-hash" }],
        fingerprintHash: "new-fp"
      },
      now: new Date("2026-06-26T11:00:00.000Z")
    });

    expect(result.readiness).toBe("needs_verification");
    expect(result.proofGaps).toContainEqual(
      expect.objectContaining({
        severity: "blocking",
        message: "Required verification gate proof is stale: npm run typecheck",
        suggestedCommand: "npm run typecheck",
        relatedFiles: ["src/auth/reset.ts"]
      })
    );
  });

  it("blocks symlink escapes in resolveSafeLocalPath and validates taskId and reviewFirst paths (AF-04, AF-12)", async () => {
    const repoRoot = await createBaseframeFixtureRepo();
    const outsideRoot = await createTempRepo();
    const outsideFile = join(outsideRoot, "secret-task.json");
    await writeFile(
      outsideFile,
      await readFile("tests/fixtures/baseframe/agentloopkit-task.json", "utf8")
    );
    const symlinkTaskPath = join(repoRoot, ".baseframe", "evidence", taskId, "escape-link.json");
    await symlink(outsideFile, symlinkTaskPath);

    await expect(
      loadBaseframeIntegrationContext({
        repoRoot,
        taskPath: `.baseframe/evidence/${taskId}/escape-link.json`
      })
    ).rejects.toThrow("Unsafe Baseframe path");

    const unsafeReviewFirstRepo = await createBaseframeFixtureRepo({
      task: {
        scope: {
          allowedPaths: ["src/auth/**"],
          reviewFirst: [{ path: "../outside/secret.ts", reasons: ["escape"] }],
          excludedPaths: []
        }
      }
    });
    await expect(
      loadBaseframeIntegrationContext({
        repoRoot: unsafeReviewFirstRepo,
        taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
      })
    ).rejects.toThrow("Unsafe Baseframe path in AgentLoopKit scope.reviewFirst");

    const unsafeTaskIdRepo = await createBaseframeFixtureRepo({
      task: { taskId: "../escape-task" },
      assessment: { taskId: "../escape-task" }
    });
    await expect(
      loadBaseframeIntegrationContext({
        repoRoot: unsafeTaskIdRepo,
        taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
      })
    ).rejects.toThrow("Unsafe Baseframe task ID");

    const badGateRepo = await createBaseframeFixtureRepo({
      task: {
        verificationGates: [
          {
            id: "typecheck",
            command: "npm run typecheck",
            reason: "compile",
            required: "yes" as unknown as boolean,
            status: "pending"
          }
        ]
      }
    });
    await expect(
      loadBaseframeIntegrationContext({
        repoRoot: badGateRepo,
        taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
      })
    ).rejects.toThrow("Invalid AgentLoopKit verificationGate: expected required boolean.");

    const badRiskRepo = await createBaseframeFixtureRepo({
      assessment: {
        risks: [
          {
            id: "r1",
            severity: "critical" as unknown as "blocking",
            category: "auth",
            message: "bad severity"
          }
        ]
      }
    });
    await expect(
      loadBaseframeIntegrationContext({
        repoRoot: badRiskRepo,
        taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
      })
    ).rejects.toThrow("Invalid ProjScan risk: expected severity");
  });

  it("ignores sibling Baseframe suite evidence artifacts unless explicitly excluded", async () => {
    const suiteFiles = [
      ".baseframe/agent-workflow.json",
      `.baseframe/evidence/${taskId}/projscan-report.md`,
      `.baseframe/evidence/${taskId}/projscan-assessment.json`,
      `.baseframe/evidence/${taskId}/agentloopkit-task.json`,
      `.baseframe/evidence/${taskId}/agentflight-result.json.lock`,
      `.baseframe/evidence/${taskId}/logs/run.log`
    ];

    expect(
      detectScopeDrift({
        changedFiles: ["src/auth/reset.ts", ...suiteFiles],
        allowedPaths: ["src/auth/**"],
        excludedPaths: []
      })
    ).toEqual([]);

    expect(
      detectScopeDrift({
        changedFiles: suiteFiles,
        allowedPaths: [],
        excludedPaths: []
      })
    ).toEqual([]);

    expect(
      detectScopeDrift({
        changedFiles: [`.baseframe/evidence/${taskId}/projscan-report.md`],
        allowedPaths: ["src/auth/**"],
        excludedPaths: [`.baseframe/evidence/${taskId}/projscan-report.md`]
      })
    ).toEqual([
      {
        path: `.baseframe/evidence/${taskId}/projscan-report.md`,
        reason: "inside-excluded-scope",
        severity: "blocking"
      }
    ]);

    const repoRoot = await createBaseframeFixtureRepo({
      task: {
        acceptanceCriteria: [{ id: "ac-1", text: "Reset works.", status: "satisfied" }],
        verificationGates: [
          {
            id: "typecheck",
            command: "npm run typecheck",
            reason: "TypeScript must compile.",
            required: true,
            status: "pending"
          }
        ]
      }
    });
    const context = await loadBaseframeIntegrationContext({
      repoRoot,
      taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
    });
    const session: AgentFlightSession = {
      ...buildBaseframeSession(repoRoot, context),
      verificationRuns: [
        {
          ...verificationRun("run-1", "npm run typecheck", "passed"),
          proofSnapshot: {
            schemaVersion: 1,
            capturedAt: "2026-06-26T10:01:01.000Z",
            gitCommit: "abc123",
            source: "git_status",
            changedFiles: [
              "src/auth/reset.ts",
              `.baseframe/evidence/${taskId}/projscan-assessment.json`
            ],
            hashAlgorithm: "sha256",
            files: [
              { path: "src/auth/reset.ts", state: "present", size: 10, sha256: "same-hash" },
              {
                path: `.baseframe/evidence/${taskId}/projscan-assessment.json`,
                state: "present",
                size: 100,
                sha256: "old-assessment-hash"
              }
            ],
            fingerprintHash: "old-fp"
          }
        }
      ]
    };

    const result = await buildAgentFlightResult({
      repoRoot,
      session,
      changedFiles: ["src/auth/reset.ts", ...suiteFiles],
      currentProofSnapshot: {
        schemaVersion: 1,
        capturedAt: "2026-06-26T11:00:00.000Z",
        gitCommit: "abc123",
        source: "git_status",
        changedFiles: [
          "src/auth/reset.ts",
          `.baseframe/evidence/${taskId}/projscan-assessment.json`,
          `.baseframe/evidence/${taskId}/projscan-report.md`
        ],
        hashAlgorithm: "sha256",
        files: [
          { path: "src/auth/reset.ts", state: "present", size: 10, sha256: "same-hash" },
          {
            path: `.baseframe/evidence/${taskId}/projscan-assessment.json`,
            state: "present",
            size: 120,
            sha256: "new-assessment-hash"
          },
          {
            path: `.baseframe/evidence/${taskId}/projscan-report.md`,
            state: "present",
            size: 50,
            sha256: "report-hash"
          }
        ],
        fingerprintHash: "new-fp"
      },
      now: new Date("2026-06-26T11:00:00.000Z")
    });

    expect(result.readiness).toBe("ready_for_review");
    expect(result.changedFiles).toEqual(["src/auth/reset.ts"]);
    expect(result.scopeDrift).toEqual([]);
    expect(result.reviewFocus.map((item) => item.path)).toEqual(["src/auth/reset.ts"]);
    expect(result.proofGaps.some((gap) => gap.message.includes("stale"))).toBe(false);

    const excludedRepoRoot = await createBaseframeFixtureRepo({
      task: {
        scope: {
          allowedPaths: ["src/auth/**"],
          reviewFirst: [],
          excludedPaths: [`.baseframe/evidence/${taskId}/projscan-report.md`]
        },
        acceptanceCriteria: [{ id: "ac-1", text: "Reset works.", status: "satisfied" }],
        verificationGates: [
          {
            id: "typecheck",
            command: "npm run typecheck",
            reason: "TypeScript must compile.",
            required: true,
            status: "pending"
          }
        ]
      }
    });
    const excludedContext = await loadBaseframeIntegrationContext({
      repoRoot: excludedRepoRoot,
      taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
    });
    const excludedSession: AgentFlightSession = {
      ...buildBaseframeSession(excludedRepoRoot, excludedContext),
      verificationRuns: [verificationRun("run-1", "npm run typecheck", "passed")]
    };
    const excludedResult = await buildAgentFlightResult({
      repoRoot: excludedRepoRoot,
      session: excludedSession,
      changedFiles: [
        "src/auth/reset.ts",
        `.baseframe/evidence/${taskId}/projscan-report.md`,
        `.baseframe/evidence/${taskId}/projscan-assessment.json`
      ],
      now: new Date("2026-06-26T11:00:00.000Z")
    });

    expect(excludedResult.readiness).toBe("not_ready_for_review");
    expect(excludedResult.changedFiles).toEqual([
      `.baseframe/evidence/${taskId}/projscan-report.md`,
      "src/auth/reset.ts"
    ]);
    expect(excludedResult.scopeDrift).toEqual([
      {
        path: `.baseframe/evidence/${taskId}/projscan-report.md`,
        reason: "inside-excluded-scope"
      }
    ]);
  });

  it("matches trailing-slash wildcard directory patterns and dot root scope in detectScopeDrift", () => {
    expect(
      detectScopeDrift({
        changedFiles: [
          "packages/app/dist/index.js",
          "packages/app/dist/nested/chunk.js",
          "packages/app/src/index.ts",
          "node_modules/pkg/index.js",
          "packages/app/node_modules/pkg/index.js",
          "packages/app/node_modules_bak/index.js",
          "src/index.ts",
          "src/nested/file.ts"
        ],
        allowedPaths: ["packages/*/dist/", "src/**/"],
        excludedPaths: ["**/node_modules/"]
      })
    ).toEqual([
      {
        path: "node_modules/pkg/index.js",
        reason: "inside-excluded-scope",
        severity: "blocking"
      },
      {
        path: "packages/app/node_modules_bak/index.js",
        reason: "outside-allowed-scope",
        severity: "warning"
      },
      {
        path: "packages/app/node_modules/pkg/index.js",
        reason: "inside-excluded-scope",
        severity: "blocking"
      },
      {
        path: "packages/app/src/index.ts",
        reason: "outside-allowed-scope",
        severity: "warning"
      }
    ]);

    expect(
      detectScopeDrift({
        changedFiles: ["README.md", "src/auth/reset.ts"],
        allowedPaths: ["."],
        excludedPaths: []
      })
    ).toEqual([]);

    expect(
      detectScopeDrift({
        changedFiles: ["README.md", "src/auth/reset.ts"],
        allowedPaths: ["src/**"],
        excludedPaths: ["."]
      })
    ).toEqual([
      { path: "README.md", reason: "inside-excluded-scope", severity: "blocking" },
      { path: "src/auth/reset.ts", reason: "inside-excluded-scope", severity: "blocking" }
    ]);
  });

  it("normalizes ././, /./, //, and whitespace-padded paths consistently across scope drift, reviewFocus, and artifacts", async () => {
    expect(
      detectScopeDrift({
        changedFiles: [
          "  ././package.json  ",
          "  ././src/./auth//reset.ts ",
          "././.agentflight/current/session.json"
        ],
        allowedPaths: ["  ././src/./auth/**  "],
        excludedPaths: ["  ././package.json  "]
      })
    ).toEqual([
      {
        path: "package.json",
        reason: "inside-excluded-scope",
        severity: "blocking"
      }
    ]);

    expect(
      detectScopeDrift({
        changedFiles: ["package.json", "src/auth/reset.ts"],
        allowedPaths: ["src//./auth//"],
        excludedPaths: ["src/./../secret.ts"]
      })
    ).toEqual([
      {
        path: "package.json",
        reason: "outside-allowed-scope",
        severity: "warning"
      }
    ]);

    const repoRoot = await createBaseframeFixtureRepo();
    const context = await loadBaseframeIntegrationContext({
      repoRoot,
      taskPath: `.baseframe/evidence/${taskId}/agentloopkit-task.json`
    });
    const session = buildBaseframeSession(repoRoot, context);

    const result = await buildAgentFlightResult({
      repoRoot,
      session,
      changedFiles: ["  ././src/./auth//reset.ts  ", "src/auth/reset.ts"],
      artifacts: [
        { kind: "report", path: "  ././.agentflight/reports//af-proof.md  " },
        { kind: "report", path: ".agentflight/reports/af-proof.md" }
      ],
      now: new Date("2026-06-26T11:00:00.000Z")
    });

    expect(result.changedFiles).toEqual(["src/auth/reset.ts"]);
    expect(result.reviewFocus).toHaveLength(1);
    expect(result.reviewFocus[0]).toMatchObject({
      path: "src/auth/reset.ts",
      sources: ["projscan", "agentloopkit", "agentflight"]
    });
    expect(result.artifacts).toEqual([
      { kind: "report", path: ".agentflight/reports/af-proof.md" }
    ]);

    await expect(
      buildAgentFlightResult({
        repoRoot,
        session,
        changedFiles: [],
        artifacts: [{ kind: "report", path: "  ././  " }],
        now: new Date("2026-06-26T11:00:00.000Z")
      })
    ).rejects.toThrow("Unsafe Baseframe path");
  });
});

async function createBaseframeFixtureRepo(overrides: ContractOverrides = {}): Promise<string> {
  const repoRoot = await createTempRepo();
  const evidenceDir = join(repoRoot, ".baseframe", "evidence", taskId);
  await mkdir(evidenceDir, { recursive: true });
  const assessment = {
    ...JSON.parse(await readFile("tests/fixtures/baseframe/projscan-assessment.json", "utf8")),
    ...(overrides.assessment ?? {})
  } as ProjScanAssessmentV1;
  const task = {
    ...JSON.parse(await readFile("tests/fixtures/baseframe/agentloopkit-task.json", "utf8")),
    ...(overrides.task ?? {})
  } as AgentLoopKitTaskContractV1;
  await writeFile(
    join(evidenceDir, "projscan-assessment.json"),
    `${JSON.stringify(assessment, null, 2)}\n`
  );
  await writeFile(
    join(evidenceDir, "agentloopkit-task.json"),
    `${JSON.stringify(task, null, 2)}\n`
  );
  return repoRoot;
}

interface ContractOverrides {
  assessment?: Partial<ProjScanAssessmentV1>;
  task?: Partial<AgentLoopKitTaskContractV1>;
}

function buildBaseframeSession(
  repoRoot: string,
  baseframeIntegration: NonNullable<AgentFlightSession["baseframeIntegration"]>
): AgentFlightSession {
  return {
    ...buildSessionRecord({
      repoRoot,
      task: "Implement password reset",
      now: new Date("2026-06-26T10:00:00.000Z"),
      git: { branch: "main", commit: "abc123", dirty: true, changedFiles: [] },
      packageManager: "npm",
      verificationCommands: ["npm run typecheck", "npm test -- auth", "npm run build"],
      tools: {
        projscan: { available: true, version: "4.5.0", warnings: [] },
        agentloopkit: { available: true, version: "0.35.2", warnings: [] }
      }
    }),
    baseframeIntegration,
    verificationRuns: [
      verificationRun("run-1", "npm run typecheck", "passed"),
      verificationRun("run-2", "npm test -- auth", "failed")
    ]
  };
}

function gate(id: string, command: string, required = true) {
  return { id, command, reason: `${id} reason`, required };
}

function verificationRun(
  id: string,
  command: string,
  status: "passed" | "failed"
): VerificationRun {
  const index = Number(id.replace("run-", "")) || 1;
  return {
    id,
    command,
    startedAt: `2026-06-26T10:0${index}:00.000Z`,
    finishedAt: `2026-06-26T10:0${index}:01.000Z`,
    durationMs: 1000,
    exitCode: status === "passed" ? 0 : 1,
    status,
    stdoutPath: `.agentflight/evidence/af-test/verification-${index}.stdout.txt`,
    stderrPath: `.agentflight/evidence/af-test/verification-${index}.stderr.txt`
  } as VerificationRun;
}
