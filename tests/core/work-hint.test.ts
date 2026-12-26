import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  CI_ENV_VARS,
  WORK_HINT_LINE,
  isCiEnvironment,
  isWorkHintDisabledByEnv,
  shouldShowWorkHint,
  stripNoWorkHintArg
} from "../../src/core/work-hint.js";
import { createTempRepo } from "../helpers/temp.js";

const execFileAsync = promisify(execFile);
const repoRootDir = resolve(process.cwd());
const tsxCliPath = resolve(repoRootDir, "node_modules/tsx/dist/cli.mjs");
const cliEntryPath = resolve(repoRootDir, "src/cli.ts");

function cleanLocalEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of CI_ENV_VARS) {
    delete env[name];
  }
  delete env.BASEFRAME_NO_WORK_HINT;
  return { ...env, ...overrides };
}

async function runCliProcess(
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv }
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [tsxCliPath, cliEntryPath, ...args],
      {
        cwd: options.cwd,
        env: options.env ?? cleanLocalEnv(),
        timeout: 20_000
      }
    );
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; code?: number | string };
    return {
      stdout: typeof err.stdout === "string" ? err.stdout : "",
      stderr: typeof err.stderr === "string" ? err.stderr : "",
      exitCode: typeof err.code === "number" ? err.code : 1
    };
  }
}

describe("work hint unit logic", () => {
  it("uses the exact static work hint line", () => {
    expect(WORK_HINT_LINE).toBe(
      "Using this at work? https://www.baseframelabs.com/team (set BASEFRAME_NO_WORK_HINT=1 to hide)"
    );
  });

  it("shows locally on a successful human-readable run", () => {
    expect(
      shouldShowWorkHint({
        argv: ["status"],
        env: {},
        commandName: "status",
        exitCode: 0
      })
    ).toBe(true);
  });

  it.each(CI_ENV_VARS)("hides when CI env var %s is truthy", (envVar) => {
    const value = envVar === "JENKINS_URL" ? "https://jenkins.example.com" : "true";
    expect(isCiEnvironment({ [envVar]: value })).toBe(true);
    expect(
      shouldShowWorkHint({
        argv: ["status"],
        env: { [envVar]: value },
        commandName: "status",
        exitCode: 0
      })
    ).toBe(false);
  });

  it("treats CI env vars set to 0, false, or empty as false", () => {
    expect(
      isCiEnvironment({
        CI: "0",
        GITHUB_ACTIONS: "false",
        GITLAB_CI: "FALSE",
        CIRCLECI: ""
      })
    ).toBe(false);
    expect(
      shouldShowWorkHint({
        argv: ["status"],
        env: { CI: "0", GITHUB_ACTIONS: "false" },
        commandName: "status",
        exitCode: 0
      })
    ).toBe(true);
  });

  it.each(["1", "true", "TRUE", "yes", "Yes"])("hides when BASEFRAME_NO_WORK_HINT=%s", (value) => {
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: value })).toBe(true);
    expect(
      shouldShowWorkHint({
        argv: ["status"],
        env: { BASEFRAME_NO_WORK_HINT: value },
        commandName: "status",
        exitCode: 0
      })
    ).toBe(false);
  });

  it.each(["0", "false", ""])("does not hide when BASEFRAME_NO_WORK_HINT=%s", (value) => {
    expect(isWorkHintDisabledByEnv({ BASEFRAME_NO_WORK_HINT: value })).toBe(false);
    expect(
      shouldShowWorkHint({
        argv: ["status"],
        env: { BASEFRAME_NO_WORK_HINT: value },
        commandName: "status",
        exitCode: 0
      })
    ).toBe(true);
  });

  it("hides when --no-work-hint is set via flag or context", () => {
    expect(
      shouldShowWorkHint({
        argv: ["--no-work-hint", "status"],
        env: {},
        exitCode: 0
      })
    ).toBe(false);
    expect(
      shouldShowWorkHint({
        argv: ["status", "--no-work-hint"],
        env: {},
        exitCode: 0
      })
    ).toBe(false);
    expect(
      shouldShowWorkHint({
        argv: ["status"],
        env: {},
        noWorkHint: true,
        exitCode: 0
      })
    ).toBe(false);
  });

  it("strips --no-work-hint only before -- separator", () => {
    expect(stripNoWorkHintArg(["status", "--no-work-hint"])).toEqual({
      args: ["status"],
      disabled: true
    });
    expect(
      stripNoWorkHintArg(["--no-work-hint", "verify", "--", "echo", "--no-work-hint"])
    ).toEqual({
      args: ["verify", "--", "echo", "--no-work-hint"],
      disabled: true
    });
    expect(stripNoWorkHintArg(["verify", "--", "echo", "--no-work-hint"])).toEqual({
      args: ["verify", "--", "echo", "--no-work-hint"],
      disabled: false
    });
  });

  it("hides for machine-readable output, report, resume, help, version, and non-zero exits", () => {
    expect(shouldShowWorkHint({ argv: ["status", "--format", "json"], env: {}, exitCode: 0 })).toBe(
      false
    );
    expect(shouldShowWorkHint({ argv: ["status", "--format=json"], env: {}, exitCode: 0 })).toBe(
      false
    );
    expect(shouldShowWorkHint({ argv: ["status", "--json"], env: {}, exitCode: 0 })).toBe(false);
    expect(shouldShowWorkHint({ argv: ["status"], env: {}, format: "json", exitCode: 0 })).toBe(
      false
    );
    expect(
      shouldShowWorkHint({ argv: ["report"], env: {}, commandName: "report", exitCode: 0 })
    ).toBe(false);
    expect(shouldShowWorkHint({ argv: ["report"], env: {}, exitCode: 0 })).toBe(false);
    expect(
      shouldShowWorkHint({ argv: ["resume"], env: {}, commandName: "resume", exitCode: 0 })
    ).toBe(false);
    expect(shouldShowWorkHint({ argv: ["resume"], env: {}, exitCode: 0 })).toBe(false);
    expect(shouldShowWorkHint({ argv: ["--version"], env: {}, exitCode: 0 })).toBe(false);
    expect(shouldShowWorkHint({ argv: ["-V"], env: {}, exitCode: 0 })).toBe(false);
    expect(shouldShowWorkHint({ argv: ["--help"], env: {}, exitCode: 0 })).toBe(false);
    expect(shouldShowWorkHint({ argv: ["-h"], env: {}, exitCode: 0 })).toBe(false);
    expect(
      shouldShowWorkHint({ argv: ["handoff"], env: {}, commandName: "handoff", exitCode: 1 })
    ).toBe(false);
  });

  it("does not suppress when suppressed words appear as task text or after --", () => {
    expect(shouldShowWorkHint({ argv: ["start", "--task", "report"], env: {}, exitCode: 0 })).toBe(
      true
    );
    expect(
      shouldShowWorkHint({
        argv: ["verify", "--", "echo", "--json", "--no-work-hint"],
        env: {},
        commandName: "verify",
        exitCode: 0
      })
    ).toBe(true);
  });
});

