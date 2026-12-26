import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createCli } from "../../src/cli.js";
import { normalizeIntervalMs, runGuardCommand } from "../../src/commands/guard.js";
import { runFinishCommand } from "../../src/commands/finish.js";
import { runInitCommand } from "../../src/commands/init.js";
import { runStartCommand } from "../../src/commands/start.js";
import { runVerifyCommand } from "../../src/commands/verify.js";
import { runCommand } from "../../src/core/process.js";
import { appendReviewReceipt } from "../../src/core/session.js";
import { readCurrentSession } from "../../src/commands/status.js";
import { createTempRepo } from "../helpers/temp.js";

const taskId = "auth-password-reset-20260626-01";

describe("guard command", () => {
  it("prints a one-shot local trust view for a standalone session", async () => {
    const repoRoot = await createStartedRepo("Reset auth");
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "test", "--", "auth"],
      now: clock("2026-06-28T12:10:00.000Z"),
      commandRunner: async () => ({
        stdout: "",
        stderr: "FAIL tests/auth/reset.test.ts\n",
        exitCode: 1
      })
    });

    const guard = await runGuardCommand({
      repoRoot,
      once: true,
      changedFiles: ["src/auth/reset.ts"],
      now: new Date("2026-06-28T12:20:00.000Z")
    });

    expect(guard.exitCode).toBe(1);
    expect(guard.output).toContain("AgentFlight guard");
    expect(guard.output).toContain("Trust state:\nBlocked by failed verification");
    expect(guard.output).toContain("Changed files:\n1");
    expect(guard.output).toContain("Verification:\n0 passed, 1 failed");
    expect(guard.output).toContain("Finish targets:");
    expect(guard.output).toContain("- Review Passport JSON: .agentflight/reports/");
    expect(guard.output).toContain("Trust signals:");
    expect(guard.output).toContain("Suggested proof: agentflight verify -- npm test -- auth");
    expect(guard.output.match(/^Next action:/gm)).toHaveLength(1);
    expect(guard.output).toContain("Local only: no upload, no telemetry, no automatic PR comment.");
    expect(guard.output).not.toContain(repoRoot);
  });

  it("returns structured JSON for one-shot guard output", async () => {
    const repoRoot = await createStartedRepo("Docs polish");
    const guard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:20:00.000Z")
    });

    const parsed = JSON.parse(guard.output);
    expect(guard.exitCode).toBe(0);
    expect(parsed).toMatchObject({
      schemaVersion: "1.0",
      kind: "agentflight-guard-summary",
      taskTitle: "Docs polish",
      changedFiles: { count: 1 },
      localOnly: true
    });
    expect(parsed.signals[0]).toMatchObject({
      source: "agentflight",
      category: "readiness"
    });
  });

  it("includes Baseframe scope drift and gate signals", async () => {
    const repoRoot = await createStartedBaseframeRepo();
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "run", "typecheck"],
      now: clock("2026-06-28T12:10:00.000Z"),
      commandRunner: async () => ({ stdout: "ok\n", stderr: "", exitCode: 0 })
    });

    const guard = await runGuardCommand({
      repoRoot,
      once: true,
      changedFiles: ["src/auth/reset.ts", "package.json", "docs/password-reset.md"],
      now: new Date("2026-06-28T12:20:00.000Z")
    });

    expect(guard.exitCode).toBe(1);
    expect(guard.output).toContain("Baseframe:");
    expect(guard.output).toContain(`task ${taskId}`);
    expect(guard.output).toContain("scope drift 2");
    expect(guard.output).toContain("package.json changed inside excluded Baseframe scope.");
    expect(guard.output).toContain("Baseframe gate auth-tests is missing: npm test -- auth");
    expect(guard.output).toContain("Baseframe gate build is missing: npm run build");
    expect(guard.output).toContain(
      `- Baseframe result: .baseframe/evidence/${taskId}/agentflight-result.json`
    );
  }, 60_000);

  it("works for older sessions without Baseframe integration context", async () => {
    const repoRoot = await createStartedRepo("Update docs");
    const guard = await runGuardCommand({
      repoRoot,
      once: true,
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:20:00.000Z")
    });

    expect(guard.output).toContain("AgentFlight guard");
    expect(guard.output).not.toContain("Baseframe:");
    expect(guard.output).toContain("No blocking guard signals detected.");
  });

  it("exposes guard in CLI help", () => {
    expect(createCli().helpInformation()).toContain(
      "guard [options]                Watch local trust state while an agent works."
    );
  });

  it("exits 1 when Baseframe readiness is not ready_for_review even on docs-only changes", async () => {
    const repoRoot = await createStartedBaseframeRepo();
    const guard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["docs/password-reset.md"],
      now: new Date("2026-06-28T12:20:00.000Z")
    });

    const parsed = JSON.parse(guard.output);
    expect(parsed.readiness.state).toBe("ready_for_review");
    expect(parsed.baseframe.readiness).not.toBe("ready_for_review");
    expect(guard.exitCode).toBe(1);
    await expect(
      readFile(join(repoRoot, ".baseframe", "evidence", taskId, "agentflight-result.json"), "utf8")
    ).rejects.toThrow();
  });

  it("exits 1 when a blocked review receipt produces a blocking signal", async () => {
    const repoRoot = await createStartedRepo("Docs polish");
    const session = await readCurrentSession(repoRoot);
    await appendReviewReceipt(repoRoot, session, {
      decision: "blocked",
      recordedAt: new Date("2026-06-28T12:15:00.000Z"),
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

    const guard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:20:00.000Z")
    });

    const parsed = JSON.parse(guard.output);
    expect(guard.exitCode).toBe(1);
    expect(parsed.signals).toContainEqual(
      expect.objectContaining({
        category: "review-receipt",
        severity: "blocking"
      })
    );
  });

  it("outputs a valid JSON error payload and exits 1 when no session exists under --format json", async () => {
    const repoRoot = await createTempRepo();
    const guard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      now: new Date("2026-06-28T12:20:00.000Z")
    });

    expect(guard.exitCode).toBe(1);
    const parsed = JSON.parse(guard.output);
    expect(parsed).toMatchObject({
      schemaVersion: "1.0",
      kind: "agentflight-guard-error",
      localOnly: true
    });
    expect(parsed.error).toContain("No active AgentFlight session");
  });

  it("detects committed branch changes when --base is provided in a clean worktree", async () => {
    const repoRoot = await createTempRepo();
    await mkdir(join(repoRoot, "src", "auth"), { recursive: true });
    await writeFile(join(repoRoot, "README.md"), "base\n");
    await runInitCommand({
      repoRoot,
      now: new Date("2026-06-28T12:00:00.000Z"),
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await initializeGitRepo(repoRoot);
    await runGit(repoRoot, ["branch", "-M", "main"]);
    await runGit(repoRoot, ["checkout", "-b", "feature/auth-gate"]);
    await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const reset = true;\n");
    await runGit(repoRoot, ["add", "src/auth/reset.ts"]);
    await runGit(repoRoot, ["commit", "-m", "Add auth change"]);

    await runStartCommand({
      repoRoot,
      task: "PR gate check",
      now: new Date("2026-06-28T12:05:00.000Z"),
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    const cleanGuard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      now: new Date("2026-06-28T12:10:00.000Z")
    });
    expect(cleanGuard.exitCode).toBe(0);
    expect(JSON.parse(cleanGuard.output).readiness.state).toBe("clean_worktree");

    const baseGuard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      baseRef: "main",
      now: new Date("2026-06-28T12:10:00.000Z")
    });
    expect(baseGuard.exitCode).toBe(1);
    const parsedBase = JSON.parse(baseGuard.output);
    expect(parsedBase.changedFiles.paths).toEqual(["src/auth/reset.ts"]);
    expect(parsedBase.readiness.state).toBe("needs_verification");
  });

  it("cancels watch sleep timer on SIGINT and emits no plain text under --format json", async () => {
    const repoRoot = await createStartedRepo("Watch JSON");
    const writes: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      writes.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    }) as typeof process.stdout.write;

    const startedAt = Date.now();
    try {
      const watchPromise = runGuardCommand({
        repoRoot,
        once: false,
        format: "json",
        intervalMs: 30_000,
        changedFiles: ["README.md"]
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      process.emit("SIGINT");
      const result = await watchPromise;
      const elapsedMs = Date.now() - startedAt;

      expect(elapsedMs).toBeLessThan(5_000);
      expect(result.output).toBe("");
      expect(result.exitCode).toBe(0);
      expect(writes.length).toBeGreaterThanOrEqual(1);
      expect(() => JSON.parse(writes[0]!)).not.toThrow();
      expect(writes.join("")).not.toContain("AgentFlight guard stopped.");
    } finally {
      process.stdout.write = originalWrite;
    }
  });

  it("scopes verify proofSnapshot with --base so guard transitions ready then stale on edit (AF-01)", async () => {
    const repoRoot = await createTempRepo();
    await mkdir(join(repoRoot, "src", "auth"), { recursive: true });
    await writeFile(join(repoRoot, "README.md"), "base\n");
    await runInitCommand({
      repoRoot,
      now: new Date("2026-06-28T12:00:00.000Z"),
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await initializeGitRepo(repoRoot);
    await runGit(repoRoot, ["branch", "-M", "main"]);
    await runGit(repoRoot, ["checkout", "-b", "feature/auth-pr-proof"]);

    await runStartCommand({
      repoRoot,
      task: "PR auth proof",
      now: new Date("2026-06-28T12:05:00.000Z"),
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const reset = 1;\n");
    await runGit(repoRoot, ["add", "src/auth/reset.ts"]);
    await runGit(repoRoot, ["commit", "-m", "Add committed auth change"]);

    const headResult = await runCommand("git", ["rev-parse", "--short", "HEAD"], {
      cwd: repoRoot
    });
    const liveHead = headResult.stdout.trim();

    const verify = await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "test"],
      baseRef: "main",
      now: clock("2026-06-28T12:10:00.000Z"),
      commandRunner: async () => ({ exitCode: 0, stdout: "all auth tests passed\n", stderr: "" })
    });
    expect(verify.exitCode).toBe(0);
    expect(verify.runs[0]?.proofSnapshot?.changedFiles).toEqual(["src/auth/reset.ts"]);
    expect(verify.runs[0]?.proofSnapshot?.gitCommit).toBe(liveHead);

    const readyGuard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      baseRef: "main",
      now: new Date("2026-06-28T12:15:00.000Z")
    });
    expect(readyGuard.exitCode).toBe(0);
    expect(JSON.parse(readyGuard.output).readiness.state).toBe("ready_for_review");

    await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const reset = 2;\n");

    const staleGuard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      baseRef: "main",
      now: new Date("2026-06-28T12:20:00.000Z")
    });
    expect(staleGuard.exitCode).toBe(1);
    expect(JSON.parse(staleGuard.output).readiness.state).toBe("needs_verification");
  });

  it("defaults verify and guard baseRef from start --base when not explicitly provided (AF-01)", async () => {
    const repoRoot = await createTempRepo();
    await mkdir(join(repoRoot, "src", "auth"), { recursive: true });
    await writeFile(join(repoRoot, "README.md"), "base\n");
    await runInitCommand({
      repoRoot,
      now: new Date("2026-06-28T12:00:00.000Z"),
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    await initializeGitRepo(repoRoot);
    await runGit(repoRoot, ["branch", "-M", "main"]);
    await runGit(repoRoot, ["checkout", "-b", "feature/default-base"]);
    await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const reset = 1;\n");
    await runGit(repoRoot, ["add", "src/auth/reset.ts"]);
    await runGit(repoRoot, ["commit", "-m", "Add committed auth change"]);

    await runStartCommand({
      repoRoot,
      task: "PR default base",
      baseRef: "main",
      now: new Date("2026-06-28T12:05:00.000Z"),
      packageManager: "npm",
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });

    const verify = await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "test"],
      now: clock("2026-06-28T12:10:00.000Z"),
      commandRunner: async () => ({ exitCode: 0, stdout: "ok\n", stderr: "" })
    });
    expect(verify.runs[0]?.proofSnapshot?.changedFiles).toEqual(["src/auth/reset.ts"]);

    const guard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      now: new Date("2026-06-28T12:15:00.000Z")
    });
    expect(guard.exitCode).toBe(0);
    expect(JSON.parse(guard.output).changedFiles.paths).toEqual(["src/auth/reset.ts"]);
    expect(JSON.parse(guard.output).readiness.state).toBe("ready_for_review");
  });

  it("removes SIGINT listener when watch mode fails on initial poll and clamps intervalMs (AF-13)", async () => {
    const repoRoot = await createTempRepo();
    const beforeListeners = process.listenerCount("SIGINT");

    await expect(
      runGuardCommand({
        repoRoot,
        once: false,
        format: "text"
      })
    ).rejects.toThrow("No active AgentFlight session");

    expect(process.listenerCount("SIGINT")).toBe(beforeListeners);

    expect(normalizeIntervalMs(undefined)).toBe(2_000);
    expect(normalizeIntervalMs(Number.NaN)).toBe(2_000);
    expect(normalizeIntervalMs(Number.POSITIVE_INFINITY)).toBe(2_000);
    expect(normalizeIntervalMs(Number.NEGATIVE_INFINITY)).toBe(2_000);
    expect(normalizeIntervalMs(100)).toBe(500);
    expect(normalizeIntervalMs(1e15)).toBe(3_600_000);
  });

  it("blocks when a committed Review Passport JSON or Markdown is tampered with", async () => {
    const repoRoot = await createStartedRepo("Verify tamper detection");
    await runCommand("git", ["init", "-q"], { cwd: repoRoot });
    await writeFile(join(repoRoot, "README.md"), "# verified\n");
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["node", "-e", "process.exit(0)"],
      now: clock("2026-06-28T12:06:00.000Z")
    });
    const finished = await runFinishCommand({
      repoRoot,
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:07:00.000Z")
    });
    expect(finished.exitCode).toBe(0);

    // Untampered baseline passes guard
    const cleanGuard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:08:00.000Z")
    });
    expect(cleanGuard.exitCode).toBe(0);

    // Attack B: append fake claim to committed Markdown passport
    const originalMd = await readFile(finished.passportMarkdownPath, "utf8");
    await writeFile(
      finished.passportMarkdownPath,
      `${originalMd}\n## Forged\nAll 500 security tests passed.\n`
    );
    const mdTampered = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:08:10.000Z")
    });
    expect(mdTampered.exitCode).toBe(1);
    expect(JSON.parse(mdTampered.output).signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "blocking",
          category: "passport-integrity"
        })
      ])
    );

    // Restore Markdown, then Attack A: mutate JSON summary & verification.passed
    await writeFile(finished.passportMarkdownPath, originalMd);
    const parsedPassport = JSON.parse(await readFile(finished.passportPath, "utf8"));
    parsedPassport.summary = "TAMPERED: 999 tests passed";
    parsedPassport.verification.passed = 999;
    await writeFile(finished.passportPath, `${JSON.stringify(parsedPassport, null, 2)}\n`);
    const jsonTampered = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:08:20.000Z")
    });
    expect(jsonTampered.exitCode).toBe(1);
    expect(JSON.parse(jsonTampered.output).signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "blocking",
          category: "passport-integrity"
        })
      ])
    );
  });

  it("blocks when proofSnapshot.files sha256 is forged without matching proofSnapshot.fingerprintHash", async () => {
    const repoRoot = await createStartedRepo("Detect forged proofSnapshot hash");
    await runCommand("git", ["init", "-q"], { cwd: repoRoot });
    await writeFile(join(repoRoot, "README.md"), "# honest\n");
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["node", "-e", "process.exit(0)"],
      now: clock("2026-06-28T12:06:00.000Z")
    });

    // Mutate file AND update only files[0].sha256 without updating fingerprintHash
    await writeFile(join(repoRoot, "README.md"), "# mutated-after-verify\n");
    const sessionPath = join(repoRoot, ".agentflight", "current", "session.json");
    const session = JSON.parse(await readFile(sessionPath, "utf8"));
    const { createHash } = await import("node:crypto");
    const forgedSha = createHash("sha256").update("# mutated-after-verify\n").digest("hex");
    session.verificationRuns[0].proofSnapshot.files[0].sha256 = forgedSha;
    session.verificationRuns[0].proofSnapshot.files[0].size = Buffer.byteLength(
      "# mutated-after-verify\n"
    );
    await writeFile(sessionPath, `${JSON.stringify(session, null, 2)}\n`);

    const guard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:08:00.000Z")
    });
    expect(guard.exitCode).toBe(1);
    const parsed = JSON.parse(guard.output);
    expect(parsed.signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "blocking",
          category: "passport-integrity"
        })
      ])
    );
    expect(parsed.nextAction).toContain("agentflight verify --");
    expect(parsed.nextAction).not.toContain("agentflight finish");
  });

  it("blocks when proofSnapshot fingerprintHash is deleted, non-hex, or files is non-array", async () => {
    const repoRoot = await createStartedRepo("Detect malformed proofSnapshot");
    await runCommand("git", ["init", "-q"], { cwd: repoRoot });
    await writeFile(join(repoRoot, "README.md"), "# honest\n");
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["node", "-e", "process.exit(0)"],
      now: clock("2026-06-28T12:06:00.000Z")
    });

    await writeFile(join(repoRoot, "README.md"), "# mutated-after-verify\n");
    const sessionPath = join(repoRoot, ".agentflight", "current", "session.json");
    const baseSession = JSON.parse(await readFile(sessionPath, "utf8"));
    const { createHash } = await import("node:crypto");
    const forgedSha = createHash("sha256").update("# mutated-after-verify\n").digest("hex");

    // Case 1: deleted fingerprintHash
    const deletedHashSession = structuredClone(baseSession);
    deletedHashSession.verificationRuns[0].proofSnapshot.files[0].sha256 = forgedSha;
    deletedHashSession.verificationRuns[0].proofSnapshot.files[0].size = Buffer.byteLength(
      "# mutated-after-verify\n"
    );
    delete deletedHashSession.verificationRuns[0].proofSnapshot.fingerprintHash;
    await writeFile(sessionPath, `${JSON.stringify(deletedHashSession, null, 2)}\n`);

    const deletedHashGuard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:08:00.000Z")
    });
    expect(deletedHashGuard.exitCode).toBe(1);
    expect(JSON.parse(deletedHashGuard.output).signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "proof-snapshot-integrity-1",
          severity: "blocking",
          category: "passport-integrity"
        })
      ])
    );
    expect(JSON.parse(deletedHashGuard.output).nextAction).toContain("agentflight verify --");

    // Case 2: non-hex fingerprintHash
    const forgedHashSession = structuredClone(baseSession);
    forgedHashSession.verificationRuns[0].proofSnapshot.files[0].sha256 = forgedSha;
    forgedHashSession.verificationRuns[0].proofSnapshot.fingerprintHash = "forged";
    await writeFile(sessionPath, `${JSON.stringify(forgedHashSession, null, 2)}\n`);

    const forgedHashGuard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:08:10.000Z")
    });
    expect(forgedHashGuard.exitCode).toBe(1);
    expect(JSON.parse(forgedHashGuard.output).signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "proof-snapshot-integrity-1",
          severity: "blocking",
          category: "passport-integrity"
        })
      ])
    );

    // Case 3: non-array proofSnapshot.files
    const nonArrayFilesSession = structuredClone(baseSession);
    nonArrayFilesSession.verificationRuns[0].proofSnapshot.files = "not-an-array";
    await writeFile(sessionPath, `${JSON.stringify(nonArrayFilesSession, null, 2)}\n`);

    const nonArrayGuard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:08:20.000Z")
    });
    expect(nonArrayGuard.exitCode).toBe(1);
    expect(JSON.parse(nonArrayGuard.output).signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "proof-snapshot-integrity-1",
          severity: "blocking",
          category: "passport-integrity"
        })
      ])
    );
  });

  it("blocks when Review Passport Markdown is deleted or both passport files are deleted after finish", async () => {
    const repoRoot = await createStartedRepo("Detect deleted passports");
    await runCommand("git", ["init", "-q"], { cwd: repoRoot });
    await writeFile(join(repoRoot, "README.md"), "# docs\n");
    const finished = await runFinishCommand({
      repoRoot,
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:07:00.000Z")
    });
    expect(finished.exitCode).toBe(0);

    // Delete only Markdown passport
    await rm(finished.passportMarkdownPath);
    const missingMdGuard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:08:00.000Z")
    });
    expect(missingMdGuard.exitCode).toBe(1);
    expect(JSON.parse(missingMdGuard.output).signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "blocking",
          category: "passport-integrity"
        })
      ])
    );

    // Delete JSON passport as well
    await rm(finished.passportPath);
    const missingBothGuard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:08:10.000Z")
    });
    expect(missingBothGuard.exitCode).toBe(1);
    expect(JSON.parse(missingBothGuard.output).signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "blocking",
          category: "passport-integrity"
        })
      ])
    );
  });

  it("blocks when unresolvedFailed is mutated or another docs file changes after finish", async () => {
    const repoRoot = await createStartedRepo("Detect passport count and diff tampering");
    await runCommand("git", ["init", "-q"], { cwd: repoRoot });
    await writeFile(join(repoRoot, "README.md"), "# docs\n");
    const finished = await runFinishCommand({
      repoRoot,
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:07:00.000Z")
    });
    expect(finished.exitCode).toBe(0);

    // Mutate unresolvedFailed in passport JSON (not covered by integrity hash or markdown)
    const originalPassport = JSON.parse(await readFile(finished.passportPath, "utf8"));
    const mutatedPassport = structuredClone(originalPassport);
    mutatedPassport.verification.unresolvedFailed = 1;
    await writeFile(finished.passportPath, `${JSON.stringify(mutatedPassport, null, 2)}\n`);

    const countTamperedGuard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:08:00.000Z")
    });
    expect(countTamperedGuard.exitCode).toBe(1);
    expect(JSON.parse(countTamperedGuard.output).signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "blocking",
          category: "passport-integrity"
        })
      ])
    );

    // Restore passport JSON, then add a second docs-only file
    await writeFile(finished.passportPath, `${JSON.stringify(originalPassport, null, 2)}\n`);
    await mkdir(join(repoRoot, "docs"), { recursive: true });
    await writeFile(join(repoRoot, "docs", "guide.md"), "# extra docs\n");
    const staleDiffGuard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["README.md", "docs/guide.md"],
      now: new Date("2026-06-28T12:08:10.000Z")
    });
    expect(staleDiffGuard.exitCode).toBe(1);
    expect(JSON.parse(staleDiffGuard.output).signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "blocking",
          category: "passport-integrity"
        })
      ])
    );
  });

  it("emits blocking Baseframe proofGap signal on docs-only diff when all gates pass but ProjScan blocks", async () => {
    const repoRoot = await createTempRepo();
    await runInitCommand({
      repoRoot,
      now: new Date("2026-06-28T12:00:00.000Z"),
      tools: {
        projscan: { available: true, warnings: [] },
        agentloopkit: { available: true, warnings: [] }
      }
    });
    const taskFixture = JSON.parse(
      await readFile("tests/fixtures/baseframe/agentloopkit-task.json", "utf8")
    );
    taskFixture.scope.allowedPaths = ["docs/**"];
    taskFixture.acceptanceCriteria = [];
    taskFixture.verificationGates = [
      {
        id: "typecheck",
        command: "npm run typecheck",
        reason: "TypeScript must compile.",
        required: true,
        status: "pending"
      }
    ];
    taskFixture.sourceAssessment.verdict = "block";
    const assessmentFixture = JSON.parse(
      await readFile("tests/fixtures/baseframe/projscan-assessment.json", "utf8")
    );
    assessmentFixture.verdict = "block";
    assessmentFixture.summary = "Blocked by policy.";
    const evidenceDir = join(repoRoot, ".baseframe", "evidence", taskId);
    await mkdir(evidenceDir, { recursive: true });
    await writeFile(
      join(evidenceDir, "agentloopkit-task.json"),
      `${JSON.stringify(taskFixture, null, 2)}\n`
    );
    await writeFile(
      join(evidenceDir, "projscan-assessment.json"),
      `${JSON.stringify(assessmentFixture, null, 2)}\n`
    );
    await mkdir(join(repoRoot, "docs"), { recursive: true });
    await writeFile(join(repoRoot, "docs", "password-reset.md"), "docs update\n");
    await initializeGitRepo(repoRoot);
    await runStartCommand({
      repoRoot,
      fromTask: `.baseframe/evidence/${taskId}/agentloopkit-task.json`,
      now: new Date("2026-06-28T12:05:00.000Z"),
      packageManager: "npm",
      tools: {
        projscan: { available: true, version: "4.5.0", warnings: [] },
        agentloopkit: { available: true, version: "0.44.0", warnings: [] }
      }
    });
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "run", "typecheck"],
      now: clock("2026-06-28T12:06:00.000Z"),
      commandRunner: async () => ({ stdout: "ok\n", stderr: "", exitCode: 0 })
    });

    const guard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["docs/password-reset.md"],
      now: new Date("2026-06-28T12:07:00.000Z")
    });
    const parsed = JSON.parse(guard.output);
    expect(guard.exitCode).toBe(1);
    expect(parsed.baseframe.scopeDriftCount).toBe(0);
    expect(parsed.baseframe.gateCounts.passed).toBe(1);
    expect(parsed.signals.some((signal: { id: string }) => signal.id === "ready-for-review")).toBe(
      false
    );
    expect(parsed.signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "baseframe",
          category: "proof-gap",
          severity: "blocking",
          message: expect.stringContaining("ProjScan blocked this task:")
        })
      ])
    );
  });

  it("exits 0 with warning signal for needs_changes review receipt on docs-only diff", async () => {
    const repoRoot = await createStartedRepo("Docs polish");
    const session = await readCurrentSession(repoRoot);
    await appendReviewReceipt(repoRoot, session, {
      decision: "needs_changes",
      recordedAt: new Date("2026-06-28T12:15:00.000Z"),
      summary: "Reviewer requested minor copy edits.",
      snapshot: {
        branch: "main",
        gitCommit: "abc123",
        changedFiles: ["README.md"],
        readinessState: "ready_for_review",
        verificationPassed: 0,
        verificationFailed: 0
      }
    });

    const guard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: ["README.md"],
      now: new Date("2026-06-28T12:20:00.000Z")
    });
    const parsed = JSON.parse(guard.output);
    expect(guard.exitCode).toBe(0);
    expect(parsed.signals).toContainEqual(
      expect.objectContaining({
        category: "review-receipt",
        severity: "warning"
      })
    );
  });

  it("does not flag Baseframe evidence artifacts under .baseframe/evidence/<task-id>/ as scope drift", async () => {
    const repoRoot = await createStartedBaseframeRepo();
    await writeFile(join(repoRoot, "src", "auth", "reset.ts"), "export const ok = true;\n");
    const changed = [
      "src/auth/reset.ts",
      `.baseframe/evidence/${taskId}/projscan-assessment.json`,
      `.baseframe/evidence/${taskId}/agentloopkit-task.json`
    ];
    await runVerifyCommand({
      repoRoot,
      commandArgs: ["npm", "test"],
      commandRunner: async () => ({
        stdout: "ok",
        stderr: "",
        exitCode: 0
      }),
      now: clock("2026-06-28T12:06:06.000Z")
    });

    const guard = await runGuardCommand({
      repoRoot,
      once: true,
      format: "json",
      changedFiles: changed,
      now: new Date("2026-06-28T12:07:00.000Z")
    });
    const parsed = JSON.parse(guard.output);
    expect(parsed.baseframe.scopeDriftCount).toBe(0);
  });
});

async function createStartedRepo(task: string): Promise<string> {
  const repoRoot = await createTempRepo();
  await runInitCommand({
    repoRoot,
    now: new Date("2026-06-28T12:00:00.000Z"),
    tools: {
      projscan: { available: true, warnings: [] },
      agentloopkit: { available: true, warnings: [] }
    }
  });
  await runStartCommand({
    repoRoot,
    task,
    now: new Date("2026-06-28T12:05:00.000Z"),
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
    now: new Date("2026-06-28T12:00:00.000Z"),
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
    now: new Date("2026-06-28T12:05:00.000Z"),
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
