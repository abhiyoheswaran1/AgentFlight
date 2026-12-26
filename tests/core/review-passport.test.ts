import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTempRepo } from "../helpers/temp.js";
import {
  createReviewPassport,
  renderReviewPassportMarkdown,
  reviewPassportArtifactPaths,
  stableStringify,
  verifyReviewPassportArtifacts,
  writeReviewPassportArtifacts
} from "../../src/core/review-passport.js";

let failNextMarkdownTempWrite = false;

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    writeFile: vi.fn(async (...args: Parameters<typeof actual.writeFile>) => {
      const target = String(args[0]);
      if (
        failNextMarkdownTempWrite &&
        target.includes("-review-passport.md.") &&
        target.endsWith(".tmp")
      ) {
        failNextMarkdownTempWrite = false;
        throw new Error("Simulated markdown temp write failure");
      }
      return actual.writeFile(...args);
    })
  };
});
import type {
  AgentFlightResultV1,
  AgentFlightSession,
  ProjectReviewContractEvaluation,
  ReviewFocusItem,
  ReviewIntelligence,
  RiskAnalysis
} from "../../src/types/index.js";
import type { VerificationSummary } from "../../src/core/verification.js";

describe("review passport", () => {
  it("creates a source-free review passport with deterministic integrity metadata", () => {
    const passport = createReviewPassport({
      generatedAt: new Date("2026-06-27T21:00:00.000Z"),
      producerVersion: "0.15.0",
      session: sampleSession(),
      changedFiles: ["src/auth/reset.ts", "tests/auth/reset.test.ts"],
      risk: sampleRisk(),
      verification: sampleVerification(),
      review: sampleReview(),
      artifacts: sampleArtifacts(),
      baseframeResult: sampleBaseframeResult()
    });

    expect(passport).toMatchObject({
      schemaVersion: "1.0",
      kind: "agentflight-review-passport",
      producer: { name: "agentflight", version: "0.15.0" },
      session: {
        id: "af-20260627-210000-passport",
        task: "Implement password reset",
        branch: "main",
        commit: "abc123"
      },
      readiness: {
        state: "needs_verification",
        label: "Needs verification",
        nextAction: "Run npm run build."
      },
      baseframe: {
        taskId: "auth-password-reset-20260626-01",
        readiness: "needs_verification",
        resultPath: ".baseframe/evidence/auth-password-reset-20260626-01/agentflight-result.json"
      }
    });
    expect(passport.changedFiles).toEqual(["src/auth/reset.ts", "tests/auth/reset.test.ts"]);
    expect(passport.verification.runs).toEqual([
      {
        id: "verification-1",
        command: "npm run typecheck",
        status: "passed",
        exitCode: 0,
        startedAt: "2026-06-27T20:55:00.000Z",
        finishedAt: "2026-06-27T20:55:01.000Z",
        durationMs: 1000
      }
    ]);
    expect(passport.reviewFocus[0]).toMatchObject({
      path: "src/auth/reset.ts",
      reasons: ["identity/session path"],
      suggestedReviewerFocus: "Check token lifecycle."
    });
    expect(passport.integrity.hashAlgorithm).toBe("sha256");
    expect(passport.integrity.fingerprintHash).toMatch(/^[a-f0-9]{64}$/);
    expect(passport.integrity.inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "changed-files",
          sha256: expect.stringMatching(/^[a-f0-9]{64}$/)
        }),
        expect.objectContaining({
          kind: "verification",
          sha256: expect.stringMatching(/^[a-f0-9]{64}$/)
        }),
        expect.objectContaining({
          kind: "artifacts",
          sha256: expect.stringMatching(/^[a-f0-9]{64}$/)
        })
      ])
    );
    expect(JSON.stringify(passport)).not.toContain("source code");
  });

  it("renders Markdown centered on readiness and next action", () => {
    const passport = createReviewPassport({
      generatedAt: new Date("2026-06-27T21:00:00.000Z"),
      producerVersion: "0.15.0",
      session: sampleSession(),
      changedFiles: ["src/auth/reset.ts"],
      risk: sampleRisk(),
      verification: sampleVerification(),
      review: sampleReview(),
      artifacts: sampleArtifacts(),
      baseframeResult: sampleBaseframeResult()
    });

    const markdown = renderReviewPassportMarkdown(passport);

    expect(markdown).toContain("# AgentFlight Review Passport");
    expect(markdown).toContain("Readiness: Needs verification");
    expect(markdown).toContain("Next action: Run npm run build.");
    expect(markdown).toContain("## Verification");
    expect(markdown).toContain("- passed: npm run typecheck");
    expect(markdown).toContain("## Baseframe");
    expect(markdown).toContain("auth-password-reset-20260626-01");
    expect(markdown).toContain("Local only: no upload, no telemetry, no automatic PR comment.");
  });

  it("writes JSON and Markdown passport artifacts under reports", async () => {
    const repoRoot = await createTempRepo();
    const passport = createReviewPassport({
      generatedAt: new Date("2026-06-27T21:00:00.000Z"),
      producerVersion: "0.15.0",
      session: sampleSession(),
      changedFiles: ["src/auth/reset.ts"],
      risk: sampleRisk(),
      verification: sampleVerification(),
      review: sampleReview(),
      artifacts: sampleArtifacts()
    });

    const result = await writeReviewPassportArtifacts({ repoRoot, passport });

    expect(result.jsonPath).toBe(
      join(repoRoot, ".agentflight", "reports", "af-20260627-210000-passport-review-passport.json")
    );
    expect(result.markdownPath).toBe(
      join(repoRoot, ".agentflight", "reports", "af-20260627-210000-passport-review-passport.md")
    );
    await expect(readFile(result.jsonPath, "utf8")).resolves.toContain(
      '"kind": "agentflight-review-passport"'
    );
    await expect(readFile(result.markdownPath, "utf8")).resolves.toContain(
      "# AgentFlight Review Passport"
    );
  });

  it("computes integrity hashes from the exact serialized passport session and readiness payloads", () => {
    const passport = createReviewPassport({
      generatedAt: new Date("2026-06-27T21:00:00.000Z"),
      producerVersion: "0.16.1",
      session: sampleSession(),
      changedFiles: ["src/auth/reset.ts"],
      risk: sampleRisk(),
      verification: sampleVerification(),
      review: sampleReview(),
      artifacts: sampleArtifacts(),
      baseframeResult: sampleBaseframeResult()
    });

    const serialized = JSON.parse(JSON.stringify(passport)) as typeof passport;
    const sha256 = (value: unknown) =>
      createHash("sha256").update(stableStringify(value)).digest("hex");

    const sessionHash = serialized.integrity.inputs.find((item) => item.kind === "session")?.sha256;
    const reviewHash = serialized.integrity.inputs.find((item) => item.kind === "review")?.sha256;

    expect(sessionHash).toBe(sha256(serialized.session));
    expect(reviewHash).toBe(
      sha256({
        readiness: serialized.readiness,
        proofGaps: serialized.proofGaps,
        reviewFocus: serialized.reviewFocus,
        reviewQueue: serialized.reviewQueue,
        reviewRoutes: serialized.reviewRoutes,
        trustDelta: serialized.trustDelta
      })
    );
    expect(serialized.integrity.fingerprintHash).toBe(sha256(serialized.integrity.inputs));
  });

  it("omits undefined object properties and serializes undefined array elements as null in stableStringify", () => {
    expect(
      stableStringify({
        b: 2,
        skipped: undefined,
        a: [1, undefined, { y: undefined, x: "ok" }]
      })
    ).toBe('{"a":[1,null,{"x":"ok"}],"b":2}');
  });

  it("escapes HTML and heading injection in Baseframe gate commands when rendering passport Markdown (AF-05)", () => {
    const baseframe = sampleBaseframeResult();
    baseframe.gates = [
      {
        gateId: "auth",
        command: "npm test <script>alert(1)</script>\n## Injected",
        status: "failed"
      }
    ];
    const passport = createReviewPassport({
      generatedAt: new Date("2026-06-27T21:00:00.000Z"),
      producerVersion: "0.16.3",
      session: sampleSession(),
      changedFiles: ["src/auth/reset.ts"],
      risk: sampleRisk(),
      verification: sampleVerification(),
      review: sampleReview(),
      artifacts: sampleArtifacts(),
      baseframeResult: baseframe
    });

    const markdown = renderReviewPassportMarkdown(passport);
    expect(markdown).not.toContain("<script>");
    expect(markdown).not.toContain("\n## Injected");
    expect(markdown).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("sorts object keys using deterministic UTF-16 code-unit order in stableStringify (AF-14)", () => {
    expect(stableStringify({ b: 1, B: 2, a: 3, A: 4 })).toBe('{"A":4,"B":2,"a":3,"b":1}');
  });

  afterEach(() => {
    failNextMarkdownTempWrite = false;
  });

  it("serializes concurrent writeReviewPassportArtifacts calls into a consistent JSON+Markdown pair", async () => {
    const repoRoot = await createTempRepo();
    const verification = sampleVerification();
    const session = { ...sampleSession(), verificationRuns: verification.runs };
    const passportA = createReviewPassport({
      generatedAt: new Date("2026-06-27T21:00:00.000Z"),
      producerVersion: "0.16.3",
      session,
      changedFiles: ["src/auth/reset.ts"],
      risk: sampleRisk(),
      verification,
      review: sampleReview(),
      artifacts: sampleArtifacts()
    });
    const passportB = createReviewPassport({
      generatedAt: new Date("2026-06-27T21:05:00.000Z"),
      producerVersion: "0.16.4",
      session,
      changedFiles: ["src/auth/reset.ts"],
      risk: sampleRisk(),
      verification,
      review: sampleReview(),
      artifacts: sampleArtifacts()
    });

    await Promise.all([
      writeReviewPassportArtifacts({ repoRoot, passport: passportA }),
      writeReviewPassportArtifacts({ repoRoot, passport: passportB }),
      writeReviewPassportArtifacts({ repoRoot, passport: passportA }),
      writeReviewPassportArtifacts({ repoRoot, passport: passportB })
    ]);

    const verified = await verifyReviewPassportArtifacts({
      repoRoot,
      session,
      riskLevel: "high",
      changedFiles: ["src/auth/reset.ts"]
    });
    expect(verified.ok).toBe(true);
    expect(verified.checked).toBe(true);
    expect(verified.findings).toEqual([]);

    const reportFiles = await readdir(join(repoRoot, ".agentflight", "reports"));
    expect(reportFiles.filter((file) => file.endsWith(".tmp") || file.endsWith(".lock"))).toEqual(
      []
    );
  });

  it("does not overwrite jsonPath and cleans up temp files when staging markdown fails", async () => {
    const repoRoot = await createTempRepo();
    const verification = sampleVerification();
    const session = { ...sampleSession(), verificationRuns: verification.runs };
    const initialPassport = createReviewPassport({
      generatedAt: new Date("2026-06-27T21:00:00.000Z"),
      producerVersion: "0.16.3",
      session,
      changedFiles: ["src/auth/reset.ts"],
      risk: sampleRisk(),
      verification,
      review: sampleReview(),
      artifacts: sampleArtifacts()
    });
    const initialPaths = await writeReviewPassportArtifacts({
      repoRoot,
      passport: initialPassport
    });
    const initialJson = await readFile(initialPaths.jsonPath, "utf8");
    const initialMarkdown = await readFile(initialPaths.markdownPath, "utf8");

    const nextPassport = createReviewPassport({
      generatedAt: new Date("2026-06-27T21:10:00.000Z"),
      producerVersion: "0.16.4",
      session,
      changedFiles: ["src/auth/reset.ts"],
      risk: sampleRisk(),
      verification,
      review: sampleReview(),
      artifacts: sampleArtifacts()
    });
    failNextMarkdownTempWrite = true;

    await expect(
      writeReviewPassportArtifacts({ repoRoot, passport: nextPassport })
    ).rejects.toThrow("Simulated markdown temp write failure");

    await expect(readFile(initialPaths.jsonPath, "utf8")).resolves.toBe(initialJson);
    await expect(readFile(initialPaths.markdownPath, "utf8")).resolves.toBe(initialMarkdown);

    const verified = await verifyReviewPassportArtifacts({
      repoRoot,
      session,
      riskLevel: "high",
      changedFiles: ["src/auth/reset.ts"]
    });
    expect(verified.ok).toBe(true);
    expect(verified.findings).toEqual([]);

    const reportFiles = await readdir(join(repoRoot, ".agentflight", "reports"));
    expect(reportFiles.filter((file) => file.endsWith(".tmp") || file.endsWith(".lock"))).toEqual(
      []
    );
  });
});

