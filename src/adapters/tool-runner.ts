import { join } from "node:path";
import type { CommandResult, CommandRunner } from "../core/process.js";

export interface RunToolWithFallbackOptions {
  run: CommandRunner;
  localCommand: string;
  packageName: string;
  args: string[];
  cwd?: string | undefined;
  timeoutMs?: number | undefined;
}

export interface ResolvedToolResult {
  result: CommandResult;
  command: string;
  argsPrefix: string[];
  invoke: (
    args: string[],
    options?: { cwd?: string | undefined; timeoutMs?: number | undefined }
  ) => Promise<CommandResult>;
}

export async function runToolWithFallback(
  options: RunToolWithFallbackOptions
): Promise<CommandResult> {
  const { result } = await runToolWithFallbackResolved(options);
  return result;
}

export async function runToolWithFallbackResolved(
  options: RunToolWithFallbackOptions
): Promise<ResolvedToolResult> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const invokeWith =
    (command: string, argsPrefix: string[]): ResolvedToolResult["invoke"] =>
    (args, invokeOptions) =>
      options.run(command, [...argsPrefix, ...args], {
        cwd: invokeOptions?.cwd ?? options.cwd,
        timeoutMs: invokeOptions?.timeoutMs ?? timeoutMs
      });

  const localFailures: CommandResult[] = [];
  for (const candidate of repoLocalCommandCandidates(options.localCommand, options.cwd)) {
    const invoke = invokeWith(candidate, []);
    const local = await invoke(options.args);
    if (local.exitCode === 0 || !isMissingBinaryResult(local)) {
      return { result: local, command: candidate, argsPrefix: [], invoke };
    }
    localFailures.push(local);
  }

  const pathInvoke = invokeWith(options.localCommand, []);
  const pathCommand = await pathInvoke(options.args);
  if (pathCommand.exitCode === 0 || !isMissingBinaryResult(pathCommand)) {
    return {
      result: pathCommand,
      command: options.localCommand,
      argsPrefix: [],
      invoke: pathInvoke
    };
  }

  const npxArgsPrefix = ["--yes", options.packageName];
  const npxInvoke = invokeWith("npx", npxArgsPrefix);
  const fallback = await npxInvoke(options.args);
  if (fallback.exitCode === 0) {
    return { result: fallback, command: "npx", argsPrefix: npxArgsPrefix, invoke: npxInvoke };
  }

  const localSummary = localFailures.map(summarizeToolFailure).join("; ");
  return {
    result: {
      exitCode: fallback.exitCode,
      stdout: fallback.stdout,
      stderr: `${localSummary ? `${localSummary}; ` : ""}PATH command failed: ${summarizeToolFailure(pathCommand)}; npx fallback failed: ${summarizeToolFailure(fallback)}`
    },
    command: "npx",
    argsPrefix: npxArgsPrefix,
    invoke: npxInvoke
  };
}

export function summarizeToolFailure(result: { stdout: string; stderr: string }): string {
  return result.stderr.trim() || result.stdout.trim() || "no output";
}

export function normalizeCliVersion(output: string): string {
  const trimmed = output.trim();
  const match = trimmed.match(/\bv?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/);
  return match?.[1] ?? trimmed;
}

function isMissingBinaryResult(result: CommandResult): boolean {
  if (result.exitCode === 127 || result.exitCode === 9009) return true;
  const stderr = result.stderr;
  return (
    /\bspawn(?:Sync)?\b[^\n]*\bENOENT\b/i.test(stderr) ||
    /^\s*ENOENT(?:\b|:)/i.test(stderr) ||
    /\bcommand not found\b/i.test(stderr) ||
    /\bis not recognized\b/i.test(stderr)
  );
}

function repoLocalCommandCandidates(command: string, cwd?: string): string[] {
  if (!cwd || command.includes("/") || command.includes("\\")) return [];
  const executable = process.platform === "win32" ? `${command}.cmd` : command;
  return [join(cwd, "node_modules", ".bin", executable)];
}
