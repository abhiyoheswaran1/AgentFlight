import { readdir, readFile } from "node:fs/promises";
import { basename } from "node:path";
import {
  pathExists,
  readJsonFile,
  tryWriteTextFileExclusive,
  withFileLock,
  writeJsonFileSafe,
  writeTextFileSafe
} from "./fs-safe.js";
import { escapeMarkdownTextForDisplay } from "./output.js";
import { resolveAgentFlightPaths } from "./paths.js";
import { assertSafeSessionId, isSafeSessionId } from "./session-id.js";
import { getUnresolvedFailedRuns } from "./verification-runs.js";
import type {
  AgentFlightSession,
  BaseframeIntegrationContext,
  GitInfo,
  ReviewReceipt,
  ReviewReceiptDecision,
  ReviewReceiptSnapshot,
  ReviewReadinessDecision,
  ReviewReadinessState,
  RiskLevel,
  SessionEvent,
  SessionEventType,
  ToolAdapterResult,
  VerificationRun
} from "../types/index.js";

export interface BuildSessionRecordOptions {
  repoRoot: string;
  task: string;
  now?: Date | undefined;
  git: GitInfo;
  baseRef?: string | undefined;
  packageManager: string | null;
  repoSummary?: string | undefined;
  verificationCommands?: string[] | undefined;
  baseframeIntegration?: BaseframeIntegrationContext | undefined;
  tools?:
    | {
        projscan: ToolAdapterResult;
        agentloopkit: ToolAdapterResult;
      }
    | undefined;
}

export type StartSessionOptions = BuildSessionRecordOptions;

export interface StartSessionResult {
  session: AgentFlightSession;
  sessionPath: string;
  currentSessionPath: string;
  handoffPath: string;
}

export interface SessionSummary {
  id: string;
  taskTitle: string;
  startedAt: string;
  branch: string | null;
  commit: string | null;
  dirty: boolean;
  verificationPassed: number;
  verificationFailed: number;
  verificationUnresolvedFailed: number;
  verificationResolvedFailed: number;
  latestReview?: SessionReviewSummary;
  latestReviewReceipt?: SessionReviewReceiptSummary;
  sessionPath: string;
}

export interface SessionReviewSummary {
  state: ReviewReadinessState;
  label: string;
  riskLevel: RiskLevel;
  changedFiles: number;
  verificationPassed: number;
  verificationFailed: number;
  artifactPath: string | null;
  generatedAt: string;
}

export interface SessionReviewReceiptSummary {
  decision: ReviewReceiptDecision;
  recordedAt: string;
  summary: string;
  snapshot: ReviewReceiptSnapshot;
}

export interface BuildArtifactReviewMetadataOptions {
  path: string;
  readiness: Pick<ReviewReadinessDecision, "state" | "label">;
  riskLevel: RiskLevel;
  changedFiles: number;
  verificationPassed: number;
  verificationFailed: number;
}

export interface SkippedSessionFile {
  path: string;
  reason: string;
}

export interface ListSessionSummariesOptions {
  limit?: number | undefined;
}

export interface ListSessionSummariesResult {
  sessions: SessionSummary[];
  skipped: SkippedSessionFile[];
}

