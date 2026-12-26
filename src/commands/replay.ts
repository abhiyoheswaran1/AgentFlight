import { pathExists, readJsonFile, writeTextFileSafe } from "../core/fs-safe.js";
import { filterChangedFiles } from "../core/changed-files.js";
import { loadConfig } from "../core/config.js";
import { getCurrentGitCommit, listChangedFiles } from "../core/git.js";
import { formatRepoRelativePath, resolveAgentFlightPaths } from "../core/paths.js";
import { buildProofSnapshot } from "../core/proof-snapshot.js";
import { loadProofCalibrationHistory } from "../core/proof-calibration.js";
import { resolveProjectReviewContractConfig } from "../core/project-review-contract.js";
import { analyzeRisk } from "../core/risk.js";
import { buildReviewIntelligence } from "../core/review-intelligence.js";
import { assertSafeSessionId } from "../core/session-id.js";
import {
  addSessionEvent,
  appendSessionEvent,
  buildArtifactReviewMetadata,
  getSessionTimelineEvents
} from "../core/session.js";
import { buildVerificationSummary } from "../core/verification.js";
import { renderHtmlReplay } from "../renderers/html-replay.js";
import type {
  AgentFlightSession,
  BaseframeIntegrationContext,
  GitInfo,
  ProofSnapshot,
  ReviewReceipt,
  SessionEvent,
  SessionEventType,
  ToolAdapterResult,
  VerificationRun
} from "../types/index.js";
import { refreshBaseframeResultIfPresent } from "./baseframe-result.js";

export interface ReplayCommandOptions {
  repoRoot: string;
  changedFiles?: string[] | undefined;
  baseRef?: string | undefined;
  now?: Date | undefined;
}

export interface ReplayCommandResult {
  output: string;
  replayPath: string;
}

export async function runReplayCommand(
  options: ReplayCommandOptions
): Promise<ReplayCommandResult> {
  const now = options.now ?? new Date();
  const session = normalizeSessionForReplay(
    await readCurrentSessionForReplay(options.repoRoot),
    options.repoRoot,
    now
  );
  const config = await loadConfig(options.repoRoot);
  const effectiveBaseRef = options.baseRef ?? session.baseRef;
  const changedFiles = filterChangedFiles(
    options.changedFiles ??
      (await listChangedFiles(
        options.repoRoot,
        effectiveBaseRef ? { baseRef: effectiveBaseRef } : undefined
      )),
    { ignore: config?.changedFileFilters?.ignore }
  );
  const risk = analyzeRisk(changedFiles);
  const verification = buildVerificationSummary(session, {
    changedFilesCount: changedFiles.length,
    riskLevel: risk.level
  });
  const currentProofSnapshot = await buildProofSnapshot({
    repoRoot: options.repoRoot,
    changedFiles,
    capturedAt: now.toISOString(),
    gitCommit: (await getCurrentGitCommit(options.repoRoot)) ?? session.git.commit ?? null
  });
  const calibrationHistory = await loadProofCalibrationHistory(options.repoRoot, {
    currentSessionId: session.id
  });
  const review = buildReviewIntelligence({
    changedFiles,
    risk,
    session,
    currentProofSnapshot,
    historicalSessions: calibrationHistory.sessions,
    projectReviewContract: resolveProjectReviewContractConfig(config?.projectReviewContract)
  });
  const relativeReplayPath = `.agentflight/reports/${session.id}-replay.html`;
  const replayPath = `${resolveAgentFlightPaths(options.repoRoot).reports}/${session.id}-replay.html`;
  const baseframeResult = await refreshBaseframeResultIfPresent({
    repoRoot: options.repoRoot,
    session,
    changedFiles,
    baseRef: effectiveBaseRef,
    currentProofSnapshot,
    now,
    artifacts: [{ kind: "replay", path: relativeReplayPath }]
  });
  const event = {
    type: "replay_generated",
    timestamp: now,
    title: "Replay generated",
    metadata: buildArtifactReviewMetadata({
      path: relativeReplayPath,
      readiness: review.readiness,
      riskLevel: risk.level,
      changedFiles: changedFiles.length,
      verificationPassed: verification.passed,
      verificationFailed: verification.failed
    })
  } as const;
  const updatedSession = addSessionEvent(session, event);
  const html = renderHtmlReplay({
    task: session.task.title,
    sessionId: session.id,
    startedAt: session.startedAt,
    timeline: getSessionTimelineEvents(updatedSession),
    changedFiles,
    changedFileGroups: risk.categories,
    riskBadges: [risk.level, ...risk.categories.map((summary) => summary.category)],
    verificationEvidence: verification.runs,
    verificationSummary: {
      passed: verification.passed,
      failed: verification.failed,
      unresolvedFailed: verification.unresolvedFailed,
      resolvedFailed: verification.resolvedFailed
    },
    reviewReadiness: review.readiness.label,
    review,
    baseframeResult: baseframeResult ?? undefined,
    recommendation: `${review.readiness.label}. ${review.readiness.nextAction}`
  });

  await writeTextFileSafe(replayPath, html, { overwrite: true });
  await appendSessionEvent(options.repoRoot, session, event);

  return {
    output: `Replay generated:
${formatRepoRelativePath(options.repoRoot, replayPath)}
`,
    replayPath
  };
}

