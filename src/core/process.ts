import { execFile } from "node:child_process";
import { promisify } from "node:util";

const COMMAND_OUTPUT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

const execFileAsync = promisify(execFile);

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options?: { cwd?: string | undefined; timeoutMs?: number | undefined }
) => Promise<CommandResult>;

export const runCommand: CommandRunner = async (command, args, options = {}) => {
  try {
    const result = await execFileAsync(command, args, {
      cwd: options.cwd,
      timeout: options.timeoutMs ?? 15_000,
      maxBuffer: COMMAND_OUTPUT_MAX_BUFFER_BYTES,
      shell: false
    });

    return {
      exitCode: 0,
      stdout: result.stdout,
      stderr: result.stderr
    };
  } catch (error) {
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
};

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
