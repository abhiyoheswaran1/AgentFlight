import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { inspectAgentLoopKit } from "../adapters/agentloopkit.js";
import { inspectProjScan } from "../adapters/projscan.js";
import { filterChangedFiles } from "../core/changed-files.js";
import { validateAgentFlightConfig } from "../core/config.js";
import { evaluateDoctorChecks, type DoctorConfigState } from "../core/doctor.js";
import { isPathWritable, pathExists } from "../core/fs-safe.js";
import { getRepositoryRoot } from "../core/git.js";
import { renderStatus } from "../core/output.js";
import { detectPackageManager, readPackageJson } from "../core/project.js";
import { runCommand } from "../core/process.js";
import { detectVerificationCommands } from "../core/verification.js";
import { resolveAgentFlightPaths } from "../core/paths.js";
import { appendSessionEvent } from "../core/session.js";
import { readCurrentSession } from "./status.js";
import type { AgentFlightConfig, DoctorResult, ToolAdapterResult } from "../types/index.js";

export interface DoctorCommandOptions {
  repoRoot: string;
  nodeVersion?: string | undefined;
  npmVersion?: string | null | undefined;
  gitAvailable?: boolean | undefined;
  packageManager?: string | null | undefined;
  projscanAvailable?: boolean | undefined;
  agentloopkitAvailable?: boolean | undefined;
  tools?:
    | {
        projscan?: ToolAdapterResult | undefined;
        agentloopkit?: ToolAdapterResult | undefined;
      }
    | undefined;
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
  const repoRootExists = await pathExists(options.repoRoot);
  const gitState = !repoRootExists
    ? {
        binaryAvailable:
          options.gitAvailable !== undefined ? options.gitAvailable : await checkGitBinary(),
        repoRoot: null,
        inWorktree: undefined
      }
    : options.gitAvailable !== undefined
      ? {
          binaryAvailable: options.gitAvailable,
          repoRoot: await getRepositoryRoot(options.repoRoot),
          inWorktree: undefined
        }
      : await inspectGitRepository(options.repoRoot);

  const effectiveRepoRoot = repoRootExists ? (gitState.repoRoot ?? options.repoRoot) : null;
  const repoRootsToSanitize = effectiveRepoRoot
    ? [options.repoRoot, effectiveRepoRoot]
    : [options.repoRoot];

  const [npmVersion, packageManager, projscan, agentloopkit] = await Promise.all([
    options.npmVersion !== undefined
      ? Promise.resolve(options.npmVersion)
      : getNpmVersion(effectiveRepoRoot ?? undefined),
    options.packageManager !== undefined
      ? Promise.resolve(options.packageManager)
      : effectiveRepoRoot
        ? detectPackageManager(effectiveRepoRoot)
        : Promise.resolve(null),
    options.tools?.projscan
      ? Promise.resolve(options.tools.projscan)
      : options.projscanAvailable !== undefined
        ? Promise.resolve<ToolAdapterResult>({ available: options.projscanAvailable, warnings: [] })
        : effectiveRepoRoot
          ? inspectProjScan({ cwd: effectiveRepoRoot })
          : Promise.resolve<ToolAdapterResult>({ available: false, warnings: [] }),
    options.tools?.agentloopkit
      ? Promise.resolve(options.tools.agentloopkit)
      : options.agentloopkitAvailable !== undefined
        ? Promise.resolve<ToolAdapterResult>({
            available: options.agentloopkitAvailable,
            warnings: []
          })
        : effectiveRepoRoot
          ? inspectAgentLoopKit({ cwd: effectiveRepoRoot })
          : Promise.resolve<ToolAdapterResult>({ available: false, warnings: [] })
  ]);

  const packageJson = effectiveRepoRoot ? await readPackageJson(effectiveRepoRoot) : {};
  const scripts = packageJson.scripts ?? {};
  const detectedVerificationCommands = detectVerificationCommands(packageJson);
  const paths = effectiveRepoRoot ? resolveAgentFlightPaths(effectiveRepoRoot) : null;
  const agentFlightExists = paths ? await pathExists(paths.root) : false;
  const configInspection: ConfigInspection = paths
    ? await inspectConfig(paths.config, repoRootsToSanitize)
    : {
        state: "missing",
        valid: false,
        errors: [".agentflight/config.json is missing"],
        warnings: [],
        config: null
      };
  const projscanMemoryPresent = effectiveRepoRoot
    ? await pathExists(join(effectiveRepoRoot, ".projscan-memory", "memory.json"))
    : false;
  const config = configInspection.config;
  const configuredVerificationCommands = Array.isArray(config?.verification?.commands)
    ? config.verification.commands.length
    : undefined;
  const projscanMemoryIgnored =
    projscanMemoryPresent &&
    filterChangedFiles([".projscan-memory/memory.json"], {
      ignore: config?.changedFileFilters?.ignore
    }).length === 0;
  const writable =
    effectiveRepoRoot && paths
      ? await isPathWritable(agentFlightExists ? paths.root : effectiveRepoRoot)
      : false;
  const currentSessionExists = paths ? await pathExists(paths.currentSession) : false;

