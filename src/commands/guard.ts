import { createAgentFlightGuardSummary, renderAgentFlightGuardSummary } from "../core/guard.js";
import { baseframeResultRelativePath } from "../core/baseframe.js";
import { readJsonFile } from "../core/fs-safe.js";
import { resolveAgentFlightPaths } from "../core/paths.js";
import { hashProofFingerprintRows } from "../core/proof-snapshot.js";
import {
  reviewPassportArtifactPaths,
  verifyReviewPassportArtifacts
} from "../core/review-passport.js";
import { runStatusCommand } from "./status.js";
import type {
  AgentFlightGuardArtifactHints,
  AgentFlightGuardSignal,
  AgentFlightGuardSummary,
  AgentFlightResultV1,
  AgentFlightSession,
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
  risk?: { level?: string };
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
  const passportSignals = await verifyCommittedPassportSignals({
    repoRoot: options.repoRoot,
    riskLevel: status.risk?.level,
    changedFiles: status.changedFiles
  });
  const onlyProofSnapshotSignals =
    passportSignals.length > 0 &&
    passportSignals.every((signal) => signal.id.startsWith("proof-snapshot-integrity-"));
  const integrityNextAction = onlyProofSnapshotSignals
    ? passportSignals[0]?.suggestedCommand
      ? `Rerun verification with agentflight verify -- ${passportSignals[0].suggestedCommand} to rebuild the proof snapshot.`
      : "Rerun verification with agentflight verify to rebuild the proof snapshot."
    : "Regenerate an untampered Review Passport with agentflight finish.";
  const effectiveReview =
    passportSignals.length > 0
      ? {
          ...status.review,
          readiness: {
            state: "not_ready_for_review" as const,
            label: "Not ready for review",
            reason: passportSignals[0]!.message,
            nextAction: integrityNextAction
          }
        }
      : status.review;
  const effectiveNextAction = passportSignals.length > 0 ? integrityNextAction : status.nextAction;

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
    review: effectiveReview,
    baseframe: status.baseframe,
    extraSignals: passportSignals,
    nextAction: effectiveNextAction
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

async function verifyCommittedPassportSignals(input: {
  repoRoot: string;
  riskLevel?: string | undefined;
  changedFiles?: string[] | undefined;
}): Promise<AgentFlightGuardSignal[]> {
  const sessionPath = resolveAgentFlightPaths(input.repoRoot).currentSession;
  let session: AgentFlightSession;
  try {
    session = await readJsonFile<AgentFlightSession>(sessionPath);
  } catch {
    return [];
  }
  const signals: AgentFlightGuardSignal[] = [];
  const runs = session.verificationRuns ?? [];
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index];
    if (!run || run.proofSnapshot === undefined) continue;
    const snapshot = run.proofSnapshot as unknown;
    const isPlainSnapshot =
      typeof snapshot === "object" && snapshot !== null && !Array.isArray(snapshot);
    const snapshotRecord = isPlainSnapshot ? (snapshot as Record<string, unknown>) : undefined;
    const hashAlgorithm = snapshotRecord?.hashAlgorithm;
    const fingerprintHash = snapshotRecord?.fingerprintHash;
    const files = snapshotRecord?.files;
    const hasValidFiles =
      Array.isArray(files) &&
      files.every(
        (entry) =>
          typeof entry === "object" &&
          entry !== null &&
          !Array.isArray(entry) &&
          typeof (entry as Record<string, unknown>).path === "string" &&
          typeof (entry as Record<string, unknown>).state === "string"
      );
    const hasValidShape =
      isPlainSnapshot &&
      hashAlgorithm === "sha256" &&
      typeof fingerprintHash === "string" &&
      /^[a-f0-9]{64}$/i.test(fingerprintHash) &&
      hasValidFiles;
    if (!hasValidShape) {
      signals.push({
        id: `proof-snapshot-integrity-${index + 1}`,
        severity: "blocking",
        source: "agentflight",
        category: "passport-integrity",
        message: `Verification run #${index + 1} proofSnapshot is malformed or missing valid sha256 integrity metadata.`,
        relatedFiles: [".agentflight/current/session.json"],
        suggestedCommand: run.command
      });
    } else if (
      fingerprintHash !==
      hashProofFingerprintRows(files as Parameters<typeof hashProofFingerprintRows>[0])
    ) {
      signals.push({
        id: `proof-snapshot-integrity-${index + 1}`,
        severity: "blocking",
        source: "agentflight",
        category: "passport-integrity",
        message: `Verification run #${index + 1} proofSnapshot fingerprintHash does not match its recorded file hashes.`,
        relatedFiles: [".agentflight/current/session.json"],
        suggestedCommand: run.command
      });
    }
  }

  const verification = await verifyReviewPassportArtifacts({
    repoRoot: input.repoRoot,
    session,
    riskLevel: input.riskLevel,
    changedFiles: input.changedFiles
  });
  if (!verification.ok) {
    signals.push(
      ...verification.findings.map((message, index) => ({
        id: `passport-integrity-${index + 1}`,
        severity: "blocking" as const,
        source: "agentflight" as const,
        category: "passport-integrity" as const,
        message,
        relatedFiles: verification.relatedFiles,
        suggestedCommand: "agentflight finish"
      }))
    );
  }
  return signals;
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