export interface SessionEventInput {
  type: SessionEventType;
  timestamp?: Date | string | undefined;
  title: string;
  message?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export interface ReviewReceiptInput {
  decision: ReviewReceiptDecision;
  recordedAt?: Date | string | undefined;
  summary: string;
  snapshot: ReviewReceiptSnapshot;
}

const unavailableTool: ToolAdapterResult = {
  available: false,
  warnings: ["Not inspected for this session."]
};

export function buildSessionRecord(options: BuildSessionRecordOptions): AgentFlightSession {
  const now = options.now ?? new Date();
  const session: AgentFlightSession = {
    id: createSessionId(now, options.task),
    task: {
      title: options.task
    },
    startedAt: now.toISOString(),
    repoRoot: options.repoRoot,
    git: options.git,
    packageManager: options.packageManager,
    verificationCommands: options.verificationCommands ?? [],
    verificationRuns: [],
    events: [
      buildSessionEvent(
        {
          type: "session_started",
          timestamp: now,
          title: "Session started",
          metadata: {
            git: options.git,
            packageManager: options.packageManager
          }
        },
        1
      )
    ],
    tools: options.tools ?? {
      projscan: unavailableTool,
      agentloopkit: unavailableTool
    }
  };

  if (options.baseRef !== undefined) {
    session.baseRef = options.baseRef;
  }

  if (options.baseframeIntegration !== undefined) {
    session.baseframeIntegration = options.baseframeIntegration;
  }

  if (options.repoSummary !== undefined) {
    session.repoSummary = options.repoSummary;
  }

  return session;
}

export async function startSession(options: StartSessionOptions): Promise<StartSessionResult> {
  const baseSession = buildSessionRecord(options);
  const paths = resolveAgentFlightPaths(options.repoRoot);
  const { session, sessionPath } = await reserveAndWriteSession(paths.sessions, baseSession);

  await writeCurrentSessionPointer(options.repoRoot, session, { force: true });
  await writeTextFileSafe(paths.currentHandoff, renderInitialHandoff(session), { overwrite: true });

  return {
    session,
    sessionPath,
    currentSessionPath: paths.currentSession,
    handoffPath: paths.currentHandoff
  };
}

async function reserveAndWriteSession(
  sessionsDir: string,
  baseSession: AgentFlightSession
): Promise<{ session: AgentFlightSession; sessionPath: string }> {
  const baseId = baseSession.id;
  for (let suffix = 1; suffix <= 10_000; suffix += 1) {
    const id = suffix === 1 ? baseId : `${baseId}-${suffix}`;
    assertSafeSessionId(id);
    const session = id === baseId ? baseSession : { ...baseSession, id };
    const sessionPath = `${sessionsDir}/${id}.json`;
    const created = await tryWriteTextFileExclusive(
      sessionPath,
      `${JSON.stringify(session, null, 2)}\n`
    );
    if (created) {
      return { session, sessionPath };
    }
  }

  throw new Error(`Unable to allocate a unique AgentFlight session id for "${baseId}".`);
}

export function getVerificationRuns(session: AgentFlightSession): VerificationRun[] {
  return session.verificationRuns ?? [];
}

export function getReviewReceipts(session: AgentFlightSession): ReviewReceipt[] {
  return session.reviewReceipts ?? [];
}

export function getLatestReviewReceipt(session: AgentFlightSession): ReviewReceipt | null {
  return getReviewReceipts(session).at(-1) ?? null;
}

export function buildArtifactReviewMetadata(
  options: BuildArtifactReviewMetadataOptions
): Record<string, unknown> {
  return {
    path: options.path,
    readiness: {
      state: options.readiness.state,
      label: options.readiness.label,
      riskLevel: options.riskLevel,
      changedFiles: options.changedFiles,
      verificationPassed: options.verificationPassed,
      verificationFailed: options.verificationFailed
    }
  };
}

export async function listSessionSummaries(
  repoRoot: string,
  options: ListSessionSummariesOptions = {}
): Promise<ListSessionSummariesResult> {
  const sessionFiles = await listSessionFiles(resolveAgentFlightPaths(repoRoot).sessions);
  const loadedSessions = await Promise.all(sessionFiles.map(loadSessionSummary));
  const sessions = loadedSessions
    .flatMap((result) => (result.summary ? [result.summary] : []))
    .sort(compareSessionSummaries);
  const skipped = loadedSessions.flatMap((result) => (result.skipped ? [result.skipped] : []));
  const limit = normalizeSessionLimit(options.limit, sessions.length);

  return {
    sessions: sessions.slice(0, limit),
    skipped
  };
}

interface SessionDirEntry {
  name: string;
  isFile(): boolean;
}

type LoadedSessionSummary =
  | {
      summary: SessionSummary;
      skipped?: undefined;
    }
  | {
      summary?: undefined;
      skipped: SkippedSessionFile;
    };

async function listSessionFiles(sessionsPath: string): Promise<string[]> {
  const entries = await readSessionDir(sessionsPath);
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => `${sessionsPath}/${entry.name}`);
}

