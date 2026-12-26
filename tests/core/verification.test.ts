import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createTempRepo } from "../helpers/temp.js";
import {
  buildOutputExcerpt,
  buildVerificationSummary,
  detectVerificationCommands,
  parseCommandLine,
  runVerificationCommand
} from "../../src/core/verification.js";
import { resolveCommandInvocation } from "../../src/core/process.js";
import type { AgentFlightSession, VerificationRun } from "../../src/types/index.js";

describe("verification command detection", () => {
  it("prefers typecheck, lint, test, and build scripts when present", () => {
    expect(
      detectVerificationCommands({
        scripts: {
          test: "vitest run",
          build: "tsc -p tsconfig.build.json",
          typecheck: "tsc --noEmit",
          lint: "eslint .",
          dev: "tsx src/cli.ts"
        }
      })
    ).toEqual(["npm run typecheck", "npm run lint", "npm test", "npm run build"]);
  });

  it("returns an empty list when no proof scripts exist", () => {
    expect(detectVerificationCommands({ scripts: { dev: "tsx src/cli.ts" } })).toEqual([]);
  });

  it("parses configured verification command strings without using a shell", () => {
    expect(parseCommandLine('npm run test -- --reporter="dot"')).toEqual([
      "npm",
      "run",
      "test",
      "--",
      "--reporter=dot"
    ]);
  });

  it("preserves backslashes in single quotes and empty quoted arguments in parseCommandLine", () => {
    expect(parseCommandLine("echo 'a\\b\\n'")).toEqual(["echo", "a\\b\\n"]);
    expect(parseCommandLine('node -e "" \'\' --prefix=""')).toEqual([
      "node",
      "-e",
      "",
      "",
      "--prefix="
    ]);
  });

  it("preserves regex backslashes inside double quotes and rejects unquoted shell operators (AF-11)", () => {
    expect(parseCommandLine('vitest run -t "foo\\d+"')).toEqual(["vitest", "run", "-t", "foo\\d+"]);
    expect(parseCommandLine('node -e "console.log(\\"hi\\"); console.log(\\$x)"')).toEqual([
      "node",
      "-e",
      'console.log("hi"); console.log($x)'
    ]);
    expect(parseCommandLine('echo "a\\\\b"')).toEqual(["echo", "a\\b"]);

    for (const chained of [
      "npm test && npm run build",
      "npm test || true",
      "npm test; echo done",
      "npm test | cat",
      "npm test > out.txt",
      "npm test < in.txt"
    ]) {
      expect(() => parseCommandLine(chained)).toThrow("Unsupported shell operator");
    }

    const winNpm = resolveCommandInvocation("npm", ["test", "--", "a & b"], "win32");
    expect(winNpm.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(winNpm.windowsVerbatimArguments).toBe(true);
    expect(winNpm.args[3]).toContain('"npm"');
    expect(winNpm.args[3]).toContain('^"a ^& b^"');

    const winBat = resolveCommandInvocation("scripts\\check.cmd", ["%PATH%"], "win32");
    expect(winBat.windowsVerbatimArguments).toBe(true);
    expect(winBat.args[3]).toContain('^"^%PATH^%^"');

    const unixNpm = resolveCommandInvocation("npm", ["test"], "darwin");
    expect(unixNpm).toEqual({ file: "npm", args: ["test"] });
  });

  it("captures stdout, stderr, timing, and passed status for a successful command", async () => {
    const repoRoot = await createTempRepo();
    const session = testSession(repoRoot);

    const run = await runVerificationCommand({
      repoRoot,
      session,
      commandArgs: [process.execPath, "-e", "console.log('proof ok'); console.error('proof err')"],
      now: () => new Date("2026-06-13T12:00:00.000Z")
    });

    expect(run).toMatchObject({
      command: `${process.execPath} -e "console.log('proof ok'); console.error('proof err')"`,
      exitCode: 0,
      status: "passed",
      durationMs: 0,
      stdoutPath: ".agentflight/evidence/af-test/verification-1.stdout.txt",
      stderrPath: ".agentflight/evidence/af-test/verification-1.stderr.txt"
    });
    await expect(readFile(join(repoRoot, run.stdoutPath), "utf8")).resolves.toContain("proof ok");
    await expect(readFile(join(repoRoot, run.stderrPath), "utf8")).resolves.toContain("proof err");
  });

  it("records failed status and exit code without throwing for a failing command", async () => {
    const repoRoot = await createTempRepo();
    const session = testSession(repoRoot);

    const run = await runVerificationCommand({
      repoRoot,
      session,
      commandArgs: [process.execPath, "-e", "console.error('nope'); process.exit(7)"],
      now: () => new Date("2026-06-13T12:00:00.000Z")
    });

    expect(run).toMatchObject({
      exitCode: 7,
      status: "failed",
      stdoutPath: ".agentflight/evidence/af-test/verification-1.stdout.txt",
      stderrPath: ".agentflight/evidence/af-test/verification-1.stderr.txt"
    });
    await expect(readFile(join(repoRoot, run.stderrPath), "utf8")).resolves.toContain("nope");
    expect(run.outputExcerpt).toContain("nope");
  });

  it("rejects unsafe session ids before reserving verification evidence paths", async () => {
    const repoRoot = await createTempRepo();
    const session = { ...testSession(repoRoot), id: "../../../tmp/agentflight-core-poc" };
    let ranCommand = false;

    await expect(
      runVerificationCommand({
        repoRoot,
        session,
        commandArgs: ["node", "-e", "console.log('unsafe')"],
        commandRunner: async () => {
          ranCommand = true;
          return { exitCode: 0, stdout: "unsafe\n", stderr: "" };
        }
      })
    ).rejects.toThrow("Unsafe AgentFlight session id");
    expect(ranCommand).toBe(false);
  });

  it("strips terminal controls from display excerpts while preserving raw evidence", async () => {
    const repoRoot = await createTempRepo();
    const session = testSession(repoRoot);
    const rawStderr = "\u001b]52;c;SGVsbG8=\u0007\u001b[2JVISIBLE_FAILURE\u202E\n";

    const run = await runVerificationCommand({
      repoRoot,
      session,
      commandArgs: ["node", "-e", "process.exit(1)"],
      commandRunner: async () => ({
        exitCode: 1,
        stdout: "",
        stderr: rawStderr
      })
    });

    expect(run.outputExcerpt).toBe("VISIBLE_FAILURE");
    await expect(readFile(join(repoRoot, run.stderrPath), "utf8")).resolves.toBe(rawStderr);
  });
});

describe("buildVerificationSummary", () => {
  it("treats an earlier failed command as resolved when the same command later passes", () => {
    const session = testSession("/repo", {
      verificationCommands: ["npm test"],
      verificationRuns: [
        verificationRun("npm test", "failed", "2026-06-13T12:00:00.000Z"),
        verificationRun("npm test", "passed", "2026-06-13T12:03:00.000Z")
      ]
    });

    const summary = buildVerificationSummary(session, {
      changedFilesCount: 1,
      riskLevel: "medium"
    });

    expect(summary).toMatchObject({
      passed: 1,
      failed: 1,
      unresolvedFailed: 0,
      resolvedFailed: 1,
      readiness: "Ready for review"
    });
    expect(summary.unresolvedFailedRuns).toEqual([]);
    expect(summary.gaps).not.toContain(
      "A verification command failed and must be fixed or rerun successfully."
    );
  });

  it("keeps a command unresolved when its latest run is failed", () => {
    const session = testSession("/repo", {
      verificationCommands: ["npm test"],
      verificationRuns: [
        verificationRun("npm test", "passed", "2026-06-13T12:00:00.000Z"),
        verificationRun("npm test", "failed", "2026-06-13T12:03:00.000Z")
      ]
    });

    const summary = buildVerificationSummary(session, {
      changedFilesCount: 1,
      riskLevel: "medium"
    });

    expect(summary).toMatchObject({
      passed: 1,
      failed: 1,
      unresolvedFailed: 1,
      resolvedFailed: 0,
      readiness: "Blocked"
    });
    expect(summary.unresolvedFailedRuns).toHaveLength(1);
    expect(summary.gaps).toContain(
      "A verification command failed and must be fixed or rerun successfully."
    );
  });
  it("blocks readiness when an uncompleted verification_started event has no prior runs", () => {
    const session = testSession("/repo", {
      verificationCommands: ["npm test"],
      verificationRuns: [],
      events: [
        {
          id: "evt-started",
          type: "verification_started",
          timestamp: "2026-06-13T12:05:00.000Z",
          title: "Verification started",
          metadata: { command: "npm test" }
        }
      ]
    });

    const summary = buildVerificationSummary(session, {
      changedFilesCount: 0,
      riskLevel: "low"
    });

    expect(summary.readiness).toBe("Blocked");
    expect(summary.gaps).toContain(
      "Verification is still running or did not record a completed result: npm test"
    );
    expect(summary.nextAction).toContain("npm test");
  });

  it("blocks readiness when an uncompleted verification_started event follows an earlier pass", () => {
    const session = testSession("/repo", {
      verificationCommands: ["npm test"],
      verificationRuns: [verificationRun("npm test", "passed", "2026-06-13T12:00:00.000Z")],
      events: [
        {
          id: "evt-started-2",
          type: "verification_started",
          timestamp: "2026-06-13T12:05:00.000Z",
          title: "Verification started",
          metadata: { command: "npm   test" }
        }
      ]
    });

    const summary = buildVerificationSummary(session, {
      changedFilesCount: 1,
      riskLevel: "medium"
    });

    expect(summary.readiness).toBe("Blocked");
    expect(summary.gaps).toContain(
      "Verification is still running or did not record a completed result: npm   test"
    );
    expect(summary.gaps).not.toContain("No configured verification gaps.");
    expect(summary.nextAction).toContain("rerun agentflight verify -- npm   test");
  });

  it("clears the incomplete verification gap once a matching completion is recorded", () => {
    const session = testSession("/repo", {
      verificationCommands: ["npm test"],
      verificationRuns: [
        verificationRun("npm test", "passed", "2026-06-13T12:00:00.000Z"),
        verificationRun("npm test", "passed", "2026-06-13T12:06:00.000Z")
      ],
      events: [
        {
          id: "evt-started-2",
          type: "verification_started",
          timestamp: "2026-06-13T12:05:00.000Z",
          title: "Verification started",
          metadata: { command: "npm test" }
        }
      ]
    });

    const summary = buildVerificationSummary(session, {
      changedFilesCount: 1,
      riskLevel: "medium"
    });

    expect(summary.readiness).toBe("Ready for review");
    expect(summary.gaps).toEqual(["No configured verification gaps."]);
  });
});

describe("buildOutputExcerpt", () => {
  it("prefers stderr when it has content", () => {
    expect(buildOutputExcerpt("compiled ok", "Error: boom")).toBe("Error: boom");
  });

  it("falls back to stdout when stderr is empty (test runners report there)", () => {
    expect(buildOutputExcerpt("2 failed | 39 passed", "  \n ")).toBe("2 failed | 39 passed");
  });

  it("falls back to stdout when stderr contains only ANSI escape sequences", () => {
    expect(buildOutputExcerpt("STDOUT_FAILURE", "\u001b[0m\n\u001b[2K")).toBe("STDOUT_FAILURE");
  });

  it("returns undefined when stderr is ANSI-only and stdout is empty", () => {
    expect(buildOutputExcerpt("", "\u001b[0m\n\u001b[2K")).toBeUndefined();
    expect(buildOutputExcerpt("   \n", "\u001b[31m\u001b[0m")).toBeUndefined();
  });

  it("returns undefined when there is no output", () => {
    expect(buildOutputExcerpt("", "")).toBeUndefined();
    expect(buildOutputExcerpt("   \n\n", "")).toBeUndefined();
  });

  it("normalizes CRLF and resolves bare carriage returns without leaving \\r", () => {
    const excerpt = buildOutputExcerpt("first line\r\nloading 50%\rloading 100%\r\ntrailing\r", "");
    expect(excerpt).toBe("first line\nloading 100%\ntrailing");
    expect(excerpt).not.toContain("\r");
  });

  it("returns the bounded tail from large multi-megabyte output", () => {
    const chunk = `${"x".repeat(120)}\n`;
    const repeatCount = Math.ceil((3 * 1024 * 1024) / chunk.length);
    const largeStdout = `${chunk.repeat(repeatCount)}TAIL_LINE_1\nTAIL_LINE_2\n`;

    const excerpt = buildOutputExcerpt(largeStdout, "", { maxLines: 2, maxChars: 1400 });
    expect(excerpt).toBe("TAIL_LINE_1\nTAIL_LINE_2");
  });

  it("keeps only the last N lines", () => {
    const input = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
    const excerpt = buildOutputExcerpt(input, "", { maxLines: 3 });
    expect(excerpt).toBe("line 28\nline 29\nline 30");
  });

  it("truncates very long single lines", () => {
    const excerpt = buildOutputExcerpt("x".repeat(500), "", { maxLineLength: 10 });
    expect(excerpt).toBe(`${"x".repeat(10)}…`);
  });

  it("strips terminal control and bidi characters from display excerpts", () => {
    expect(buildOutputExcerpt("", "\u001b]52;c;SGVsbG8=\u0007\u001b[2JFAILED\u202E")).toBe(
      "FAILED"
    );
  });
});

function testSession(
  repoRoot: string,
  options: {
    verificationCommands?: string[] | undefined;
    verificationRuns?: VerificationRun[] | undefined;
    events?: AgentFlightSession["events"] | undefined;
  } = {}
): AgentFlightSession {
  return {
    id: "af-test",
    task: { title: "Test session" },
    startedAt: "2026-06-13T11:00:00.000Z",
    repoRoot,
    git: { branch: "main", commit: "abc123", dirty: false, changedFiles: [] },
    packageManager: "npm",
    verificationCommands: options.verificationCommands ?? ["npm test"],
    verificationRuns: options.verificationRuns ?? [],
    ...(options.events ? { events: options.events } : {}),
    tools: {
      projscan: { available: false, warnings: [] },
      agentloopkit: { available: false, warnings: [] }
    }
  };
}

function verificationRun(
  command: string,
  status: "passed" | "failed",
  startedAt: string
): VerificationRun {
  const run: VerificationRun = {
    command,
    startedAt,
    finishedAt: startedAt,
    durationMs: 100,
    exitCode: status === "passed" ? 0 : 1,
    status,
    stdoutPath: ".agentflight/evidence/af-test/verification.stdout.txt",
    stderrPath: ".agentflight/evidence/af-test/verification.stderr.txt"
  };
  if (status === "failed") run.outputExcerpt = "failure excerpt";
  return run;
}
