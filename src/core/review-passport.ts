import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pathExists, withFileLock } from "./fs-safe.js";
import { escapeMarkdownTextForDisplay } from "./output.js";
import { formatRepoRelativePath, resolveAgentFlightPaths } from "./paths.js";
import { assertSafeSessionId } from "./session-id.js";
import { getUnresolvedFailedRuns } from "./verification-runs.js";
import type { VerificationSummary } from "./verification.js";
import type {
  AgentFlightResultV1,
  AgentFlightSession,
  ReviewIntelligence,
  ReviewPassportArtifact,
  ReviewPassportIntegrityInput,
  ReviewPassportV1,
  RiskAnalysis
} from "../types/index.js";

export interface CreateReviewPassportOptions {
  generatedAt?: Date | undefined;
  producerVersion: string;
  session: AgentFlightSession;
  changedFiles: string[];
  risk: RiskAnalysis;
  verification: VerificationSummary;
  review: ReviewIntelligence;
  artifacts: ReviewPassportArtifact[];
  baseframeResult?: AgentFlightResultV1 | undefined;
  baseframeResultPath?: string | undefined;
}

export interface WriteReviewPassportArtifactsOptions {
  repoRoot: string;
  passport: ReviewPassportV1;
}

export interface ReviewPassportArtifactPaths {
  jsonPath: string;
  markdownPath: string;
  jsonRelativePath: string;
  markdownRelativePath: string;
}

export function createReviewPassport(options: CreateReviewPassportOptions): ReviewPassportV1 {
  const generatedAt = options.generatedAt ?? new Date();
  const baseframe = buildPassportBaseframe(options.baseframeResult, options.baseframeResultPath);
  const artifacts = normalizeArtifacts(options.artifacts, baseframe?.resultPath);
  const verificationRuns = buildPassportVerificationRuns(options.verification);
  const proofGaps = buildPassportProofGaps(options.review, options.baseframeResult);
  const reviewFocus = buildPassportReviewFocus(options.review);
  const reviewQueue = buildPassportReviewQueue(options.review);
  const reviewRoutes = buildPassportReviewRoutes(options.review);
  const trustDelta = buildPassportTrustDelta(options.review);
  const passportSession: ReviewPassportV1["session"] = {
    id: options.session.id,
    task: options.session.task.title,
    startedAt: options.session.startedAt,
    branch: options.session.git.branch,
    commit: options.session.git.commit,
    packageManager: options.session.packageManager
  };
  const readiness = buildPassportReadiness(options.review, options.baseframeResult);
  const integrityInputs = buildIntegrityInputs({
    session: passportSession,
    changedFiles: options.changedFiles,
    verification: verificationRuns,
    review: {
      readiness,
      proofGaps,
      reviewFocus,
      reviewQueue,
      reviewRoutes,
      trustDelta
    },
    ...(baseframe ? { baseframe } : {}),
    artifacts
  });

  const passport: ReviewPassportV1 = {
    schemaVersion: "1.0",
    kind: "agentflight-review-passport",
    producer: {
      name: "agentflight",
      version: options.producerVersion
    },
    generatedAt: generatedAt.toISOString(),
    session: passportSession,
    readiness,
    summary: buildPassportSummary({
      changedFiles: options.changedFiles.length,
      riskLevel: options.risk.level,
      verificationPassed: options.verification.passed,
      verificationFailed: options.verification.failed,
      proofGaps: proofGaps.length,
      readinessLabel: readiness.label
    }),
    changedFiles: options.changedFiles,
    risk: {
      level: options.risk.level,
      reasons: options.risk.reasons,
      categories: options.risk.categories
    },
    verification: {
      passed: options.verification.passed,
      failed: options.verification.failed,
      unresolvedFailed: options.verification.unresolvedFailed,
      resolvedFailed: options.verification.resolvedFailed,
      runs: verificationRuns
    },
    proofGaps,
    reviewFocus,
    reviewQueue,
    reviewRoutes,
    trustDelta,
    artifacts,
    integrity: {
      hashAlgorithm: "sha256",
      inputs: integrityInputs,
      fingerprintHash: sha256Json(integrityInputs)
    }
  };
  if (baseframe) passport.baseframe = baseframe;
  return passport;
}

