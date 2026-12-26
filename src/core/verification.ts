import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { filterChangedFiles } from "./changed-files.js";
import { ensureDir, pathExists, tryWriteTextFileExclusive, writeTextFileSafe } from "./fs-safe.js";
import { getCurrentGitCommit, listChangedFiles } from "./git.js";
import { runCommand, type CommandRunner } from "./process.js";
import { buildProofSnapshot } from "./proof-snapshot.js";
import { resolveAgentFlightPaths } from "./paths.js";
import { assertSafeSessionId } from "./session-id.js";
import { getVerificationRuns } from "./session.js";
import {
  formatCommand,
  getUnresolvedFailedRuns,
  normalizeCommandString
} from "./verification-runs.js";
import type {
  AgentFlightSession,
  ProofSnapshot,
  ProofSnapshotSource,
  RiskLevel,
  VerificationRun
} from "../types/index.js";

export {
  formatCommand,
  getUnresolvedFailedRuns,
  normalizeCommandString,
  parseCommandLine
} from "./verification-runs.js";

export interface PackageJsonLike {
  scripts?: Record<string, string>;
}

export interface RunVerificationCommandOptions {
  repoRoot: string;
  session: AgentFlightSession;
  commandArgs: string[];
  baseRef?: string | undefined;
  now?: (() => Date) | undefined;
  commandRunner?: CommandRunner | undefined;
  changedFileIgnore?: string[] | undefined;
}

export type ReviewReadiness = "Ready for review" | "Not ready for review" | "Blocked" | "Unknown";

export interface VerificationSummary {
  runs: VerificationRun[];
  passed: number;
  failed: number;
  unresolvedFailed: number;
  resolvedFailed: number;
  unresolvedFailedRuns: VerificationRun[];
  missingCommands: string[];
  gaps: string[];
  readiness: ReviewReadiness;
  nextAction: string;
}

export interface BuildVerificationSummaryOptions {
  changedFilesCount?: number | undefined;
  riskLevel?: RiskLevel | undefined;
}

export function detectVerificationCommands(packageJson: PackageJsonLike): string[] {
  const scripts = packageJson.scripts ?? {};
  const commands: string[] = [];

  if (scripts.typecheck) commands.push("npm run typecheck");
  if (scripts.lint) commands.push("npm run lint");
  if (scripts.test) commands.push("npm test");
  if (scripts.build) commands.push("npm run build");

  return commands;
}

export async function runVerificationCommand(
  options: RunVerificationCommandOptions
): Promise<VerificationRun> {
  if (options.commandArgs.length === 0) {
    throw new Error("Verification command is empty.");
  }

  const now = options.now ?? (() => new Date());
  const startedAt = now();
  assertSafeSessionId(options.session.id);
  const runNumber = getVerificationRuns(options.session).length + 1;
  const { stdoutPath, stderrPath } = await reserveVerificationEvidencePaths({
    repoRoot: options.repoRoot,
    sessionId: options.session.id,
    firstRunNumber: runNumber
  });
  const runner = options.commandRunner ?? runCommand;

  let result;
  try {
    result = await runner(options.commandArgs[0]!, options.commandArgs.slice(1), {
      cwd: options.repoRoot,
      timeoutMs: 10 * 60_000
    });
  } catch (error) {
    await rm(join(options.repoRoot, stdoutPath), { force: true }).catch(() => undefined);
    throw error;
  }
  const finishedAt = now();

  await writeTextFileSafe(join(options.repoRoot, stdoutPath), result.stdout, { overwrite: true });
  await writeTextFileSafe(join(options.repoRoot, stderrPath), result.stderr, { overwrite: true });

  const outputExcerpt = buildOutputExcerpt(result.stdout, result.stderr);
  const proofSnapshot = await captureVerificationProofSnapshot({
    repoRoot: options.repoRoot,
    session: options.session,
    baseRef: options.baseRef,
    capturedAt: finishedAt.toISOString(),
    changedFileIgnore: options.changedFileIgnore ?? []
  });

  const run: VerificationRun = {
    command: formatCommand(options.commandArgs),
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
    exitCode: result.exitCode,
    status: result.exitCode === 0 ? "passed" : "failed",
    stdoutPath,
    stderrPath
  };
  if (outputExcerpt !== undefined) run.outputExcerpt = outputExcerpt;
  if (proofSnapshot !== undefined) run.proofSnapshot = proofSnapshot;

  return run;
}

interface CaptureVerificationProofSnapshotOptions {
  repoRoot: string;
  session: AgentFlightSession;
  baseRef?: string | undefined;
  capturedAt: string;
  changedFileIgnore: string[];
}

