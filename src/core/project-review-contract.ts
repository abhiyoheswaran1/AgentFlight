import type {
  ProofSnapshot,
  ProjectReviewContractConfig,
  ProjectReviewContractEvaluation,
  ProjectReviewMatchedCategory,
  ProjectReviewContractRule,
  ProjectReviewContractSummary,
  ProjectReviewRequirementState,
  ProjectReviewRequirementStatus,
  ProjectReviewSatisfiedProof,
  ProofGap,
  ReviewProofStatus,
  RiskCategory,
  VerificationProofKind,
  VerificationRun
} from "../types/index.js";
import { classifyVerificationProofKind } from "./proof-kind.js";
import { compareProofSnapshotToCurrent } from "./proof-snapshot.js";

export interface EvaluateProjectReviewContractOptions {
  contract: ProjectReviewContractConfig;
  changedFiles: string[];
  verificationCommands: string[];
  proofKinds: {
    passed: Set<VerificationProofKind>;
    failed: Set<VerificationProofKind>;
  };
  verificationRuns: VerificationRun[];
  proofFreshness: {
    state: "current" | "stale" | "legacy" | "unavailable" | "none";
    staleCategories?: Array<{
      files: string[];
      proofRequired: boolean;
    }>;
  };
  currentProofSnapshot?: ProofSnapshot | undefined;
  unresolvedFailedRuns: VerificationRun[];
  filesByCategory: Map<RiskCategory, string[]>;
}

export function defaultProjectReviewContractConfig(): ProjectReviewContractConfig {
  return {
    enabled: true,
    rules: defaultProjectReviewContractRules()
  };
}

export function defaultProjectReviewContractRules(): ProjectReviewContractRule[] {
  return [
    {
      id: "missing-auth-test-proof",
      label: "Sensitive auth, payment, or security review",
      categories: ["auth", "billing/payments", "security/secrets"],
      requiredProof: ["test"],
      manualReview: [
        "Review session, permission, identity, payment, or credential boundaries manually."
      ],
      severity: "blocking",
      message: "Sensitive auth, payment, or security files changed without passing test evidence."
    },
    {
      id: "missing-database-test-proof",
      label: "Database migration review",
      categories: ["database/migrations"],
      requiredProof: ["test", "build"],
      manualReview: ["Review migration safety, data impact, and rollback assumptions manually."],
      severity: "blocking",
      message: "Database schema or migration files changed without passing test or build evidence."
    },
    {
      id: "missing-backend-proof",
      label: "Backend/API review",
      categories: ["backend/api"],
      requiredProof: ["test", "build"],
      manualReview: ["Review request handling, validation, and public API behavior manually."],
      severity: "warning",
      message: "Backend/API files changed without passing test or build evidence."
    },
    {
      id: "missing-dependency-proof",
      label: "Dependency review",
      categories: ["dependencies"],
      requiredProof: ["install", "build", "typecheck", "test"],
      manualReview: ["Review package and lockfile changes manually."],
      severity: "warning",
      message: "Dependency files changed without install, build, typecheck, or test evidence."
    },
    {
      id: "missing-config-proof",
      label: "Configuration and CI review",
      categories: ["config"],
      requiredProof: ["lint", "typecheck", "build"],
      manualReview: ["Review build, CI, and runtime configuration impact manually."],
      severity: "warning",
      message: "Config or CI files changed without lint, typecheck, or build evidence."
    },
    {
      id: "missing-frontend-build-proof",
      label: "Frontend behavior review",
      categories: ["frontend"],
      requiredProof: ["build", "test"],
      severity: "warning",
      message: "Frontend files changed without passing build or test evidence."
    },
    {
      id: "missing-source-proof",
      label: "Source behavior review",
      categories: ["source"],
      requiredProof: ["test", "typecheck", "build"],
      severity: "warning",
      message: "Source files changed without passing typecheck, test, or build evidence."
    },
    {
      id: "missing-test-suite-proof",
      label: "Test suite review",
      categories: ["tests"],
      requiredProof: ["test"],
      severity: "warning",
      message: "Test files changed without passing test evidence."
    },
    {
      id: "docs-manual-review",
      label: "Documentation review",
      categories: ["docs"],
      manualReview: ["Review documentation accuracy and scope manually."],
      severity: "info"
    },
    {
      id: "agentflight-config-manual-review",
      label: "AgentFlight config review",
      categories: ["agentflight/config"],
      manualReview: [
        "Review AgentFlight session defaults, verification commands, and changed-file filters manually."
      ],
      severity: "info"
    }
  ];
}