function buildPassportBaseframe(
  result: AgentFlightResultV1 | undefined,
  resultPath: string | undefined
): ReviewPassportV1["baseframe"] | undefined {
  if (!result) return undefined;
  return {
    taskId: result.taskId,
    readiness: result.readiness,
    resultPath: resultPath ?? `.baseframe/evidence/${result.taskId}/agentflight-result.json`,
    gates: result.gates,
    scopeDrift: result.scopeDrift
  };
}

function buildPassportVerificationRuns(
  verification: VerificationSummary
): ReviewPassportV1["verification"]["runs"] {
  return verification.runs.map((run) => ({
    ...(run.id ? { id: run.id } : {}),
    command: run.command,
    status: run.status,
    exitCode: run.exitCode,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    durationMs: run.durationMs
  }));
}

function buildPassportProofGaps(
  review: ReviewIntelligence,
  baseframeResult: AgentFlightResultV1 | undefined
): ReviewPassportV1["proofGaps"] {
  const gaps: ReviewPassportV1["proofGaps"] = review.proofGaps.map((gap) => ({
    id: gap.id,
    severity: gap.severity,
    message: gap.message,
    ...(gap.suggestedCommand ? { suggestedCommand: gap.suggestedCommand } : {}),
    relatedFiles: gap.relatedFiles
  }));
  const seenMessages = new Set(gaps.map((gap) => gap.message));

  if (baseframeResult && baseframeResult.readiness !== "ready_for_review") {
    const blockingBaseframeGaps = baseframeResult.proofGaps.filter(
      (gap) => gap.severity === "blocking"
    );
    if (blockingBaseframeGaps.length > 0) {
      blockingBaseframeGaps.forEach((gap, index) => {
        if (seenMessages.has(gap.message)) return;
        seenMessages.add(gap.message);
        gaps.push({
          id: `baseframe-proof-gap-${index + 1}`,
          severity: "blocking",
          message: gap.message,
          ...(gap.suggestedCommand ? { suggestedCommand: gap.suggestedCommand } : {}),
          relatedFiles: gap.relatedFiles ?? []
        });
      });
    } else {
      const fallbackMessage = `Baseframe readiness is ${baseframeResult.readiness}.`;
      if (!seenMessages.has(fallbackMessage)) {
        seenMessages.add(fallbackMessage);
        gaps.push({
          id: "baseframe-readiness",
          severity: "blocking",
          message: fallbackMessage,
          relatedFiles: baseframeResult.scopeDrift.map((finding) => finding.path)
        });
      }
    }
  }

  for (const item of review.trustDelta?.items ?? []) {
    if (item.severity !== "blocking") continue;
    if (seenMessages.has(item.message)) continue;
    if (item.relatedProofGapIds.some((id) => gaps.some((gap) => gap.id === id))) continue;
    seenMessages.add(item.message);
    gaps.push({
      id: `trust-delta-${item.kind}`,
      severity: "blocking",
      message: item.message,
      ...(item.suggestedCommand ? { suggestedCommand: item.suggestedCommand } : {}),
      relatedFiles: item.relatedFiles
    });
  }

  return gaps;
}

function buildPassportReviewFocus(review: ReviewIntelligence): ReviewPassportV1["reviewFocus"] {
  return review.focus.map((item) => ({
    rank: item.rank,
    path: item.file,
    category: item.category,
    proofStatus: item.proofStatus,
    reasons: item.reasons,
    suggestedReviewerFocus: item.suggestedReviewerFocus,
    ...(item.suggestedCommand ? { suggestedCommand: item.suggestedCommand } : {})
  }));
}

function buildPassportReviewQueue(review: ReviewIntelligence): ReviewPassportV1["reviewQueue"] {
  return (review.reviewQueue ?? []).map((item) => ({
    rank: item.rank,
    action: item.action,
    label: item.label,
    detail: item.detail,
    relatedFiles: item.relatedFiles,
    ...(item.suggestedCommand ? { suggestedCommand: item.suggestedCommand } : {})
  }));
}

function buildPassportReviewRoutes(review: ReviewIntelligence): ReviewPassportV1["reviewRoutes"] {
  return (review.reviewRoutes?.items ?? []).map((item) => ({
    role: item.role,
    label: item.label,
    status: item.status,
    summary: item.summary,
    relatedFiles: item.relatedFiles,
    ...(item.suggestedCommand ? { suggestedCommand: item.suggestedCommand } : {})
  }));
}

