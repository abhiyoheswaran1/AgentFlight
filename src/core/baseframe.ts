import { lstat, readFile, readlink, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { filterBuiltInRuntimePaths } from "./changed-files.js";
import { pathExists, readJsonFile, withFileLock, writeJsonFileSafe } from "./fs-safe.js";
import { escapeMarkdownTextForDisplay } from "./output.js";
import { compareProofSnapshotToCurrent, hashProofFingerprintRows } from "./proof-snapshot.js";
import { categorizeFile } from "./risk.js";
import { getSessionEvents, getVerificationRuns } from "./session.js";
import { getUnresolvedFailedRuns, normalizeCommandString } from "./verification-runs.js";
import type {
  AgentFlightResultV1,
  AgentFlightSession,
  AgentLoopKitTaskContractV1,
  BaseframeIntegrationContext,
  GateEvidenceStatus,
  ProjScanAssessmentV1,
  ProofSnapshot,
  ScopeDriftFinding,
  SessionEvent,
  VerificationRun
} from "../types/index.js";

export interface LoadBaseframeIntegrationContextOptions {
  repoRoot: string;
  taskPath: string;
  projscanPath?: string | undefined;
  taskId?: string | undefined;
}

export interface CreateAgentFlightResultOptions {
  repoRoot: string;
  session: AgentFlightSession;
  changedFiles: string[];
  currentProofSnapshot?: ProofSnapshot | undefined;
  now?: Date | undefined;
  artifacts?: AgentFlightResultV1["artifacts"] | undefined;
  write?: boolean | undefined;
}

export interface MatchVerificationGateInput {
  gates: Array<{
    id: string;
    command: string;
    reason: string;
    required: boolean;
    status?: "pending" | "passed" | "failed" | "skipped" | undefined;
  }>;
  runs: VerificationRun[];
  events?: SessionEvent[] | undefined;
}

export interface DetectScopeDriftInput {
  changedFiles: string[];
  allowedPaths: string[];
  excludedPaths: string[];
}

export interface UpdateBaseframeWorkflowManifestOptions {
  repoRoot: string;
  taskId: string;
  resultPath: string;
  version: string;
  intent?: string | undefined;
  now?: Date | undefined;
}

export interface BaseframeLoadedContracts {
  context: BaseframeIntegrationContext;
  task: AgentLoopKitTaskContractV1;
  assessment: ProjScanAssessmentV1;
}

export async function loadBaseframeIntegrationContext(
  options: LoadBaseframeIntegrationContextOptions
): Promise<BaseframeIntegrationContext> {
  return (await loadBaseframeContracts(options)).context;
}

export async function loadBaseframeContracts(
  options: LoadBaseframeIntegrationContextOptions
): Promise<BaseframeLoadedContracts> {
  const taskPath = await resolveSafeLocalPath(options.repoRoot, options.taskPath);
  const task = validateAgentLoopKitTaskContract(await readJsonFile<unknown>(taskPath.absolute));
  if (options.taskId && options.taskId !== task.taskId) {
    throw new Error(
      `Baseframe task ID mismatch: requested "${options.taskId}" does not match AgentLoopKit "${task.taskId}".`
    );
  }

  const assessmentInputPath = options.projscanPath ?? task.sourceAssessment.path;
  const assessmentPath = await resolveSafeLocalPath(options.repoRoot, assessmentInputPath);
  const assessment = validateProjScanAssessment(
    await readJsonFile<unknown>(assessmentPath.absolute)
  );
  validateLinkedContracts(task, assessment);

  return {
    task,
    assessment,
    context: buildBaseframeIntegrationContext({
      task,
      assessment,
      taskPath: taskPath.relative,
      assessmentPath: assessmentPath.relative
    })
  };
}

export async function buildAgentFlightResult(
  options: CreateAgentFlightResultOptions
): Promise<AgentFlightResultV1> {
  const context = options.session.baseframeIntegration;
  if (!context) {
    throw new Error(
      "No Baseframe integration context is recorded on the current AgentFlight session."
    );
  }

  const task = context.agentloopkitTaskPath
    ? validateAgentLoopKitTaskContract(
        await readJsonFile<unknown>(
          (await resolveSafeLocalPath(options.repoRoot, context.agentloopkitTaskPath)).absolute
        )
      )
    : buildTaskFallbackFromContext(context);
  const assessment = context.projscanAssessmentPath
    ? validateProjScanAssessment(
        await readJsonFile<unknown>(
          (await resolveSafeLocalPath(options.repoRoot, context.projscanAssessmentPath)).absolute
        )
      )
    : undefined;
  if (assessment) validateLinkedContracts(task, assessment);

  const changedFiles = uniqueSorted(
    filterBaseframeSuiteEvidencePaths(
      filterBuiltInRuntimePaths(options.changedFiles.map(normalizeChangedPath)),
      context.expectedScope.excludedPaths
    )
  );
  const scopeDrift = detectScopeDrift({
    changedFiles,
    allowedPaths: context.expectedScope.allowedPaths,
    excludedPaths: context.expectedScope.excludedPaths
  });
  const runs = getVerificationRuns(options.session);
  const gates = matchVerificationGates({
    gates: task.verificationGates,
    runs,
    events: getSessionEvents(options.session)
  });
  const staleGates = detectStalePassedGates({
    gates,
    runs,
    currentProofSnapshot: options.currentProofSnapshot,
    excludedPaths: context.expectedScope.excludedPaths
  });
  const incompleteVerification = detectIncompleteVerificationAttempts(options.session);
  const verification = buildResultVerification(runs, incompleteVerification);
  const proofGaps = buildBaseframeProofGaps({
    assessment,
    task,
    scopeDrift,
    gates,
    staleGates,
    session: options.session,
    incompleteVerification
  });
  const reviewFocus = buildUnifiedReviewFocus({
    changedFiles,
    imported: context.importedReviewFocus
  });
  const readiness = determineBaseframeReadiness({
    assessment,
    task,
    scopeDrift,
    gates,
    staleGates,
    proofGaps,
    session: options.session,
    incompleteVerification
  });
  const version = await readAgentFlightVersion();
  const resultPath = baseframeResultPath(options.repoRoot, context.taskId);
  const existingArtifacts = await readExistingResultArtifacts(resultPath, context.taskId);
  return {
    schemaVersion: "1.0",
    kind: "agentflight-result",
    producer: {
      name: "agentflight",
      version
    },
    taskId: context.taskId,
    generatedAt: (options.now ?? new Date()).toISOString(),
    source: buildResultSource(context),
    readiness,
    summary: summarizeBaseframeResult({
      assessment,
      task,
      changedFiles,
      scopeDrift,
      gates,
      readiness
    }),
    changedFiles,
    scopeDrift: scopeDrift.map((finding) => ({
      path: finding.path,
      reason: finding.reason
    })),
    verification,
    gates: gates.map((gate) => ({
      gateId: gate.gateId,
      command: gate.command,
      status: gate.status,
      ...(gate.matchingVerificationRunId
        ? { verificationRunId: gate.matchingVerificationRunId }
        : {})
    })),
    proofGaps,
    reviewFocus,
    artifacts: uniqueArtifacts([...existingArtifacts, ...(options.artifacts ?? [])])
  };
}

export async function createAgentFlightResult(
  options: CreateAgentFlightResultOptions
): Promise<AgentFlightResultV1> {
  const context = options.session.baseframeIntegration;
  if (!context || options.write === false) {
    return buildAgentFlightResult(options);
  }
  const resultPath = baseframeResultPath(options.repoRoot, context.taskId);
  return withFileLock(`${resultPath}.lock`, async () => {
    const result = await buildAgentFlightResult(options);
    await writeJsonFileSafe(resultPath, result, { overwrite: true });
    return result;
  });
}

export function detectScopeDrift(input: DetectScopeDriftInput): ScopeDriftFinding[] {
  const changedFiles = uniqueSorted(
    filterBuiltInRuntimePaths(input.changedFiles.map(normalizeChangedPath))
  );
  const allowedPatterns = normalizePatternList(input.allowedPaths);
  const excludedPatterns = normalizePatternList(input.excludedPaths);
  const hasAllowedScope = allowedPatterns.length > 0;
  const findings: ScopeDriftFinding[] = [];

  for (const file of changedFiles) {
    if (matchesAnyPattern(file, excludedPatterns)) {
      findings.push({
        path: file,
        reason: "inside-excluded-scope",
        severity: "blocking"
      });
      continue;
    }

    if (isBaseframeSuiteEvidenceFile(file)) {
      continue;
    }

    if (hasAllowedScope && !matchesAnyPattern(file, allowedPatterns)) {
      findings.push({
        path: file,
        reason: "outside-allowed-scope",
        severity: "warning"
      });
      continue;
    }

    if (!hasAllowedScope) {
      findings.push({
        path: file,
        reason: "unclassified",
        severity: "warning"
      });
    }
  }

  return findings;
}

export function matchVerificationGates(input: MatchVerificationGateInput): GateEvidenceStatus[] {
  const incompleteAttempts = detectIncompleteAttempts(input.events ?? [], input.runs);

  return input.gates.map((gate) => {
    if (!gate.required || gate.status === "skipped") {
      return {
        gateId: gate.id,
        command: gate.command,
        status: "skipped"
      };
    }

    const matchingRuns = input.runs
      .map((run, index) => ({ run, index }))
      .filter(({ run }) => commandsMatch(gate.command, run.command));
    const latest = matchingRuns.at(-1);
    const hasNewerIncompleteAttempt = incompleteAttempts.some(
      (attempt) =>
        commandsMatch(gate.command, attempt.command) &&
        (!latest || !timestampAtOrAfter(latest.run.finishedAt, attempt.startedAt))
    );
    if (hasNewerIncompleteAttempt) {
      return {
        gateId: gate.id,
        command: gate.command,
        status: "incomplete"
      };
    }

    if (latest) {
      return {
        gateId: gate.id,
        command: gate.command,
        status: latest.run.status,
        matchingVerificationRunId: latest.run.id ?? `verification-${latest.index + 1}`
      };
    }

    return {
      gateId: gate.id,
      command: gate.command,
      status: "missing"
    };
  });
}

export async function updateBaseframeWorkflowManifest(
  options: UpdateBaseframeWorkflowManifestOptions
): Promise<void> {
  assertSafeTaskId(options.taskId);
  const resultPath = normalizeRepoRelativePath(options.resultPath);
  const manifestPath = join(options.repoRoot, ".baseframe", "agent-workflow.json");
  await withFileLock(`${manifestPath}.lock`, async () => {
    const nowIso = (options.now ?? new Date()).toISOString();
    const rawExisting = (await pathExists(manifestPath))
      ? await readJsonFile<unknown>(manifestPath).catch(() => ({}))
      : {};
    const existing = isPlainObject(rawExisting) ? rawExisting : {};
    const existingTaskId =
      typeof existing.taskId === "string" && existing.taskId.trim().length > 0
        ? existing.taskId
        : undefined;
    const preserveExisting = !existingTaskId || existingTaskId === options.taskId;
    const preservedFields = preserveExisting ? omitLegacyAgentFlightKey(existing) : {};
    const existingTools =
      preserveExisting && isPlainObject(existing.tools) ? { ...existing.tools } : {};
    const existingIntent =
      preserveExisting && typeof existing.intent === "string" && existing.intent.trim().length > 0
        ? existing.intent
        : undefined;
    const existingCreatedAt =
      preserveExisting &&
      typeof existing.createdAt === "string" &&
      existing.createdAt.trim().length > 0
        ? existing.createdAt
        : undefined;
    const fallbackIntent =
      typeof options.intent === "string" && options.intent.trim().length > 0
        ? options.intent
        : options.taskId;

    const next = {
      ...preservedFields,
      schemaVersion: "1.0",
      taskId: options.taskId,
      intent: existingIntent ?? fallbackIntent,
      createdAt: existingCreatedAt ?? nowIso,
      updatedAt: nowIso,
      tools: {
        ...existingTools,
        agentflight: {
          status: "completed",
          resultPath,
          version: options.version
        }
      }
    };
    await writeJsonFileSafe(manifestPath, next, { overwrite: true });
  });
}

export function baseframeResultRelativePath(taskId: string): string {
  assertSafeTaskId(taskId);
  return `.baseframe/evidence/${taskId}/agentflight-result.json`;
}

export function baseframeResultPath(repoRoot: string, taskId: string): string {
  return join(repoRoot, baseframeResultRelativePath(taskId));
}

export function formatAgentLoopKitReconciliationCommand(
  taskId: string,
  resultPath: string
): string {
  return `agentloopkit check-gates \\
  --baseframe-task-id ${taskId} \\
  --from-agentflight ${resultPath}`;
}

function buildBaseframeIntegrationContext(input: {
  task: AgentLoopKitTaskContractV1;
  assessment: ProjScanAssessmentV1;
  taskPath: string;
  assessmentPath: string;
}): BaseframeIntegrationContext {
  return {
    schemaVersion: "1.0",
    taskId: input.task.taskId,
    projscanAssessmentPath: input.assessmentPath,
    agentloopkitTaskPath: input.taskPath,
    expectedScope: {
      allowedPaths: [...input.task.scope.allowedPaths],
      excludedPaths: [...input.task.scope.excludedPaths]
    },
    requiredVerification: input.task.verificationGates.map((gate) => ({
      id: gate.id,
      command: gate.command,
      reason: gate.reason,
      required: gate.required
    })),
    importedReviewFocus: [
      ...input.assessment.reviewFocus.map((item) => ({
        path: item.path,
        priority: item.priority,
        reasons: [...item.reasons],
        source: "projscan" as const
      })),
      ...input.task.scope.reviewFirst.map((item) => ({
        path: item.path,
        priority: "high" as const,
        reasons: [...item.reasons],
        source: "agentloopkit" as const
      }))
    ]
  };
}

function validateLinkedContracts(
  task: AgentLoopKitTaskContractV1,
  assessment: ProjScanAssessmentV1
): void {
  if (task.taskId !== assessment.taskId) {
    throw new Error(
      `Baseframe task ID mismatch: AgentLoopKit "${task.taskId}" does not match ProjScan "${assessment.taskId}".`
    );
  }

  if (normalizeText(task.intent) !== normalizeText(assessment.intent)) {
    throw new Error(
      `Baseframe intent mismatch: AgentLoopKit "${task.intent}" does not match ProjScan "${assessment.intent}".`
    );
  }
}

function validateProjScanAssessment(value: unknown): ProjScanAssessmentV1 {
  const object = expectObject(value, "ProjScan assessment");
  expectLiteral(object.schemaVersion, "1.0", "ProjScan assessment", "schemaVersion");
  expectLiteral(object.kind, "projscan-assessment", "ProjScan assessment", "kind");
  expectProducer(object.producer, "projscan", "ProjScan assessment");
  expectString(object.taskId, "ProjScan assessment", "taskId");
  assertSafeTaskId(object.taskId as string);
  expectString(object.intent, "ProjScan assessment", "intent");
  expectString(object.generatedAt, "ProjScan assessment", "generatedAt");
  expectEnum(
    object.verdict,
    ["proceed", "caution", "block", "unknown"],
    "ProjScan assessment",
    "verdict"
  );
  expectString(object.summary, "ProjScan assessment", "summary");
  const repository = expectObject(object.repository, "ProjScan assessment repository");
  expectString(repository.root, "ProjScan assessment repository", "root");
  expectArray(object.impactedAreas, "ProjScan assessment", "impactedAreas");
  const reviewFocus = expectArray(object.reviewFocus, "ProjScan assessment", "reviewFocus");
  const risks = expectArray(object.risks, "ProjScan assessment", "risks");
  expectArray(object.suggestedChecks, "ProjScan assessment", "suggestedChecks");
  const reviewFocusPaths = reviewFocus.map((item) => {
    const focus = expectObject(item, "ProjScan reviewFocus");
    expectString(focus.path, "ProjScan reviewFocus", "path");
    expectEnum(focus.priority, ["high", "medium", "low"], "ProjScan reviewFocus", "priority");
    expectStringArray(focus.reasons, "ProjScan reviewFocus", "reasons");
    return focus.path as string;
  });
  validatePathList(reviewFocusPaths, "ProjScan reviewFocus");
  for (const item of risks) {
    const risk = expectObject(item, "ProjScan risk");
    expectString(risk.id, "ProjScan risk", "id");
    expectEnum(risk.severity, ["info", "warning", "blocking"], "ProjScan risk", "severity");
    expectString(risk.category, "ProjScan risk", "category");
    expectString(risk.message, "ProjScan risk", "message");
    if (risk.files !== undefined) {
      expectStringArray(risk.files, "ProjScan risk", "files");
      validatePathList(risk.files as string[], "ProjScan risk.files");
    }
    if (risk.suggestedAction !== undefined) {
      expectString(risk.suggestedAction, "ProjScan risk", "suggestedAction");
    }
  }
  validateArtifactPaths(object.artifacts, "ProjScan artifacts");
  return value as ProjScanAssessmentV1;
}

function validateAgentLoopKitTaskContract(value: unknown): AgentLoopKitTaskContractV1 {
  const object = expectObject(value, "AgentLoopKit task contract");
  expectLiteral(object.schemaVersion, "1.0", "AgentLoopKit task contract", "schemaVersion");
  expectLiteral(object.kind, "agentloopkit-task", "AgentLoopKit task contract", "kind");
  expectProducer(object.producer, "agentloopkit", "AgentLoopKit task contract");
  expectString(object.taskId, "AgentLoopKit task contract", "taskId");
  assertSafeTaskId(object.taskId as string);
  expectString(object.intent, "AgentLoopKit task contract", "intent");
  expectString(object.title, "AgentLoopKit task contract", "title");
  expectString(object.createdAt, "AgentLoopKit task contract", "createdAt");
  const sourceAssessment = expectObject(object.sourceAssessment, "AgentLoopKit sourceAssessment");
  expectString(sourceAssessment.path, "AgentLoopKit sourceAssessment", "path");
  expectString(
    sourceAssessment.producerVersion,
    "AgentLoopKit sourceAssessment",
    "producerVersion"
  );
  expectEnum(
    sourceAssessment.verdict,
    ["proceed", "caution", "block", "unknown"],
    "AgentLoopKit sourceAssessment",
    "verdict"
  );
  const scope = expectObject(object.scope, "AgentLoopKit scope");
  expectStringArray(scope.allowedPaths, "AgentLoopKit scope", "allowedPaths");
  expectStringArray(scope.excludedPaths, "AgentLoopKit scope", "excludedPaths");
  const reviewFirst = expectArray(scope.reviewFirst, "AgentLoopKit scope", "reviewFirst");
  const reviewFirstPaths = reviewFirst.map((item) => {
    const entry = expectObject(item, "AgentLoopKit scope.reviewFirst");
    expectString(entry.path, "AgentLoopKit scope.reviewFirst", "path");
    expectStringArray(entry.reasons, "AgentLoopKit scope.reviewFirst", "reasons");
    return entry.path as string;
  });
  const acceptanceCriteria = expectArray(
    object.acceptanceCriteria,
    "AgentLoopKit task contract",
    "acceptanceCriteria"
  );
  for (const item of acceptanceCriteria) {
    const criterion = expectObject(item, "AgentLoopKit acceptanceCriterion");
    expectString(criterion.id, "AgentLoopKit acceptanceCriterion", "id");
    expectString(criterion.text, "AgentLoopKit acceptanceCriterion", "text");
    expectEnum(
      criterion.status,
      ["pending", "satisfied", "failed", "unknown"],
      "AgentLoopKit acceptanceCriterion",
      "status"
    );
  }
  const verificationGates = expectArray(
    object.verificationGates,
    "AgentLoopKit task contract",
    "verificationGates"
  );
  for (const item of verificationGates) {
    const gate = expectObject(item, "AgentLoopKit verificationGate");
    expectString(gate.id, "AgentLoopKit verificationGate", "id");
    expectString(gate.command, "AgentLoopKit verificationGate", "command");
    expectString(gate.reason, "AgentLoopKit verificationGate", "reason");
    expectBoolean(gate.required, "AgentLoopKit verificationGate", "required");
    expectEnum(
      gate.status,
      ["pending", "passed", "failed", "skipped"],
      "AgentLoopKit verificationGate",
      "status"
    );
  }
  const risks = expectArray(object.risks, "AgentLoopKit task contract", "risks");
  for (const item of risks) {
    const risk = expectObject(item, "AgentLoopKit risk");
    expectString(risk.id, "AgentLoopKit risk", "id");
    expectEnum(risk.severity, ["info", "warning", "blocking"], "AgentLoopKit risk", "severity");
    expectString(risk.message, "AgentLoopKit risk", "message");
    if (risk.files !== undefined) {
      expectStringArray(risk.files, "AgentLoopKit risk", "files");
      validatePathList(risk.files as string[], "AgentLoopKit risk.files");
    }
  }
  expectEnum(
    object.status,
    ["draft", "active", "blocked", "complete"],
    "AgentLoopKit task contract",
    "status"
  );
  validatePathList([sourceAssessment.path as string], "AgentLoopKit sourceAssessment.path");
  validatePathList(scope.allowedPaths as string[], "AgentLoopKit scope.allowedPaths");
  validatePathList(scope.excludedPaths as string[], "AgentLoopKit scope.excludedPaths");
  validatePathList(reviewFirstPaths, "AgentLoopKit scope.reviewFirst");
  return value as AgentLoopKitTaskContractV1;
}

function buildTaskFallbackFromContext(
  context: BaseframeIntegrationContext
): AgentLoopKitTaskContractV1 {
  return {
    schemaVersion: "1.0",
    kind: "agentloopkit-task",
    producer: { name: "agentloopkit", version: "unknown" },
    taskId: context.taskId,
    intent: "",
    title: context.taskId,
    createdAt: "",
    sourceAssessment: {
      path: context.projscanAssessmentPath ?? "",
      producerVersion: "unknown",
      verdict: "unknown"
    },
    scope: {
      allowedPaths: context.expectedScope.allowedPaths,
      reviewFirst: context.importedReviewFocus
        .filter((item) => item.source === "agentloopkit")
        .map((item) => ({ path: item.path, reasons: item.reasons })),
      excludedPaths: context.expectedScope.excludedPaths
    },
    acceptanceCriteria: [],
    verificationGates: context.requiredVerification.map((gate) => ({
      ...gate,
      status: "pending" as const
    })),
    risks: [],
    status: "active"
  };
}

function buildResultSource(context: BaseframeIntegrationContext): AgentFlightResultV1["source"] {
  return {
    ...(context.projscanAssessmentPath
      ? { projscanAssessmentPath: context.projscanAssessmentPath }
      : {}),
    ...(context.agentloopkitTaskPath ? { agentloopkitTaskPath: context.agentloopkitTaskPath } : {})
  };
}

function buildResultVerification(
  runs: VerificationRun[],
  incomplete: IncompleteVerificationAttempt[]
): AgentFlightResultV1["verification"] {
  return [
    ...runs.map((run) => ({
      command: run.command,
      status: run.status,
      ...(typeof run.exitCode === "number" ? { exitCode: run.exitCode } : {})
    })),
    ...incomplete.map((attempt) => ({
      command: attempt.command,
      status: "incomplete" as const
    }))
  ];
}

interface StaleGateFinding {
  gate: GateEvidenceStatus;
  staleFiles: string[];
}

function detectStalePassedGates(input: {
  gates: GateEvidenceStatus[];
  runs: VerificationRun[];
  currentProofSnapshot?: ProofSnapshot | undefined;
  excludedPaths?: string[] | undefined;
}): StaleGateFinding[] {
  if (!input.currentProofSnapshot || input.currentProofSnapshot.source !== "git_status") {
    return [];
  }

  const excludedPatterns = normalizePatternList(input.excludedPaths ?? []);
  const currentProofSnapshot = stripUnexcludedSuiteEvidenceFromProofSnapshot(
    input.currentProofSnapshot,
    excludedPatterns
  );
  const findings: StaleGateFinding[] = [];
  for (const gate of input.gates) {
    if (gate.status !== "passed") continue;
    const matchedRun = findRunForGate(gate, input.runs);
    if (!matchedRun?.proofSnapshot || matchedRun.proofSnapshot.source !== "git_status") continue;

    const comparison = compareProofSnapshotToCurrent(
      stripUnexcludedSuiteEvidenceFromProofSnapshot(matchedRun.proofSnapshot, excludedPatterns),
      currentProofSnapshot
    );
    if (!comparison.current) {
      findings.push({
        gate,
        staleFiles: comparison.staleFiles
      });
    }
  }
  return findings;
}

function stripUnexcludedSuiteEvidenceFromProofSnapshot(
  snapshot: ProofSnapshot,
  excludedPatterns: string[]
): ProofSnapshot {
  const shouldKeep = (filePath: string) => {
    const normalized = normalizeChangedPath(filePath);
    return (
      !isBaseframeSuiteEvidenceFile(normalized) ||
      matchesAnyPattern(normalized, excludedPatterns)
    );
  };
  if (
    snapshot.files.every((file) => shouldKeep(file.path)) &&
    snapshot.changedFiles.every(shouldKeep)
  ) {
    return snapshot;
  }
  if (
    typeof snapshot.fingerprintHash === "string" &&
    /^[a-f0-9]{64}$/i.test(snapshot.fingerprintHash) &&
    snapshot.fingerprintHash !== hashProofFingerprintRows(snapshot.files)
  ) {
    return snapshot;
  }
  const files = snapshot.files.filter((file) => shouldKeep(file.path));
  const changedFiles = snapshot.changedFiles.filter(shouldKeep);
  return {
    ...snapshot,
    changedFiles,
    files,
    fingerprintHash: hashProofFingerprintRows(files)
  };
}

function findRunForGate(
  gate: GateEvidenceStatus,
  runs: VerificationRun[]
): VerificationRun | undefined {
  if (gate.matchingVerificationRunId) {
    const byId = runs.find(
      (run, index) => (run.id ?? `verification-${index + 1}`) === gate.matchingVerificationRunId
    );
    if (byId) return byId;
  }
  return [...runs].reverse().find((run) => commandsMatch(gate.command, run.command));
}

function buildBaseframeProofGaps(input: {
  assessment?: ProjScanAssessmentV1 | undefined;
  task: AgentLoopKitTaskContractV1;
  scopeDrift: ScopeDriftFinding[];
  gates: GateEvidenceStatus[];
  staleGates: StaleGateFinding[];
  session: AgentFlightSession;
  incompleteVerification: IncompleteVerificationAttempt[];
}): AgentFlightResultV1["proofGaps"] {
  const gaps: AgentFlightResultV1["proofGaps"] = [];
  const assessment = input.assessment;
  if (assessment?.verdict === "block") {
    gaps.push({
      severity: "blocking",
      message: `ProjScan blocked this task: ${assessment.summary}`
    });
  } else if (assessment?.verdict === "caution") {
    gaps.push({
      severity: "warning",
      message: `ProjScan caution: ${assessment.summary}`
    });
  }
  for (const risk of assessment?.risks ?? []) {
    if (risk.severity === "blocking") {
      gaps.push({
        severity: "blocking",
        message: `ProjScan blocking finding ${risk.id}: ${risk.message}`,
        ...(risk.suggestedAction ? { suggestedCommand: risk.suggestedAction } : {}),
        ...(risk.files ? { relatedFiles: risk.files } : {})
      });
    }
  }

  for (const risk of input.task.risks) {
    if (risk.severity === "blocking") {
      gaps.push({
        severity: "blocking",
        message: `AgentLoopKit blocking risk ${risk.id}: ${risk.message}`,
        ...(risk.files ? { relatedFiles: risk.files } : {})
      });
    }
  }

  for (const criterion of input.task.acceptanceCriteria) {
    if (criterion.status === "pending" || criterion.status === "unknown") {
      gaps.push({
        severity: "warning",
        message: `Acceptance criterion "${criterion.text}" is still ${criterion.status}.`
      });
    }
    if (criterion.status === "failed") {
      gaps.push({
        severity: "blocking",
        message: `Acceptance criterion failed: ${criterion.text}`
      });
    }
  }

  for (const drift of input.scopeDrift) {
    gaps.push({
      severity: drift.severity,
      message:
        drift.reason === "inside-excluded-scope"
          ? `Excluded path changed: ${drift.path}`
          : drift.reason === "outside-allowed-scope"
            ? `File changed outside declared scope: ${drift.path}`
            : `Changed file was not classified by task scope: ${drift.path}`,
      relatedFiles: [drift.path]
    });
  }

  for (const gate of input.gates) {
    if (gate.status === "failed") {
      gaps.push({
        severity: "blocking",
        message: `Required verification gate failed: ${gate.command}`,
        suggestedCommand: gate.command
      });
    }
    if (gate.status === "incomplete") {
      gaps.push({
        severity: "blocking",
        message: `Required verification gate is incomplete: ${gate.command}`,
        suggestedCommand: gate.command
      });
    }
    if (gate.status === "missing") {
      gaps.push({
        severity: "blocking",
        message: `Required verification gate is missing: ${gate.command}`,
        suggestedCommand: gate.command
      });
    }
  }

  for (const stale of input.staleGates) {
    gaps.push({
      severity: "blocking",
      message: `Required verification gate proof is stale: ${stale.gate.command}`,
      suggestedCommand: stale.gate.command,
      relatedFiles: stale.staleFiles
    });
  }

  for (const run of getUnresolvedFailedRuns(getVerificationRuns(input.session))) {
    gaps.push({
      severity: "blocking",
      message: `AgentFlight verification failed: ${run.command}`,
      suggestedCommand: run.command
    });
  }

  for (const attempt of input.incompleteVerification) {
    gaps.push({
      severity: "blocking",
      message: `AgentFlight verification is incomplete: ${attempt.command}`,
      suggestedCommand: attempt.command
    });
  }

  return dedupeProofGaps(gaps);
}

function determineBaseframeReadiness(input: {
  assessment?: ProjScanAssessmentV1 | undefined;
  task: AgentLoopKitTaskContractV1;
  scopeDrift: ScopeDriftFinding[];
  gates: GateEvidenceStatus[];
  staleGates: StaleGateFinding[];
  proofGaps: AgentFlightResultV1["proofGaps"];
  session: AgentFlightSession;
  incompleteVerification: IncompleteVerificationAttempt[];
}): AgentFlightResultV1["readiness"] {
  if (input.gates.some((gate) => gate.status === "failed")) return "blocked_by_failed_verification";
  if (getUnresolvedFailedRuns(getVerificationRuns(input.session)).length > 0) {
    return "blocked_by_failed_verification";
  }
  if (
    input.gates.some((gate) => gate.status === "incomplete") ||
    input.incompleteVerification.length > 0
  ) {
    return "blocked_by_failed_verification";
  }
  if (input.gates.some((gate) => gate.status === "missing") || input.staleGates.length > 0) {
    return "needs_verification";
  }
  if (
    input.assessment?.verdict === "block" ||
    input.assessment?.risks.some((risk) => risk.severity === "blocking") ||
    input.task.risks.some((risk) => risk.severity === "blocking") ||
    input.scopeDrift.some((finding) => finding.severity === "blocking") ||
    input.task.acceptanceCriteria.some((criterion) => criterion.status === "failed")
  ) {
    return "not_ready_for_review";
  }
  if (input.scopeDrift.some((finding) => finding.reason === "outside-allowed-scope")) {
    return "not_ready_for_review";
  }
  if (input.proofGaps.some((gap) => gap.severity === "blocking")) return "not_ready_for_review";
  return "ready_for_review";
}

export function isBaseframeSuiteEvidenceFile(file: string): boolean {
  const normalized = normalizeChangedPath(file);
  if (!normalized || normalized.split("/").includes("..")) return false;
  if (normalized === ".baseframe/agent-workflow.json") return true;
  return /^\.baseframe\/evidence\/[^/]+\/.+$/.test(normalized);
}

export function filterBaseframeSuiteEvidencePaths(
  files: string[],
  excludedPaths: string[] = []
): string[] {
  const excludedPatterns = normalizePatternList(excludedPaths);
  return files.filter((file) => {
    const normalized = normalizeChangedPath(file);
    return (
      !isBaseframeSuiteEvidenceFile(normalized) ||
      matchesAnyPattern(normalized, excludedPatterns)
    );
  });
}

function buildUnifiedReviewFocus(input: {
  changedFiles: string[];
  imported: BaseframeIntegrationContext["importedReviewFocus"];
}): AgentFlightResultV1["reviewFocus"] {
  const indexed = new Map<string, AgentFlightResultV1["reviewFocus"][number]>();
  for (const item of input.imported) {
    mergeReviewFocus(indexed, {
      path: item.path,
      priority: item.priority,
      reasons: item.reasons,
      sources: [item.source]
    });
  }
  for (const file of input.changedFiles) {
    mergeReviewFocus(indexed, {
      path: file,
      priority: priorityForChangedFile(file),
      reasons: [`changed ${categorizeFile(file)} file`],
      sources: ["agentflight"]
    });
  }
  return [...indexed.values()].sort(compareReviewFocus);
}

function mergeReviewFocus(
  indexed: Map<string, AgentFlightResultV1["reviewFocus"][number]>,
  item: AgentFlightResultV1["reviewFocus"][number]
): void {
  const key = normalizeChangedPath(item.path);
  const current = indexed.get(key);
  if (!current) {
    indexed.set(key, {
      path: key,
      priority: item.priority,
      reasons: uniqueSorted(item.reasons),
      sources: uniqueSourceList(item.sources)
    });
    return;
  }
  indexed.set(key, {
    path: current.path,
    priority: highestPriority(current.priority, item.priority),
    reasons: uniqueSorted([...current.reasons, ...item.reasons]),
    sources: uniqueSourceList([...current.sources, ...item.sources])
  });
}

function compareReviewFocus(
  left: AgentFlightResultV1["reviewFocus"][number],
  right: AgentFlightResultV1["reviewFocus"][number]
): number {
  return (
    priorityScore(right.priority) - priorityScore(left.priority) ||
    left.path.localeCompare(right.path)
  );
}

function priorityForChangedFile(file: string): "high" | "medium" | "low" {
  const category = categorizeFile(file);
  if (
    category === "auth" ||
    category === "security/secrets" ||
    category === "billing/payments" ||
    category === "database/migrations" ||
    category === "config"
  ) {
    return "high";
  }
  if (category === "docs" || category === "tests") return "low";
  return "medium";
}

function highestPriority(
  left: "high" | "medium" | "low",
  right: "high" | "medium" | "low"
): "high" | "medium" | "low" {
  return priorityScore(left) >= priorityScore(right) ? left : right;
}

function priorityScore(priority: "high" | "medium" | "low"): number {
  if (priority === "high") return 3;
  if (priority === "medium") return 2;
  return 1;
}

function uniqueSourceList(
  sources: Array<"projscan" | "agentloopkit" | "agentflight">
): Array<"projscan" | "agentloopkit" | "agentflight"> {
  const order: Array<"projscan" | "agentloopkit" | "agentflight"> = [
    "projscan",
    "agentloopkit",
    "agentflight"
  ];
  const set = new Set(sources);
  return order.filter((source) => set.has(source));
}

function summarizeBaseframeResult(input: {
  assessment?: ProjScanAssessmentV1 | undefined;
  task: AgentLoopKitTaskContractV1;
  changedFiles: string[];
  scopeDrift: ScopeDriftFinding[];
  gates: GateEvidenceStatus[];
  readiness: AgentFlightResultV1["readiness"];
}): string {
  const requiredGates = input.task.verificationGates.filter((gate) => gate.required).length;
  const pendingAcceptance = input.task.acceptanceCriteria.filter(
    (criterion) => criterion.status === "pending"
  ).length;
  const missingGates = input.gates.filter((gate) => gate.status === "missing").length;
  const failedGates = input.gates.filter((gate) => gate.status === "failed").length;
  return [
    `Readiness: ${input.readiness}.`,
    input.assessment ? `Repository assessment: ${input.assessment.verdict}.` : "",
    `Task contract: ${requiredGates} required verification gates.`,
    pendingAcceptance > 0 ? `${pendingAcceptance} acceptance criterion still pending.` : "",
    `Execution: ${input.changedFiles.length} files changed.`,
    input.scopeDrift.length > 0 ? `${input.scopeDrift.length} scope drift finding(s).` : "",
    missingGates > 0 ? `${missingGates} required gate(s) missing.` : "",
    failedGates > 0 ? `${failedGates} required gate(s) failed.` : ""
  ]
    .filter(Boolean)
    .join(" ");
}

function uniqueArtifacts(
  artifacts: AgentFlightResultV1["artifacts"]
): AgentFlightResultV1["artifacts"] {
  const seen = new Set<string>();
  return artifacts
    .map((artifact) => ({ ...artifact, path: normalizeRepoRelativePath(artifact.path) }))
    .filter((artifact) => {
      const key = `${artifact.kind}:${artifact.path}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

interface IncompleteVerificationAttempt {
  command: string;
  startedAt: string;
}

function detectIncompleteVerificationAttempts(
  session: AgentFlightSession
): IncompleteVerificationAttempt[] {
  return detectIncompleteAttempts(getSessionEvents(session), getVerificationRuns(session));
}

function detectIncompleteAttempts(
  events: SessionEvent[],
  runs: VerificationRun[]
): IncompleteVerificationAttempt[] {
  const completed = new Map<string, string>();
  for (const event of events) {
    if (event.type !== "verification_passed" && event.type !== "verification_failed") continue;
    const command = normalizeCommandString(readEventCommand(event) ?? "");
    if (!command) continue;
    recordLatestCompletion(completed, command, event.timestamp);
  }
  for (const run of runs) {
    recordLatestCompletion(completed, normalizeCommandString(run.command), run.finishedAt);
  }

  return events
    .filter((event) => event.type === "verification_started")
    .map((event) => ({
      command: readEventCommand(event) ?? "unknown verification command",
      startedAt: event.timestamp
    }))
    .filter((attempt) => {
      const completedAt = completed.get(normalizeCommandString(attempt.command));
      return !completedAt || !timestampAtOrAfter(completedAt, attempt.startedAt);
    });
}

function recordLatestCompletion(
  index: Map<string, string>,
  command: string,
  timestamp: string
): void {
  const previous = index.get(command);
  if (!previous || timestampAtOrAfter(timestamp, previous)) index.set(command, timestamp);
}

function timestampAtOrAfter(candidate: string, reference: string): boolean {
  const candidateTime = Date.parse(candidate);
  const referenceTime = Date.parse(reference);
  if (Number.isNaN(candidateTime) || Number.isNaN(referenceTime)) return candidate >= reference;
  return candidateTime >= referenceTime;
}

function readEventCommand(event: SessionEvent): string | null {
  const command = event.metadata?.command;
  return typeof command === "string" && command.trim().length > 0 ? command : null;
}

function commandsMatch(expected: string, actual: string): boolean {
  return expected === actual || normalizeCommandString(expected) === normalizeCommandString(actual);
}

function normalizePatternList(patterns: string[]): string[] {
  return uniqueSorted(
    patterns.map(normalizePattern).filter((pattern): pattern is string => Boolean(pattern))
  );
}

async function readExistingResultArtifacts(
  resultPath: string,
  taskId: string
): Promise<AgentFlightResultV1["artifacts"]> {
  if (!(await pathExists(resultPath))) return [];
  try {
    const raw = await readJsonFile<unknown>(resultPath);
    if (!isPlainObject(raw) || raw.taskId !== taskId || !Array.isArray(raw.artifacts)) {
      return [];
    }
    const validKinds = new Set(["report", "replay", "resume", "log"]);
    const artifacts: AgentFlightResultV1["artifacts"] = [];
    for (const item of raw.artifacts) {
      if (!isPlainObject(item)) continue;
      if (typeof item.kind !== "string" || !validKinds.has(item.kind)) continue;
      if (typeof item.path !== "string" || item.path.trim().length === 0) continue;
      try {
        artifacts.push({
          kind: item.kind as AgentFlightResultV1["artifacts"][number]["kind"],
          path: normalizeRepoRelativePath(item.path)
        });
      } catch {
        continue;
      }
    }
    return artifacts;
  } catch {
    return [];
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function omitLegacyAgentFlightKey(record: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...record };
  delete rest.agentflight;
  return rest;
}

function hasUnsafeRelativePath(path: string): boolean {
  return (
    !path ||
    path === ".." ||
    path.startsWith("../") ||
    path.split("/").includes("..") ||
    isAbsolute(path) ||
    /^[A-Za-z]:\//.test(path)
  );
}

function normalizePattern(pattern: string): string | null {
  if (pattern.includes("\0")) return null;
  const raw = pattern.trim().replaceAll("\\", "/");
  if (hasUnsafeRelativePath(raw)) return null;
  const normalized = normalizeChangedPath(raw);
  if (hasUnsafeRelativePath(normalized)) return null;
  return normalized;
}

function matchesAnyPattern(file: string, patterns: string[]): boolean {
  return patterns.some((pattern) => matchesPattern(file, pattern));
}

function matchesPattern(fileInput: string, pattern: string): boolean {
  const file = normalizeChangedPath(fileInput);
  if (!file) return false;
  if (pattern === ".") return true;
  if (pattern.endsWith("/**") && !pattern.slice(0, -3).includes("*")) {
    const prefix = pattern.slice(0, -3);
    return file === prefix || file.startsWith(`${prefix}/`);
  }
  if (pattern.endsWith("/")) {
    if (!pattern.includes("*")) return file.startsWith(pattern);
    const dirPrefix = pattern.slice(0, -1);
    if (dirPrefix.length === 0) return file.startsWith("/");
    return globToRegExp(`${dirPrefix}/**`).test(file);
  }
  if (!pattern.includes("*")) return file === pattern || file.startsWith(`${pattern}/`);
  return globToRegExp(pattern).test(file);
}

function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        if (pattern[index + 2] === "/") {
          source += "(?:.*/)?";
          index += 2;
        } else {
          source += ".*";
          index += 1;
        }
      } else {
        source += "[^/]*";
      }
      continue;
    }
    source += escapeRegExp(char);
  }
  return new RegExp(`${source}$`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[\\^$+?.()|[\]{}]/g, "\\$&");
}