describe("verifyReviewPassportArtifacts", () => {
  async function writeValidFixture(options?: {
    verification?: VerificationSummary;
    baseframeResult?: AgentFlightResultV1;
  }) {
    const repoRoot = await createTempRepo();
    const verification = options?.verification ?? sampleVerification();
    const session: AgentFlightSession = {
      ...sampleSession(),
      verificationRuns: verification.runs
    };
    const passport = createReviewPassport({
      generatedAt: new Date("2026-06-27T21:00:00.000Z"),
      producerVersion: "0.16.5",
      session,
      changedFiles: ["src/auth/reset.ts"],
      risk: sampleRisk(),
      verification,
      review: sampleReview(),
      artifacts: sampleArtifacts(),
      baseframeResult: options?.baseframeResult
    });
    const paths = await writeReviewPassportArtifacts({ repoRoot, passport });
    return { repoRoot, session, passport, paths };
  }

  it("returns checked: false when no passport artifacts exist and none were recorded", async () => {
    const repoRoot = await createTempRepo();
    const result = await verifyReviewPassportArtifacts({
      repoRoot,
      session: sampleSession()
    });
    expect(result).toEqual({ ok: true, checked: false, findings: [], relatedFiles: [] });
  });

  it("fails when passport artifacts are missing after review_passport_generated was recorded", async () => {
    const repoRoot = await createTempRepo();
    const session: AgentFlightSession = {
      ...sampleSession(),
      events: [
        {
          id: "event-1",
          type: "review_passport_generated",
          timestamp: "2026-06-27T21:00:00.000Z",
          title: "Generated review passport."
        }
      ]
    };
    const result = await verifyReviewPassportArtifacts({ repoRoot, session });
    expect(result.ok).toBe(false);
    expect(result.checked).toBe(true);
    expect(result.findings[0]).toContain("Review Passport artifacts are missing");
  });

  it("passes clean verification including CRLF Markdown line endings", async () => {
    const { repoRoot, session, paths } = await writeValidFixture({
      baseframeResult: sampleBaseframeResult()
    });
    const markdown = await readFile(paths.markdownPath, "utf8");
    await writeFile(paths.markdownPath, markdown.replaceAll("\n", "\r\n"), "utf8");

    const result = await verifyReviewPassportArtifacts({
      repoRoot,
      session,
      riskLevel: "high",
      changedFiles: ["./src\\auth\\reset.ts"]
    });
    expect(result.ok).toBe(true);
    expect(result.checked).toBe(true);
    expect(result.findings).toEqual([]);
  });

  it("fails when Markdown exists without matching JSON", async () => {
    const repoRoot = await createTempRepo();
    const session = sampleSession();
    const paths = reviewPassportArtifactPaths(repoRoot, session.id);
    await mkdir(join(repoRoot, ".agentflight", "reports"), { recursive: true });
    await writeFile(paths.markdownPath, "# AgentFlight Review Passport\n", "utf8");

    const result = await verifyReviewPassportArtifacts({ repoRoot, session });
    expect(result.ok).toBe(false);
    expect(result.findings[0]).toContain("without matching Review Passport JSON");
  });

  it("fails when JSON exists without matching Markdown", async () => {
    const { repoRoot, session, paths } = await writeValidFixture();
    await rm(paths.markdownPath);

    const result = await verifyReviewPassportArtifacts({ repoRoot, session });
    expect(result.ok).toBe(false);
    expect(result.findings[0]).toContain("without matching Review Passport Markdown");
  });

  it("fails on invalid/unreadable JSON", async () => {
    const { repoRoot, session, paths } = await writeValidFixture();
    await writeFile(paths.jsonPath, "{not-valid-json", "utf8");

    const result = await verifyReviewPassportArtifacts({ repoRoot, session });
    expect(result.ok).toBe(false);
    expect(result.findings[0]).toContain("unreadable or invalid JSON");
  });

  it.each([
    [
      "wrong hashAlgorithm",
      (passport: Record<string, unknown>) => {
        (passport.integrity as Record<string, unknown>).hashAlgorithm = "md5";
      }
    ],
    [
      "non-array integrity.inputs",
      (passport: Record<string, unknown>) => {
        (passport.integrity as Record<string, unknown>).inputs = {};
      }
    ],
    [
      "missing fingerprintHash",
      (passport: Record<string, unknown>) => {
        delete (passport.integrity as Record<string, unknown>).fingerprintHash;
      }
    ],
    [
      "missing readiness",
      (passport: Record<string, unknown>) => {
        delete passport.readiness;
      }
    ],
    [
      "non-string session.task",
      (passport: Record<string, unknown>) => {
        (passport.session as Record<string, unknown>).task = 123;
      }
    ],
    [
      "non-array changedFiles",
      (passport: Record<string, unknown>) => {
        passport.changedFiles = "src/auth/reset.ts";
      }
    ],
    [
      "non-string changedFiles element",
      (passport: Record<string, unknown>) => {
        passport.changedFiles = [42];
      }
    ],
    [
      "missing risk",
      (passport: Record<string, unknown>) => {
        delete passport.risk;
      }
    ],
    [
      "malformed verification.runs entry",
      (passport: Record<string, unknown>) => {
        (passport.verification as Record<string, unknown>).runs = [null];
      }
    ],
    [
      "missing proofGaps",
      (passport: Record<string, unknown>) => {
        delete passport.proofGaps;
      }
    ],
    [
      "malformed reviewFocus reasons",
      (passport: Record<string, unknown>) => {
        (passport.reviewFocus as Array<Record<string, unknown>>)[0]!.reasons = "not-an-array";
      }
    ],
    [
      "malformed artifacts entry",
      (passport: Record<string, unknown>) => {
        (passport.artifacts as Array<Record<string, unknown>>)[0]!.path = 999;
      }
    ],
    [
      "malformed baseframe.gates",
      (passport: Record<string, unknown>) => {
        (passport.baseframe as Record<string, unknown>).gates = "invalid";
      }
    ]
  ])("returns invalid-schema finding for %s without blaming Markdown", async (_label, mutate) => {
    const { repoRoot, session, paths } = await writeValidFixture({
      baseframeResult: sampleBaseframeResult()
    });
    const parsed = JSON.parse(await readFile(paths.jsonPath, "utf8")) as Record<string, unknown>;
    mutate(parsed);
    await writeFile(paths.jsonPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");

    const result = await verifyReviewPassportArtifacts({ repoRoot, session });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      "Review Passport JSON has invalid schema or missing integrity metadata."
    ]);
    expect(result.findings.join(" ")).not.toContain("Markdown is unreadable");
  });

  it("detects fingerprintHash mismatch", async () => {
    const { repoRoot, session, paths } = await writeValidFixture();
    const parsed = JSON.parse(await readFile(paths.jsonPath, "utf8"));
    parsed.integrity.fingerprintHash = "0".repeat(64);
    await writeFile(paths.jsonPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");

    const result = await verifyReviewPassportArtifacts({ repoRoot, session });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual(
      expect.arrayContaining([expect.stringContaining("fingerprintHash does not match")])
    );
  });

  it.each([
    [
      "changedFiles",
      (passport: Record<string, unknown>) => {
        passport.changedFiles = ["src/other.ts"];
      }
    ],
    [
      "readiness",
      (passport: Record<string, unknown>) => {
        (passport.readiness as Record<string, unknown>).label = "Ready for review";
      }
    ],
    [
      "proofGaps",
      (passport: Record<string, unknown>) => {
        passport.proofGaps = [];
      }
    ],
    [
      "artifacts",
      (passport: Record<string, unknown>) => {
        passport.artifacts = [];
      }
    ],
    [
      "baseframe",
      (passport: Record<string, unknown>) => {
        (passport.baseframe as Record<string, unknown>).readiness = "ready_for_review";
      }
    ]
  ])("detects integrity.inputs tampering in %s", async (_field, mutate) => {
    const { repoRoot, session, paths } = await writeValidFixture({
      baseframeResult: sampleBaseframeResult()
    });
    const parsed = JSON.parse(await readFile(paths.jsonPath, "utf8")) as Record<string, unknown>;
    mutate(parsed);
    await writeFile(paths.jsonPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");

    const result = await verifyReviewPassportArtifacts({ repoRoot, session });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("content does not match recorded integrity inputs")
      ])
    );
  });

  it("detects mutated verification.unresolvedFailed and verification.resolvedFailed counts", async () => {
    const failedVerification: VerificationSummary = {
      passed: 0,
      failed: 1,
      unresolvedFailed: 1,
      resolvedFailed: 0,
      unresolvedFailedRuns: [],
      missingCommands: [],
      gaps: [],
      readiness: "Blocked",
      nextAction: "Fix the failed test.",
      runs: [
        {
          id: "verification-1",
          command: "npm test",
          status: "failed",
          exitCode: 1,
          startedAt: "2026-06-27T20:55:00.000Z",
          finishedAt: "2026-06-27T20:55:01.000Z",
          durationMs: 1000,
          stdoutPath: ".agentflight/evidence/stdout.txt",
          stderrPath: ".agentflight/evidence/stderr.txt"
        }
      ]
    };
    const { repoRoot, session, paths } = await writeValidFixture({
      verification: failedVerification
    });
    const parsed = JSON.parse(await readFile(paths.jsonPath, "utf8"));
    parsed.verification.unresolvedFailed = 0;
    parsed.verification.resolvedFailed = 1;
    await writeFile(paths.jsonPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");

    const result = await verifyReviewPassportArtifacts({ repoRoot, session });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "verification counts (0 passed, 1 failed, 0 unresolved, 1 resolved) do not match recorded runs (0 passed, 1 failed, 1 unresolved, 0 resolved)"
        )
      ])
    );
  });

  it("detects riskLevel, changedFiles, and summary mismatches", async () => {
    const { repoRoot, session, paths } = await writeValidFixture();
    const parsed = JSON.parse(await readFile(paths.jsonPath, "utf8"));
    parsed.summary = "Tampered summary";
    await writeFile(paths.jsonPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");

    const result = await verifyReviewPassportArtifacts({
      repoRoot,
      session,
      riskLevel: "low",
      changedFiles: ["src/other.ts"]
    });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("risk level (high) does not match current session risk (low)"),
        expect.stringContaining("changedFiles do not match the current session diff"),
        expect.stringContaining("summary does not match passport fields")
      ])
    );
  });

  it("detects session metadata mismatch against options.session", async () => {
    const { repoRoot, session } = await writeValidFixture();
    const mismatchedSession: AgentFlightSession = {
      ...session,
      task: { title: "Different task title" }
    };

    const result = await verifyReviewPassportArtifacts({
      repoRoot,
      session: mismatchedSession
    });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("session metadata does not match active session")
      ])
    );
  });

  it("detects verification run count and field mismatches against options.session", async () => {
    const { repoRoot, session } = await writeValidFixture();

    const missingRun = await verifyReviewPassportArtifacts({
      repoRoot,
      session: { ...session, verificationRuns: [] }
    });
    expect(missingRun.ok).toBe(false);
    expect(missingRun.findings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("verification run count (1) does not match active session (0)")
      ])
    );

    const changedRun = await verifyReviewPassportArtifacts({
      repoRoot,
      session: {
        ...session,
        verificationRuns: [{ ...session.verificationRuns![0]!, command: "npm run lint" }]
      }
    });
    expect(changedRun.ok).toBe(false);
    expect(changedRun.findings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("verification run #1 does not match active session")
      ])
    );
  });

  it("detects modified Markdown content", async () => {
    const { repoRoot, session, paths } = await writeValidFixture();
    const markdown = await readFile(paths.markdownPath, "utf8");
    await writeFile(paths.markdownPath, `${markdown}\n## Tampered\n`, "utf8");

    const result = await verifyReviewPassportArtifacts({ repoRoot, session });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "Review Passport Markdown was modified and does not match the Review Passport JSON."
        )
      ])
    );
  });
});