const allowedProofKinds = new Set<VerificationProofKind>([
  "test",
  "build",
  "typecheck",
  "lint",
  "install",
  "unknown"
]);

const allowedSeverities = new Set<NonNullable<ProjectReviewContractRule["severity"]>>([
  "info",
  "warning",
  "blocking"
]);

export function resolveProjectReviewContractConfig(
  config: ProjectReviewContractConfig | null | undefined
): ProjectReviewContractConfig {
  if (!isPlainObject(config)) return defaultProjectReviewContractConfig();
  const rawRules = Array.isArray(config.rules) ? config.rules : [];
  return {
    enabled: config.enabled !== false,
    rules: rawRules
      .map((rule, index) => normalizeProjectReviewRule(rule, index))
      .filter((rule): rule is ProjectReviewContractRule => Boolean(rule))
  };
}

export function evaluateProjectReviewContract(
  options: EvaluateProjectReviewContractOptions
): ProjectReviewContractEvaluation {
  if (!isPlainObject(options.contract) || options.contract.enabled === false) {
    return {
      enabled: false,
      requirements: [],
      summary: emptyProjectReviewContractSummary()
    };
  }

  const rawRules = Array.isArray(options.contract.rules) ? options.contract.rules : [];
  const requirements = rawRules
    .map((rule, index) => {
      const normalized = normalizeProjectReviewRule(rule, index);
      if (!normalized) return null;
      const rawRequiredProof = isPlainObject(rule) ? rule.requiredProof : undefined;
      return evaluateRule(normalized, options, rawRequiredProof);
    })
    .filter((requirement): requirement is ProjectReviewRequirementStatus => Boolean(requirement));

  return {
    enabled: true,
    requirements,
    summary: summarizeProjectReviewRequirements(requirements)
  };
}

export function projectRequirementProofGaps(
  evaluation: ProjectReviewContractEvaluation
): ProofGap[] {
  if (!evaluation.enabled) return [];
  return evaluation.requirements
    .filter((requirement) => requirement.status === "missing" || requirement.status === "stale")
    .map((requirement) => {
      const stale = requirement.status === "stale";
      const gap: ProofGap = {
        id: stale ? "stale-verification-proof" : requirement.id,
        severity: requirement.severity,
        message: stale
          ? (requirement.proofReason ?? `${requirement.label} has stale proof.`)
          : (requirement.message ??
            `${requirement.label} requires passing ${formatProofKinds(requirement.requiredProof)} proof.`),
        relatedFiles: requirement.relatedFiles
      };
      if (requirement.suggestedCommand) gap.suggestedCommand = requirement.suggestedCommand;
      return gap;
    });
}

function evaluateRule(
  rule: ProjectReviewContractRule,
  options: EvaluateProjectReviewContractOptions,
  rawRequiredProof: unknown = rule.requiredProof
): ProjectReviewRequirementStatus | null {
  const relatedFiles = relatedFilesForRule(rule, options.filesByCategory);
  if (relatedFiles.length === 0) return null;

  const requiredProofInfo = parseRequiredProof(rawRequiredProof);
  const requiredProof = requiredProofInfo.output;
  const validRequiredProof = requiredProofInfo.valid;
  const manualReview = normalizedStrings(rule.manualReview ?? []);
  const satisfiedProofRun = bestPassedProofForRequirement(
    validRequiredProof,
    relatedFiles,
    options
  );
  const proofStatus = determineRequirementProofStatus(
    requiredProofInfo,
    options,
    satisfiedProofRun
  );
  const status = determineRequirementStatus(proofStatus, manualReview);
  const matchedCategories = matchedCategoriesForRule(rule, options.filesByCategory);
  const suggestedCommand = suggestedCommandForRequirement(proofStatus, validRequiredProof, options);
  const satisfiedProof = satisfiedProofRun
    ? buildSatisfiedProof(satisfiedProofRun.kind, satisfiedProofRun.run)
    : undefined;

  return buildRequirementStatus({
    rule,
    status,
    proofStatus,
    requiredProof,
    manualReview,
    relatedFiles,
    matchedCategories,
    matchReason: formatMatchReason(matchedCategories),
    proofReason: formatProofReason({
      proofStatus,
      requiredProof: validRequiredProof.length > 0 ? validRequiredProof : requiredProof,
      invalidProofKinds: requiredProofInfo.invalid,
      malformedRequiredProof: requiredProofInfo.malformed,
      satisfiedProof,
      suggestedCommand
    }),
    satisfiedProof,
    remainingReview: remainingReviewForRequirement({
      proofStatus,
      suggestedCommand,
      manualReview
    }),
    suggestedCommand
  });
}

