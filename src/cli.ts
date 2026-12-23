#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { getRepositoryRoot } from "./core/git.js";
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

export function createCli(): Command {
  const program = new Command();

  program
    .name("agentflight")
    .description("Local-first review layer for coding agent sessions.")
    .version(readPackageVersion());

  program
    .command("init")
    .description("Initialise AgentFlight in this repository.")
    .action(async () => {
      await printResult(runInitCommand({ repoRoot: await getRepositoryRoot(process.cwd()) }));
    });

  program
    .command("start")
    .description("Start or resume a coding agent session.")
    .option("--task <task>", "task title")
    .option("--task-id <taskId>", "Baseframe task ID")
    .option("--from-task <path>", "AgentLoopKit Baseframe task contract JSON")
    .option("--from-projscan <path>", "ProjScan Baseframe assessment JSON")
    .option("-y, --yes", "initialise safely if AgentFlight is missing")
    .action(
      async (options: {
        task?: string;
        taskId?: string;
        fromTask?: string;
        fromProjscan?: string;
        yes?: boolean;
      }) => {
        await printResult(
          runStartCommand({
            repoRoot: await getRepositoryRoot(process.cwd()),
            task: options.task,
            taskId: options.taskId,
            fromTask: options.fromTask,
            fromProjscan: options.fromProjscan,
            yes: options.yes
          })
        );
      }
    );

  program
    .command("status")
    .description("Show what changed since the session started.")
    .option("--format <format>", "status output format: text or json", "text")
    .option("--base <ref>", "include committed changes since base git ref (e.g. origin/main)")
    .action(async (options: { format?: string; base?: string }) => {
      await printResult(
        runStatusCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          format: options.format,
          baseRef: options.base
        })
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
        await printResult(
          runGuardCommand({
            repoRoot: await getRepositoryRoot(process.cwd()),
            once: options.once,
            format: options.format,
            intervalMs: options.interval === undefined ? undefined : Number(options.interval),
            baseRef: options.base,
            clear: options.clear
          })
        );
      }
    );

  program
    .command("verify")
    .description("Run verification and capture local evidence for the current session.")
    .option("--profile <name>", "run a named verification profile from .agentflight/config.json")
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .argument("[command...]", "verification command to run after --")
    .action(async (commandArgs: string[], options: { profile?: string }) => {
      await printResult(
        runVerifyCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          commandArgs,
          profile: options.profile,
          onHeartbeat: (message) => console.log(message)
        })
      );
    });

  program
    .command("snapshot")
    .description("Record a timeline snapshot for the current session.")
    .option("--note <note>", "short snapshot note")
    .action(async (options: { note?: string }) => {
      await printResult(
        runSnapshotCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          note: options.note
        })
      );
    });

  program
    .command("report")
    .description("Generate a Markdown proof report for the current session.")
    .option("--mode <mode>", "Markdown report mode: full, compact, or pr-comment", "full")
    .action(async (options: { mode?: string }) => {
      await printResult(
        runReportCommand({ repoRoot: await getRepositoryRoot(process.cwd()), mode: options.mode })
      );
    });

  program
    .command("replay")
    .description("Generate a local HTML replay of the current session.")
    .action(async () => {
      await printResult(runReplayCommand({ repoRoot: await getRepositoryRoot(process.cwd()) }));
    });

  program
    .command("resume")
    .description("Generate a prompt to continue the current session safely.")
    .action(async () => {
      await printResult(runResumeCommand({ repoRoot: await getRepositoryRoot(process.cwd()) }));
    });

  program
    .command("finalize")
    .description("Write the Baseframe AgentFlight result artifact for AgentLoopKit.")
    .option("--task-id <taskId>", "Baseframe task ID")
    .action(async (options: { taskId?: string }) => {
      await printResult(
        runFinalizeCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          taskId: options.taskId
        })
      );
    });

  program
    .command("finish")
    .description("Generate the local Review Passport and end-of-session review packet.")
    .action(async () => {
      await printResult(runFinishCommand({ repoRoot: await getRepositoryRoot(process.cwd()) }));
    });

  program
    .command("handoff")
    .description("Generate a local review handoff for the current session.")
    .option("--accept", "record a local accepted review receipt for the generated handoff")
    .action(async (options: { accept?: boolean }) => {
      await printResult(
        runHandoffCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          accept: options.accept
        })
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
      await printResult(
        runHistoryCommand({
          repoRoot: await getRepositoryRoot(process.cwd()),
          limit: options.limit === undefined ? undefined : Number(options.limit),
          task: options.task,
          state: options.state
        })
      );
    });

  program
    .command("doctor")
    .description("Check whether AgentFlight is correctly configured.")
    .action(async () => {
      await printResult(runDoctorCommand({ repoRoot: await getRepositoryRoot(process.cwd()) }));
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

async function printResult(promise: Promise<{ output: string; exitCode?: number }>): Promise<void> {
  try {
    const result = await promise;
    if (result.output.length > 0) {
      console.log(result.output.trimEnd());
    }
    if (result.exitCode !== undefined) {
      process.exitCode = result.exitCode;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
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
  await createCli().parseAsync(process.argv);
}