  const result = evaluateDoctorChecks({
    nodeVersion: options.nodeVersion ?? process.version,
    npmVersion,
    gitAvailable: gitState.binaryAvailable,
    gitInWorktree: gitState.inWorktree,
    packageManager,
    repoRoot: effectiveRepoRoot,
    agentFlightExists,
    configValid: configInspection.valid,
    configState: configInspection.state,
    configErrors: configInspection.errors,
    configWarnings: configInspection.warnings,
    writable,
    currentSessionExists,
    projscanAvailable: projscan.available,
    projscanVersion: projscan.version
      ? sanitizeDoctorDetail(projscan.version, repoRootsToSanitize)
      : undefined,
    projscanWarnings: projscan.warnings.map((item) =>
      sanitizeDoctorDetail(item, repoRootsToSanitize)
    ),
    agentloopkitAvailable: agentloopkit.available,
    agentloopkitVersion: agentloopkit.version
      ? sanitizeDoctorDetail(agentloopkit.version, repoRootsToSanitize)
      : undefined,
    agentloopkitWarnings: agentloopkit.warnings.map((item) =>
      sanitizeDoctorDetail(item, repoRootsToSanitize)
    ),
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

  if (effectiveRepoRoot) {
    await recordDoctorEvent(effectiveRepoRoot, result.status, options.now ?? new Date());
  }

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

async function checkGitBinary(cwd?: string): Promise<boolean> {
  const result = await runCommand("git", ["--version"], { cwd, timeoutMs: 10_000 });
  return result.exitCode === 0;
}

async function inspectGitRepository(cwd: string): Promise<{
  binaryAvailable: boolean;
  repoRoot: string | null;
  inWorktree: boolean;
}> {
  const [version, topLevel] = await Promise.all([
    runCommand("git", ["--version"], { cwd, timeoutMs: 10_000 }),
    runCommand("git", ["rev-parse", "--show-toplevel"], { cwd, timeoutMs: 10_000 })
  ]);
  const binaryAvailable = version.exitCode === 0;
  const repoRoot =
    topLevel.exitCode === 0 && topLevel.stdout.trim().length > 0 ? topLevel.stdout.trim() : null;
  return {
    binaryAvailable,
    repoRoot,
    inWorktree: repoRoot !== null
  };
}

async function getNpmVersion(cwd?: string): Promise<string | null> {
  const result = await runCommand("npm", ["--version"], { cwd, timeoutMs: 10_000 });
  return result.exitCode === 0 ? result.stdout.trim() : null;
}

interface ConfigInspection {
  state: DoctorConfigState;
  valid: boolean;
  errors: string[];
  warnings: string[];
  config: AgentFlightConfig | null;
}

async function inspectConfig(path: string, repoRoots: string[]): Promise<ConfigInspection> {
  if (!(await pathExists(path))) {
    return {
      state: "missing",
      valid: false,
      errors: [".agentflight/config.json is missing"],
      warnings: [],
      config: null
    };
  }

  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    const detail = sanitizeDoctorDetail(
      error instanceof Error ? error.message : String(error),
      repoRoots
    );
    return {
      state: "unreadable",
      valid: false,
      errors: [detail],
      warnings: [],
      config: null
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = sanitizeDoctorDetail(
      error instanceof Error ? error.message : String(error),
      repoRoots
    );
    return {
      state: "invalid_json",
      valid: false,
      errors: [detail],
      warnings: [],
      config: null
    };
  }

  const validation = validateAgentFlightConfig(parsed);
  return {
    state: validation.valid ? "valid" : "invalid_schema",
    valid: validation.valid,
    errors: validation.errors,
    warnings: validation.warnings,
    config: validation.valid ? (parsed as AgentFlightConfig) : null
  };
}

function sanitizeDoctorDetail(value: string, repoRoots: string[]): string {
  let sanitized = value;
  const uniqueRoots = [...new Set(repoRoots.filter((root) => root.length > 0))].sort(
    (left, right) => right.length - left.length
  );
  for (const root of uniqueRoots) {
    const normalizedRoot = root.replaceAll("\\", "/");
    sanitized = sanitized.replaceAll(root, "<repo>");
    if (normalizedRoot !== root) {
      sanitized = sanitized.replaceAll(normalizedRoot, "<repo>");
    }
  }
  sanitized = sanitized
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (sanitized.length > 200) {
    return `${sanitized.slice(0, 199).trimEnd()}…`;
  }
  return sanitized;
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