function buildPassportTrustDelta(review: ReviewIntelligence): ReviewPassportV1["trustDelta"] {
  return {
    summary: review.trustDelta?.summary ?? "No trust delta available.",
    items: (review.trustDelta?.items ?? []).map((item) => ({
      kind: item.kind,
      severity: item.severity,
      message: item.message,
      relatedFiles: item.relatedFiles,
      ...(item.suggestedCommand ? { suggestedCommand: item.suggestedCommand } : {})
    }))
  };
}

function buildPassportReadiness(
  review: ReviewIntelligence,
  baseframeResult: AgentFlightResultV1 | undefined
): ReviewPassportV1["readiness"] {
  const baseReadiness: ReviewPassportV1["readiness"] = {
    state: review.readiness.state,
    label: review.readiness.label,
    reason: review.readiness.reason,
    nextAction: review.readiness.nextAction,
    ...(review.readiness.suggestedCommand
      ? { suggestedCommand: review.readiness.suggestedCommand }
      : {})
  };

  if (baseReadiness.state !== "ready_for_review" && baseReadiness.state !== "clean_worktree") {
    return baseReadiness;
  }

  if (baseframeResult && baseframeResult.readiness !== "ready_for_review") {
    const firstBlockingGap = baseframeResult.proofGaps.find((gap) => gap.severity === "blocking");
    const state = baseframeResult.readiness;
    const suggestedCommand = firstBlockingGap?.suggestedCommand;
    return {
      state,
      label: formatPassportReadinessLabel(state),
      reason: firstBlockingGap?.message ?? `Baseframe readiness is ${state}.`,
      nextAction: suggestedCommand
        ? state === "blocked_by_failed_verification"
          ? `Fix the failed command, then rerun agentflight verify -- ${suggestedCommand}`
          : `Run agentflight verify -- ${suggestedCommand}`
        : "Resolve the blocking Baseframe findings before handoff.",
      ...(suggestedCommand ? { suggestedCommand } : {})
    };
  }

  const blockingTrustDelta = review.trustDelta?.items.find((item) => item.severity === "blocking");
  if (blockingTrustDelta) {
    const nextAction =
      review.reviewReceipt?.state === "blocked"
        ? review.reviewReceipt.nextAction
        : blockingTrustDelta.suggestedCommand
          ? `Run agentflight verify -- ${blockingTrustDelta.suggestedCommand}`
          : "Resolve the blocking review signals before handoff.";
    return {
      state: "not_ready_for_review",
      label: "Not ready for review",
      reason: blockingTrustDelta.message,
      nextAction,
      ...(blockingTrustDelta.suggestedCommand
        ? { suggestedCommand: blockingTrustDelta.suggestedCommand }
        : {})
    };
  }

  return baseReadiness;
}

function formatPassportReadinessLabel(state: ReviewPassportV1["readiness"]["state"]): string {
  switch (state) {
    case "ready_for_review":
      return "Ready for review";
    case "not_ready_for_review":
      return "Not ready for review";
    case "needs_verification":
      return "Needs verification";
    case "blocked_by_failed_verification":
      return "Blocked by failed verification";
    case "clean_worktree":
      return "Clean worktree";
    default:
      return "Unknown";
  }
}

export async function writeReviewPassportArtifacts(
  options: WriteReviewPassportArtifactsOptions
): Promise<ReviewPassportArtifactPaths> {
  assertSafeSessionId(options.passport.session.id);
  const paths = reviewPassportArtifactPaths(options.repoRoot, options.passport.session.id);
  const jsonContent = `${JSON.stringify(options.passport, null, 2)}\n`;
  const markdownContent = renderReviewPassportMarkdown(options.passport);
  const directory = dirname(paths.jsonPath);

  await withFileLock(`${paths.jsonPath}.lock`, async () => {
    await mkdir(directory, { recursive: true });
    const suffix = `${process.pid}.${randomUUID()}.tmp`;
    const jsonTempPath = join(directory, `.${basename(paths.jsonPath)}.${suffix}`);
    const markdownTempPath = join(directory, `.${basename(paths.markdownPath)}.${suffix}`);
    try {
      await writeFile(jsonTempPath, jsonContent, "utf8");
      await writeFile(markdownTempPath, markdownContent, "utf8");
      await rename(jsonTempPath, paths.jsonPath);
      await rename(markdownTempPath, paths.markdownPath);
    } catch (error) {
      await Promise.all([rm(jsonTempPath, { force: true }), rm(markdownTempPath, { force: true })]);
      throw error;
    }
  });

  return paths;
}