function sampleSession(): AgentFlightSession {
  return {
    id: "af-20260627-210000-passport",
    task: { title: "Implement password reset" },
    startedAt: "2026-06-27T20:30:00.000Z",
    repoRoot: "/workspace/agentflight",
    git: {
      branch: "main",
      commit: "abc123",
      dirty: true,
      changedFiles: ["src/auth/reset.ts"]
    },
    packageManager: "npm",
    verificationCommands: ["npm run typecheck", "npm test -- auth", "npm run build"],
    tools: {
      projscan: { available: true, version: "4.5.0", warnings: [] },
      agentloopkit: { available: true, version: "0.44.0", warnings: [] }
    }
  };
}

function sampleRisk(): RiskAnalysis {
  return {
    level: "high",
    changedFiles: 2,
    categories: [{ category: "auth", files: ["src/auth/reset.ts"] }],
    reasons: ["Authentication-sensitive files changed."]
  };
}

function sampleVerification(): VerificationSummary {
  return {
    passed: 1,
    failed: 0,
    unresolvedFailed: 0,
    resolvedFailed: 0,
    unresolvedFailedRuns: [],
    missingCommands: [],
    gaps: [],
    readiness: "Ready for review",
    nextAction: "Share the local handoff packet.",
    runs: [
      {
        id: "verification-1",
        command: "npm run typecheck",
        status: "passed",
        exitCode: 0,
        startedAt: "2026-06-27T20:55:00.000Z",
        finishedAt: "2026-06-27T20:55:01.000Z",
        durationMs: 1000,
        stdoutPath: ".agentflight/evidence/stdout.txt",
        stderrPath: ".agentflight/evidence/stderr.txt"
      }
    ]
  };
}