function buildRequirementStatus(input: {
  rule: ProjectReviewContractRule;
  status: ProjectReviewRequirementState;
  proofStatus: ReviewProofStatus;
  requiredProof: VerificationProofKind[];
  manualReview: string[];
  relatedFiles: string[];
  matchedCategories: ProjectReviewMatchedCategory[];
  matchReason: string;
  proofReason: string;
  satisfiedProof?: ProjectReviewSatisfiedProof | undefined;
  remainingReview: string[];
  suggestedCommand?: string | undefined;
}): ProjectReviewRequirementStatus {
  const requirement: ProjectReviewRequirementStatus = {
    id: input.rule.id,
    label: input.rule.label,
    status: input.status,
    proofStatus: input.proofStatus,
    severity: input.rule.severity ?? "warning",
    requiredProof: input.requiredProof,
    manualReview: input.manualReview,
    relatedFiles: input.relatedFiles,
    matchedCategories: input.matchedCategories,
    matchReason: input.matchReason,
    proofReason: input.proofReason,
    remainingReview: input.remainingReview,
    relatedProofGapIds: relatedProofGapsForRequirement(input.rule.id, input.status)
  };
  if (input.satisfiedProof) requirement.satisfiedProof = input.satisfiedProof;
  if (input.suggestedCommand) requirement.suggestedCommand = input.suggestedCommand;
  if (input.rule.message) requirement.message = input.rule.message;
  return requirement;
}

function suggestedCommandForRequirement(
  proofStatus: ReviewProofStatus,
  requiredProof: VerificationProofKind[],
  options: EvaluateProjectReviewContractOptions
): string | undefined {
  if (proofStatus === "failed") {
    return findFailedCommand(options.unresolvedFailedRuns, requiredProof);
  }

  if (proofStatus === "missing" || proofStatus === "stale") {
    return findSuggestedCommand(options.verificationCommands, requiredProof);
  }

  return undefined;
}

function relatedFilesForRule(
  rule: ProjectReviewContractRule,
  filesByCategory: Map<RiskCategory, string[]>
): string[] {
  return uniqueStrings(rule.categories.flatMap((category) => filesByCategory.get(category) ?? []));
}

function matchedCategoriesForRule(
  rule: ProjectReviewContractRule,
  filesByCategory: Map<RiskCategory, string[]>
): ProjectReviewMatchedCategory[] {
  return rule.categories
    .map((category) => ({
      category,
      files: filesByCategory.get(category) ?? []
    }))
    .filter((match) => match.files.length > 0);
}

function determineRequirementProofStatus(
  requiredProofInfo: ParsedRequiredProof,
  options: EvaluateProjectReviewContractOptions,
  satisfiedRun: PassedRequirementProof | undefined
): ReviewProofStatus {
  if (requiredProofInfo.malformed) return "unknown";
  if (requiredProofInfo.invalid.length > 0 && requiredProofInfo.valid.length === 0) {
    return "unknown";
  }
  if (requiredProofInfo.valid.length === 0) return "not_required";
  if (satisfiedRun && satisfiedRun.proofStatus !== "stale") return satisfiedRun.proofStatus;
  if (findFailedCommand(options.unresolvedFailedRuns, requiredProofInfo.valid)) return "failed";
  return satisfiedRun?.proofStatus ?? "missing";
}

function determineRequirementStatus(
  proofStatus: ReviewProofStatus,
  manualReview: string[]
): ProjectReviewRequirementState {
  if (proofStatus === "failed") return "failed";
  if (proofStatus === "stale") return "stale";
  if (proofStatus === "missing") return "missing";
  if (proofStatus === "unknown") return "unknown";
  if (manualReview.length > 0) return "needs_review";
  if (proofStatus === "not_required") return "not_required";
  return "supported";
}