async function resolveSafeLocalPath(
  repoRoot: string,
  inputPath: string
): Promise<{ absolute: string; relative: string }> {
  const normalizedInput = normalizeRepoRelativePath(inputPath);
  const repo = resolve(repoRoot);
  const absolute = resolve(repo, normalizedInput);
  const relativePath = relative(repo, absolute);
  if (relativePath !== "" && (relativePath.startsWith("..") || isAbsolute(relativePath))) {
    throw new Error(`Unsafe Baseframe path: ${inputPath}`);
  }

  const realRepo = await realpath(repo);
  const realTarget = await resolveExistingRealPath(absolute);
  if (realTarget === null) {
    await assertNotEscapingDanglingSymlink(realRepo, absolute, inputPath);
    return { absolute, relative: relativePath.split(sep).join("/") };
  }

  const realRelative = relative(realRepo, realTarget);
  if (realRelative === "" || (!realRelative.startsWith("..") && !isAbsolute(realRelative))) {
    return { absolute: realTarget, relative: relativePath.split(sep).join("/") };
  }
  throw new Error(`Unsafe Baseframe path: ${inputPath}`);
}

async function resolveExistingRealPath(target: string): Promise<string | null> {
  try {
    return await realpath(target);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return null;
    throw error;
  }
}

async function assertNotEscapingDanglingSymlink(
  realRepo: string,
  absolute: string,
  inputPath: string
): Promise<void> {
  let linkTarget: string | null = null;
  try {
    const linkStats = await lstat(absolute);
    if (linkStats.isSymbolicLink()) {
      linkTarget = await readlink(absolute);
    }
  } catch {
    return;
  }
  if (linkTarget === null) return;
  const resolvedLinkTarget = resolve(dirname(absolute), linkTarget);
  const linkRel = relative(realRepo, resolvedLinkTarget);
  if (linkRel !== "" && (linkRel.startsWith("..") || isAbsolute(linkRel))) {
    throw new Error(`Unsafe Baseframe path: ${inputPath}`);
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}

function normalizeRepoRelativePath(path: string): string {
  if (path.includes("\0")) throw new Error(`Unsafe Baseframe path: ${path}`);
  const raw = path.trim().replaceAll("\\", "/");
  if (hasUnsafeRelativePath(raw)) {
    throw new Error(`Unsafe Baseframe path: ${path}`);
  }
  const normalized = normalizeChangedPath(raw);
  if (hasUnsafeRelativePath(normalized)) {
    throw new Error(`Unsafe Baseframe path: ${path}`);
  }
  return normalized;
}

function normalizeChangedPath(path: string): string {
  let normalized = path.trim().replaceAll("\\", "/").replace(/\/+/g, "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized.replace(/\/\.(?=\/|$)/g, "");
}

function validatePathList(paths: string[], label: string): void {
  for (const path of paths) {
    if (typeof path !== "string") throw new Error(`Invalid ${label}: expected path strings.`);
    if (normalizePattern(path) === null) {
      throw new Error(`Unsafe Baseframe path in ${label}: ${path}`);
    }
  }
}

function validateArtifactPaths(value: unknown, label: string): void {
  if (value === undefined) return;
  const artifacts = expectArray(value, "ProjScan assessment", "artifacts");
  for (const artifact of artifacts) {
    const item = expectObject(artifact, label);
    expectString(item.path, label, "path");
    normalizeRepoRelativePath(item.path as string);
  }
}

function expectProducer(value: unknown, name: string, label: string): void {
  const producer = expectObject(value, `${label} producer`);
  expectLiteral(producer.name, name, label, "producer.name");
  expectString(producer.version, label, "producer.version");
}

function expectObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Invalid ${label}: expected object.`);
  }
  return value as Record<string, unknown>;
}

function expectArray(value: unknown, label: string, field: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`Invalid ${label}: expected ${field} array.`);
  return value;
}

function expectStringArray(value: unknown, label: string, field: string): void {
  const array = expectArray(value, label, field);
  for (const item of array) {
    if (typeof item !== "string") {
      throw new Error(`Invalid ${label}: expected ${field} to contain strings.`);
    }
  }
}

function expectString(value: unknown, label: string, field: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid ${label}: expected ${field} string.`);
  }
}

