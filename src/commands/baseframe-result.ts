import { join } from "node:path";
import {
  buildAgentFlightResult,
  createAgentFlightResult,
  filterBaseframeSuiteEvidencePaths
} from "../core/baseframe.js";
import { filterChangedFiles } from "../core/changed-files.js";
import { loadConfig } from "../core/config.js";
import { pathExists } from "../core/fs-safe.js";
import { getCurrentGitCommit, listChangedFiles } from "../core/git.js";
import { buildProofSnapshot } from "../core/proof-snapshot.js";
import type {
  AgentFlightResultV1,
  AgentFlightSession,
  ProofSnapshot,
  ProofSnapshotSource
} from "../types/index.js";

export interface RefreshBaseframeResultOptions {
  repoRoot: string;
  session: AgentFlightSession;
  changedFiles?: string[] | undefined;
  baseRef?: string | undefined;
  currentProofSnapshot?: ProofSnapshot | undefined;
  now?: Date | undefined;
  artifacts?: AgentFlightResultV1["artifacts"] | undefined;
  write?: boolean | undefined;
}

export async function refreshBaseframeResultIfPresent(
  options: RefreshBaseframeResultOptions
): Promise<AgentFlightResultV1 | null> {
  if (!options.session.baseframeIntegration) return null;
  const config = await loadConfig(options.repoRoot);
  const effectiveBaseRef = options.baseRef ?? options.session.baseRef;
  const excludedPaths = options.session.baseframeIntegration.expectedScope.excludedPaths;
  const filterFiles = (files: string[]) =>
    filterBaseframeSuiteEvidencePaths(
      filterChangedFiles(files, { ignore: config?.changedFileFilters?.ignore }),
      excludedPaths
    );

  const readResult =
    options.changedFiles !== undefined
      ? {
          changedFiles: filterFiles(options.changedFiles),
          source: "git_status" as ProofSnapshotSource,
          unavailableReason: undefined as string | undefined,
          gitCommit: undefined as string | null | undefined
        }
      : await readChangedFilesWithFallback(
          options.repoRoot,
          options.session,
          effectiveBaseRef,
          filterFiles
        );

  const now = options.now ?? new Date();
  const currentProofSnapshot =
    options.currentProofSnapshot ??
    (await buildProofSnapshot({
      repoRoot: options.repoRoot,
      changedFiles: readResult.changedFiles,
      capturedAt: now.toISOString(),
      gitCommit:
        readResult.gitCommit !== undefined
          ? readResult.gitCommit
          : ((await getCurrentGitCommit(options.repoRoot)) ?? options.session.git.commit ?? null),
      source: readResult.source,
      ...(readResult.unavailableReason !== undefined
        ? { unavailableReason: readResult.unavailableReason }
        : {})
    }));
  const buildOptions = {
    repoRoot: options.repoRoot,
    session: options.session,
    changedFiles: readResult.changedFiles,
    currentProofSnapshot,
    now,
    artifacts: options.artifacts
  };
  return options.write === false
    ? buildAgentFlightResult(buildOptions)
    : createAgentFlightResult(buildOptions);
}

interface ChangedFilesReadResult {
  changedFiles: string[];
  source: ProofSnapshotSource;
  unavailableReason?: string | undefined;
  gitCommit?: string | null | undefined;
}

async function readChangedFilesWithFallback(
  repoRoot: string,
  session: AgentFlightSession,
  baseRef: string | undefined,
  filterFiles: (files: string[]) => string[]
): Promise<ChangedFilesReadResult> {
  if (!(await pathExists(join(repoRoot, ".git")))) {
    const fallbackFiles = filterFiles(session.git.changedFiles);
    return {
      changedFiles: fallbackFiles,
      source: fallbackFiles.length > 0 ? "session_git" : "unavailable",
      unavailableReason: "Git metadata was not found at the repository root.",
      gitCommit: session.git.commit ?? null
    };
  }

  try {
    return {
      changedFiles: filterFiles(
        await listChangedFiles(repoRoot, baseRef ? { baseRef } : undefined)
      ),
      source: "git_status"
    };
  } catch (error) {
    const fallbackFiles = filterFiles(session.git.changedFiles);
    const reason = error instanceof Error ? error.message : String(error);
    return {
      changedFiles: fallbackFiles,
      source: fallbackFiles.length > 0 ? "session_git" : "unavailable",
      unavailableReason: `Unable to inspect current changed files: ${reason}`,
      gitCommit: (await getCurrentGitCommit(repoRoot)) ?? session.git.commit ?? null
    };
  }
}
