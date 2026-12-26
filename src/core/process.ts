import { spawn, type ChildProcess } from "node:child_process";

const COMMAND_OUTPUT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;
const KILL_GRACE_MS = 200;
const POST_KILL_CLOSE_TIMEOUT_MS = 250;
const WINDOWS_CMD_SHIMS = new Set(["npm", "npx", "pnpm", "pnpx", "yarn", "yarnpkg", "corepack"]);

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
  const timeoutMs = options.timeoutMs ?? 15_000;

  return new Promise<CommandResult>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(invocation.file, invocation.args, {
        cwd: options.cwd,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {})
      });
    } catch (error) {
      reject(error);
      return;
    }

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let maxBufferExceeded = false;
    let terminationStarted = false;
    let terminationSignal: NodeJS.Signals | null = null;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let forceKillTimer: NodeJS.Timeout | undefined;
    let closeFallbackTimer: NodeJS.Timeout | undefined;

    const clearTimers = (): void => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      if (closeFallbackTimer) clearTimeout(closeFallbackTimer);
      timeoutTimer = undefined;
      forceKillTimer = undefined;
      closeFallbackTimer = undefined;
    };

    const destroyStreams = (): void => {
      child.stdout?.destroy();
      child.stderr?.destroy();
    };

    const buildOutput = (): { stdout: string; stderr: string } => ({
      stdout: Buffer.concat(stdoutChunks).toString("utf8"),
      stderr: Buffer.concat(stderrChunks).toString("utf8")
    });

    const finalize = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      clearTimers();

      const { stdout, stderr } = buildOutput();
      if (!timedOut && !maxBufferExceeded && code === 0 && signal === null) {
        resolve({ exitCode: 0, stdout, stderr });
        return;
      }

      const message = timedOut
        ? `Command timed out after ${timeoutMs}ms.`
        : maxBufferExceeded
          ? `maxBuffer length exceeded (${COMMAND_OUTPUT_MAX_BUFFER_BYTES} bytes).`
          : `Command failed: ${invocation.file}`;

      reject(
        Object.assign(new Error(message), {
          code: timedOut || maxBufferExceeded ? undefined : (code ?? undefined),
          stdout,
          stderr,
          killed: timedOut || maxBufferExceeded,
          signal: signal ?? terminationSignal
        })
      );
    };

    const triggerTermination = (): void => {
      if (settled || terminationStarted) return;
      terminationStarted = true;
      terminateProcessTree(
        child,
        (sig) => {
          terminationSignal = sig;
        },
        (timer) => {
          forceKillTimer = timer;
        },
        () => settled
      );

      if (!closeFallbackTimer) {
        const fallbackDelayMs =
          process.platform === "win32"
            ? POST_KILL_CLOSE_TIMEOUT_MS
            : KILL_GRACE_MS + POST_KILL_CLOSE_TIMEOUT_MS;
        closeFallbackTimer = setTimeout(() => {
          if (settled) return;
          destroyStreams();
          child.unref();
          finalize(null, terminationSignal);
        }, fallbackDelayMs);
      }
    };

    const onChunk = (target: "stdout" | "stderr", chunk: Buffer | string): void => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (target === "stdout") {
        stdoutBytes += buf.length;
        if (stdoutBytes > COMMAND_OUTPUT_MAX_BUFFER_BYTES) {
          maxBufferExceeded = true;
          destroyStreams();
          triggerTermination();
          return;
        }
        stdoutChunks.push(buf);
      } else {
        stderrBytes += buf.length;
        if (stderrBytes > COMMAND_OUTPUT_MAX_BUFFER_BYTES) {
          maxBufferExceeded = true;
          destroyStreams();
          triggerTermination();
          return;
        }
        stderrChunks.push(buf);
      }
    };

    child.stdout?.on("data", (chunk: Buffer | string) => onChunk("stdout", chunk));
    child.stderr?.on("data", (chunk: Buffer | string) => onChunk("stderr", chunk));

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimers();
      destroyStreams();
      reject(error);
    });

    child.on("close", (code, signal) => {
      finalize(code, signal);
    });

    if (timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        triggerTermination();
      }, timeoutMs);
    }
  });
}

function terminateProcessTree(
  child: ChildProcess,
  onSignal: (signal: NodeJS.Signals) => void,
  onForceKillTimer: (timer: NodeJS.Timeout) => void,
  isSettled: () => boolean
): void {
  const pid = child.pid;

  if (process.platform === "win32") {
    onSignal("SIGTERM");
    if (pid === undefined) {
      tryKillChild(child);
      return;
    }
    try {
      const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
        shell: false,
        stdio: "ignore",
        windowsHide: true
      });
      killer.on("error", () => {
        tryKillChild(child);
      });
      killer.on("close", (code) => {
        if (code !== 0 && !isSettled()) {
          tryKillChild(child);
        }
      });
      killer.unref();
    } catch {
      tryKillChild(child);
    }
    return;
  }

  onSignal("SIGTERM");
  if (pid !== undefined) {
    if (!signalProcessGroup(pid, "SIGTERM")) {
      tryKillChild(child, "SIGTERM");
    }
  } else {
    tryKillChild(child, "SIGTERM");
  }

  const timer = setTimeout(() => {
    if (isSettled()) return;
    onSignal("SIGKILL");
    if (pid !== undefined) {
      if (!signalProcessGroup(pid, "SIGKILL")) {
        tryKillChild(child, "SIGKILL");
      }
    } else {
      tryKillChild(child, "SIGKILL");
    }
  }, KILL_GRACE_MS);
  onForceKillTimer(timer);
}

function signalProcessGroup(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

function tryKillChild(child: ChildProcess, signal?: NodeJS.Signals): void {
  try {
    child.kill(signal);
  } catch {
    // Process may have already exited.
  }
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