function relatedProofGapsForRequirement(
  ruleId: string,
  status: ProjectReviewRequirementState
): string[] {
  if (status === "missing") return [ruleId];
  if (status === "failed") return ["failed-verification"];
  if (status === "stale") return ["stale-verification-proof"];
  return [];
}

function summarizeProjectReviewRequirements(
  requirements: ProjectReviewRequirementStatus[]
): ProjectReviewContractSummary {
  const summary = emptyProjectReviewContractSummary();
  for (const requirement of requirements) {
    summary.total += 1;
    if (requirement.manualReview.length > 0) summary.manualReview += 1;
    if (requirement.status === "supported") summary.supported += 1;
    else if (requirement.status === "needs_review") summary.needsReview += 1;
    else if (requirement.status === "missing") summary.missing += 1;
    else if (requirement.status === "failed") summary.failed += 1;
    else if (requirement.status === "stale") summary.stale += 1;
    else if (requirement.status === "not_required") summary.notRequired += 1;
    else summary.unknown += 1;
  }
  return summary;
}

function emptyProjectReviewContractSummary(): ProjectReviewContractSummary {
  return {
    total: 0,
    supported: 0,
    needsReview: 0,
    missing: 0,
    failed: 0,
    stale: 0,
    manualReview: 0,
    notRequired: 0,
    unknown: 0
  };
}

function findSuggestedCommand(
  commands: string[],
  proofKinds: VerificationProofKind[]
): string | undefined {
  for (const proofKind of proofKinds) {
    const command = commands.find(
      (candidate) => classifyVerificationProofKind(candidate) === proofKind
    );
    if (command) return command;
  }
  return undefined;
}

function findFailedCommand(
  runs: VerificationRun[],
  proofKinds: VerificationProofKind[]
): string | undefined {
  return runs.find((run) => proofKinds.includes(classifyVerificationProofKind(run.command)))
    ?.command;
}

interface PassedRequirementProof {
  kind: VerificationProofKind;
  run: VerificationRun;
  proofStatus: Extract<ReviewProofStatus, "current" | "stale" | "covered">;
}

function bestPassedProofForRequirement(
  proofKinds: VerificationProofKind[],
  relatedFiles: string[],
  options: EvaluateProjectReviewContractOptions
): PassedRequirementProof | undefined {
  const unresolvedFailedKinds = new Set(
    options.unresolvedFailedRuns.map((run) => classifyVerificationProofKind(run.command))
  );
  let best: (PassedRequirementProof & { index: number }) | undefined;

  options.verificationRuns.forEach((run, index) => {
    if (run.status !== "passed") return;

    const kind = classifyVerificationProofKind(run.command);
    if (!proofKinds.includes(kind)) return;
    if (unresolvedFailedKinds.has(kind)) return;

    const proofStatus = proofFreshnessForRequirementRun(run, relatedFiles, options);
    if (
      !best ||
      proofStatusRank(proofStatus) > proofStatusRank(best.proofStatus) ||
      (proofStatusRank(proofStatus) === proofStatusRank(best.proofStatus) && index > best.index)
    ) {
      best = { kind, run, proofStatus, index };
    }
  });

  if (!best) return undefined;
  return {
    kind: best.kind,
    run: best.run,
    proofStatus: best.proofStatus
  };
}

function proofStatusRank(
  proofStatus: Extract<ReviewProofStatus, "current" | "stale" | "covered">
): number {
  switch (proofStatus) {
    case "current":
      return 3;
    case "covered":
      return 2;
    case "stale":
      return 1;
  }
}

function buildSatisfiedProof(
  kind: VerificationProofKind,
  run: VerificationRun
): ProjectReviewSatisfiedProof {
  const satisfiedProof: ProjectReviewSatisfiedProof = {
    kind,
    command: run.command
  };
  if (run.finishedAt) satisfiedProof.finishedAt = run.finishedAt;
  return satisfiedProof;
}

