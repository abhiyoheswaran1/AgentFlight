import { describe, expect, it } from "vitest";
import {
  normalizeCliVersion,
  runToolWithFallback,
  summarizeToolFailure
} from "../../src/adapters/tool-runner.js";
import type { CommandRunner } from "../../src/core/process.js";

describe("tool adapter runner", () => {
  it("prefers repo-local binaries, then PATH, then npx latest", async () => {
    const commands: string[] = [];
    const run: CommandRunner = async (command, args) => {
      commands.push(`${command} ${args.join(" ")}`);
      if (command.includes("node_modules/.bin/example")) {
        return { exitCode: 127, stdout: "", stderr: "missing local binary" };
      }
      if (command === "example") {
        return { exitCode: 127, stdout: "", stderr: "path missing" };
      }
      if (command === "npx") {
        return { exitCode: 0, stdout: "ok", stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: "unexpected command" };
    };

    await expect(
      runToolWithFallback({
        run,
        localCommand: "example",
        packageName: "example@latest",
        args: ["--version"],
        cwd: "/repo"
      })
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout: "ok"
    });

    expect(commands).toEqual([
      "/repo/node_modules/.bin/example --version",
      "example --version",
      "npx --yes example@latest --version"
    ]);
  });

  it("uses PATH before hitting network npx when repo-local binary is missing", async () => {
    const commands: string[] = [];
    const run: CommandRunner = async (command, args) => {
      commands.push(`${command} ${args.join(" ")}`);
      if (command.includes("node_modules/.bin/example")) {
        return { exitCode: 127, stdout: "", stderr: "missing local binary" };
      }
      if (command === "example") {
        return { exitCode: 0, stdout: "path-ok", stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: "unexpected command" };
    };

    await expect(
      runToolWithFallback({
        run,
        localCommand: "example",
        packageName: "example@latest",
        args: ["--version"],
        cwd: "/repo"
      })
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout: "path-ok"
    });

    expect(commands).toEqual(["/repo/node_modules/.bin/example --version", "example --version"]);
  });

  it("summarizes every failed fallback in the returned stderr", async () => {
    const run: CommandRunner = async (command) => {
      if (command.includes("node_modules/.bin/example")) {
        return { exitCode: 127, stdout: "", stderr: "missing local binary" };
      }
      if (command === "example") {
        return { exitCode: 127, stdout: "", stderr: "path missing" };
      }
      return { exitCode: 1, stdout: "npx stdout", stderr: "" };
    };

    const result = await runToolWithFallback({
      run,
      localCommand: "example",
      packageName: "example@latest",
      args: ["--help"],
      cwd: "/repo"
    });

    expect(result).toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining("missing local binary")
    });
    expect(result.stderr).toContain("PATH command failed: path missing");
    expect(result.stderr).toContain("npx fallback failed: npx stdout");
  });

  it("stops cascading when repo-local binary times out and preserves its result", async () => {
    const commands: string[] = [];
    const run: CommandRunner = async (command, args) => {
      commands.push(`${command} ${args.join(" ")}`);
      if (command.includes("node_modules/.bin/example")) {
        return {
          exitCode: 1,
          stdout: "partial before timeout",
          stderr: "Process terminated (killed/timed out)."
        };
      }
      return { exitCode: 0, stdout: "unexpected fallback", stderr: "" };
    };

    const result = await runToolWithFallback({
      run,
      localCommand: "example",
      packageName: "example@latest",
      args: ["start"],
      cwd: "/repo",
      timeoutMs: 1_500
    });

    expect(result).toEqual({
      exitCode: 1,
      stdout: "partial before timeout",
      stderr: "Process terminated (killed/timed out)."
    });
    expect(commands).toEqual(["/repo/node_modules/.bin/example start"]);
  });

  it("stops cascading when repo-local binary exits non-zero with a tool error", async () => {
    const commands: string[] = [];
    const run: CommandRunner = async (command, args) => {
      commands.push(`${command} ${args.join(" ")}`);
      if (command.includes("node_modules/.bin/example")) {
        return {
          exitCode: 2,
          stdout: "partial",
          stderr: "check failed"
        };
      }
      return { exitCode: 0, stdout: "unexpected fallback", stderr: "" };
    };

    const result = await runToolWithFallback({
      run,
      localCommand: "example",
      packageName: "example@latest",
      args: ["check"],
      cwd: "/repo"
    });

    expect(result).toEqual({
      exitCode: 2,
      stdout: "partial",
      stderr: "check failed"
    });
    expect(commands).toEqual(["/repo/node_modules/.bin/example check"]);
  });

  it("falls back to PATH when repo-local binary fails with ENOENT", async () => {
    const commands: string[] = [];
    const run: CommandRunner = async (command, args) => {
      commands.push(`${command} ${args.join(" ")}`);
      if (command.includes("node_modules/.bin/example")) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "spawn /repo/node_modules/.bin/example ENOENT"
        };
      }
      if (command === "example") {
        return { exitCode: 0, stdout: "path-ok", stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: "unexpected command" };
    };

    await expect(
      runToolWithFallback({
        run,
        localCommand: "example",
        packageName: "example@latest",
        args: ["--version"],
        cwd: "/repo"
      })
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout: "path-ok"
    });

    expect(commands).toEqual(["/repo/node_modules/.bin/example --version", "example --version"]);
  });

  it("trims stderr and stdout individually in summarizeToolFailure", () => {
    expect(summarizeToolFailure({ stderr: "\n  \t", stdout: "  stdout error \n" })).toBe(
      "stdout error"
    );
    expect(summarizeToolFailure({ stderr: "\n  ", stdout: "   \t\n" })).toBe("no output");
    expect(summarizeToolFailure({ stderr: "  stderr error \n", stdout: "stdout error" })).toBe(
      "stderr error"
    );
  });

  it("normalizes decorated CLI version output", () => {
    expect(normalizeCliVersion("example v1.2.3\n")).toBe("1.2.3");
    expect(normalizeCliVersion("1.2.3-beta.1\n")).toBe("1.2.3-beta.1");
    expect(normalizeCliVersion("custom build")).toBe("custom build");
  });
});