async function captureVerificationProofSnapshot(
  options: CaptureVerificationProofSnapshotOptions
): Promise<ProofSnapshot | undefined> {
  let changedFiles: string[];
  let source: ProofSnapshotSource = "git_status";
  let unavailableReason: string | undefined;

  if (!(await pathExists(join(options.repoRoot, ".git")))) {
    const fallbackChangedFiles = filterChangedFiles(options.session.git.changedFiles, {
      ignore: options.changedFileIgnore
    });
    return buildProofSnapshot({
      repoRoot: options.repoRoot,
      changedFiles: fallbackChangedFiles,
      capturedAt: options.capturedAt,
      gitCommit: options.session.git.commit ?? null,
      source: fallbackChangedFiles.length > 0 ? "session_git" : "unavailable",
      unavailableReason: "Git metadata was not found at the repository root."
    });
  }

  const effectiveBaseRef = options.baseRef ?? options.session.baseRef;
  const liveGitCommit =
    (await getCurrentGitCommit(options.repoRoot)) ?? options.session.git.commit ?? null;

  try {
    changedFiles = filterChangedFiles(
      await listChangedFiles(
        options.repoRoot,
        effectiveBaseRef ? { baseRef: effectiveBaseRef } : undefined
      ),
      {
        ignore: options.changedFileIgnore
      }
    );
  } catch (error) {
    changedFiles = filterChangedFiles(options.session.git.changedFiles, {
      ignore: options.changedFileIgnore
    });
    source = changedFiles.length > 0 ? "session_git" : "unavailable";
    unavailableReason = `Unable to inspect current changed files: ${formatProofSnapshotError(error)}`;
  }

  return buildProofSnapshot({
    repoRoot: options.repoRoot,
    changedFiles,
    capturedAt: options.capturedAt,
    gitCommit: liveGitCommit,
    source,
    unavailableReason
  });
}

interface ReserveVerificationEvidencePathsOptions {
  repoRoot: string;
  sessionId: string;
  firstRunNumber: number;
}

async function reserveVerificationEvidencePaths(
  options: ReserveVerificationEvidencePathsOptions
): Promise<{ stdoutPath: string; stderrPath: string }> {
  assertSafeSessionId(options.sessionId);
  const paths = resolveAgentFlightPaths(options.repoRoot);
  const evidenceDir = join(paths.evidence, options.sessionId);
  await ensureDir(evidenceDir);

  for (let offset = 0; offset < 1000; offset += 1) {
    const runName = `verification-${options.firstRunNumber + offset}`;
    const legacyClaimPath = join(evidenceDir, `.${runName}.claim`);
    const stdoutAbsolutePath = join(evidenceDir, `${runName}.stdout.txt`);
    const stderrAbsolutePath = join(evidenceDir, `${runName}.stderr.txt`);
    if ((await pathExists(legacyClaimPath)) || (await pathExists(stderrAbsolutePath))) {
      continue;
    }
    const claimed = await tryWriteTextFileExclusive(stdoutAbsolutePath, "");
    if (!claimed) continue;

    return {
      stdoutPath: `.agentflight/evidence/${options.sessionId}/${runName}.stdout.txt`,
      stderrPath: `.agentflight/evidence/${options.sessionId}/${runName}.stderr.txt`
    };
  }

  throw new Error("Unable to reserve AgentFlight verification evidence path.");
}

export interface OutputExcerptOptions {
  maxLines?: number;
  maxLineLength?: number;
  maxChars?: number;
}

/**
 * Build a compact tail of command output for inline display. Prefers stderr when it
 * carries content (crashes, stack traces), otherwise falls back to stdout (most test
 * runners, type checkers, and linters report failures there). Returns undefined when
 * there is nothing meaningful to show.
 */
export function buildOutputExcerpt(
  stdout: string,
  stderr: string,
  options: OutputExcerptOptions = {}
): string | undefined {
  const maxLines = options.maxLines ?? 14;
  const maxLineLength = options.maxLineLength ?? 200;
  const maxChars = options.maxChars ?? 1400;

  return (
    extractOutputExcerpt(stderr, maxLines, maxLineLength, maxChars) ??
    extractOutputExcerpt(stdout, maxLines, maxLineLength, maxChars)
  );
}

