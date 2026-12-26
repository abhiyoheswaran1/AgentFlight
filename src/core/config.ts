import { basename } from "node:path";
import {
  ensureDir,
  pathExists,
  readJsonFile,
  writeJsonFileSafe,
  writeTextFileSafe
} from "./fs-safe.js";
import { resolveAgentFlightPaths } from "./paths.js";
import { defaultProjectReviewContractConfig } from "./project-review-contract.js";
import { readPackageJson } from "./project.js";
import { detectVerificationCommands } from "./verification.js";
import type { AgentFlightConfig, AgentFlightPaths } from "../types/index.js";

const runtimeGitignore = [
  "/sessions/",
  "/evidence/",
  "/current/*",
  "!/current/session.json",
  "/reports/*",
  "!/reports/*-review-passport.json",
  "!/reports/*-review-passport.md",
  ""
].join("\n");

export interface CreateDefaultConfigOptions {
  repoRoot: string;
  now?: Date | undefined;
  verificationCommands?: string[] | undefined;
}

export interface InitAgentFlightOptions {
  repoRoot: string;
  now?: Date | undefined;
}

export interface InitAgentFlightResult {
  paths: AgentFlightPaths;
  config: AgentFlightConfig;
  created: string[];
  skipped: string[];
  detectedVerificationCommands: string[];
  detections: {
    agentloopkit: boolean;
    projscan: boolean;
  };
}

export function createDefaultConfig(options: CreateDefaultConfigOptions): AgentFlightConfig {
  const now = options.now ?? new Date();

  return {
    version: 1,
    projectName: basename(options.repoRoot),
    createdAt: now.toISOString(),
    engines: {
      projscan: {
        enabled: true,
        mode: "npx"
      },
      agentloopkit: {
        enabled: true,
        mode: "npx"
      }
    },
    verification: {
      commands: options.verificationCommands ?? [],
      profiles: {}
    },
    changedFileFilters: {
      ignore: []
    },
    projectReviewContract: defaultProjectReviewContractConfig(),
    privacy: {
      localOnly: true,
      telemetry: false
    }
  };
}

export interface ConfigValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

const allowedTopLevelKeys = new Set([
  "version",
  "projectName",
  "createdAt",
  "engines",
  "verification",
  "changedFileFilters",
  "projectReviewContract",
  "privacy"
]);
const allowedEngineNames = new Set(["projscan", "agentloopkit"]);
const allowedEngineKeys = new Set(["enabled", "mode"]);
const allowedEngineModes = new Set(["npx", "local"]);
const allowedVerificationKeys = new Set(["commands", "profiles"]);
const allowedChangedFileFilterKeys = new Set(["ignore"]);
const allowedProjectReviewContractKeys = new Set(["enabled", "rules"]);
const allowedProjectReviewRuleKeys = new Set([
  "id",
  "label",
  "categories",
  "requiredProof",
  "manualReview",
  "severity",
  "message"
]);
const allowedProofKinds = new Set(["test", "build", "typecheck", "lint", "install", "unknown"]);
const allowedSeverities = new Set(["info", "warning", "blocking"]);
const allowedPrivacyKeys = new Set(["localOnly", "telemetry"]);

export function validateAgentFlightConfig(value: unknown): ConfigValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!isPlainObject(value)) {
    return {
      valid: false,
      errors: ["Expected a JSON object."],
      warnings
    };
  }

  warnUnknownKeys(value, allowedTopLevelKeys, "", warnings);

  if (value.version !== 1) {
    errors.push("version must be 1.");
  }

  if (value.projectName !== undefined && typeof value.projectName !== "string") {
    errors.push("projectName must be a string.");
  }

  if (value.createdAt !== undefined && typeof value.createdAt !== "string") {
    errors.push("createdAt must be a string.");
  }

  if (value.engines !== undefined) {
    validateEnginesSection(value.engines, errors, warnings);
  }

  if (value.verification !== undefined) {
    validateVerificationSection(value.verification, errors, warnings);
  }

  if (value.changedFileFilters !== undefined) {
    validateChangedFileFiltersSection(value.changedFileFilters, errors, warnings);
  }

  if (value.projectReviewContract !== undefined) {
    validateProjectReviewContractSection(value.projectReviewContract, errors, warnings);
  }

  if (value.privacy !== undefined) {
    validatePrivacySection(value.privacy, errors, warnings);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings
  };
}

