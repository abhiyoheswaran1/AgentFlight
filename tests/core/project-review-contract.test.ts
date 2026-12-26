import { describe, expect, it } from "vitest";
import {
  defaultProjectReviewContractConfig,
  evaluateProjectReviewContract,
  projectRequirementProofGaps,
  resolveProjectReviewContractConfig
} from "../../src/core/project-review-contract.js";
import type {
  ProofSnapshot,
  ProjectReviewContractConfig,
  RiskCategory,
  VerificationProofKind,
  VerificationRun
} from "../../src/types/index.js";

describe("project review contract", () => {
  describe("resolveProjectReviewContractConfig", () => {
    it("falls back to defaults when config is null, undefined, or not a plain object", () => {
      const defaults = defaultProjectReviewContractConfig();
      for (const value of [null, undefined, "off", 123, true, []]) {
        expect(
          resolveProjectReviewContractConfig(value as unknown as ProjectReviewContractConfig)
        ).toEqual(defaults);
      }
    });

    it("preserves disabled config and handles missing or non-array rules", () => {
      expect(
        resolveProjectReviewContractConfig({
          enabled: false,
          rules: []
        })
      ).toEqual({ enabled: false, rules: [] });

      expect(
        resolveProjectReviewContractConfig({
          enabled: true
        } as unknown as ProjectReviewContractConfig)
      ).toEqual({ enabled: true, rules: [] });

      expect(
        resolveProjectReviewContractConfig({
          enabled: true,
          rules: "invalid"
        } as unknown as ProjectReviewContractConfig)
      ).toEqual({ enabled: true, rules: [] });
    });

    it("skips non-object rules and rules without valid categories, and normalizes fields", () => {
      const resolved = resolveProjectReviewContractConfig({
        enabled: true,
        rules: [
          null,
          "bad-rule",
          42,
          [],
          { id: "no-cats", label: "Missing categories" },
          { id: "str-cats", label: "String categories", categories: "auth" },
          { id: "empty-cats", label: "Empty categories", categories: ["   ", 123] },
          {
            categories: ["auth", "  ", 99, "auth"],
            requiredProof: "test",
            manualReview: "Check sessions manually",
            severity: "critical",
            message: "  Custom message  "
          },
          {
            id: "  ",
            label: 123,
            categories: ["source"],
            requiredProof: ["tests"],
            manualReview: [123, "  Check edge cases  ", null, ""]
          }
        ]
      } as unknown as ProjectReviewContractConfig);

      expect(resolved.enabled).toBe(true);
      expect(resolved.rules).toEqual([
        {
          id: "rule-8",
          label: "Review rule 8",
          categories: ["auth"],
          severity: "warning",
          requiredProof: ["test"],
          manualReview: ["Check sessions manually"],
          message: "Custom message"
        },
        {
          id: "rule-9",
          label: "Review rule 9",
          categories: ["source"],
          severity: "warning",
          requiredProof: ["tests"],
          manualReview: ["Check edge cases"]
        }
      ]);
    });

    it("does not turn non-empty malformed requiredProof into an empty array", () => {
      const resolved = resolveProjectReviewContractConfig({
        enabled: true,
        rules: [
          { id: "bad-num", label: "Num proof", categories: ["source"], requiredProof: 123 },
          { id: "bad-arr", label: "Non-string arr", categories: ["source"], requiredProof: [123] },
          { id: "empty-ok", label: "Explicit empty", categories: ["docs"], requiredProof: [] }
        ]
      } as unknown as ProjectReviewContractConfig);

      expect(resolved.rules[0]?.requiredProof).toEqual(["unknown"]);
      expect(resolved.rules[1]?.requiredProof).toEqual(["unknown"]);
      expect(resolved.rules[2]?.requiredProof).toEqual([]);
    });
  });

  describe("evaluateProjectReviewContract", () => {
    it("returns disabled evaluation for disabled or non-object contract", () => {
      for (const contract of [
        { enabled: false, rules: [] },
        "off",
        null
      ] as unknown as ProjectReviewContractConfig[]) {
        const result = evaluateProjectReviewContract(
          baseEvaluateOptions({
            contract
          })
        );
        expect(result.enabled).toBe(false);
        expect(result.requirements).toEqual([]);
        expect(result.summary.total).toBe(0);
      }
    });

    it("handles malformed rules and missing fields without throwing", () => {
      const result = evaluateProjectReviewContract(
        baseEvaluateOptions({
          contract: {
            enabled: true,
            rules: [
              null,
              "bad",
              { categories: "source", requiredProof: "test" },
              {
                categories: ["source"],
                requiredProof: "test",
                manualReview: "Check carefully"
              }
            ]
          } as unknown as ProjectReviewContractConfig,
          filesByCategory: new Map<RiskCategory, string[]>([["source", ["src/app.ts"]]]),
          verificationCommands: ["npm test"]
        })
      );

      expect(result.enabled).toBe(true);
      expect(result.requirements).toHaveLength(1);
      expect(result.requirements[0]).toMatchObject({
        id: "rule-4",
        label: "Review rule 4",
        status: "missing",
        proofStatus: "missing",
        requiredProof: ["test"],
        manualReview: ["Check carefully"],
        relatedFiles: ["src/app.ts"],
        suggestedCommand: "npm test"
      });
    });

    it("marks unrecognized requiredProof kinds as unknown instead of not_required", () => {
      const result = evaluateProjectReviewContract(
        baseEvaluateOptions({
          contract: {
            enabled: true,
            rules: [
              {
                id: "typo-arr",
                label: "Typo array proof",
                categories: ["source"],
                requiredProof: ["tests"] as unknown as VerificationProofKind[]
              },
              {
                id: "typo-str",
                label: "Typo string proof",
                categories: ["source"],
                requiredProof: "tests" as unknown as VerificationProofKind[]
              },
              {
                id: "non-string-arr",
                label: "Non-string proof array",
                categories: ["source"],
                requiredProof: [123, null] as unknown as VerificationProofKind[]
              },
              {
                id: "non-array",
                label: "Number proof",
                categories: ["source"],
                requiredProof: 42 as unknown as VerificationProofKind[]
              }
            ]
          },
          filesByCategory: new Map<RiskCategory, string[]>([["source", ["src/app.ts"]]]),
          verificationRuns: [passedRun("echo ok")]
        })
      );

      expect(result.requirements.map((req) => [req.id, req.status, req.proofStatus])).toEqual([
        ["typo-arr", "unknown", "unknown"],
        ["typo-str", "unknown", "unknown"],
        ["non-string-arr", "unknown", "unknown"],
        ["non-array", "unknown", "unknown"]
      ]);
      expect(result.requirements[0]?.proofReason).toContain("tests");
      expect(result.summary.unknown).toBe(4);
      expect(result.summary.notRequired).toBe(0);
    });

    it("keeps malformed requiredProof unsatisfied when resolved before evaluation", () => {
      const resolved = resolveProjectReviewContractConfig({
        enabled: true,
        rules: [
          {
            id: "malformed-num",
            label: "Malformed number proof",
            categories: ["source"],
            requiredProof: 42
          },
          {
            id: "malformed-arr",
            label: "Malformed array proof",
            categories: ["source"],
            requiredProof: [123, null]
          }
        ]
      } as unknown as ProjectReviewContractConfig);

      const result = evaluateProjectReviewContract(
        baseEvaluateOptions({
          contract: resolved,
          filesByCategory: new Map<RiskCategory, string[]>([["source", ["src/app.ts"]]]),
          verificationRuns: [passedRun("echo ok")]
        })
      );

      expect(result.requirements.map((req) => [req.id, req.status, req.proofStatus])).toEqual([
        ["malformed-num", "unknown", "unknown"],
        ["malformed-arr", "unknown", "unknown"]
      ]);
      expect(result.summary.unknown).toBe(2);
      expect(result.summary.notRequired).toBe(0);
    });

    it("keeps valid required proof active when mixed with unrecognized proof kinds", () => {
      const result = evaluateProjectReviewContract(
        baseEvaluateOptions({
          contract: {
            enabled: true,
            rules: [
              {
                id: "mixed-proof",
                label: "Mixed proof",
                categories: ["source"],
                requiredProof: ["test", "tests"] as unknown as VerificationProofKind[]
              }
            ]
          },
          filesByCategory: new Map<RiskCategory, string[]>([["source", ["src/app.ts"]]])
        })
      );

      expect(result.requirements[0]).toMatchObject({
        status: "missing",
        proofStatus: "missing"
      });
    });

    it("returns covered instead of stale when currentProofSnapshot source is unavailable", () => {
      const result = evaluateProjectReviewContract(
        baseEvaluateOptions({
          contract: {
            enabled: true,
            rules: [
              {
                id: "auth-proof",
                label: "Auth proof",
                categories: ["auth"],
                requiredProof: ["test"]
              }
            ]
          },
          filesByCategory: new Map<RiskCategory, string[]>([["auth", ["src/auth/login.ts"]]]),
          verificationRuns: [
            passedRun(
              "npm test",
              gitStatusSnapshot({ "src/auth/login.ts": "abc123" })
            )
          ],
          currentProofSnapshot: {
            schemaVersion: 1,
            capturedAt: "2026-01-01T00:05:00.000Z",
            gitCommit: null,
            source: "unavailable",
            unavailableReason: "git unavailable",
            changedFiles: [],
            hashAlgorithm: "sha256",
            files: [],
            fingerprintHash: "unavailable"
          }
        })
      );

      expect(result.requirements[0]).toMatchObject({
        id: "auth-proof",
        status: "supported",
        proofStatus: "covered"
      });
    });

    it("detects stale proof when currentProofSnapshot source is git_status and file changed", () => {
      const result = evaluateProjectReviewContract(
        baseEvaluateOptions({
          contract: {
            enabled: true,
            rules: [
              {
                id: "auth-proof",
                label: "Auth proof",
                categories: ["auth"],
                requiredProof: ["test"]
              }
            ]
          },
          filesByCategory: new Map<RiskCategory, string[]>([["auth", ["src/auth/login.ts"]]]),
          verificationCommands: ["npm test"],
          verificationRuns: [
            passedRun("npm test", gitStatusSnapshot({ "src/auth/login.ts": "old-hash" }))
          ],
          currentProofSnapshot: gitStatusSnapshot({ "src/auth/login.ts": "new-hash" })
        })
      );

      expect(result.requirements[0]).toMatchObject({
        id: "auth-proof",
        status: "stale",
        proofStatus: "stale",
        suggestedCommand: "npm test",
        relatedProofGapIds: ["stale-verification-proof"]
      });
    });
  });

  describe("projectRequirementProofGaps", () => {
    it("emits proof gaps for missing and stale requirements only", () => {
      const evaluation = evaluateProjectReviewContract(
        baseEvaluateOptions({
          contract: {
            enabled: true,
            rules: [
              {
                id: "auth-missing",
                label: "Auth missing",
                categories: ["auth"],
                requiredProof: ["test"],
                severity: "blocking"
              },
              {
                id: "api-stale",
                label: "API stale",
                categories: ["backend/api"],
                requiredProof: ["build"],
                severity: "warning"
              },
              {
                id: "docs-info",
                label: "Docs review",
                categories: ["docs"],
                manualReview: ["Read docs"]
              }
            ]
          },
          filesByCategory: new Map<RiskCategory, string[]>([
            ["auth", ["src/auth/a.ts"]],
            ["backend/api", ["src/api/b.ts"]],
            ["docs", ["README.md"]]
          ]),
          verificationCommands: ["npm test", "npm run build"],
          verificationRuns: [
            passedRun("npm run build", gitStatusSnapshot({ "src/api/b.ts": "old" }))
          ],
          currentProofSnapshot: gitStatusSnapshot({ "src/api/b.ts": "new" })
        })
      );

      const gaps = projectRequirementProofGaps(evaluation);
      expect(gaps).toEqual([
        expect.objectContaining({
          id: "auth-missing",
          severity: "blocking",
          relatedFiles: ["src/auth/a.ts"],
          suggestedCommand: "npm test"
        }),
        expect.objectContaining({
          id: "stale-verification-proof",
          severity: "warning",
          relatedFiles: ["src/api/b.ts"],
          suggestedCommand: "npm run build"
        })
      ]);

      expect(
        projectRequirementProofGaps({
          enabled: false,
          requirements: evaluation.requirements,
          summary: evaluation.summary
        })
      ).toEqual([]);
    });
  });
});

