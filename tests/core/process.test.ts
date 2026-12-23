import { describe, expect, it } from "vitest";
import { runCommand } from "../../src/core/process.js";

describe("process runner", () => {
  it("does not fail a passing command that writes more than one MiB", async () => {
    const result = await runCommand(process.execPath, [
      "-e",
      "process.stdout.write('x'.repeat(2 * 1024 * 1024));"
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toHaveLength(2 * 1024 * 1024);
    expect(result.stderr).toBe("");
  });

  it("populates stderr from failure message when a command fails with empty stderr", async () => {
    const missing = await runCommand("agentflight-nonexistent-binary-for-test", []);
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr.length).toBeGreaterThan(0);

    const silentFail = await runCommand(process.execPath, ["-e", "process.exit(3)"]);
    expect(silentFail.exitCode).toBe(3);
    expect(silentFail.stderr).toContain("Command failed");
  });

  it("preserves timeout and signal termination info in stderr", async () => {
    const timedOut = await runCommand(
      process.execPath,
      ["-e", "process.stderr.write('partial stderr\\n'); setTimeout(() => {}, 5000);"],
      { timeoutMs: 100 }
    );
    expect(timedOut.exitCode).toBe(1);
    expect(timedOut.stderr).toContain("partial stderr");
    expect(timedOut.stderr).toMatch(/killed|signal|terminated/i);
  });
});