async function readSessionDir(sessionsPath: string): Promise<SessionDirEntry[]> {
  try {
    return await readdir(sessionsPath, { withFileTypes: true });
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return [];
    throw error;
  }
}

async function loadSessionSummary(sessionPath: string): Promise<LoadedSessionSummary> {
  try {
    const parsed = JSON.parse(await readFile(sessionPath, "utf8")) as unknown;
    const record = readObject(parsed);
    if (!record) {
      throw new Error("Invalid AgentFlight session file shape.");
    }
    assertSafeSessionId(record.id);
    if (typeof record.startedAt !== "string") {
      throw new Error("Session startedAt must be a string.");
    }
    if (!isValidSessionShape(record)) {
      throw new Error("Invalid AgentFlight session file shape.");
    }
    return { summary: summarizeSession(record, sessionPath) };
  } catch (error) {
    return {
      skipped: {
        path: sessionPath,
        reason: error instanceof Error ? error.message : String(error)
      }
    };
  }
}

function isValidArrayOf(value: unknown, predicate: (entry: unknown) => boolean): boolean {
  return Array.isArray(value) && value.every(predicate);
}

function isValidEventEntry(entry: unknown): boolean {
  const record = readObject(entry);
  return record !== null && typeof record.type === "string";
}

function isValidVerificationRunEntry(entry: unknown): boolean {
  const record = readObject(entry);
  return record !== null && typeof record.command === "string" && typeof record.status === "string";
}

function isValidReviewReceiptEntry(entry: unknown): boolean {
  const record = readObject(entry);
  if (!record) return false;
  if (typeof record.decision !== "string") return false;
  if (typeof record.recordedAt !== "string") return false;
  if (typeof record.summary !== "string") return false;
  const snapshot = readObject(record.snapshot);
  if (!snapshot) return false;
  return (
    Array.isArray(snapshot.changedFiles) &&
    snapshot.changedFiles.every((file) => typeof file === "string")
  );
}

export function isValidSessionShape(value: unknown): value is AgentFlightSession {
  const record = readObject(value);
  if (!record) return false;
  if (typeof record.id !== "string") return false;
  if (typeof record.startedAt !== "string") return false;
  const task = readObject(record.task);
  if (!task || typeof task.title !== "string") return false;
  if (!readObject(record.git)) return false;
  if (record.events !== undefined && !isValidArrayOf(record.events, isValidEventEntry)) {
    return false;
  }
  if (
    record.verificationRuns !== undefined &&
    !isValidArrayOf(record.verificationRuns, isValidVerificationRunEntry)
  ) {
    return false;
  }
  if (
    record.reviewReceipts !== undefined &&
    !isValidArrayOf(record.reviewReceipts, isValidReviewReceiptEntry)
  ) {
    return false;
  }
  return true;
}

function summarizeSession(session: AgentFlightSession, sessionPath: string): SessionSummary {
  const runs = getVerificationRuns(session);
  const passed = runs.filter((run) => run.status === "passed").length;
  const failed = runs.filter((run) => run.status === "failed").length;
  const unresolvedFailed = getUnresolvedFailedRuns(runs).length;
  const summary: SessionSummary = {
    id: session.id,
    taskTitle: session.task.title,
    startedAt: session.startedAt,
    branch: session.git.branch ?? null,
    commit: session.git.commit ?? null,
    dirty: session.git.dirty,
    verificationPassed: passed,
    verificationFailed: failed,
    verificationUnresolvedFailed: unresolvedFailed,
    verificationResolvedFailed: failed - unresolvedFailed,
    sessionPath
  };
  const latestReview = getLatestRecordedReviewSummary(session);
  if (latestReview) summary.latestReview = latestReview;
  const latestReceipt = getLatestReviewReceipt(session);
  if (latestReceipt) {
    summary.latestReviewReceipt = {
      decision: latestReceipt.decision,
      recordedAt: latestReceipt.recordedAt,
      summary: latestReceipt.summary,
      snapshot: latestReceipt.snapshot
    };
  }

  return summary;
}

