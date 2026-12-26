import { describe, expect, it, vi } from "vitest";
import { createTempRepo } from "../helpers/temp.js";
import { runInitCommand } from "../../src/commands/init.js";
import { runStartCommand } from "../../src/commands/start.js";

const mockRunStatusCommand = vi.hoisted(() => vi.fn());

vi.mock("../../src/commands/status.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/commands/status.js")>();
  return {
    ...actual,
    runStatusCommand: mockRunStatusCommand
  };
});

import { runHandoffCommand } from "../../src/commands/handoff.js";

describe("handoff command acceptNotice escaping", () => {
  it("escapes special characters in acceptNotice only once", async () => {
    const repoRoot = await createTempRepo();
    await runInitCommand({
      repoRoot,
      now: new Date("2026-06-13T12:00:00.000Z"),
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const start = await runStartCommand({
      repoRoot,
      task: "Check acceptNotice escaping",
      now: new Date("2026-06-13T12:05:00.000Z"),
      git: { branch: "main", commit: "abc123", dirty: true, changedFiles: ["README.md"] },
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    mockRunStatusCommand.mockResolvedValueOnce({
      output: JSON.stringify({
        task: { title: "Check acceptNotice escaping" },
        session: { id: start.sessionId },
        changedFiles: ["README.md"],
        changedFileCount: 1,
        risk: { level: "low" },
        verification: { passed: 0, failed: 0, unresolvedFailed: 0, resolvedFailed: 0, runs: [] },
        review: {
          focus: [],
          projectReviewContract: {
            enabled: false,
            summary: {
              total: 0,
              supported: 0,
              needsReview: 0,
              missing: 0,
              failed: 0,
              stale: 0,
              manualReview: 0,
              notRequired: 0,
              unknown: 0
            },
            requirements: []
          },
          reviewReceipt: {
            state: "none",
            label: "No review receipt",
            summary: "No local review receipt recorded yet.",
            nextAction: "Run agentflight handoff --accept after local review.",
            staleFiles: []
          },
          trustDelta: { summary: "No trust delta recorded.", items: [] },
          reviewQueue: [],
          reviewRoutes: { summary: "No reviewer routing needed.", items: [] },
          contract: { claims: [] },
          proofGaps: [],
          readiness: {
            state: "ready_for_review",
            label: "Ready for review",
            reason: "Docs only.",
            nextAction: "Run agentflight handoff."
          }
        },
        baseframe: { readiness: "blocked <tag> & [x] `code` \\" },
        reason: "Docs only.",
        nextAction: "Run agentflight handoff."
      })
    });

    const handoff = await runHandoffCommand({
      repoRoot,
      changedFiles: ["README.md"],
      accept: true,
      now: new Date("2026-06-13T12:10:00.000Z")
    });

    expect(handoff.exitCode).toBe(1);
    expect(handoff.output).toContain("Review receipt not recorded:");
    expect(handoff.output).toContain(
      "- current Baseframe readiness is blocked &lt;tag&gt; &amp; \\[x\\] \\`code\\` \\\\."
    );
    expect(handoff.output).not.toContain("&amp;lt;");
    expect(handoff.output).not.toContain("&amp;amp;");
    expect(handoff.output).not.toContain("\\\\\\\\");
  });
});
