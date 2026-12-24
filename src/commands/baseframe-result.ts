import { buildAgentFlightResult, createAgentFlightResult } from "../core/baseframe.js";
import { filterChangedFiles } from "../core/changed-files.js";
import { loadConfig } from "../core/config.js";
import { getCurrentGitCommit, listChangedFiles } from "../core/git.js";
import { buildProofSnapshot } from "../core/proof-snapshot.js";
import type { AgentFlightResultV1, AgentFlightSession, ProofSnapshot } from "../types/index.js";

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
  const changedFiles = filterChangedFiles(
    options.changedFiles ??
      (await readChangedFilesWithFallback(options.repoRoot, options.session, effectiveBaseRef)),
    { ignore: config?.changedFileFilters?.ignore }
  );
  const now = options.now ?? new Date();
  const currentProofSnapshot =
    options.currentProofSnapshot ??
    (await buildProofSnapshot({
      repoRoot: options.repoRoot,
      changedFiles,
      capturedAt: now.toISOString(),
      gitCommit: (await getCurrentGitCommit(options.repoRoot)) ?? options.session.git.commit ?? null
    }));
  const buildOptions = {
    repoRoot: options.repoRoot,
    session: options.session,
    changedFiles,
    currentProofSnapshot,
    now,
    artifacts: options.artifacts
  };
  return options.write === false
    ? buildAgentFlightResult(buildOptions)
    : createAgentFlightResult(buildOptions);
}

async function readChangedFilesWithFallback(
  repoRoot: string,
  session: AgentFlightSession,
  baseRef: string | undefined
): Promise<string[]> {
  try {
    return await listChangedFiles(repoRoot, baseRef ? { baseRef } : undefined);
  } catch {
    return session.git.changedFiles;
  }
}
