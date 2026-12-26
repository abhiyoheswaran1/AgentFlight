import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runStartCommand } from "../../src/commands/start.js";
import { pathExists } from "../../src/core/fs-safe.js";
import { createTempRepo } from "../helpers/temp.js";

describe("runStartCommand validation", () => {
  it("rejects missing task with --yes without creating .agentflight/", async () => {
    const repoRoot = await createTempRepo();

    await expect(runStartCommand({ repoRoot, yes: true })).rejects.toThrow(
      'Provide --task "Describe the task" or --from-task <agentloopkit-task.json>.'
    );
    await expect(pathExists(join(repoRoot, ".agentflight"))).resolves.toBe(false);
  });

  it("rejects invalid --base with --yes without creating .agentflight/", async () => {
    const repoRoot = await createTempRepo();

    await expect(
      runStartCommand({ repoRoot, yes: true, task: "t", baseRef: "--bad" })
    ).rejects.toThrow();
    await expect(pathExists(join(repoRoot, ".agentflight"))).resolves.toBe(false);
  });

  it("rejects whitespace-only task with the missing-task error", async () => {
    const repoRoot = await createTempRepo();

    await expect(runStartCommand({ repoRoot, task: "   " })).rejects.toThrow(
      'Provide --task "Describe the task" or --from-task <agentloopkit-task.json>.'
    );
    await expect(pathExists(join(repoRoot, ".agentflight"))).resolves.toBe(false);
  });
});
