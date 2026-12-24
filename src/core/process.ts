import { execFile } from "node:child_process";
import { promisify } from "node:util";

const COMMAND_OUTPUT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;
const WINDOWS_CMD_SHIMS = new Set(["npm", "npx", "pnpm", "pnpx", "yarn", "yarnpkg", "corepack"]);

const execFileAsync = promisify(execFile);

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CommandInvocation {
  file: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options?: { cwd?: string | undefined; timeoutMs?: number | undefined }
) => Promise<CommandResult>;

export function resolveCommandInvocation(
  command: string,
  args: string[],
  platform: NodeJS.Platform = process.platform
): CommandInvocation {
  if (platform === "win32" && needsWindowsCmdWrapper(command)) {
    return buildWindowsCmdInvocation(command, args);
  }
  return { file: command, args };
}

export const runCommand: CommandRunner = async (command, args, options = {}) => {
  let invocation: CommandInvocation | undefined;
  try {
    invocation = resolveCommandInvocation(command, args);
    return await executeInvocation(invocation, options);
  } catch (error) {
    if (
      process.platform === "win32" &&
      invocation &&
      !invocation.windowsVerbatimArguments &&
      isEinvalError(error)
    ) {
      try {
        return await executeInvocation(buildWindowsCmdInvocation(command, args), options);
      } catch (retryError) {
        return formatCommandFailure(retryError);
      }
    }
    return formatCommandFailure(error);
  }
};

async function executeInvocation(
  invocation: CommandInvocation,
  options: { cwd?: string | undefined; timeoutMs?: number | undefined }
): Promise<CommandResult> {
  const result = await execFileAsync(invocation.file, invocation.args, {
    cwd: options.cwd,
    timeout: options.timeoutMs ?? 15_000,
    maxBuffer: COMMAND_OUTPUT_MAX_BUFFER_BYTES,
    shell: false,
    ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {})
  });

  return {
    exitCode: 0,
    stdout: result.stdout,
    stderr: result.stderr
  };
}

function formatCommandFailure(error: unknown): CommandResult {
  const failure = error as {
    code?: number | string;
    stdout?: string;
    stderr?: string;
    message?: string;
    killed?: boolean;
    signal?: NodeJS.Signals | null;
  };

  const rawStderr = failure.stderr ?? "";
  const fallbackMessage = failure.message || "Command failed.";
  let stderr = rawStderr || fallbackMessage;
  if (failure.killed || failure.signal) {
    const terminationReason = formatTerminationReason(failure);
    if (terminationReason && !stderr.includes(terminationReason)) {
      stderr = rawStderr
        ? `${rawStderr.trimEnd()}\n${terminationReason}\n`
        : `${stderr} (${terminationReason})`;
    }
  }

  return {
    exitCode: typeof failure.code === "number" ? failure.code : 1,
    stdout: failure.stdout ?? "",
    stderr
  };
}

function needsWindowsCmdWrapper(command: string): boolean {
  const trimmed = command.trim();
  if (/\.(cmd|bat)$/i.test(trimmed)) return true;
  return WINDOWS_CMD_SHIMS.has(trimmed.toLowerCase());
}

function buildWindowsCmdInvocation(command: string, args: string[]): CommandInvocation {
  const tokens = [command, ...args];
  for (const token of tokens) {
    if (/[\0\r\n]/.test(token)) {
      throw new Error("Windows batch command arguments cannot contain NUL or newline characters.");
    }
  }
  if (command.includes('"')) {
    throw new Error("Windows batch command executable cannot contain double-quote characters.");
  }
  const cmdQuoted = `"${command.replaceAll("%", '"^%"')}"`;
  const escapedArgs = args.map(quoteWindowsCmdArg);
  const innerCmdLine = escapedArgs.length > 0 ? `${cmdQuoted} ${escapedArgs.join(" ")}` : cmdQuoted;
  const cmdLine = `"${innerCmdLine}"`;
  return {
    file: process.env.ComSpec || "cmd.exe",
    args: ["/d", "/s", "/c", cmdLine],
    windowsVerbatimArguments: true
  };
}

function quoteWindowsCmdArg(arg: string): string {
  const msvcQuoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$&$&")}"`;
  return msvcQuoted.replace(/([()[\]%!^"`<>&|;,])/g, "^$1");
}

function isEinvalError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "EINVAL"
  );
}

function formatTerminationReason(failure: {
  killed?: boolean;
  signal?: NodeJS.Signals | null;
}): string {
  if (failure.killed && failure.signal) {
    return `Process terminated (killed, signal ${failure.signal}).`;
  }
  if (failure.killed) {
    return "Process terminated (killed/timed out).";
  }
  if (failure.signal) {
    return `Process terminated by signal ${failure.signal}.`;
  }
  return "";
}