describe("work hint CLI integration", () => {
  it("prints the hint line once locally and hides it in CI, opt-out, json, report, resume, and error runs", async () => {
    const repoRoot = await createTempRepo("agentflight-work-hint-");
    await execFileAsync("git", ["init"], { cwd: repoRoot });

    // Non-zero exit before session exists: must not show hint
    const missingSession = await runCliProcess(["status"], {
      cwd: repoRoot,
      env: cleanLocalEnv()
    });
    expect(missingSession.exitCode).toBe(1);
    expect(missingSession.stdout).not.toContain(WORK_HINT_LINE);
    expect(missingSession.stderr).not.toContain(WORK_HINT_LINE);

    // guard --once --format json before session exists: pure JSON error, hidden hint, exit 1
    const guardMissingSessionJson = await runCliProcess(["guard", "--once", "--format", "json"], {
      cwd: repoRoot,
      env: cleanLocalEnv()
    });
    expect(guardMissingSessionJson.exitCode).toBe(1);
    expect(guardMissingSessionJson.stdout).not.toContain(WORK_HINT_LINE);
    expect(JSON.parse(guardMissingSessionJson.stdout)).toMatchObject({
      kind: "agentflight-guard-error"
    });

    // Local successful human-readable run (init) with CI unset: appears once
    const initRun = await runCliProcess(["init"], {
      cwd: repoRoot,
      env: cleanLocalEnv()
    });
    expect(initRun.exitCode).toBe(0);
    expect(initRun.stdout.split(WORK_HINT_LINE)).toHaveLength(2);

    // Start a session so status, report, resume, and verify can run
    const startRun = await runCliProcess(["start", "--task", "Test work hint"], {
      cwd: repoRoot,
      env: cleanLocalEnv()
    });
    expect(startRun.exitCode).toBe(0);
    expect(startRun.stdout.split(WORK_HINT_LINE)).toHaveLength(2);

    // Local status with CI unset: appears once
    const localStatusRun = await runCliProcess(["status"], {
      cwd: repoRoot,
      env: cleanLocalEnv()
    });
    expect(localStatusRun.exitCode).toBe(0);
    expect(localStatusRun.stdout.split(WORK_HINT_LINE)).toHaveLength(2);

    // CI=true: never appears
    const ciRun = await runCliProcess(["status"], {
      cwd: repoRoot,
      env: cleanLocalEnv({ CI: "true" })
    });
    expect(ciRun.exitCode).toBe(0);
    expect(ciRun.stdout).not.toContain(WORK_HINT_LINE);

    // GITHUB_ACTIONS=true: never appears
    const ghActionsRun = await runCliProcess(["status"], {
      cwd: repoRoot,
      env: cleanLocalEnv({ GITHUB_ACTIONS: "true" })
    });
    expect(ghActionsRun.exitCode).toBe(0);
    expect(ghActionsRun.stdout).not.toContain(WORK_HINT_LINE);

    // BASEFRAME_NO_WORK_HINT=1: hidden
    const envOptOutRun = await runCliProcess(["status"], {
      cwd: repoRoot,
      env: cleanLocalEnv({ BASEFRAME_NO_WORK_HINT: "1" })
    });
    expect(envOptOutRun.exitCode).toBe(0);
    expect(envOptOutRun.stdout).not.toContain(WORK_HINT_LINE);

    // --no-work-hint before and after subcommand: hidden
    const flagBeforeRun = await runCliProcess(["--no-work-hint", "status"], {
      cwd: repoRoot,
      env: cleanLocalEnv()
    });
    expect(flagBeforeRun.exitCode).toBe(0);
    expect(flagBeforeRun.stdout).not.toContain(WORK_HINT_LINE);

    const flagAfterRun = await runCliProcess(["status", "--no-work-hint"], {
      cwd: repoRoot,
      env: cleanLocalEnv()
    });
    expect(flagAfterRun.exitCode).toBe(0);
    expect(flagAfterRun.stdout).not.toContain(WORK_HINT_LINE);

    // --format json: hidden and stdout stays valid JSON
    const jsonRun = await runCliProcess(["status", "--format", "json"], {
      cwd: repoRoot,
      env: cleanLocalEnv()
    });
    expect(jsonRun.exitCode).toBe(0);
    expect(jsonRun.stdout).not.toContain(WORK_HINT_LINE);
    expect(() => JSON.parse(jsonRun.stdout)).not.toThrow();

    // guard --once --format json on clean session: pure JSON summary, hidden hint, exit 0
    const guardJsonRun = await runCliProcess(["guard", "--once", "--format", "json"], {
      cwd: repoRoot,
      env: cleanLocalEnv()
    });
    expect(guardJsonRun.exitCode).toBe(0);
    expect(guardJsonRun.stdout).not.toContain(WORK_HINT_LINE);
    expect(() => JSON.parse(guardJsonRun.stdout)).not.toThrow();

    // --no-work-hint and --json after -- are forwarded to the wrapped command and do not hide hint
    const forwardedNoWorkHintRun = await runCliProcess(
      [
        "verify",
        "--",
        process.execPath,
        "-e",
        "process.exit(process.argv.slice(1).includes('--no-work-hint') ? 0 : 2)",
        "--",
        "--no-work-hint"
      ],
      {
        cwd: repoRoot,
        env: cleanLocalEnv()
      }
    );
    expect(forwardedNoWorkHintRun.exitCode).toBe(0);
    expect(forwardedNoWorkHintRun.stdout.split(WORK_HINT_LINE)).toHaveLength(2);

    const forwardedJsonRun = await runCliProcess(
      [
        "verify",
        "--",
        process.execPath,
        "-e",
        "process.exit(process.argv.slice(1).includes('--json') ? 0 : 2)",
        "--",
        "--json"
      ],
      {
        cwd: repoRoot,
        env: cleanLocalEnv()
      }
    );
    expect(forwardedJsonRun.exitCode).toBe(0);
    expect(forwardedJsonRun.stdout.split(WORK_HINT_LINE)).toHaveLength(2);

    // report and resume: hidden
    const reportRun = await runCliProcess(["report"], {
      cwd: repoRoot,
      env: cleanLocalEnv()
    });
    expect(reportRun.exitCode).toBe(0);
    expect(reportRun.stdout).not.toContain(WORK_HINT_LINE);

    const resumeRun = await runCliProcess(["resume"], {
      cwd: repoRoot,
      env: cleanLocalEnv()
    });
    expect(resumeRun.exitCode).toBe(0);
    expect(resumeRun.stdout).not.toContain(WORK_HINT_LINE);

    // --version and --help: hidden
    const versionRun = await runCliProcess(["--version"], {
      cwd: repoRoot,
      env: cleanLocalEnv()
    });
    expect(versionRun.exitCode).toBe(0);
    expect(versionRun.stdout).not.toContain(WORK_HINT_LINE);

    const helpRun = await runCliProcess(["--help"], {
      cwd: repoRoot,
      env: cleanLocalEnv()
    });
    expect(helpRun.exitCode).toBe(0);
    expect(helpRun.stdout).not.toContain(WORK_HINT_LINE);

    // Non-zero exit from a command returning exitCode=1 (verify failure): hidden
    const failedVerifyRun = await runCliProcess(
      ["verify", "--", process.execPath, "-e", "process.exit(1)"],
      {
        cwd: repoRoot,
        env: cleanLocalEnv()
      }
    );
    expect(failedVerifyRun.exitCode).toBe(1);
    expect(failedVerifyRun.stdout).not.toContain(WORK_HINT_LINE);
  }, 60_000);
});