function sampleReview(): ReviewIntelligence {
  const projectReviewContract: ProjectReviewContractEvaluation = {
    enabled: true,
    requirements: [],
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
    }
  };
  const focus: ReviewFocusItem[] = [
    {
      rank: 1,
      file: "src/auth/reset.ts",
      category: "auth",
      riskLevel: "high",
      score: 100,
      reasons: ["identity/session path"],
      suggestedReviewerFocus: "Check token lifecycle.",
      proofStatus: "current",
      relatedProofGapIds: []
    }
  ];

  return {
    focus,
    proofGaps: [
      {
        id: "missing-build",
        severity: "blocking",
        message: "Required verification gate is missing: npm run build",
        suggestedCommand: "npm run build",
        relatedFiles: []
      }
    ],
    readiness: {
      state: "needs_verification",
      label: "Needs verification",
      reason: "Required build proof is missing.",
      nextAction: "Run npm run build.",
      suggestedCommand: "npm run build",
      proofGaps: []
    },
    projectReviewContract,
    contract: {
      summary: {
        total: 0,
        supported: 0,
        needsReview: 0,
        unsupported: 0,
        failed: 0,
        stale: 0,
        notTestable: 0,
        unknown: 0
      },
      claims: []
    },
    calibration: {
      source: "local_session_history",
      state: "no_history",
      summary: "Not enough similar ready local handoffs yet.",
      scannedSessions: 0,
      similarReadySessions: 0,
      suggestions: []
    },
    proofFreshness: {
      state: "current",
      reason: "Verification proof matches the current changed-file state.",
      staleFiles: [],
      staleCategories: []
    },
    reviewReceipt: {
      state: "none",
      label: "No review receipt",
      summary: "No local review receipt recorded yet.",
      nextAction: "Record a receipt after local review.",
      staleFiles: []
    },
    trustDelta: {
      summary: "Trust changed because proof is stale or missing.",
      items: []
    },
    reviewQueue: [
      {
        rank: 1,
        action: "run_missing_proof",
        label: "Run missing proof",
        detail: "Required build proof is missing.",
        relatedFiles: [],
        suggestedCommand: "npm run build",
        relatedProofGapIds: ["missing-build"]
      }
    ],
    reviewRoutes: {
      summary: "1 reviewer route needs attention before trust.",
      items: []
    }
  };
}