export function reviewPassportArtifactPaths(
  repoRoot: string,
  sessionId: string
): ReviewPassportArtifactPaths {
  assertSafeSessionId(sessionId);
  const reports = resolveAgentFlightPaths(repoRoot).reports;
  const jsonPath = `${reports}/${sessionId}-review-passport.json`;
  const markdownPath = `${reports}/${sessionId}-review-passport.md`;
  return {
    jsonPath,
    markdownPath,
    jsonRelativePath: formatRepoRelativePath(repoRoot, jsonPath),
    markdownRelativePath: formatRepoRelativePath(repoRoot, markdownPath)
  };
}

export function renderReviewPassportMarkdown(passport: ReviewPassportV1): string {
  const baseframe = passport.baseframe
    ? `## Baseframe
- Task: ${md(passport.baseframe.taskId)}
- Readiness: ${md(passport.baseframe.readiness)}
- Result: ${md(passport.baseframe.resultPath)}
- Gates: ${passport.baseframe.gates.map((gate) => md(`${gate.status} ${gate.command}`)).join(", ") || "none"}
`
    : "";

  return `# AgentFlight Review Passport

Readiness: ${md(passport.readiness.label)}
Next action: ${md(passport.readiness.nextAction)}

## Summary

- Task: ${md(passport.session.task)}
- Session: ${md(passport.session.id)}
- Changed files: ${passport.changedFiles.length}
- Risk: ${md(passport.risk.level)}
- Verification: ${passport.verification.passed} passed, ${passport.verification.failed} failed
- Proof gaps: ${passport.proofGaps.length}

## Verification

${formatVerification(passport)}

## Review Focus

${formatReviewFocus(passport)}

## Proof Gaps

${formatProofGaps(passport)}

${baseframe}## Artifacts

${passport.artifacts.map((artifact) => `- ${artifact.kind}: ${md(artifact.path)}`).join("\n")}

## Integrity

- Hash algorithm: ${passport.integrity.hashAlgorithm}
- Fingerprint: ${passport.integrity.fingerprintHash}

Local only: no upload, no telemetry, no automatic PR comment.
`;
}

function normalizeArtifacts(
  artifacts: ReviewPassportArtifact[],
  baseframeResultPath: string | undefined
): ReviewPassportArtifact[] {
  const normalized = [...artifacts];
  if (
    baseframeResultPath &&
    !normalized.some(
      (artifact) => artifact.kind === "baseframe-result" && artifact.path === baseframeResultPath
    )
  ) {
    normalized.push({ kind: "baseframe-result", path: baseframeResultPath });
  }
  return normalized;
}

function buildIntegrityInputs(input: Record<string, unknown>): ReviewPassportIntegrityInput[] {
  return [
    { kind: "session", sha256: sha256Json(input.session) },
    { kind: "changed-files", sha256: sha256Json(input.changedFiles) },
    { kind: "verification", sha256: sha256Json(input.verification) },
    { kind: "review", sha256: sha256Json(input.review) },
    ...(input.baseframe
      ? [{ kind: "baseframe" as const, sha256: sha256Json(input.baseframe) }]
      : []),
    { kind: "artifacts", sha256: sha256Json(input.artifacts) }
  ];
}

function buildPassportSummary(input: {
  changedFiles: number;
  riskLevel: string;
  verificationPassed: number;
  verificationFailed: number;
  proofGaps: number;
  readinessLabel: string;
}): string {
  return `${input.readinessLabel}. ${input.changedFiles} changed file(s), risk ${input.riskLevel}, ${input.verificationPassed} verification run(s) passed, ${input.verificationFailed} failed, ${input.proofGaps} proof gap(s).`;
}

