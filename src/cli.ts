#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { getRepositoryRoot } from "./core/git.js";
import { shouldShowWorkHint, stripNoWorkHintArg, WORK_HINT_LINE } from "./core/work-hint.js";
import { runDoctorCommand } from "./commands/doctor.js";
import { runFinalizeCommand } from "./commands/finalize.js";
import { runFinishCommand } from "./commands/finish.js";
import { runGuardCommand } from "./commands/guard.js";
import { runHandoffCommand } from "./commands/handoff.js";
import { runHistoryCommand } from "./commands/history.js";
import { runInitCommand } from "./commands/init.js";
import { runReplayCommand } from "./commands/replay.js";
import { runReportCommand } from "./commands/report.js";
import { runResumeCommand } from "./commands/resume.js";
import { runSnapshotCommand } from "./commands/snapshot.js";
import { runStartCommand } from "./commands/start.js";
import { runStatusCommand } from "./commands/status.js";
import { runVerifyCommand } from "./commands/verify.js";

export { createAgentFlightResult, loadBaseframeIntegrationContext } from "./core/baseframe.js";
export { createAgentFlightGuardSummary } from "./core/guard.js";
export { createReviewPassport } from "./core/review-passport.js";
export type {
  AgentFlightGuardSignal,
  AgentFlightGuardSummary,
  AgentFlightResultV1,
  AgentLoopKitTaskContractV1,
  BaseframeIntegrationContext,
  ProjScanAssessmentV1,
  ReviewPassportV1
} from "./types/index.js";

export interface CreateCliOptions {
  argv?: readonly string[] | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  workHintDisabled?: boolean | undefined;
}