function parseStartedAtMs(startedAt: string | undefined): number {
  const parsed = Date.parse(startedAt ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

function compareSessionSummaries(left: SessionSummary, right: SessionSummary): number {
  const timeDelta = parseStartedAtMs(right.startedAt) - parseStartedAtMs(left.startedAt);
  return timeDelta !== 0 ? timeDelta : right.id.localeCompare(left.id);
}

function normalizeSessionLimit(limit: number | undefined, fallback: number): number {
  return limit !== undefined && Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : fallback;
}

export function getSessionEvents(session: AgentFlightSession): SessionEvent[] {
  return session.events ?? [];
}

export function getSessionTimelineEvents(session: AgentFlightSession): SessionEvent[] {
  const events = getSessionEvents(session);
  if (events.length > 0) return events;

  const synthesizedEvents = [
    buildSessionEvent(
      {
        type: "session_started",
        timestamp: session.startedAt,
        title: "Session started"
      },
      1
    )
  ];

  for (const run of getVerificationRuns(session)) {
    synthesizedEvents.push(
      buildSessionEvent(
        {
          type: run.status === "passed" ? "verification_passed" : "verification_failed",
          timestamp: run.finishedAt,
          title: run.status === "passed" ? "Verification passed" : "Verification failed",
          metadata: {
            command: run.command,
            exitCode: run.exitCode,
            stdoutPath: run.stdoutPath,
            stderrPath: run.stderrPath
          }
        },
        synthesizedEvents.length + 1
      )
    );
  }

  return synthesizedEvents;
}

export function getLatestSessionEvent(
  session: AgentFlightSession,
  type: SessionEventType
): SessionEvent | null {
  return (
    getSessionEvents(session)
      .filter((event) => event.type === type)
      .at(-1) ?? null
  );
}

export function getLatestRecordedReviewSummary(
  session: AgentFlightSession
): SessionReviewSummary | null {
  const events = getSessionEvents(session);
  let cleanFallback: SessionReviewSummary | null = null;

  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event || !isArtifactGeneratedEvent(event)) continue;

    const summary = readRecordedReviewSummary(event);
    if (!summary) continue;
    if (summary.state !== "clean_worktree") return summary;
    cleanFallback ??= summary;
  }

  return cleanFallback;
}

export function reviewSummaryMatchesCurrentWork(
  summary: SessionReviewSummary | null,
  input: { state: ReviewReadinessState; changedFiles: number }
): boolean {
  return Boolean(
    summary && summary.state === input.state && summary.changedFiles === input.changedFiles
  );
}

function isArtifactGeneratedEvent(event: SessionEvent): boolean {
  return event.type === "report_generated" || event.type === "replay_generated";
}

function readRecordedReviewSummary(event: SessionEvent): SessionReviewSummary | null {
  const metadata = readObject(event.metadata);
  const readiness = readObject(metadata?.readiness);
  if (!readiness) return null;

  const state = readReviewReadinessState(readiness.state);
  const label = readNonEmptyString(readiness.label);
  const riskLevel = readRiskLevel(readiness.riskLevel);
  const changedFiles = readNonNegativeInteger(readiness.changedFiles);
  const verificationPassed = readNonNegativeInteger(readiness.verificationPassed);
  const verificationFailed = readNonNegativeInteger(readiness.verificationFailed);
  if (
    !state ||
    !label ||
    !riskLevel ||
    changedFiles === null ||
    verificationPassed === null ||
    verificationFailed === null
  ) {
    return null;
  }

  return {
    state,
    label,
    riskLevel,
    changedFiles,
    verificationPassed,
    verificationFailed,
    artifactPath: readString(metadata?.path),
    generatedAt: event.timestamp
  };
}

function readObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readNonEmptyString(value: unknown): string | null {
  const text = readString(value);
  return text && text.trim().length > 0 ? text : null;
}

function readNonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function readReviewReadinessState(value: unknown): ReviewReadinessState | null {
  const states: readonly ReviewReadinessState[] = [
    "ready_for_review",
    "not_ready_for_review",
    "needs_verification",
    "blocked_by_failed_verification",
    "clean_worktree",
    "unknown"
  ];
  return typeof value === "string" && states.includes(value as ReviewReadinessState)
    ? (value as ReviewReadinessState)
    : null;
}

function readRiskLevel(value: unknown): RiskLevel | null {
  const levels: readonly RiskLevel[] = ["none", "low", "medium", "high", "unknown"];
  return typeof value === "string" && levels.includes(value as RiskLevel)
    ? (value as RiskLevel)
    : null;
}

export function buildSessionEvent(input: SessionEventInput, ordinal: number): SessionEvent {
  const timestamp = normalizeEventTimestamp(input.timestamp);
  const event: SessionEvent = {
    id: `evt-${formatDateForId(new Date(timestamp))}-${slugify(input.type)}-${String(ordinal).padStart(3, "0")}`,
    type: input.type,
    timestamp,
    title: input.title
  };

  if (input.message !== undefined) event.message = input.message;
  if (input.metadata !== undefined) event.metadata = input.metadata;

  return event;
}

export function addSessionEvent(
  session: AgentFlightSession,
  input: SessionEventInput
): AgentFlightSession {
  const events = getSessionEvents(session);
  return {
    ...session,
    events: [...events, buildSessionEvent(input, events.length + 1)]
  };
}

export function addReviewReceipt(
  session: AgentFlightSession,
  input: ReviewReceiptInput
): AgentFlightSession {
  const receipts = getReviewReceipts(session);
  const recordedAt = normalizeEventTimestamp(input.recordedAt);
  const receipt: ReviewReceipt = {
    id: `receipt-${formatDateForId(new Date(recordedAt))}-${slugify(input.decision)}-${String(receipts.length + 1).padStart(3, "0")}`,
    decision: input.decision,
    recordedAt,
    summary: input.summary,
    snapshot: input.snapshot
  };
  const nextSession = {
    ...session,
    reviewReceipts: [...receipts, receipt]
  };

  return addSessionEvent(nextSession, {
    type: "review_receipt_recorded",
    timestamp: recordedAt,
    title: "Review receipt recorded",
    message: input.summary,
    metadata: {
      decision: input.decision,
      artifactPath: input.snapshot.artifactPath ?? null,
      readinessState: input.snapshot.readinessState,
      verificationPassed: input.snapshot.verificationPassed,
      verificationFailed: input.snapshot.verificationFailed,
      changedFiles: input.snapshot.changedFiles
    }
  });
}

export async function saveSession(repoRoot: string, session: AgentFlightSession): Promise<void> {
  assertSafeSessionId(session.id);
  const paths = resolveAgentFlightPaths(repoRoot);

  await writeJsonFileSafe(`${paths.sessions}/${session.id}.json`, session, { overwrite: true });
  await writeCurrentSessionPointer(repoRoot, session);
}

async function writeCurrentSessionPointer(
  repoRoot: string,
  session: AgentFlightSession,
  options: { force?: boolean } = {}
): Promise<void> {
  const paths = resolveAgentFlightPaths(repoRoot);
  const currentLockPath = `${paths.current}/session.lock`;

  await withFileLock(currentLockPath, async () => {
    if (!options.force && (await pathExists(paths.currentSession))) {
      try {
        const current = readObject(await readJsonFile<unknown>(paths.currentSession));
        const currentId = current?.id;
        if (isSafeSessionId(currentId) && currentId !== session.id) {
          return;
        }
      } catch {
        // Allow repair if current/session.json is unreadable or corrupted.
      }
    }
    await writeJsonFileSafe(paths.currentSession, session, { overwrite: true });
  });
}