function formatVerification(passport: ReviewPassportV1): string {
  if (passport.verification.runs.length === 0) return "- No verification runs recorded.";
  return passport.verification.runs
    .map(
      (run) =>
        `- ${run.status}: ${md(run.command)}${run.exitCode === null ? "" : ` (exit ${run.exitCode})`}`
    )
    .join("\n");
}

function formatReviewFocus(passport: ReviewPassportV1): string {
  if (passport.reviewFocus.length === 0) return "- No changed files to review.";
  return passport.reviewFocus
    .slice(0, 8)
    .map(
      (item) =>
        `- ${md(item.path)}: ${md(item.reasons.join("; "))}${item.suggestedCommand ? `; suggested proof: ${md(item.suggestedCommand)}` : ""}`
    )
    .join("\n");
}

function formatProofGaps(passport: ReviewPassportV1): string {
  if (passport.proofGaps.length === 0) return "- none";
  return passport.proofGaps
    .map(
      (gap) =>
        `- ${gap.severity}: ${md(gap.message)}${gap.suggestedCommand ? `; suggested command: ${md(gap.suggestedCommand)}` : ""}`
    )
    .join("\n");
}

function sha256Json(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value
      .map((entry) =>
        entry === undefined || typeof entry === "function" || typeof entry === "symbol"
          ? "null"
          : stableStringify(entry)
      )
      .join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(
        ([, entry]) =>
          entry !== undefined && typeof entry !== "function" && typeof entry !== "symbol"
      )
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export interface VerifyReviewPassportOptions {
  repoRoot: string;
  session: AgentFlightSession;
  riskLevel?: string | undefined;
  changedFiles?: string[] | undefined;
}

export interface ReviewPassportVerificationResult {
  ok: boolean;
  checked: boolean;
  findings: string[];
  relatedFiles: string[];
}

export async function verifyReviewPassportArtifacts(
  options: VerifyReviewPassportOptions
): Promise<ReviewPassportVerificationResult> {
  const paths = reviewPassportArtifactPaths(options.repoRoot, options.session.id);
  const [hasJson, hasMarkdown] = await Promise.all([
    pathExists(paths.jsonPath),
    pathExists(paths.markdownPath)
  ]);

  if (!hasJson && !hasMarkdown) {
    const passportPreviouslyGenerated = options.session.events?.some(
      (event) => event.type === "review_passport_generated"
    );
    if (passportPreviouslyGenerated) {
      return {
        ok: false,
        checked: true,
        findings: [
          `Review Passport artifacts are missing for the active session (${paths.jsonRelativePath}, ${paths.markdownRelativePath}).`
        ],
        relatedFiles: [paths.jsonRelativePath, paths.markdownRelativePath]
      };
    }
    return { ok: true, checked: false, findings: [], relatedFiles: [] };
  }

  const findings: string[] = [];
  const relatedFiles: string[] = [];
  if (hasJson) relatedFiles.push(paths.jsonRelativePath);
  if (hasMarkdown) relatedFiles.push(paths.markdownRelativePath);

  if (!hasJson && hasMarkdown) {
    findings.push(
      `Review Passport Markdown exists without matching Review Passport JSON (${paths.jsonRelativePath}).`
    );
    return { ok: false, checked: true, findings, relatedFiles };
  }

  let passport: ReviewPassportV1;
  try {
    const raw = await readFile(paths.jsonPath, "utf8");
    passport = JSON.parse(raw) as ReviewPassportV1;
  } catch (error) {
    findings.push(
      `Review Passport JSON is unreadable or invalid JSON: ${error instanceof Error ? error.message : String(error)}`
    );
    return { ok: false, checked: true, findings, relatedFiles };
  }

  if (!hasValidReviewPassportSchema(passport)) {
    findings.push("Review Passport JSON has invalid schema or missing integrity metadata.");
    return { ok: false, checked: true, findings, relatedFiles };
  }

  const recomputedFingerprint = sha256Json(passport.integrity.inputs);
  if (passport.integrity.fingerprintHash !== recomputedFingerprint) {
    findings.push(
      "Review Passport JSON integrity fingerprintHash does not match integrity inputs."
    );
  }

  const expectedInputs = buildIntegrityInputs({
    session: passport.session,
    changedFiles: passport.changedFiles,
    verification: passport.verification?.runs ?? [],
    review: {
      readiness: passport.readiness,
      proofGaps: passport.proofGaps,
      reviewFocus: passport.reviewFocus,
      reviewQueue: passport.reviewQueue,
      reviewRoutes: passport.reviewRoutes,
      trustDelta: passport.trustDelta
    },
    ...(passport.baseframe ? { baseframe: passport.baseframe } : {}),
    artifacts: passport.artifacts
  });

  if (stableStringify(expectedInputs) !== stableStringify(passport.integrity.inputs)) {
    findings.push("Review Passport JSON content does not match recorded integrity inputs.");
  }

  const runs = Array.isArray(passport.verification?.runs) ? passport.verification.runs : [];
  const actualPassed = runs.filter((run) => run.status === "passed").length;
  const actualFailed = runs.filter((run) => run.status === "failed").length;
  const actualUnresolvedFailed = getUnresolvedFailedRuns(
    runs.map((run) => ({ ...run, stdoutPath: "", stderrPath: "" }))
  ).length;
  const actualResolvedFailed = actualFailed - actualUnresolvedFailed;
  if (
    passport.verification?.passed !== actualPassed ||
    passport.verification?.failed !== actualFailed ||
    passport.verification?.unresolvedFailed !== actualUnresolvedFailed ||
    passport.verification?.resolvedFailed !== actualResolvedFailed
  ) {
    findings.push(
      `Review Passport JSON verification counts (${passport.verification?.passed} passed, ${passport.verification?.failed} failed, ${passport.verification?.unresolvedFailed} unresolved, ${passport.verification?.resolvedFailed} resolved) do not match recorded runs (${actualPassed} passed, ${actualFailed} failed, ${actualUnresolvedFailed} unresolved, ${actualResolvedFailed} resolved).`
    );
  }

  if (options.riskLevel && passport.risk?.level !== options.riskLevel) {
    findings.push(
      `Review Passport JSON risk level (${passport.risk?.level}) does not match current session risk (${options.riskLevel}).`
    );
  }

  if (options.changedFiles !== undefined) {
    const expectedChanged = normalizeSortedFileSet(options.changedFiles);
    const passportChanged = Array.isArray(passport.changedFiles)
      ? normalizeSortedFileSet(passport.changedFiles)
      : [];
    if (
      expectedChanged.length !== passportChanged.length ||
      expectedChanged.some((file, index) => file !== passportChanged[index])
    ) {
      findings.push("Review Passport JSON changedFiles do not match the current session diff.");
    }
  }

  const expectedSummary = buildPassportSummary({
    changedFiles: Array.isArray(passport.changedFiles) ? passport.changedFiles.length : 0,
    riskLevel: passport.risk?.level ?? "unknown",
    verificationPassed: passport.verification?.passed ?? 0,
    verificationFailed: passport.verification?.failed ?? 0,
    proofGaps: Array.isArray(passport.proofGaps) ? passport.proofGaps.length : 0,
    readinessLabel: passport.readiness?.label ?? "Unknown"
  });
  if (passport.summary !== expectedSummary) {
    findings.push("Review Passport JSON summary does not match passport fields.");
  }

  if (
    passport.session?.id !== options.session.id ||
    passport.session?.task !== options.session.task.title
  ) {
    findings.push("Review Passport JSON session metadata does not match active session.");
  }

  const sessionRuns = options.session.verificationRuns ?? [];
  if (runs.length !== sessionRuns.length) {
    findings.push(
      `Review Passport JSON verification run count (${runs.length}) does not match active session (${sessionRuns.length}).`
    );
  } else {
    for (let index = 0; index < runs.length; index += 1) {
      const passportRun = runs[index];
      const sessionRun = sessionRuns[index];
      if (
        !passportRun ||
        !sessionRun ||
        passportRun.command !== sessionRun.command ||
        passportRun.status !== sessionRun.status ||
        passportRun.exitCode !== sessionRun.exitCode ||
        passportRun.startedAt !== sessionRun.startedAt ||
        passportRun.finishedAt !== sessionRun.finishedAt
      ) {
        findings.push(
          `Review Passport JSON verification run #${index + 1} does not match active session.`
        );
        break;
      }
    }
  }

  if (hasMarkdown) {
    try {
      const actualMarkdown = (await readFile(paths.markdownPath, "utf8")).replaceAll("\r\n", "\n");
      const expectedMarkdown = renderReviewPassportMarkdown(passport).replaceAll("\r\n", "\n");
      if (actualMarkdown !== expectedMarkdown) {
        findings.push(
          "Review Passport Markdown was modified and does not match the Review Passport JSON."
        );
      }
    } catch (error) {
      findings.push(
        `Review Passport Markdown is unreadable: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  } else {
    findings.push(
      `Review Passport JSON exists without matching Review Passport Markdown (${paths.markdownRelativePath}).`
    );
  }

  return {
    ok: findings.length === 0,
    checked: true,
    findings,
    relatedFiles
  };
}

function hasValidReviewPassportSchema(value: unknown): value is ReviewPassportV1 {
  if (!isRecord(value)) return false;
  if (value.schemaVersion !== "1.0" || value.kind !== "agentflight-review-passport") return false;
  if (
    !isRecord(value.integrity) ||
    value.integrity.hashAlgorithm !== "sha256" ||
    !Array.isArray(value.integrity.inputs) ||
    typeof value.integrity.fingerprintHash !== "string"
  ) {
    return false;
  }
  if (
    !isRecord(value.session) ||
    typeof value.session.id !== "string" ||
    typeof value.session.task !== "string"
  ) {
    return false;
  }
  if (
    !isRecord(value.readiness) ||
    typeof value.readiness.label !== "string" ||
    typeof value.readiness.nextAction !== "string"
  ) {
    return false;
  }
  if (!isStringArray(value.changedFiles)) return false;
  if (!isRecord(value.risk) || typeof value.risk.level !== "string") return false;
  if (
    !isRecord(value.verification) ||
    typeof value.verification.passed !== "number" ||
    typeof value.verification.failed !== "number" ||
    typeof value.verification.unresolvedFailed !== "number" ||
    typeof value.verification.resolvedFailed !== "number" ||
    !Array.isArray(value.verification.runs) ||
    !value.verification.runs.every(
      (run) =>
        isRecord(run) &&
        typeof run.command === "string" &&
        (run.status === "passed" || run.status === "failed") &&
        (run.exitCode === null || typeof run.exitCode === "number") &&
        typeof run.startedAt === "string" &&
        typeof run.finishedAt === "string"
    )
  ) {
    return false;
  }
  if (
    !Array.isArray(value.proofGaps) ||
    !value.proofGaps.every(
      (gap) =>
        isRecord(gap) &&
        typeof gap.severity === "string" &&
        typeof gap.message === "string" &&
        isOptionalString(gap.suggestedCommand)
    )
  ) {
    return false;
  }
  if (
    !Array.isArray(value.reviewFocus) ||
    !value.reviewFocus.every(
      (item) =>
        isRecord(item) &&
        typeof item.path === "string" &&
        isStringArray(item.reasons) &&
        isOptionalString(item.suggestedCommand)
    )
  ) {
    return false;
  }
  if (
    !Array.isArray(value.artifacts) ||
    !value.artifacts.every(
      (artifact) =>
        isRecord(artifact) && typeof artifact.kind === "string" && typeof artifact.path === "string"
    )
  ) {
    return false;
  }
  if (value.baseframe !== undefined) {
    if (
      !isRecord(value.baseframe) ||
      typeof value.baseframe.taskId !== "string" ||
      typeof value.baseframe.readiness !== "string" ||
      typeof value.baseframe.resultPath !== "string" ||
      !Array.isArray(value.baseframe.gates) ||
      !value.baseframe.gates.every(
        (gate) =>
          isRecord(gate) && typeof gate.status === "string" && typeof gate.command === "string"
      )
    ) {
      return false;
    }
  }
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function normalizeSortedFileSet(files: string[]): string[] {
  return [
    ...new Set(
      files
        .map((file) =>
          file
            .trim()
            .replaceAll("\\", "/")
            .replace(/^(?:\.\/)+/, "")
        )
        .filter(Boolean)
    )
  ].sort((left, right) => left.localeCompare(right));
}

function md(value: string): string {
  return escapeMarkdownTextForDisplay(value);
}