export function createCli(cliOptions: CreateCliOptions = {}): Command {
  const program = new Command();

  program
    .name("agentflight")
    .description("Local-first review layer for coding agent sessions.")
    .version(readPackageVersion())
    .option("--no-work-hint", "hide the work hint line");

  const emitResult = (
    promise: Promise<{ output: string; exitCode?: number }>,
    context: { commandName: string; format?: string | undefined }
  ) =>
    printResult(promise, {
      commandName: context.commandName,
      format: context.format,
      argv: cliOptions.argv ?? process.argv.slice(2),
      env: cliOptions.env ?? process.env,
      workHintDisabled:
        cliOptions.workHintDisabled === true ||
        program.opts<{ workHint?: boolean }>().workHint === false
    });

  program
    .command("init")
    .description("Initialise AgentFlight in this repository.")
    .action(async () => {
      await emitResult(runInitCommand({ repoRoot: await getRepositoryRoot(process.cwd()) }), {
        commandName: "init"
      });
    });

  program
    .command("start")
    .description("Start or resume a coding agent session.")
    .option("--task <task>", "task title")
    .option("--task-id <taskId>", "Baseframe task ID")
    .option("--from-task <path>", "AgentLoopKit Baseframe task contract JSON")
    .option("--from-projscan <path>", "ProjScan Baseframe assessment JSON")
    .option("--base <ref>", "default base git ref for branch diff scoping (e.g. origin/main)")
    .option("-y, --yes", "initialise safely if AgentFlight is missing")
    .action(
      async (options: {
        task?: string;
        taskId?: string;
        fromTask?: string;
        fromProjscan?: string;
        base?: string;
        yes?: boolean;
      }) => {
        await emitResult(
          runStartCommand({
            repoRoot: await getRepositoryRoot(process.cwd()),
            task: options.task,
            taskId: options.taskId,
            fromTask: options.fromTask,
            fromProjscan: options.fromProjscan,
            baseRef: options.base,
            yes: options.yes
          }),
          { commandName: "start" }
        );
      }
    );

  program
    .command("status")
    .description("Show what changed since the session started.")
    .option("--format <format>", "status output format: text or json", "text")
    .option("--base <ref>", "include committed changes since base git ref (e.g. origin/main)")
    .action(async (options: { format?: string; base?: string }) => {
      await emitResult(
        runStatusCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          format: options.format,
          baseRef: options.base
        }),
        { commandName: "status", format: options.format }
      );
    });

  program
    .command("guard")
    .description("Watch local trust state while an agent works.")
    .option("--once", "print one Guard summary and exit")
    .option("--format <format>", "guard output format: text or json", "text")
    .option("--interval <ms>", "watch interval in milliseconds", "2000")
    .option("--base <ref>", "include committed changes since base git ref (e.g. origin/main)")
    .option("--no-clear", "do not clear the terminal between watch updates")
    .action(
      async (options: {
        once?: boolean;
        format?: string;
        interval?: string;
        base?: string;
        clear?: boolean;
      }) => {
        await emitResult(
          runGuardCommand({
            repoRoot: await getRepositoryRoot(process.cwd()),
            once: options.once,
            format: options.format,
            intervalMs: options.interval === undefined ? undefined : Number(options.interval),
            baseRef: options.base,
            clear: options.clear
          }),
          { commandName: "guard", format: options.format }
        );
      }
    );

  program
    .command("verify")
    .description("Run verification and capture local evidence for the current session.")
    .option("--profile <name>", "run a named verification profile from .agentflight/config.json")
    .option("--base <ref>", "include committed changes since base git ref (e.g. origin/main)")
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .argument("[command...]", "verification command to run after --")
    .action(async (commandArgs: string[], options: { profile?: string; base?: string }) => {
      await emitResult(
        runVerifyCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          commandArgs,
          profile: options.profile,
          baseRef: options.base,
          onHeartbeat: (message) => console.log(message)
        }),
        { commandName: "verify" }
      );
    });

  program
    .command("snapshot")
    .description("Record a timeline snapshot for the current session.")
    .option("--note <note>", "short snapshot note")
    .option("--base <ref>", "include committed changes since base git ref (e.g. origin/main)")
    .action(async (options: { note?: string; base?: string }) => {
      await emitResult(
        runSnapshotCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          note: options.note,
          baseRef: options.base
        }),
        { commandName: "snapshot" }
      );
    });

  program
    .command("report")
    .description("Generate a Markdown proof report for the current session.")
    .option("--mode <mode>", "Markdown report mode: full, compact, or pr-comment", "full")
    .option("--base <ref>", "include committed changes since base git ref (e.g. origin/main)")
    .action(async (options: { mode?: string; base?: string }) => {
      await emitResult(
        runReportCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          mode: options.mode,
          baseRef: options.base
        }),
        { commandName: "report" }
      );
    });

  program
    .command("replay")
    .description("Generate a local HTML replay of the current session.")
    .option("--base <ref>", "include committed changes since base git ref (e.g. origin/main)")
    .action(async (options: { base?: string }) => {
      await emitResult(
        runReplayCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          baseRef: options.base
        }),
        {
          commandName: "replay"
        }
      );
    });

  program
    .command("resume")
    .description("Generate a prompt to continue the current session safely.")
    .option("--base <ref>", "include committed changes since base git ref (e.g. origin/main)")
    .action(async (options: { base?: string }) => {
      await emitResult(
        runResumeCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          baseRef: options.base
        }),
        {
          commandName: "resume"
        }
      );
    });

  program
    .command("finalize")
    .description("Write the Baseframe AgentFlight result artifact for AgentLoopKit.")
    .option("--task-id <taskId>", "Baseframe task ID")
    .option("--base <ref>", "include committed changes since base git ref (e.g. origin/main)")
    .action(async (options: { taskId?: string; base?: string }) => {
      await emitResult(
        runFinalizeCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          taskId: options.taskId,
          baseRef: options.base
        }),
        { commandName: "finalize" }
      );
    });

  program
    .command("finish")
    .description("Generate the local Review Passport and end-of-session review packet.")
    .option("--base <ref>", "include committed changes since base git ref (e.g. origin/main)")
    .action(async (options: { base?: string }) => {
      await emitResult(
        runFinishCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          baseRef: options.base
        }),
        { commandName: "finish" }
      );
    });

  program
    .command("handoff")
    .description("Generate a local review handoff for the current session.")
    .option("--accept", "record a local accepted review receipt for the generated handoff")
    .option("--base <ref>", "include committed changes since base git ref (e.g. origin/main)")
    .action(async (options: { accept?: boolean; base?: string }) => {
      await emitResult(
        runHandoffCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          accept: options.accept,
          baseRef: options.base
        }),
        { commandName: "handoff" }
      );
    });

  program
    .command("history")
    .description("List recent local AgentFlight sessions.")
    .option("--limit <count>", "number of recent sessions to show")
    .option("--task <text>", "filter sessions by task title text")
    .option(
      "--state <state>",
      "filter sessions by state: ready, blocked, needs_verification, unknown, current"
    )
    .action(async (options: { limit?: string; task?: string; state?: string }) => {
      await emitResult(
        runHistoryCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          limit: options.limit === undefined ? undefined : Number(options.limit),
          task: options.task,
          state: options.state
        }),
        { commandName: "history" }
      );
    });

  program
    .command("doctor")
    .description("Check whether AgentFlight is correctly configured.")
    .action(async () => {
      await emitResult(runDoctorCommand({ repoRoot: await getRepositoryRoot(process.cwd()) }), {
        commandName: "doctor"
      });
    });

  for (const commandName of ["upgrade", "license", "login"]) {
    program
      .command(commandName)
      .description("Future AgentFlight Pro/Team placeholder.")
      .action(() => {
        console.log("AgentFlight Pro/Team is not available yet.");
      });
  }

  return program;
}