function validateEnginesSection(value: unknown, errors: string[], warnings: string[]): void {
  if (!isPlainObject(value)) {
    errors.push("engines must be an object.");
    return;
  }

  warnUnknownKeys(value, allowedEngineNames, "engines.", warnings);

  for (const engineName of allowedEngineNames) {
    const engine = value[engineName];
    if (engine === undefined) continue;
    const prefix = `engines.${engineName}`;
    if (!isPlainObject(engine)) {
      errors.push(`${prefix} must be an object.`);
      continue;
    }

    warnUnknownKeys(engine, allowedEngineKeys, `${prefix}.`, warnings);

    if (engine.enabled !== undefined && typeof engine.enabled !== "boolean") {
      errors.push(`${prefix}.enabled must be a boolean.`);
    }
    if (
      engine.mode !== undefined &&
      (typeof engine.mode !== "string" || !allowedEngineModes.has(engine.mode))
    ) {
      errors.push(`${prefix}.mode must be "npx" or "local".`);
    }
  }
}

function validateVerificationSection(value: unknown, errors: string[], warnings: string[]): void {
  if (!isPlainObject(value)) {
    errors.push("verification must be an object.");
    return;
  }

  warnUnknownKeys(value, allowedVerificationKeys, "verification.", warnings);

  if (value.commands !== undefined && !isStringArray(value.commands)) {
    errors.push("verification.commands must be an array of strings.");
  }

  if (value.profiles !== undefined) {
    if (!isPlainObject(value.profiles)) {
      errors.push(
        "verification.profiles must be an object mapping profile names to string arrays."
      );
    } else {
      for (const [profileName, commands] of Object.entries(value.profiles)) {
        if (!isStringArray(commands)) {
          errors.push(`verification.profiles.${profileName} must be an array of strings.`);
        }
      }
    }
  }
}

function validateChangedFileFiltersSection(
  value: unknown,
  errors: string[],
  warnings: string[]
): void {
  if (!isPlainObject(value)) {
    errors.push("changedFileFilters must be an object.");
    return;
  }

  warnUnknownKeys(value, allowedChangedFileFilterKeys, "changedFileFilters.", warnings);

  if (value.ignore !== undefined && !isStringArray(value.ignore)) {
    errors.push("changedFileFilters.ignore must be an array of strings.");
  }
}

function validateProjectReviewContractSection(
  value: unknown,
  errors: string[],
  warnings: string[]
): void {
  if (!isPlainObject(value)) {
    errors.push("projectReviewContract must be an object.");
    return;
  }

  warnUnknownKeys(value, allowedProjectReviewContractKeys, "projectReviewContract.", warnings);

  if (value.enabled !== undefined && typeof value.enabled !== "boolean") {
    errors.push("projectReviewContract.enabled must be a boolean.");
  }

  if (value.rules === undefined) return;
  if (!Array.isArray(value.rules)) {
    errors.push("projectReviewContract.rules must be an array.");
    return;
  }

  value.rules.forEach((rule, index) => {
    validateProjectReviewRule(rule, index, errors, warnings);
  });
}

function validateProjectReviewRule(
  rule: unknown,
  index: number,
  errors: string[],
  warnings: string[]
): void {
  const prefix = `projectReviewContract.rules[${index}]`;
  if (!isPlainObject(rule)) {
    errors.push(`${prefix} must be an object.`);
    return;
  }

  warnUnknownKeys(rule, allowedProjectReviewRuleKeys, `${prefix}.`, warnings);

  if (typeof rule.id !== "string" || rule.id.trim().length === 0) {
    errors.push(`${prefix}.id must be a non-empty string.`);
  }
  if (typeof rule.label !== "string" || rule.label.trim().length === 0) {
    errors.push(`${prefix}.label must be a non-empty string.`);
  }
  if (!isStringArray(rule.categories)) {
    errors.push(`${prefix}.categories must be an array of strings.`);
  }
  if (rule.requiredProof !== undefined) {
    if (
      !Array.isArray(rule.requiredProof) ||
      !rule.requiredProof.every((item) => typeof item === "string" && allowedProofKinds.has(item))
    ) {
      errors.push(
        `${prefix}.requiredProof must be an array of valid proof kinds (test, build, typecheck, lint, install, unknown).`
      );
    }
  }
  if (rule.manualReview !== undefined && !isStringArray(rule.manualReview)) {
    errors.push(`${prefix}.manualReview must be an array of strings.`);
  }
  if (
    rule.severity !== undefined &&
    (typeof rule.severity !== "string" || !allowedSeverities.has(rule.severity))
  ) {
    errors.push(`${prefix}.severity must be "info", "warning", or "blocking".`);
  }
  if (rule.message !== undefined && typeof rule.message !== "string") {
    errors.push(`${prefix}.message must be a string.`);
  }
}

