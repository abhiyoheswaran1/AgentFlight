import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runDoctorCommand } from "../../src/commands/doctor.js";
import { createDefaultConfig } from "../../src/core/config.js";
import { evaluateDoctorChecks } from "../../src/core/doctor.js";
import { createTempRepo } from "../helpers/temp.js";

describe("doctor checks", () => {
  it("warns when package proof scripts exist but no verification commands are configured", () => {
    const result = evaluateDoctorChecks({
      nodeVersion: "v20.11.0",
      npmVersion: "10.5.0",
      gitAvailable: true,
      packageManager: "npm",
      repoRoot: "/repo",
      agentFlightExists: true,
      configValid: true,
      writable: true,
      currentSessionExists: true,
      projscanAvailable: true,
      agentloopkitAvailable: true,
      configuredVerificationCommands: 0,
      detectedVerificationCommands: ["npm run typecheck", "npm test"],
      scripts: { test: true, build: false, typecheck: false, lint: false }
    });

    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "verification commands",
        status: "warning",
        message:
          ".agentflight/config.json has no configured verification commands, but package proof scripts are available.",
        suggestedFix:
          "Try one of:\n- agentflight verify -- npm run typecheck\n- agentflight verify -- npm test\nTo make one command the default, add it under verification.commands."
      })
    );
  });

  it("reports OK when verification commands are configured", () => {
    const result = evaluateDoctorChecks({
      nodeVersion: "v20.11.0",
      npmVersion: "10.5.0",
      gitAvailable: true,
      packageManager: "npm",
      repoRoot: "/repo",
      agentFlightExists: true,
      configValid: true,
      writable: true,
      currentSessionExists: true,
      projscanAvailable: true,
      agentloopkitAvailable: true,
      configuredVerificationCommands: 1,
      scripts: { test: true, build: true, typecheck: true, lint: true }
    });

    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "verification commands",
        status: "ok",
        message: ".agentflight/config.json has 1 configured verification command."
      })
    );
  });

  it("does not warn about missing root scripts when configured verification commands exist", () => {
    const result = evaluateDoctorChecks({
      nodeVersion: "v20.11.0",
      npmVersion: "10.5.0",
      gitAvailable: true,
      packageManager: "npm",
      repoRoot: "/repo",
      agentFlightExists: true,
      configValid: true,
      writable: true,
      currentSessionExists: true,
      projscanAvailable: true,
      agentloopkitAvailable: true,
      configuredVerificationCommands: 3,
      scripts: { test: false, build: false, typecheck: false, lint: false }
    });

    expect(result.status).toBe("ok");
    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "build script",
        status: "ok",
        message:
          "No root npm run build script detected; configured verification commands will be used."
      })
    );
    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "typecheck script",
        status: "ok",
        message:
          "No root npm run typecheck script detected; configured verification commands will be used."
      })
    );
    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "lint script",
        status: "ok",
        message:
          "No root npm run lint script detected; configured verification commands will be used."
      })
    );
  });

  it("does not warn about empty verification commands when no proof scripts exist", () => {
    const result = evaluateDoctorChecks({
      nodeVersion: "v20.11.0",
      npmVersion: "10.5.0",
      gitAvailable: true,
      packageManager: "npm",
      repoRoot: "/repo",
      agentFlightExists: true,
      configValid: true,
      writable: true,
      currentSessionExists: true,
      projscanAvailable: true,
      agentloopkitAvailable: true,
      configuredVerificationCommands: 0,
      scripts: { test: false, build: false, typecheck: false, lint: false }
    });

    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "verification commands",
        status: "ok",
        message: "No configured verification commands and no package proof scripts detected."
      })
    );
  });

  it("reports actionable warnings for missing optional proof scripts and tools", () => {
    const result = evaluateDoctorChecks({
      nodeVersion: "v20.11.0",
      npmVersion: "10.5.0",
      gitAvailable: true,
      packageManager: "npm",
      repoRoot: "/repo",
      agentFlightExists: true,
      configValid: true,
      writable: true,
      currentSessionExists: false,
      projscanAvailable: false,
      agentloopkitAvailable: true,
      scripts: { test: true, build: false, typecheck: false, lint: false }
    });

    expect(result.status).toBe("warning");
    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "ProjScan availability",
        status: "warning",
        suggestedFix: "Install projscan locally or allow AgentFlight to use npx projscan@latest."
      })
    );
    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "build script",
        status: "warning"
      })
    );
    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "current session",
        status: "ok",
        message: expect.stringContaining("Run agentflight start --task")
      })
    );
  });

  it("treats a missing current session as first-run guidance", () => {
    const result = evaluateDoctorChecks({
      nodeVersion: "v20.11.0",
      npmVersion: "10.5.0",
      gitAvailable: true,
      packageManager: "npm",
      repoRoot: "/repo",
      agentFlightExists: true,
      configValid: true,
      writable: true,
      currentSessionExists: false,
      projscanAvailable: true,
      agentloopkitAvailable: true,
      scripts: { test: true, build: true, typecheck: true, lint: true }
    });

    expect(result.status).toBe("ok");
    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "current session",
        status: "ok",
        message: expect.stringContaining("Run agentflight start --task")
      })
    );
  });

  it("reports an error when Node is below version 20", () => {
    const result = evaluateDoctorChecks({
      nodeVersion: "v18.20.0",
      npmVersion: "10.5.0",
      gitAvailable: true,
      packageManager: "npm",
      repoRoot: "/repo",
      agentFlightExists: true,
      configValid: true,
      writable: true,
      currentSessionExists: true,
      projscanAvailable: true,
      agentloopkitAvailable: true,
      scripts: { test: true, build: true, typecheck: true, lint: true }
    });

    expect(result.status).toBe("error");
    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "Node.js version",
        status: "error"
      })
    );
  });

  it("uses path-safe wording when repository root is detected", () => {
    const result = evaluateDoctorChecks({
      nodeVersion: "v20.11.0",
      npmVersion: "10.5.0",
      gitAvailable: true,
      packageManager: "npm",
      repoRoot: "/Users/alice/local/private-app",
      agentFlightExists: true,
      configValid: true,
      writable: true,
      currentSessionExists: true,
      projscanAvailable: true,
      agentloopkitAvailable: true,
      scripts: { test: true, build: true, typecheck: true, lint: true }
    });

    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "repository root",
        status: "ok",
        message: "Repository root detected."
      })
    );
    expect(result.checks).not.toContainEqual(
      expect.objectContaining({
        name: "repository root",
        message: "/Users/alice/local/private-app"
      })
    );
  });

  it("keeps missing repository root errors actionable", () => {
    const result = evaluateDoctorChecks({
      nodeVersion: "v20.11.0",
      npmVersion: "10.5.0",
      gitAvailable: false,
      packageManager: "npm",
      repoRoot: null,
      agentFlightExists: true,
      configValid: true,
      writable: true,
      currentSessionExists: true,
      projscanAvailable: true,
      agentloopkitAvailable: true,
      scripts: { test: true, build: true, typecheck: true, lint: true }
    });

    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "repository root",
        status: "error",
        message: "Unable to determine repository root.",
        suggestedFix: "Run AgentFlight from inside a git repository or project directory."
      })
    );
  });

  it("warns when generated ProjScan memory is present but not filtered", () => {
    const result = evaluateDoctorChecks({
      nodeVersion: "v20.11.0",
      npmVersion: "10.5.0",
      gitAvailable: true,
      packageManager: "npm",
      repoRoot: "/repo",
      agentFlightExists: true,
      configValid: true,
      writable: true,
      currentSessionExists: true,
      projscanAvailable: true,
      agentloopkitAvailable: true,
      projscanMemoryPresent: true,
      projscanMemoryIgnored: false,
      scripts: { test: true, build: true, typecheck: true, lint: true }
    });

    expect(result.status).toBe("warning");
    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "generated tool state",
        status: "warning",
        message: ".projscan-memory/memory.json is present and remains reviewable.",
        suggestedFix:
          'If ProjScan memory is generated evidence in this repo, add ".projscan-memory/**" to changedFileFilters.ignore in .agentflight/config.json.'
      })
    );
  });

  it("reports OK when generated ProjScan memory is already filtered", () => {
    const result = evaluateDoctorChecks({
      nodeVersion: "v20.11.0",
      npmVersion: "10.5.0",
      gitAvailable: true,
      packageManager: "npm",
      repoRoot: "/repo",
      agentFlightExists: true,
      configValid: true,
      writable: true,
      currentSessionExists: true,
      projscanAvailable: true,
      agentloopkitAvailable: true,
      projscanMemoryPresent: true,
      projscanMemoryIgnored: true,
      scripts: { test: true, build: true, typecheck: true, lint: true }
    });

    expect(result.status).toBe("ok");
    expect(result.checks).toContainEqual(
      expect.objectContaining({
        name: "generated tool state",
        status: "ok",
        message: ".projscan-memory/memory.json is filtered by changedFileFilters.ignore."
      })
    );
  });

  it("reports config errors and unknown-field warnings in evaluateDoctorChecks", () => {
    const invalid = evaluateDoctorChecks({
      nodeVersion: "v20.11.0",
      npmVersion: "10.5.0",
      gitAvailable: true,
      packageManager: "npm",
      repoRoot: "/repo",
      agentFlightExists: true,
      configValid: false,
      configErrors: ["changedFileFilters.ignore must be an array of strings."],
      writable: true,
      currentSessionExists: true,
      projscanAvailable: true,
      agentloopkitAvailable: true,
      scripts: { test: true, build: true, typecheck: true, lint: true }
    });

    expect(invalid.status).toBe("error");
    expect(invalid.checks).toContainEqual(
      expect.objectContaining({
        name: "config validity",
        status: "error",
        message: expect.stringContaining("changedFileFilters.ignore must be an array of strings.")
      })
    );

    const warned = evaluateDoctorChecks({
      nodeVersion: "v20.11.0",
      npmVersion: "10.5.0",
      gitAvailable: true,
      packageManager: "npm",
      repoRoot: "/repo",
      agentFlightExists: true,
      configValid: true,
      configWarnings: ['Unknown config key "changedFileFilter".'],
      writable: true,
      currentSessionExists: true,
      projscanAvailable: true,
      agentloopkitAvailable: true,
      scripts: { test: true, build: true, typecheck: true, lint: true }
    });

    expect(warned.status).toBe("warning");
    expect(warned.checks).toContainEqual(
      expect.objectContaining({
        name: "config validity",
        status: "warning",
        message: expect.stringContaining('Unknown config key "changedFileFilter".')
      })
    );
  });

  it("flags malformed nested config fields as error and unknown keys as warning in runDoctorCommand", async () => {
    const repoRoot = await createTempRepo();
    const root = join(repoRoot, ".agentflight");
    const configPath = join(root, "config.json");
    await mkdir(root, { recursive: true });
    const baseConfig = createDefaultConfig({
      repoRoot,
      now: new Date("2026-06-13T12:00:00.000Z"),
      verificationCommands: ["npm test"]
    });

    for (const badConfig of [
      { ...baseConfig, changedFileFilters: { ignore: [123] } },
      { ...baseConfig, projectReviewContract: "off" },
      { ...baseConfig, projectReviewContract: { enabled: true, rules: [{}] } },
      { ...baseConfig, verification: { commands: [123] } }
    ]) {
      await writeFile(configPath, JSON.stringify(badConfig, null, 2), "utf8");
      const broken = await runDoctorCommand({
        repoRoot,
        nodeVersion: "v20.11.0",
        npmVersion: "10.5.0",
        gitAvailable: true,
        packageManager: "npm",
        projscanAvailable: true,
        agentloopkitAvailable: true
      });
      expect(broken.exitCode).toBe(1);
      expect(broken.result.checks).toContainEqual(
        expect.objectContaining({
          name: "config validity",
          status: "error"
        })
      );
    }

    await writeFile(
      configPath,
      JSON.stringify({ ...baseConfig, changedFileFilter: { ignore: [] } }, null, 2),
      "utf8"
    );
    const warned = await runDoctorCommand({
      repoRoot,
      nodeVersion: "v20.11.0",
      npmVersion: "10.5.0",
      gitAvailable: true,
      packageManager: "npm",
      projscanAvailable: true,
      agentloopkitAvailable: true
    });
    expect(warned.exitCode).toBe(0);
    expect(warned.result.status).toBe("warning");
    expect(warned.result.checks).toContainEqual(
      expect.objectContaining({
        name: "config validity",
        status: "warning",
        message: expect.stringContaining('Unknown config key "changedFileFilter".')
      })
    );
  });
});