async function readCurrentSessionForReplay(repoRoot: string): Promise<unknown> {
  const currentSessionPath = resolveAgentFlightPaths(repoRoot).currentSession;

  if (!(await pathExists(currentSessionPath))) {
    throw new Error(
      'No active AgentFlight session. Run agentflight start --task "Describe the task" first.'
    );
  }

  try {
    return await readJsonFile<unknown>(currentSessionPath);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(
        "Invalid or corrupted AgentFlight session file at .agentflight/current/session.json.",
        { cause: error }
      );
    }
    if (error instanceof TypeError) {
      throw new Error(
        "Invalid AgentFlight session file: expected a JSON object with a valid session id.",
        { cause: error }
      );
    }
    throw error;
  }
}

function normalizeSessionForReplay(
  raw: unknown,
  fallbackRepoRoot: string,
  now: Date
): AgentFlightSession {
  const record = isPlainObject(raw) ? raw : null;
  if (!record || typeof record.id !== "string") {
    throw new Error(
      "Invalid AgentFlight session file: expected a JSON object with a valid session id."
    );
  }
  assertSafeSessionId(record.id);

  const taskRecord = isPlainObject(record.task) ? record.task : null;
  const gitRecord = isPlainObject(record.git) ? record.git : null;
  const startedAt =
    typeof record.startedAt === "string" && Number.isFinite(Date.parse(record.startedAt))
      ? record.startedAt
      : now.toISOString();

  const git: GitInfo = {
    branch: typeof gitRecord?.branch === "string" ? gitRecord.branch : null,
    commit: typeof gitRecord?.commit === "string" ? gitRecord.commit : null,
    dirty: typeof gitRecord?.dirty === "boolean" ? gitRecord.dirty : false,
    changedFiles: Array.isArray(gitRecord?.changedFiles)
      ? gitRecord.changedFiles.filter((file): file is string => typeof file === "string")
      : []
  };

  const verificationCommands = Array.isArray(record.verificationCommands)
    ? record.verificationCommands.filter((cmd): cmd is string => typeof cmd === "string")
    : [];

  const verificationRuns = Array.isArray(record.verificationRuns)
    ? record.verificationRuns.flatMap((item) => normalizeVerificationRun(item, startedAt))
    : [];

  const events = Array.isArray(record.events)
    ? record.events.flatMap((item, index) => normalizeSessionEvent(item, index + 1, startedAt))
    : [];

  const toolsRecord = isPlainObject(record.tools) ? record.tools : null;
  const unavailableTool = {
    available: false,
    warnings: ["Not inspected for this session."]
  };

  const normalized: AgentFlightSession = {
    id: record.id,
    task: {
      title: typeof taskRecord?.title === "string" ? taskRecord.title : "Untitled session"
    },
    startedAt,
    repoRoot: typeof record.repoRoot === "string" ? record.repoRoot : fallbackRepoRoot,
    git,
    packageManager: typeof record.packageManager === "string" ? record.packageManager : null,
    verificationCommands,
    verificationRuns,
    events,
    tools: {
      projscan: normalizeToolAdapterResult(toolsRecord?.projscan, unavailableTool),
      agentloopkit: normalizeToolAdapterResult(toolsRecord?.agentloopkit, unavailableTool)
    }
  };

  if (typeof record.baseRef === "string") {
    normalized.baseRef = record.baseRef;
  }
  if (typeof record.repoSummary === "string") {
    normalized.repoSummary = record.repoSummary;
  }
  if (isPlainObject(record.baseframeIntegration)) {
    normalized.baseframeIntegration =
      record.baseframeIntegration as unknown as BaseframeIntegrationContext;
  }
  if (Array.isArray(record.reviewReceipts)) {
    normalized.reviewReceipts = record.reviewReceipts.filter((receipt) =>
      isPlainObject(receipt)
    ) as unknown as ReviewReceipt[];
  }

  return normalized;
}

