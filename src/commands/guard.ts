import { createAgentFlightGuardSummary, renderAgentFlightGuardSummary } from "../core/guard.js";
import { baseframeResultRelativePath } from "../core/baseframe.js";
import { reviewPassportArtifactPaths } from "../core/review-passport.js";
import { runStatusCommand } from "./status.js";
import type {
  AgentFlightGuardArtifactHints,
  AgentFlightGuardSummary,
  AgentFlightResultV1,
  ProofGap,
  ReviewQueueItem,
  ReviewReadinessDecision,
  ReviewRouteItem,
  ReviewRoutes,
  TrustDelta
} from "../types/index.js";

export interface GuardCommandOptions {
  repoRoot: string;
  once?: boolean | undefined;
  format?: string | undefined;
  intervalMs?: number | undefined;
  clear?: boolean | undefined;
  changedFiles?: string[] | undefined;
  baseRef?: string | undefined;
  now?: Date | undefined;
}

export interface GuardCommandResult {
  output: string;
  exitCode: number;
  summary?: AgentFlightGuardSummary | undefined;
}

type GuardFormat = "text" | "json";

interface GuardStatusJson {
  session: { id: string };
  task: { title: string };
  changedFiles: string[];
  verification: {
    passed: number;
    failed: number;
    unresolvedFailed: number;
    resolvedFailed: number;
  };
  review: {
    readiness: Pick<
      ReviewReadinessDecision,
      "state" | "label" | "reason" | "nextAction" | "suggestedCommand"
    >;
    proofGaps: ProofGap[];
    trustDelta?: TrustDelta | undefined;
    reviewQueue?: ReviewQueueItem[] | undefined;
    reviewRoutes?: ReviewRoutes | { items: ReviewRouteItem[] } | undefined;
  };
  baseframe: AgentFlightResultV1 | null;
  nextAction: string;
}

export async function runGuardCommand(options: GuardCommandOptions): Promise<GuardCommandResult> {
  const format = normalizeGuardFormat(options.format);
  if (options.once) return runGuardOnce({ ...options, format });
  return runGuardWatch({ ...options, format });
}

async function runGuardOnce(
  options: GuardCommandOptions & { format: GuardFormat }
): Promise<GuardCommandResult> {
  const now = options.now ?? new Date();
  let status: GuardStatusJson;
  try {
    status = await readGuardStatus({
      repoRoot: options.repoRoot,
      changedFiles: options.changedFiles,
      baseRef: options.baseRef,
      now
    });
  } catch (error) {
    if (options.format === "json") {
      return {
        output: `${JSON.stringify(
          {
            schemaVersion: "1.0",
            kind: "agentflight-guard-error",
            generatedAt: now.toISOString(),
            error: error instanceof Error ? error.message : String(error),
            localOnly: true
          },
          null,
          2
        )}\n`,
        exitCode: 1
      };
    }
    throw error;
  }
  const summary = createAgentFlightGuardSummary({
    generatedAt: now,
    task: status.task,
    changedFiles: status.changedFiles,
    verification: status.verification,
    artifactHints: buildArtifactHints({
      repoRoot: options.repoRoot,
      sessionId: status.session.id,
      baseframeTaskId: status.baseframe?.taskId
    }),
    review: status.review,
    baseframe: status.baseframe,
    nextAction: status.nextAction
  });

  return {
    output:
      options.format === "json"
        ? `${JSON.stringify(summary, null, 2)}\n`
        : renderAgentFlightGuardSummary(summary),
    exitCode: guardExitCode(summary),
    summary
  };
}

async function runGuardWatch(
  options: GuardCommandOptions & { format: GuardFormat }
): Promise<GuardCommandResult> {
  const intervalMs = normalizeIntervalMs(options.intervalMs);
  let stopped = false;
  let sleepTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveSleep: (() => void) | undefined;
  const stop = () => {
    stopped = true;
    if (sleepTimer !== undefined) {
      clearTimeout(sleepTimer);
      sleepTimer = undefined;
    }
    resolveSleep?.();
    resolveSleep = undefined;
  };
  process.once("SIGINT", stop);

  try {
    let latest = await runGuardOnce(watchOnceOptions(options));
    while (!stopped) {
      if (options.clear !== false && options.format === "text") {
        process.stdout.write("\x1Bc");
      }
      process.stdout.write(latest.output);
      await new Promise<void>((resolve) => {
        if (stopped) {
          resolve();
          return;
        }
        resolveSleep = resolve;
        sleepTimer = setTimeout(() => {
          sleepTimer = undefined;
          resolveSleep = undefined;
          resolve();
        }, intervalMs);
      });
      if (!stopped) {
        latest = await runGuardOnce(watchOnceOptions(options));
      }
    }

    return {
      output: options.format === "json" ? "" : "AgentFlight guard stopped.\n",
      exitCode: latest.exitCode,
      summary: latest.summary
    };
  } finally {
    if (sleepTimer !== undefined) {
      clearTimeout(sleepTimer);
      sleepTimer = undefined;
    }
    process.removeListener("SIGINT", stop);
  }
}

function watchOnceOptions(
  options: GuardCommandOptions & { format: GuardFormat }
): GuardCommandOptions & { format: GuardFormat } {
  return {
    repoRoot: options.repoRoot,
    once: true,
    format: options.format,
    intervalMs: options.intervalMs,
    clear: options.clear,
    changedFiles: options.changedFiles,
    baseRef: options.baseRef
  };
}

async function readGuardStatus(input: {
  repoRoot: string;
  changedFiles?: string[] | undefined;
  baseRef?: string | undefined;
  now: Date;
}): Promise<GuardStatusJson> {
  const status = await runStatusCommand({
    repoRoot: input.repoRoot,
    changedFiles: input.changedFiles,
    baseRef: input.baseRef,
    now: input.now,
    format: "json"
  });
  return JSON.parse(status.output) as GuardStatusJson;
}

function buildArtifactHints(input: {
  repoRoot: string;
  sessionId: string;
  baseframeTaskId?: string | undefined;
}): AgentFlightGuardArtifactHints {
  const passport = reviewPassportArtifactPaths(input.repoRoot, input.sessionId);
  return {
    reviewPassportJson: passport.jsonRelativePath,
    reviewPassportMarkdown: passport.markdownRelativePath,
    ...(input.baseframeTaskId
      ? { baseframeResult: baseframeResultRelativePath(input.baseframeTaskId) }
      : {})
  };
}

function normalizeGuardFormat(format: string | undefined): GuardFormat {
  if (!format || format === "text") return "text";
  if (format === "json") return "json";
  throw new Error(`Unsupported guard format "${format}". Use "text" or "json".`);
}

const MAX_GUARD_INTERVAL_MS = 3_600_000;

export function normalizeIntervalMs(intervalMs: number | undefined): number {
  if (intervalMs === undefined || !Number.isFinite(intervalMs)) return 2_000;
  return Math.min(MAX_GUARD_INTERVAL_MS, Math.max(500, Math.floor(intervalMs)));
}

function guardExitCode(summary: AgentFlightGuardSummary): number {
  if (summary.baseframe && summary.baseframe.readiness !== "ready_for_review") {
    return 1;
  }
  if (summary.signals.some((signal) => signal.severity === "blocking")) {
    return 1;
  }
  if (
    summary.readiness.state === "ready_for_review" ||
    summary.readiness.state === "clean_worktree"
  ) {
    return 0;
  }
  return 1;
}