function extractOutputExcerpt(
  source: string,
  maxLines: number,
  maxLineLength: number,
  maxChars: number
): string | undefined {
  if (maxLines <= 0 || maxLineLength <= 0 || maxChars <= 0) return undefined;

  let end = source.length;
  while (end > 0 && isTrailingWhitespace(source, end - 1)) {
    end -= 1;
  }
  if (end === 0) return undefined;

  const rawLines: string[] = [];
  let lineEnd = end;

  while (lineEnd > 0 && rawLines.length < maxLines) {
    const newlineIndex = source.lastIndexOf("\n", lineEnd - 1);
    const lineStart = newlineIndex === -1 ? 0 : newlineIndex + 1;
    let sliceEnd = lineEnd;
    if (sliceEnd > lineStart && source.charCodeAt(sliceEnd - 1) === 0x0d) {
      sliceEnd -= 1;
    }
    rawLines.push(source.slice(lineStart, sliceEnd));
    lineEnd = newlineIndex;
  }

  rawLines.reverse();
  const lines = rawLines
    .map(sanitizeOutputExcerptLineForDisplay)
    .map((line) => (line.length > maxLineLength ? `${line.slice(0, maxLineLength)}…` : line));

  while (lines.length > 0 && lines[lines.length - 1]!.trim().length === 0) {
    lines.pop();
  }
  if (lines.length === 0) return undefined;

  let excerpt = lines.join("\n");
  if (excerpt.trim().length === 0) return undefined;

  if (excerpt.length > maxChars) {
    excerpt = `…${excerpt.slice(excerpt.length - maxChars)}`;
  }

  return excerpt;
}

function isTrailingWhitespace(value: string, index: number): boolean {
  const code = value.charCodeAt(index);
  if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) return true;
  if (code < 0x80) return false;
  return /\s/u.test(value[index]!);
}

function sanitizeOutputExcerptLineForDisplay(line: string): string {
  let output = "";
  let lastNonEmpty = "";
  for (let index = 0; index < line.length; index += 1) {
    const code = line.charCodeAt(index);
    if (code === 0x1b) {
      index = skipAnsiSequence(line, index);
      continue;
    }
    if (code === 0x0d) {
      if (output.length > 0) lastNonEmpty = output;
      output = "";
      continue;
    }
    if (isBidiControl(code) || isTerminalControl(code)) continue;
    output += line[index];
  }
  return output.length > 0 ? output : lastNonEmpty;
}

function skipAnsiSequence(line: string, escapeIndex: number): number {
  const introducer = line[escapeIndex + 1];
  if (introducer === "]") return skipOscSequence(line, escapeIndex + 2);
  if (introducer === "[") return skipCsiSequence(line, escapeIndex + 2);
  return escapeIndex;
}

function skipOscSequence(line: string, startIndex: number): number {
  for (let index = startIndex; index < line.length; index += 1) {
    const code = line.charCodeAt(index);
    if (code === 0x07) return index;
    if (code === 0x1b && line[index + 1] === "\\") return index + 1;
  }
  return line.length - 1;
}

function skipCsiSequence(line: string, startIndex: number): number {
  for (let index = startIndex; index < line.length; index += 1) {
    const code = line.charCodeAt(index);
    if (code >= 0x40 && code <= 0x7e) return index;
  }
  return line.length - 1;
}