function normalizeToolAdapterResult(raw: unknown, fallback: ToolAdapterResult): ToolAdapterResult {
  if (!isPlainObject(raw) || typeof raw.available !== "boolean") return fallback;
  return {
    ...(raw as unknown as ToolAdapterResult),
    available: raw.available,
    warnings: Array.isArray(raw.warnings)
      ? raw.warnings.filter((warning): warning is string => typeof warning === "string")
      : []
  };
}

function normalizeVerificationRun(raw: unknown, fallbackTimestamp: string): VerificationRun[] {
  if (!isPlainObject(raw)) return [];
  if (typeof raw.command !== "string") return [];
  if (raw.status !== "passed" && raw.status !== "failed") return [];

  const run: VerificationRun = {
    command: raw.command,
    startedAt: typeof raw.startedAt === "string" ? raw.startedAt : fallbackTimestamp,
    finishedAt: typeof raw.finishedAt === "string" ? raw.finishedAt : fallbackTimestamp,
    durationMs:
      typeof raw.durationMs === "number" && Number.isFinite(raw.durationMs) ? raw.durationMs : 0,
    exitCode:
      typeof raw.exitCode === "number" && Number.isFinite(raw.exitCode) ? raw.exitCode : null,
    status: raw.status,
    stdoutPath: typeof raw.stdoutPath === "string" ? raw.stdoutPath : "",
    stderrPath: typeof raw.stderrPath === "string" ? raw.stderrPath : ""
  };

  if (typeof raw.outputExcerpt === "string") {
    run.outputExcerpt = raw.outputExcerpt;
  }
  if (isPlainObject(raw.proofSnapshot)) {
    run.proofSnapshot = raw.proofSnapshot as unknown as ProofSnapshot;
  }

  return [run];
}

function normalizeSessionEvent(
  raw: unknown,
  ordinal: number,
  fallbackTimestamp: string
): SessionEvent[] {
  if (!isPlainObject(raw)) return [];
  if (typeof raw.type !== "string" || raw.type.length === 0) return [];
  if (typeof raw.title !== "string") return [];

  const event: SessionEvent = {
    id:
      typeof raw.id === "string" && raw.id.length > 0
        ? raw.id
        : `evt-normalized-${String(ordinal).padStart(3, "0")}`,
    type: raw.type as SessionEventType,
    timestamp:
      typeof raw.timestamp === "string" && Number.isFinite(Date.parse(raw.timestamp))
        ? raw.timestamp
        : fallbackTimestamp,
    title: raw.title
  };

  if (typeof raw.message === "string") {
    event.message = raw.message;
  }
  if (isPlainObject(raw.metadata)) {
    event.metadata = raw.metadata;
  }

  return [event];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
