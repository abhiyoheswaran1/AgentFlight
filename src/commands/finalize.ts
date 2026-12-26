import {
  baseframeResultRelativePath,
  formatAgentLoopKitReconciliationCommand,
  updateBaseframeWorkflowManifest
} from "../core/baseframe.js";
import { filterChangedFiles } from "../core/changed-files.js";
import { loadConfig } from "../core/config.js";
import { listChangedFiles } from "../core/git.js";
import { formatRepoRelativePath } from "../core/paths.js";
import { appendSessionEvent } from "../core/session.js";
import type { AgentFlightSession } from "../types/index.js";
import { refreshBaseframeResultIfPresent } from "./baseframe-result.js";
import { runReplayCommand } from "./replay.js";
import { runReportCommand } from "./report.js";
import { runResumeCommand } from "./resume.js";
import { readCurrentSession } from "./status.js";

export interface FinalizeCommandOptions {
  repoRoot: string;
  taskId?: string | undefined;
  changedFiles?: string[] | undefined;
  baseRef?: string | undefined;
  now?: Date | undefined;
  existingArtifacts?:
    | {
        reportPath: string;
        replayPath: string;
        sessionResumePath: string;
      }
    | undefined;
}

export interface FinalizeCommandResult {
  output: string;
  resultPath: string;
}

export async function runFinalizeCommand(
  options: FinalizeCommandOptions
): Promise<FinalizeCommandResult> {
  const initialSession = await readCurrentSession(options.repoRoot);
  const context = initialSession.baseframeIntegration;
  if (!context) {
    throw new Error(
      "No Baseframe integration context is recorded on the current AgentFlight session."
    );
  }
  if (options.taskId && options.taskId !== context.taskId) {
    throw new Error(
      `Baseframe task ID mismatch: requested "${options.taskId}" does not match current session "${context.taskId}".`
    );
  }

  const now = options.now ?? new Date();
  const effectiveBaseRef = options.baseRef ?? initialSession.baseRef;
  const config = await loadConfig(options.repoRoot);
  const rawChangedFiles =
    options.changedFiles ??
    (options.existingArtifacts
      ? await readChangedFilesWithFallback(options.repoRoot, initialSession, effectiveBaseRef)
      : await listChangedFiles(
          options.repoRoot,
          effectiveBaseRef ? { baseRef: effectiveBaseRef } : undefined
        ));
  const changedFiles = filterChangedFiles(rawChangedFiles, {
    ignore: config?.changedFileFilters?.ignore
  });
  let reportPath: string;
  let replayPath: string;
  let sessionResumePath: string;
  if (options.existingArtifacts) {
    reportPath = options.existingArtifacts.reportPath;
    replayPath = options.existingArtifacts.replayPath;
    sessionResumePath = options.existingArtifacts.sessionResumePath;
  } else {
    const report = await runReportCommand({
      repoRoot: options.repoRoot,
      changedFiles,
      baseRef: effectiveBaseRef,
      now
    });
    const replay = await runReplayCommand({
      repoRoot: options.repoRoot,
      changedFiles,
      baseRef: effectiveBaseRef,
      now
    });
    const resume = await runResumeCommand({
      repoRoot: options.repoRoot,
      changedFiles,
      baseRef: effectiveBaseRef,
      now
    });
    reportPath = report.reportPath;
    replayPath = replay.replayPath;
    sessionResumePath = resume.sessionResumePath;
  }
  const session = await readCurrentSession(options.repoRoot);
  const relativeResultPath = baseframeResultRelativePath(context.taskId);
  const result = await refreshBaseframeResultIfPresent({
    repoRoot: options.repoRoot,
    session,
    changedFiles,
    baseRef: effectiveBaseRef,
    now,
    artifacts: [
      { kind: "report", path: formatRepoRelativePath(options.repoRoot, reportPath) },
      { kind: "replay", path: formatRepoRelativePath(options.repoRoot, replayPath) },
      { kind: "resume", path: formatRepoRelativePath(options.repoRoot, sessionResumePath) }
    ]
  });
  if (!result) {
    throw new Error("Unable to create Baseframe result without integration context.");
  }

  await updateBaseframeWorkflowManifest({
    repoRoot: options.repoRoot,
    taskId: context.taskId,
    resultPath: relativeResultPath,
    version: result.producer.version,
    intent: session.task.title,
    now
  });
  await appendSessionEvent(options.repoRoot, session, {
    type: "baseframe_result_generated",
    timestamp: now,
    title: "Baseframe result generated",
    metadata: {
      path: relativeResultPath,
      readiness: result.readiness,
      taskId: context.taskId
    }
  });

  return {
    output: `AgentFlight result written:
${relativeResultPath}

Next:
${formatAgentLoopKitReconciliationCommand(context.taskId, relativeResultPath)}
`,
    resultPath: `${options.repoRoot}/${relativeResultPath}`
  };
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