function proofFreshnessForRequirementRun(
  run: VerificationRun,
  relatedFiles: string[],
  options: Pick<EvaluateProjectReviewContractOptions, "currentProofSnapshot">
): "current" | "stale" | "covered" {
  if (!run.proofSnapshot) return "covered";
  if (
    run.proofSnapshot.source !== "git_status" ||
    !options.currentProofSnapshot ||
    options.currentProofSnapshot.source !== "git_status"
  ) {
    return "covered";
  }

  const comparison = compareProofSnapshotToCurrent(run.proofSnapshot, options.currentProofSnapshot);
  if (comparison.current) return "current";

  const staleFiles = new Set(comparison.staleFiles);
  return relatedFiles.some((file) => staleFiles.has(file)) ? "stale" : "current";
}

function formatMatchReason(matches: ProjectReviewMatchedCategory[]): string {
  return `Matched ${formatMatchedCategorySeries(matches)}`;
}

function formatMatchedCategorySeries(matches: ProjectReviewMatchedCategory[]): string {
  const parts = matches.map(
    (match) => `${match.category} changes: ${formatMatchedFiles(match.files)}`
  );
  if (parts.length === 0) return "configured review rule";
  if (parts.length === 1) return parts[0]!;
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}

function formatMatchedFiles(files: string[]): string {
  if (files.length <= 3) return files.join(", ");
  return `${files.length} files`;
}

function formatProofReason(input: {
  proofStatus: ReviewProofStatus;
  requiredProof: VerificationProofKind[];
  invalidProofKinds?: string[] | undefined;
  malformedRequiredProof?: boolean | undefined;
  satisfiedProof?: ProjectReviewSatisfiedProof | undefined;
  suggestedCommand?: string | undefined;
}): string {
  if (input.proofStatus === "not_required") return "No automated proof required.";
  if (input.proofStatus === "unknown") {
    if (input.malformedRequiredProof) {
      return "Required proof configuration is invalid; expected valid proof kinds.";
    }
    if (input.invalidProofKinds && input.invalidProofKinds.length > 0) {
      return `Unrecognized required proof kind(s): ${input.invalidProofKinds.join(", ")}.`;
    }
    return "Proof status: unknown.";
  }
  if (input.proofStatus === "missing") {
    return `No passing ${formatProofKinds(input.requiredProof)} proof recorded.`;
  }
  if (input.proofStatus === "failed") {
    const proof = input.suggestedCommand
      ? `${formatProofKinds(input.requiredProof)} proof failed: ${input.suggestedCommand}`
      : `${formatProofKinds(input.requiredProof)} proof failed`;
    return capitalizeFirst(proof);
  }
  if (input.proofStatus === "stale") {
    const kind = input.satisfiedProof?.kind ?? formatProofKinds(input.requiredProof);
    return `${capitalizeFirst(kind)} proof is stale; files changed after proof was captured.`;
  }
  if (input.satisfiedProof) {
    return `Satisfied by ${input.proofStatus} ${input.satisfiedProof.kind} proof: ${input.satisfiedProof.command}`;
  }
  return `Proof status: ${input.proofStatus}.`;
}

function remainingReviewForRequirement(input: {
  proofStatus: ReviewProofStatus;
  suggestedCommand?: string | undefined;
  manualReview: string[];
}): string[] {
  const remaining: string[] = [];
  if (input.proofStatus === "missing" && input.suggestedCommand) {
    remaining.push(`Run agentflight verify -- ${input.suggestedCommand}.`);
  } else if (input.proofStatus === "stale" && input.suggestedCommand) {
    remaining.push(`Rerun agentflight verify -- ${input.suggestedCommand}.`);
  } else if (input.proofStatus === "failed" && input.suggestedCommand) {
    remaining.push(`Fix failed proof and rerun agentflight verify -- ${input.suggestedCommand}.`);
  }
  remaining.push(...input.manualReview);
  return remaining;
}

interface ParsedRequiredProof {
  output: VerificationProofKind[];
  valid: VerificationProofKind[];
  invalid: string[];
  malformed: boolean;
}