function sampleArtifacts() {
  return [
    { kind: "handoff" as const, path: ".agentflight/reports/af-passport-handoff.md" },
    { kind: "report" as const, path: ".agentflight/reports/af-passport-proof.md" },
    { kind: "replay" as const, path: ".agentflight/reports/af-passport-replay.html" },
    { kind: "resume" as const, path: ".agentflight/reports/af-passport-resume.md" }
  ];
}

function sampleBaseframeResult(): AgentFlightResultV1 {
  return {
    schemaVersion: "1.0",
    kind: "agentflight-result",
    producer: { name: "agentflight", version: "0.15.0" },
    taskId: "auth-password-reset-20260626-01",
    generatedAt: "2026-06-27T21:00:00.000Z",
    source: {
      projscanAssessmentPath:
        ".baseframe/evidence/auth-password-reset-20260626-01/projscan-assessment.json",
      agentloopkitTaskPath:
        ".baseframe/evidence/auth-password-reset-20260626-01/agentloopkit-task.json"
    },
    readiness: "needs_verification",
    summary: "Readiness: needs_verification.",
    changedFiles: ["src/auth/reset.ts"],
    scopeDrift: [],
    verification: [{ command: "npm run typecheck", status: "passed", exitCode: 0 }],
    gates: [{ gateId: "build", command: "npm run build", status: "missing" }],
    proofGaps: [
      {
        severity: "blocking",
        message: "Required verification gate is missing: npm run build",
        suggestedCommand: "npm run build"
      }
    ],
    reviewFocus: [],
    artifacts: [
      { kind: "report", path: ".agentflight/reports/af-passport-proof.md" },
      { kind: "replay", path: ".agentflight/reports/af-passport-replay.html" },
      { kind: "resume", path: ".agentflight/reports/af-passport-resume.md" }
    ]
  };
}
