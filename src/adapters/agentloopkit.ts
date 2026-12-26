import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { CommandRunner } from "../core/process.js";
import { runCommand } from "../core/process.js";
import type { ToolAdapterResult } from "../types/index.js";
import {
  normalizeCliVersion,
  runToolWithFallbackResolved,
  summarizeToolFailure
} from "./tool-runner.js";

export interface InspectAgentLoopKitOptions {
  cwd?: string;
  run?: CommandRunner;
  command?: string;
  includeDoctor?: boolean;
}

export async function inspectAgentLoopKit(
  options: InspectAgentLoopKitOptions = {}
): Promise<ToolAdapterResult> {
  const run = options.run ?? runCommand;
  const command = options.command ?? "agentloopkit";
  const resolved = await runToolWithFallbackResolved({
    run,
    localCommand: command,
    packageName: "agentloopkit@latest",
    args: ["--version"],
    cwd: options.cwd
  });
  const version = resolved.result;

  if (version.exitCode !== 0) {
    return {
      available: false,
      warnings: [`AgentLoopKit unavailable: ${summarizeToolFailure(version)}`]
    };
  }

  if (options.includeDoctor === false) {
    return {
      available: true,
      version: normalizeCliVersion(version.stdout),
      summary: "AgentLoopKit available for task discipline.",
      warnings: []
    };
  }

  const doctor = await resolved.invoke(["doctor"], {
    cwd: options.cwd,
    timeoutMs: 20_000
  });
  const result: ToolAdapterResult = {
    available: true,
    version: normalizeCliVersion(version.stdout),
    summary: doctor.stdout.trim() || "AgentLoopKit available for task discipline.",
    warnings: []
  };

  if (doctor.exitCode !== 0) {
    result.warnings.push(`AgentLoopKit doctor reported issues: ${summarizeToolFailure(doctor)}`);
  }

  return result;
}

export async function linkAgentLoopTask(cwd: string): Promise<ToolAdapterResult> {
  const state = await readActiveTaskPath(cwd);
  if (state.activeTaskPath) {
    return {
      available: true,
      taskLinked: true,
      summary: `Using active AgentLoopKit task. Active task: ${state.activeTaskPath}`,
      warnings: []
    };
  }

  return {
    available: true,
    taskLinked: false,
    summary: "No active AgentLoopKit task linked.",
    warnings: state.warning ? [state.warning] : []
  };
}

type ActiveTaskState =
  | { activeTaskPath: string; warning?: undefined }
  | { activeTaskPath: null; warning?: string | undefined };

async function readActiveTaskPath(cwd: string): Promise<ActiveTaskState> {
  let raw: string;
  try {
    raw = await readFile(join(cwd, ".agentloop", "state.json"), "utf8");
  } catch (error) {
    if (isEnoentError(error)) {
      return { activeTaskPath: null };
    }
    return {
      activeTaskPath: null,
      warning: `AgentLoopKit task link check failed: ${formatErrorMessage(error)}`
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {
      activeTaskPath: null,
      warning: `AgentLoopKit task link check failed: ${formatErrorMessage(error)}`
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      activeTaskPath: null,
      warning:
        "AgentLoopKit task link check failed: expected .agentloop/state.json to be a JSON object."
    };
  }

  const activeTaskPath = (parsed as { activeTaskPath?: unknown }).activeTaskPath;
  if (typeof activeTaskPath === "string") {
    const trimmed = activeTaskPath.trim();
    if (trimmed) return { activeTaskPath: trimmed };
  }

  return { activeTaskPath: null };
}

function isEnoentError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