function validatePrivacySection(value: unknown, errors: string[], warnings: string[]): void {
  if (!isPlainObject(value)) {
    errors.push("privacy must be an object.");
    return;
  }

  warnUnknownKeys(value, allowedPrivacyKeys, "privacy.", warnings);

  if (value.localOnly !== undefined && value.localOnly !== true) {
    errors.push("privacy.localOnly must be true.");
  }
  if (value.telemetry !== undefined && value.telemetry !== false) {
    errors.push("privacy.telemetry must be false.");
  }
}

function warnUnknownKeys(
  record: Record<string, unknown>,
  allowedKeys: Set<string>,
  prefix: string,
  warnings: string[]
): void {
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      warnings.push(`Unknown config key "${prefix}${key}".`);
    }
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

async function readExistingConfig(configPath: string): Promise<AgentFlightConfig> {
  let raw: unknown;
  try {
    raw = await readJsonFile<unknown>(configPath);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Existing .agentflight/config.json could not be parsed and was left untouched: ${detail}`,
      { cause: error }
    );
  }

  if (!isPlainObject(raw)) {
    throw new Error(
      "Existing .agentflight/config.json is invalid (expected a JSON object) and was left untouched."
    );
  }

  return raw as unknown as AgentFlightConfig;
}

export async function initAgentFlight(
  options: InitAgentFlightOptions
): Promise<InitAgentFlightResult> {
  const paths = resolveAgentFlightPaths(options.repoRoot);
  const created: string[] = [];
  const skipped: string[] = [];

  await ensureDir(paths.root);
  await ensureDir(paths.sessions);
  await ensureDir(paths.reports);
  await ensureDir(paths.evidence);
  await ensureDir(paths.current);

  const runtimeIgnoreWrite = await writeTextFileSafe(`${paths.root}/.gitignore`, runtimeGitignore);
  if (runtimeIgnoreWrite.status === "created") created.push(runtimeIgnoreWrite.path);
  if (runtimeIgnoreWrite.status === "skipped") skipped.push(runtimeIgnoreWrite.path);

  const verificationCommands = detectVerificationCommands(await readPackageJson(options.repoRoot));
  const defaultConfig = createDefaultConfig({
    repoRoot: options.repoRoot,
    now: options.now,
    verificationCommands
  });
  const configWrite = await writeJsonFileSafe(paths.config, defaultConfig);
  if (configWrite.status === "created") created.push(configWrite.path);
  if (configWrite.status === "skipped") skipped.push(configWrite.path);

  const config =
    configWrite.status === "skipped" ? await readExistingConfig(paths.config) : defaultConfig;

  return {
    paths,
    config,
    created,
    skipped,
    detectedVerificationCommands: verificationCommands,
    detections: {
      agentloopkit: await pathExists(`${options.repoRoot}/.agentloop`),
      projscan: await pathExists(`${options.repoRoot}/.projscanrc.json`)
    }
  };
}

export async function loadConfig(repoRoot: string): Promise<AgentFlightConfig | null> {
  const paths = resolveAgentFlightPaths(repoRoot);
  if (!(await pathExists(paths.config))) return null;

  let raw: unknown;
  try {
    raw = await readJsonFile<unknown>(paths.config);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in .agentflight/config.json: ${detail}`, { cause: error });
  }

  const validation = validateAgentFlightConfig(raw);
  if (!validation.valid) {
    throw new Error(`Invalid .agentflight/config.json: ${validation.errors.join("; ")}`);
  }

  return raw as AgentFlightConfig;
}
