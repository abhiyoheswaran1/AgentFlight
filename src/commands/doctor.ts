import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { inspectAgentLoopKit } from "../adapters/agentloopkit.js";
import { inspectProjScan } from "../adapters/projscan.js";
import { filterChangedFiles } from "../core/changed-files.js";
import { validateAgentFlightConfig } from "../core/config.js";
import { evaluateDoctorChecks } from "../core/doctor.js";
import { isPathWritable, pathExists } from "../core/fs-safe.js";
import { getRepositoryRoot } from "../core/git.js";
import { renderStatus } from "../core/output.js";
import { detectPackageManager, readPackageJson } from "../core/project.js";
import { runCommand } from "../core/process.js";
import { detectVerificationCommands } from "../core/verification.js";
import { resolveAgentFlightPaths } from "../core/paths.js";
import { appendSessionEvent } from "../core/session.js";
import { readCurrentSession } from "./status.js";
import type { AgentFlightConfig, DoctorResult } from "../types/index.js";

export interface DoctorCommandOptions {
  repoRoot: string;
  nodeVersion?: string | undefined;
  npmVersion?: string | null | undefined;
  gitAvailable?: boolean | undefined;
  packageManager?: string | null | undefined;
  projscanAvailable?: boolean | undefined;
  agentloopkitAvailable?: boolean | undefined;
  now?: Date | undefined;
}

export interface DoctorCommandResult {
  output: string;
  exitCode: number;
  result: DoctorResult;
}

export async function runDoctorCommand(
  options: DoctorCommandOptions
): Promise<DoctorCommandResult> {
  const paths = resolveAgentFlightPaths(options.repoRoot);
  const packageJson = await readPackageJson(options.repoRoot);
  const scripts = packageJson.scripts ?? {};
  const detectedVerificationCommands = detectVerificationCommands(packageJson);
  const [npmVersion, gitAvailable, repoRoot, packageManager, projscan, agentloopkit] =
    await Promise.all([
      options.npmVersion !== undefined
        ? Promise.resolve(options.npmVersion)
        : getNpmVersion(options.repoRoot),
      options.gitAvailable !== undefined
        ? Promise.resolve(options.gitAvailable)
        : checkGitAvailable(options.repoRoot),
      getRepositoryRoot(options.repoRoot),
      options.packageManager !== undefined
        ? Promise.resolve(options.packageManager)
        : detectPackageManager(options.repoRoot),
      options.projscanAvailable !== undefined
        ? Promise.resolve({ available: options.projscanAvailable })
        : inspectProjScan({ cwd: options.repoRoot }),
      options.agentloopkitAvailable !== undefined
        ? Promise.resolve({ available: options.agentloopkitAvailable })
        : inspectAgentLoopKit({ cwd: options.repoRoot })
    ]);
  const configInspection = await inspectConfig(paths.config);
  const projscanMemoryPresent = await pathExists(
    join(options.repoRoot, ".projscan-memory", "memory.json")
  );
  const config = configInspection.config;
  const configuredVerificationCommands = Array.isArray(config?.verification?.commands)
    ? config.verification.commands.length
    : undefined;
  const projscanMemoryIgnored =
    projscanMemoryPresent &&
    filterChangedFiles([".projscan-memory/memory.json"], {
      ignore: config?.changedFileFilters?.ignore
    }).length === 0;

  const result = evaluateDoctorChecks({
    nodeVersion: options.nodeVersion ?? process.version,
    npmVersion,
    gitAvailable,
    packageManager,
    repoRoot,
    agentFlightExists: await pathExists(paths.root),
    configValid: configInspection.valid,
    configErrors: configInspection.errors,
    configWarnings: configInspection.warnings,
    writable: await isPathWritable(paths.root),
    currentSessionExists: await pathExists(paths.currentSession),
    projscanAvailable: projscan.available,
    agentloopkitAvailable: agentloopkit.available,
    configuredVerificationCommands,
    detectedVerificationCommands,
    projscanMemoryPresent,
    projscanMemoryIgnored,
    scripts: {
      test: Boolean(scripts.test),
      build: Boolean(scripts.build),
      typecheck: Boolean(scripts.typecheck),
      lint: Boolean(scripts.lint)
    }
  });

  await recordDoctorEvent(options.repoRoot, result.status, options.now ?? new Date());

  return {
    output: renderDoctor(result),
    exitCode: result.status === "error" ? 1 : 0,
    result
  };
}

async function recordDoctorEvent(
  repoRoot: string,
  status: DoctorResult["status"],
  now: Date
): Promise<void> {
  try {
    const session = await readCurrentSession(repoRoot);
    await appendSessionEvent(repoRoot, session, {
      type: "doctor_run",
      timestamp: now,
      title: "Doctor run",
      metadata: { status }
    });
  } catch {
    // Doctor should still report configuration issues when no session is active or writable.
  }
}

async function checkGitAvailable(repoRoot: string): Promise<boolean> {
  const result = await runCommand("git", ["--version"], { cwd: repoRoot, timeoutMs: 10_000 });
  return result.exitCode === 0;
}

async function getNpmVersion(repoRoot: string): Promise<string | null> {
  const result = await runCommand("npm", ["--version"], { cwd: repoRoot, timeoutMs: 10_000 });
  return result.exitCode === 0 ? result.stdout.trim() : null;
}

interface ConfigInspection {
  valid: boolean;
  errors: string[];
  warnings: string[];
  config: AgentFlightConfig | null;
}

async function inspectConfig(path: string): Promise<ConfigInspection> {
  if (!(await pathExists(path))) {
    return {
      valid: false,
      errors: [".agentflight/config.json is missing"],
      warnings: [],
      config: null
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      valid: false,
      errors: [`invalid JSON: ${detail}`],
      warnings: [],
      config: null
    };
  }

  const validation = validateAgentFlightConfig(parsed);
  return {
    valid: validation.valid,
    errors: validation.errors,
    warnings: validation.warnings,
    config: validation.valid ? (parsed as AgentFlightConfig) : null
  };
}

function renderDoctor(result: DoctorResult): string {
  return `AgentFlight Doctor

Overall: ${renderStatus(result.status)}

${result.checks
  .map((check) => {
    const fix = check.suggestedFix ? `\n${renderSuggestedFix(check.suggestedFix)}` : "";
    return `- ${renderStatus(check.status)} ${check.name}: ${check.message}${fix}`;
  })
  .join("\n")}
`;
}

function renderSuggestedFix(suggestedFix: string): string {
  const lines = suggestedFix.split("\n");
  if (lines.length === 1) return `  Suggested fix: ${suggestedFix}`;

  return ["  Suggested fix:", ...lines.map((line) => `  ${line}`)].join("\n");
}