export async function appendSessionEvent(
  repoRoot: string,
  session: AgentFlightSession,
  input: SessionEventInput
): Promise<AgentFlightSession> {
  return mutatePersistedSession(repoRoot, session, (latestSession) =>
    addSessionEvent(latestSession, input)
  );
}

export async function appendVerificationRun(
  repoRoot: string,
  session: AgentFlightSession,
  run: VerificationRun
): Promise<AgentFlightSession> {
  return mutatePersistedSession(repoRoot, session, (latestSession) => ({
    ...latestSession,
    verificationRuns: [...getVerificationRuns(latestSession), run]
  }));
}

export async function appendReviewReceipt(
  repoRoot: string,
  session: AgentFlightSession,
  input: ReviewReceiptInput
): Promise<AgentFlightSession> {
  return mutatePersistedSession(repoRoot, session, (latestSession) =>
    addReviewReceipt(latestSession, input)
  );
}

async function mutatePersistedSession(
  repoRoot: string,
  session: AgentFlightSession,
  mutate: (session: AgentFlightSession) => AgentFlightSession
): Promise<AgentFlightSession> {
  const paths = resolveAgentFlightPaths(repoRoot);
  assertSafeSessionId(session.id);
  const lockPath = `${paths.sessions}/${session.id}.lock`;

  return withFileLock(lockPath, async () => {
    const latestSession = await readPersistedSession(repoRoot, session);
    const updatedSession = mutate(latestSession);
    await saveSession(repoRoot, updatedSession);
    return updatedSession;
  });
}

async function readPersistedSession(
  repoRoot: string,
  fallback: AgentFlightSession
): Promise<AgentFlightSession> {
  const paths = resolveAgentFlightPaths(repoRoot);
  assertSafeSessionId(fallback.id);
  const sessionPath = `${paths.sessions}/${fallback.id}.json`;

  let raw: string;
  try {
    raw = await readFile(sessionPath, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return fallback;
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return fallback;
    throw error;
  }

  const record = readObject(parsed);
  if (!record) return fallback;
  if (typeof record.id === "string") {
    assertSafeSessionId(record.id);
  }
  if (!isValidSessionShape(record)) return fallback;
  return record.id === fallback.id ? record : fallback;
}

export function createSessionId(now: Date, task: string): string {
  return `af-${formatDateForId(now)}-${slugify(task)}`;
}

export function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

  return slug.length > 0 ? slug : "session";
}

function formatDateForId(now: Date): string {
  const iso = now.toISOString();
  return `${iso.slice(0, 10).replaceAll("-", "")}-${iso.slice(11, 19).replaceAll(":", "")}`;
}

function normalizeEventTimestamp(timestamp: Date | string | undefined): string {
  if (timestamp instanceof Date) return timestamp.toISOString();
  if (typeof timestamp === "string") return timestamp;
  return new Date().toISOString();
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}

function renderInitialHandoff(session: AgentFlightSession): string {
  const proof = session.verificationCommands.length
    ? session.verificationCommands
        .map((command) => `- ${escapeMarkdownTextForDisplay(command)}`)
        .join("\n")
    : "- No verification commands detected yet.";

  return `# AgentFlight Handoff

## Task
${escapeMarkdownTextForDisplay(session.task.title)}

## Session
- ID: ${escapeMarkdownTextForDisplay(session.id)}
- Project: ${escapeMarkdownTextForDisplay(basename(session.repoRoot))}
- Started: ${escapeMarkdownTextForDisplay(session.startedAt)}
- Git branch: ${escapeMarkdownTextForDisplay(session.git.branch ?? "unknown")}
- Git commit: ${escapeMarkdownTextForDisplay(session.git.commit ?? "unknown")}
- Dirty at start: ${session.git.dirty ? "yes" : "no"}
- Package manager: ${escapeMarkdownTextForDisplay(session.packageManager ?? "unknown")}

## Suggested proof
${proof}

Now run your coding agent normally. Keep changes scoped and record proof before claiming completion.
`;
}