async function printResult(
  promise: Promise<{ output: string; exitCode?: number }>,
  options?: {
    commandName?: string | undefined;
    format?: string | undefined;
    argv?: readonly string[] | undefined;
    env?: NodeJS.ProcessEnv | undefined;
    workHintDisabled?: boolean | undefined;
  }
): Promise<void> {
  try {
    const result = await promise;
    if (result.output.length > 0) {
      console.log(result.output.trimEnd());
    }
    const exitCode = result.exitCode ?? 0;
    if (result.exitCode !== undefined) {
      process.exitCode = result.exitCode;
    }
    if (
      shouldShowWorkHint({
        argv: options?.argv ?? process.argv.slice(2),
        env: options?.env ?? process.env,
        commandName: options?.commandName,
        format: options?.format,
        exitCode,
        noWorkHint: options?.workHintDisabled
      })
    ) {
      console.log(result.output.length > 0 ? `\n${WORK_HINT_LINE}` : WORK_HINT_LINE);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

export async function runCli(
  argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const cliArgs = argv.slice(2);
  const { args: cleanedArgs, disabled } = stripNoWorkHintArg(cliArgs);
  const program = createCli({
    argv: cliArgs,
    env,
    workHintDisabled: disabled
  });
  await program.parseAsync([...argv.slice(0, 2), ...cleanedArgs]);
}

export function isDirectCliInvocation(metaUrl: string, argvPath: string | undefined): boolean {
  if (!argvPath) return false;
  return normalizeCliPath(fileURLToPath(metaUrl)) === normalizeCliPath(argvPath);
}

function normalizeCliPath(path: string): string {
  const resolved = resolve(path);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function readPackageVersion(): string {
  const packagePath = resolve(dirname(fileURLToPath(import.meta.url)), "..", "package.json");

  try {
    const packageJson = JSON.parse(readFileSync(packagePath, "utf8")) as { version?: unknown };
    return typeof packageJson.version === "string" ? packageJson.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

if (isDirectCliInvocation(import.meta.url, process.argv[1])) {
  await runCli(process.argv, process.env);
}