function normalizeProjectReviewRule(
  rule: unknown,
  index: number
): ProjectReviewContractRule | null {
  if (!isPlainObject(rule)) return null;
  if (!Array.isArray(rule.categories)) return null;

  const categories = normalizedStrings(rule.categories) as RiskCategory[];
  if (categories.length === 0) return null;

  const id =
    typeof rule.id === "string" && rule.id.trim().length > 0 ? rule.id.trim() : `rule-${index + 1}`;
  const label =
    typeof rule.label === "string" && rule.label.trim().length > 0
      ? rule.label.trim()
      : `Review rule ${index + 1}`;
  const severity =
    typeof rule.severity === "string" &&
    allowedSeverities.has(rule.severity as NonNullable<ProjectReviewContractRule["severity"]>)
      ? (rule.severity as NonNullable<ProjectReviewContractRule["severity"]>)
      : "warning";

  const normalized: ProjectReviewContractRule = {
    id,
    label,
    categories,
    severity
  };

  if (rule.requiredProof !== undefined) {
    normalized.requiredProof = normalizeRequiredProofConfig(rule.requiredProof);
  }

  const manualReview = normalizeManualReview(rule.manualReview);
  if (manualReview.length > 0) normalized.manualReview = manualReview;

  if (typeof rule.message === "string" && rule.message.trim().length > 0) {
    normalized.message = rule.message.trim();
  }

  return normalized;
}

function normalizeRequiredProofConfig(raw: unknown): VerificationProofKind[] {
  if (Array.isArray(raw)) {
    if (raw.length === 0) return [];
    const values = normalizedStrings(raw);
    return values.length > 0 ? (values as VerificationProofKind[]) : ["unknown"];
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed ? [trimmed as VerificationProofKind] : ["unknown"];
  }
  return ["unknown"];
}

function parseRequiredProof(raw: unknown): ParsedRequiredProof {
  if (raw === undefined) {
    return { output: [], valid: [], invalid: [], malformed: false };
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { output: ["unknown"], valid: [], invalid: [], malformed: true };
    }
    if (allowedProofKinds.has(trimmed as VerificationProofKind) && trimmed !== "unknown") {
      const kind = trimmed as VerificationProofKind;
      return { output: [kind], valid: [kind], invalid: [], malformed: false };
    }
    return {
      output: [trimmed as VerificationProofKind],
      valid: [],
      invalid: [trimmed],
      malformed: false
    };
  }
  if (!Array.isArray(raw)) {
    return { output: ["unknown"], valid: [], invalid: [], malformed: true };
  }
  if (raw.length === 0) {
    return { output: [], valid: [], invalid: [], malformed: false };
  }

  const valid: VerificationProofKind[] = [];
  const invalid: string[] = [];
  let hasMalformedItem = false;

  for (const item of raw) {
    if (typeof item !== "string") {
      hasMalformedItem = true;
      continue;
    }
    const trimmed = item.trim();
    if (!trimmed) {
      hasMalformedItem = true;
      continue;
    }
    if (allowedProofKinds.has(trimmed as VerificationProofKind) && trimmed !== "unknown") {
      valid.push(trimmed as VerificationProofKind);
    } else {
      invalid.push(trimmed);
    }
  }

  const uniqueValid = uniqueStrings(valid) as VerificationProofKind[];
  const uniqueInvalid = uniqueStrings(invalid);
  const output = [...uniqueValid, ...uniqueInvalid] as VerificationProofKind[];

  if (output.length === 0) {
    return { output: ["unknown"], valid: [], invalid: [], malformed: hasMalformedItem };
  }
  return { output, valid: uniqueValid, invalid: uniqueInvalid, malformed: false };
}

function normalizeManualReview(raw: unknown): string[] {
  if (Array.isArray(raw)) return normalizedStrings(raw);
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed ? [trimmed] : [];
  }
  return [];
}

function normalizedStrings(values: unknown[]): string[] {
  if (!Array.isArray(values)) return [];
  return uniqueStrings(
    values
      .filter((value): value is string => typeof value === "string")
      .map((value) => value.trim())
      .filter(Boolean)
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function formatProofKinds(kinds: VerificationProofKind[]): string {
  if (kinds.length === 0) return "manual-review";
  if (kinds.length === 1) return kinds[0]!;
  if (kinds.length === 2) return `${kinds[0]} or ${kinds[1]}`;
  return `${kinds.slice(0, -1).join(", ")}, or ${kinds[kinds.length - 1]}`;
}

function capitalizeFirst(value: string): string {
  return value ? `${value[0]!.toUpperCase()}${value.slice(1)}` : value;
}