function expectBoolean(value: unknown, label: string, field: string): void {
  if (typeof value !== "boolean") {
    throw new Error(`Invalid ${label}: expected ${field} boolean.`);
  }
}

function expectLiteral(value: unknown, expected: string, label: string, field: string): void {
  if (value !== expected) {
    throw new Error(`Invalid ${label}: expected ${field} "${expected}".`);
  }
}

function expectEnum(
  value: unknown,
  allowed: readonly string[],
  label: string,
  field: string
): void {
  if (typeof value !== "string" || !allowed.includes(value)) {
    throw new Error(`Invalid ${label}: expected ${field} to be one of ${allowed.join(", ")}.`);
  }
}

function assertSafeTaskId(taskId: string): void {
  if (!/^[A-Za-z0-9._-]+$/.test(taskId) || taskId === "." || taskId === "..") {
    throw new Error(`Unsafe Baseframe task ID: ${taskId}`);
  }
}

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values.map(normalizeChangedPath).filter(Boolean))].sort((left, right) =>
    left.localeCompare(right)
  );
}

function dedupeProofGaps(gaps: AgentFlightResultV1["proofGaps"]): AgentFlightResultV1["proofGaps"] {
  const seen = new Set<string>();
  return gaps.filter((gap) => {
    const key = [
      gap.severity,
      gap.message,
      gap.suggestedCommand ?? "",
      gap.relatedFiles?.join("|") ?? ""
    ].join("::");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function readAgentFlightVersion(): Promise<string> {
  const packagePath = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
  try {
    const packageJson = JSON.parse(await readFile(packagePath, "utf8")) as { version?: unknown };
    return typeof packageJson.version === "string" ? packageJson.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function formatBaseframeResultForDisplay(result: AgentFlightResultV1): string {
  const assessment = result.proofGaps.find((gap) => gap.message.startsWith("ProjScan"));
  const gates = result.gates.map((gate) => `${gate.status.toUpperCase()} ${gate.command}`);
  const nextGate = result.gates.find(
    (gate) => gate.status === "missing" || gate.status === "failed" || gate.status === "incomplete"
  );
  const drift = result.scopeDrift.length
    ? result.scopeDrift.map((finding) => `- ${finding.path}: ${finding.reason}`).join("\n")
    : "- No scope drift detected.";
  return `Repository Assessment
${assessment ? assessment.message : "No blocking repository assessment finding."}

Task Contract
${result.gates.length} verification gates imported.

Scope Adherence
${drift}

Verification Gates
${gates.length ? gates.map((line) => `- ${line}`).join("\n") : "- No gates imported."}

Review Focus
${result.reviewFocus.length ? result.reviewFocus.map((item) => `- ${item.path}: ${item.reasons.join("; ")}`).join("\n") : "- No review focus imported."}

Proof Gaps
${result.proofGaps.length ? result.proofGaps.map((gap) => `- ${gap.severity}: ${gap.message}`).join("\n") : "- No proof gaps."}

Readiness
${result.readiness}

Next Action
${nextGate ? `Run or fix ${nextGate.command}.` : "Hand off for review."}`;
}

export function formatBaseframeResultForMarkdown(
  result: AgentFlightResultV1,
  options?: { headingPrefix?: "##" | "###" | undefined }
): string {
  const heading = options?.headingPrefix ?? "##";
  const md = (value: string) => escapeMarkdownTextForDisplay(value);
  const assessment = result.proofGaps.find((gap) => gap.message.startsWith("ProjScan"));
  const nextGate = result.gates.find(
    (gate) => gate.status === "missing" || gate.status === "failed" || gate.status === "incomplete"
  );
  const drift = result.scopeDrift.length
    ? result.scopeDrift.map((finding) => `- ${md(finding.path)}: ${md(finding.reason)}`).join("\n")
    : "- No scope drift detected.";
  const gates = result.gates.length
    ? result.gates
        .map((gate) => `- ${md(gate.status.toUpperCase())} ${md(gate.command)}`)
        .join("\n")
    : "- No gates imported.";
  const reviewFocus = result.reviewFocus.length
    ? result.reviewFocus
        .map((item) => `- ${md(item.path)}: ${md(item.reasons.join("; "))}`)
        .join("\n")
    : "- No review focus imported.";
  const proofGaps = result.proofGaps.length
    ? result.proofGaps.map((gap) => `- ${md(gap.severity)}: ${md(gap.message)}`).join("\n")
    : "- No proof gaps.";

  return [
    `${heading} Repository Assessment\n${assessment ? md(assessment.message) : "No blocking repository assessment finding."}`,
    `${heading} Task Contract\n${result.gates.length} verification gates imported.`,
    `${heading} Scope Adherence\n${drift}`,
    `${heading} Verification Gates\n${gates}`,
    `${heading} Review Focus\n${reviewFocus}`,
    `${heading} Proof Gaps\n${proofGaps}`,
    `${heading} Readiness\n${md(result.readiness)}`,
    `${heading} Next Action\n${nextGate ? `Run or fix ${md(nextGate.command)}.` : "Hand off for review."}`
  ].join("\n\n");
}