function baseEvaluateOptions(
  overrides: Partial<Parameters<typeof evaluateProjectReviewContract>[0]>
): Parameters<typeof evaluateProjectReviewContract>[0] {
  return {
    contract: { enabled: true, rules: [] },
    changedFiles: [],
    verificationCommands: [],
    proofKinds: {
      passed: new Set<VerificationProofKind>(),
      failed: new Set<VerificationProofKind>()
    },
    verificationRuns: [],
    proofFreshness: { state: "none" },
    unresolvedFailedRuns: [],
    filesByCategory: new Map<RiskCategory, string[]>(),
    ...overrides
  };
}

function gitStatusSnapshot(fileHashes: Record<string, string>): ProofSnapshot {
  const files = Object.entries(fileHashes).map(([path, sha256]) => ({
    path,
    state: "present" as const,
    sha256
  }));
  return {
    schemaVersion: 1,
    capturedAt: "2026-01-01T00:00:00.000Z",
    gitCommit: "abc123",
    source: "git_status",
    changedFiles: Object.keys(fileHashes),
    hashAlgorithm: "sha256",
    files,
    fingerprintHash: JSON.stringify(fileHashes)
  };
}

function passedRun(command: string, proofSnapshot?: ProofSnapshot): VerificationRun {
  return {
    id: `run-${command}`,
    command,
    status: "passed",
    exitCode: 0,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:01.000Z",
    durationMs: 1000,
    stdoutPath: ".agentflight/evidence/stdout.log",
    stderrPath: ".agentflight/evidence/stderr.log",
    ...(proofSnapshot ? { proofSnapshot } : {})
  };
}
