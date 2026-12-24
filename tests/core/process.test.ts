import { describe, expect, it, vi } from "vitest";
import { resolveCommandInvocation, runCommand } from "../../src/core/process.js";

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

  it("caret-escapes quotes and cmd metacharacters on win32 to prevent BatBadBut breakout", () => {
    const invocation = resolveCommandInvocation("npm", ['a"&calc&"'], "win32");

    expect(invocation.windowsVerbatimArguments).toBe(true);
    expect(invocation.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(invocation.args[3]).toContain('^"a\\^"^&calc^&\\^"^"');
    expect(invocation.args[3]).not.toMatch(/(?<!\^)&/);
    expect(() => resolveCommandInvocation('bad"cmd.cmd', ["test"], "win32")).toThrow(
      /double-quote/i
    );
  });

  it("returns exitCode 1 without throwing when command args contain NUL or newline characters", async () => {
    const nativeNul = await runCommand(process.execPath, ["foo\0bar"]);
    expect(nativeNul.exitCode).toBe(1);
    expect(nativeNul.stderr.length).toBeGreaterThan(0);

    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    try {
      const winNewline = await runCommand("npm", ["arg\nwith\nnewline"]);
      expect(winNewline.exitCode).toBe(1);
      expect(winNewline.stderr).toContain("cannot contain NUL or newline");

      const winNul = await runCommand("npm", ["arg\0with\0nul"]);
      expect(winNul.exitCode).toBe(1);
      expect(winNul.stderr).toContain("cannot contain NUL or newline");
    } finally {
      platformSpy.mockRestore();
    }
  });
});