function isBidiControl(code: number): boolean {
  return (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
}

function isTerminalControl(code: number): boolean {
  return (
    (code >= 0x00 && code <= 0x08) ||
    (code >= 0x0b && code <= 0x1f) ||
    (code >= 0x7f && code <= 0x9f)
  );
}

function formatProofSnapshotError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function readVerificationStdout(
  repoRoot: string,
  run: VerificationRun
): Promise<string> {
  return readFile(join(repoRoot, run.stdoutPath), "utf8");
}

interface IncompleteVerificationAttempt {
  command: string;
  startedAt: string;
}

export function buildVerificationSummary(
  session: AgentFlightSession,
  options: BuildVerificationSummaryOptions = {}
): VerificationSummary {
  const runs = getVerificationRuns(session);
  const passedRuns = runs.filter((run) => run.status === "passed");
  const failedRuns = runs.filter((run) => run.status === "failed");
  const unresolvedFailedRuns = getUnresolvedFailedRuns(runs);
  const incompleteVerifications = detectIncompleteVerificationAttempts(session, runs);
  const passedCommands = new Set(passedRuns.map((run) => normalizeCommandString(run.command)));
  const missingCommands = session.verificationCommands.filter(
    (command) => !passedCommands.has(normalizeCommandString(command))
  );
  const gaps = buildVerificationGaps(
    runs,
    missingCommands,
    unresolvedFailedRuns,
    incompleteVerifications
  );
  const readiness = determineReadiness({
    runs,
    failed: unresolvedFailedRuns.length,
    incomplete: incompleteVerifications.length,
    missingCommands,
    changedFilesCount: options.changedFilesCount ?? null
  });

  return {
    runs,
    passed: passedRuns.length,
    failed: failedRuns.length,
    unresolvedFailed: unresolvedFailedRuns.length,
    resolvedFailed: failedRuns.length - unresolvedFailedRuns.length,
    unresolvedFailedRuns,
    missingCommands,
    gaps,
    readiness,
    nextAction: buildNextAction(
      readiness,
      missingCommands,
      incompleteVerifications,
      unresolvedFailedRuns.length,
      options.riskLevel
    )
  };
}

function detectIncompleteVerificationAttempts(
  session: AgentFlightSession,
  runs: VerificationRun[]
): IncompleteVerificationAttempt[] {
  const events = session.events ?? [];
  const latestCompletionByCommand = new Map<string, string>();

  for (const event of events) {
    if (event.type !== "verification_passed" && event.type !== "verification_failed") continue;
    const command = readEventCommand(event.metadata);
    if (!command) continue;
    recordLatestCompletion(
      latestCompletionByCommand,
      normalizeCommandString(command),
      event.timestamp
    );
  }

  for (const run of runs) {
    recordLatestCompletion(
      latestCompletionByCommand,
      normalizeCommandString(run.command),
      run.finishedAt
    );
  }

  const seenCommands = new Set<string>();
  const incomplete: IncompleteVerificationAttempt[] = [];

  for (const event of events) {
    if (event.type !== "verification_started") continue;
    const command = readEventCommand(event.metadata) ?? "unknown verification command";
    const normalized = normalizeCommandString(command);
    const completedAt = latestCompletionByCommand.get(normalized);
    if (completedAt && timestampAtOrAfter(completedAt, event.timestamp)) continue;
    if (seenCommands.has(normalized)) continue;
    seenCommands.add(normalized);
    incomplete.push({ command, startedAt: event.timestamp });
  }

  return incomplete;
}

function readEventCommand(metadata: Record<string, unknown> | undefined): string | null {
  const command = metadata?.command;
  return typeof command === "string" && command.trim().length > 0 ? command : null;
}

function recordLatestCompletion(
  index: Map<string, string>,
  command: string,
  timestamp: string
): void {
  const previous = index.get(command);
  if (!previous || timestampAtOrAfter(timestamp, previous)) {
    index.set(command, timestamp);
  }
}

function timestampAtOrAfter(candidate: string, reference: string): boolean {
  const candidateTime = Date.parse(candidate);
  const referenceTime = Date.parse(reference);
  if (Number.isNaN(candidateTime) || Number.isNaN(referenceTime)) {
    return candidate >= reference;
  }
  return candidateTime >= referenceTime;
}

function buildVerificationGaps(
  runs: VerificationRun[],
  missingCommands: string[],
  unresolvedFailedRuns: VerificationRun[],
  incompleteVerifications: IncompleteVerificationAttempt[]
): string[] {
  const gaps: string[] = [];

  if (unresolvedFailedRuns.length > 0) {
    gaps.push("A verification command failed and must be fixed or rerun successfully.");
  }

  if (incompleteVerifications.length > 0) {
    gaps.push(
      ...incompleteVerifications.map(
        (attempt) =>
          `Verification is still running or did not record a completed result: ${attempt.command}`
      )
    );
  }

  if (missingCommands.length > 0) {
    gaps.push(
      ...missingCommands.map((command) => `Missing passing verification evidence for: ${command}`)
    );
  }

  if (gaps.length > 0) return gaps;

  if (runs.length === 0) {
    return ["No verification evidence recorded."];
  }

  return ["No configured verification gaps."];
}

function determineReadiness(input: {
  runs: VerificationRun[];
  failed: number;
  incomplete: number;
  missingCommands: string[];
  changedFilesCount: number | null;
}): ReviewReadiness {
  if (input.failed > 0 || input.incomplete > 0) return "Blocked";
  if (input.changedFilesCount === 0 && input.runs.length === 0) return "Unknown";
  if (input.runs.length === 0 || input.missingCommands.length > 0) return "Not ready for review";
  return "Ready for review";
}

function buildNextAction(
  readiness: ReviewReadiness,
  missingCommands: string[],
  incompleteVerifications: IncompleteVerificationAttempt[],
  unresolvedFailedCount: number,
  riskLevel: RiskLevel | undefined
): string {
  if (readiness === "Blocked") {
    if (unresolvedFailedCount === 0 && incompleteVerifications.length > 0) {
      const command = incompleteVerifications[0]!.command;
      return command === "unknown verification command"
        ? "Wait for the incomplete verification command to finish, or rerun agentflight verify."
        : `Wait for the command to finish; if no result appears, rerun agentflight verify -- ${command}`;
    }
    return missingCommands.length > 0
      ? `Fix the failed command, then rerun agentflight verify -- ${missingCommands[0]}`
      : "Fix the failed verification command, then rerun agentflight verify.";
  }

  if (missingCommands.length > 0) {
    return `Run agentflight verify -- ${missingCommands[0]}`;
  }

  if (readiness === "Ready for review") {
    return riskLevel === "high"
      ? "Generate a report and request focused review for the high-risk areas."
      : "Generate a report and hand off for review.";
  }

  return "Run agentflight verify -- <command> to capture proof before claiming completion.";
}
