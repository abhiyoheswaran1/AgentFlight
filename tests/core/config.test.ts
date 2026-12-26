import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTempRepo } from "../helpers/temp.js";
import { runInitCommand } from "../../src/commands/init.js";
import {
  createDefaultConfig,
  initAgentFlight,
  loadConfig,
  validateAgentFlightConfig
} from "../../src/core/config.js";

const mockTools = {
  projscan: { available: true, version: "4.5.0", warnings: [] },
  agentloopkit: { available: true, version: "0.35.2", warnings: [] }
};

describe("AgentFlight config", () => {
  it("creates the default local-first config shape", () => {
    const config = createDefaultConfig({
      repoRoot: "/workspace/My Repo",
      now: new Date("2026-06-13T12:00:00.000Z")
    });

    expect(config).toMatchObject({
      version: 1,
      projectName: "My Repo",
      createdAt: "2026-06-13T12:00:00.000Z",
      engines: {
        projscan: { enabled: true, mode: "npx" },
        agentloopkit: { enabled: true, mode: "npx" }
      },
      verification: { commands: [], profiles: {} },
      changedFileFilters: { ignore: [] },
      privacy: { localOnly: true, telemetry: false }
    });
    expect(config.projectReviewContract).toMatchObject({
      enabled: true,
      rules: expect.arrayContaining([
        expect.objectContaining({
          id: "missing-auth-test-proof",
          label: "Sensitive auth, payment, or security review",
          categories: ["auth", "billing/payments", "security/secrets"],
          requiredProof: ["test"],
          manualReview: expect.arrayContaining([
            "Review session, permission, identity, payment, or credential boundaries manually."
          ])
        }),
        expect.objectContaining({
          id: "missing-source-proof",
          label: "Source behavior review",
          categories: ["source"],
          requiredProof: ["test", "typecheck", "build"]
        })
      ])
    });
  });

  it("loads older configs without changed-file filter settings", async () => {
    const repoRoot = await createTempRepo();
    const root = join(repoRoot, ".agentflight");
    const configPath = join(root, "config.json");
    await mkdir(root, { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify(
        {
          version: 1,
          projectName: "old",
          createdAt: "2026-06-13T12:00:00.000Z",
          engines: {
            projscan: { enabled: true, mode: "npx" },
            agentloopkit: { enabled: true, mode: "npx" }
          },
          verification: { commands: [] },
          privacy: { localOnly: true, telemetry: false }
        },
        null,
        2
      )
    );

    await expect(loadConfig(repoRoot)).resolves.toMatchObject({
      version: 1,
      projectName: "old",
      verification: { commands: [] }
    });
  });

  it("initialises .agentflight without overwriting an existing config", async () => {
    const repoRoot = await createTempRepo();
    await writeFile(
      join(repoRoot, "package.json"),
      JSON.stringify(
        {
          scripts: {
            typecheck: "tsc --noEmit",
            test: "vitest run"
          }
        },
        null,
        2
      )
    );
    const root = join(repoRoot, ".agentflight");
    const configPath = join(root, "config.json");
    await mkdir(root, { recursive: true });
    await writeFile(configPath, JSON.stringify({ version: 99, keep: true }, null, 2));

    const result = await initAgentFlight({
      repoRoot,
      now: new Date("2026-06-13T12:00:00.000Z")
    });

    const gitignorePath = join(root, ".gitignore");

    expect(result.paths.config).toBe(configPath);
    expect(result.skipped).toContain(configPath);
    expect(result.created).toContain(gitignorePath);
    expect(result.detectedVerificationCommands).toEqual(["npm run typecheck", "npm test"]);
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({ version: 99, keep: true });

    await expect(readFile(gitignorePath, "utf8")).resolves.toBe(
      [
        "/sessions/",
        "/evidence/",
        "/current/*",
        "!/current/session.json",
        "/reports/*",
        "!/reports/*-review-passport.json",
        "!/reports/*-review-passport.md",
        ""
      ].join("\n")
    );
    await expect(readFile(join(root, "sessions", ".gitkeep"), "utf8")).rejects.toThrow();
    await expect(readFile(join(root, "reports", ".gitkeep"), "utf8")).rejects.toThrow();
    await expect(readFile(join(root, "evidence", ".gitkeep"), "utf8")).rejects.toThrow();
    await expect(readFile(join(root, "current", ".gitkeep"), "utf8")).rejects.toThrow();
  });

  it("seeds detected verification commands into newly created configs", async () => {
    const repoRoot = await createTempRepo();
    await writeFile(
      join(repoRoot, "package.json"),
      JSON.stringify(
        {
          scripts: {
            typecheck: "tsc --noEmit",
            test: "vitest run",
            build: "vite build"
          }
        },
        null,
        2
      )
    );

    const result = await initAgentFlight({
      repoRoot,
      now: new Date("2026-06-13T12:00:00.000Z")
    });

    expect(result.config.verification).toEqual({
      commands: ["npm run typecheck", "npm test", "npm run build"],
      profiles: {}
    });
    await expect(loadConfig(repoRoot)).resolves.toMatchObject({
      verification: {
        commands: ["npm run typecheck", "npm test", "npm run build"],
        profiles: {}
      }
    });
  });

  it("keeps verification commands empty when no proof scripts are detected", async () => {
    const repoRoot = await createTempRepo();
    await writeFile(
      join(repoRoot, "package.json"),
      JSON.stringify(
        {
          scripts: {
            dev: "vite"
          }
        },
        null,
        2
      )
    );

    const result = await initAgentFlight({
      repoRoot,
      now: new Date("2026-06-13T12:00:00.000Z")
    });

    expect(result.config.verification).toEqual({ commands: [], profiles: {} });
    await expect(loadConfig(repoRoot)).resolves.toMatchObject({
      verification: { commands: [], profiles: {} }
    });
  });

  it("loads legacy configs omitting verification, changedFileFilters, and projectReviewContract", async () => {
    const repoRoot = await createTempRepo();
    const root = join(repoRoot, ".agentflight");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "config.json"), JSON.stringify({ version: 1 }, null, 2));

    await expect(loadConfig(repoRoot)).resolves.toEqual({ version: 1 });
  });

  it("rejects corrupt, non-object, wrong-version, and malformed nested configs in loadConfig", async () => {
    const repoRoot = await createTempRepo();
    const root = join(repoRoot, ".agentflight");
    const configPath = join(root, "config.json");
    await mkdir(root, { recursive: true });

    const invalidCases = [
      "{not json",
      "null",
      "[]",
      '"string"',
      JSON.stringify({ version: 2 }),
      JSON.stringify({ version: 1, verification: { commands: [123] } }),
      JSON.stringify({ version: 1, verification: { profiles: { fast: "npm test" } } }),
      JSON.stringify({ version: 1, changedFileFilters: { ignore: [123] } }),
      JSON.stringify({ version: 1, projectReviewContract: "off" }),
      JSON.stringify({ version: 1, projectReviewContract: { enabled: true, rules: [{}] } }),
      JSON.stringify({ version: 1, engines: { projscan: { enabled: true, mode: "global" } } }),
      JSON.stringify({ version: 1, privacy: { localOnly: false, telemetry: true } })
    ];

    for (const content of invalidCases) {
      await writeFile(configPath, content, "utf8");
      await expect(loadConfig(repoRoot)).rejects.toThrow(".agentflight/config.json");
    }
  });

  it("reports unknown config keys as non-fatal warnings while still loading the config", async () => {
    const repoRoot = await createTempRepo();
    const root = join(repoRoot, ".agentflight");
    await mkdir(root, { recursive: true });
    const config = {
      ...createDefaultConfig({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") }),
      changedFileFilter: { ignore: [] },
      verifications: { commands: [] },
      changedFileFilters: { ignore: [], extra: true }
    };
    await writeFile(join(root, "config.json"), JSON.stringify(config, null, 2));

    const validation = validateAgentFlightConfig(config);
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(validation.warnings).toEqual(
      expect.arrayContaining([
        'Unknown config key "changedFileFilter".',
        'Unknown config key "verifications".',
        'Unknown config key "changedFileFilters.extra".'
      ])
    );

    await expect(loadConfig(repoRoot)).resolves.toMatchObject({ version: 1 });
  });

  it("preserves a user-edited .agentflight/.gitignore alongside an existing config.json", async () => {
    const repoRoot = await createTempRepo();
    const root = join(repoRoot, ".agentflight");
    const configPath = join(root, "config.json");
    const gitignorePath = join(root, ".gitignore");
    const customGitignore = "/sessions/\n/custom-local/\n";
    await mkdir(root, { recursive: true });
    await writeFile(configPath, JSON.stringify({ version: 1, projectName: "kept" }, null, 2));
    await writeFile(gitignorePath, customGitignore, "utf8");

    const result = await initAgentFlight({
      repoRoot,
      now: new Date("2026-06-13T12:00:00.000Z")
    });

    expect(result.created).toEqual([]);
    expect(result.skipped).toEqual(expect.arrayContaining([configPath, gitignorePath]));
    await expect(readFile(gitignorePath, "utf8")).resolves.toBe(customGitignore);
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({
      version: 1,
      projectName: "kept"
    });
  });

  it("rejects corrupt or null existing config.json without overwriting it during init", async () => {
    for (const badContent of ["{corrupt", "null\n"]) {
      const repoRoot = await createTempRepo();
      const root = join(repoRoot, ".agentflight");
      const configPath = join(root, "config.json");
      await mkdir(root, { recursive: true });
      await writeFile(configPath, badContent, "utf8");

      await expect(
        initAgentFlight({ repoRoot, now: new Date("2026-06-13T12:00:00.000Z") })
      ).rejects.toThrow(/\.agentflight\/config\.json.*left untouched/i);
      await expect(
        runInitCommand({
          repoRoot,
          now: new Date("2026-06-13T12:00:00.000Z"),
          tools: mockTools
        })
      ).rejects.toThrow(/\.agentflight\/config\.json.*left untouched/i);

      await expect(readFile(configPath, "utf8")).resolves.toBe(badContent);
    }
  });

  it("falls back to repo basename and detected command when existing config.json is partial", async () => {
    const repoRoot = await createTempRepo();
    const root = join(repoRoot, ".agentflight");
    const configPath = join(root, "config.json");
    await mkdir(root, { recursive: true });
    await writeFile(
      join(repoRoot, "package.json"),
      JSON.stringify({ scripts: { test: "vitest" } })
    );
    await writeFile(configPath, JSON.stringify({ version: 99, keep: true }, null, 2));

    const init = await runInitCommand({
      repoRoot,
      now: new Date("2026-06-13T12:00:00.000Z"),
      tools: mockTools
    });

    expect(init.output).toContain(`Project:\n${basename(repoRoot)}`);
    expect(init.output).not.toContain("Project:\nundefined");
    expect(init.output).toContain("agentflight verify -- npm test");
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({ version: 99, keep: true });
  });

  it("suggests detected verification command when existing config has empty verification.commands", async () => {
    const repoRoot = await createTempRepo();
    const root = join(repoRoot, ".agentflight");
    const configPath = join(root, "config.json");
    await mkdir(root, { recursive: true });
    await writeFile(
      join(repoRoot, "package.json"),
      JSON.stringify({ scripts: { typecheck: "tsc --noEmit", test: "vitest run" } })
    );
    await writeFile(
      configPath,
      JSON.stringify(
        {
          version: 1,
          projectName: "   ",
          verification: { commands: [] }
        },
        null,
        2
      )
    );

    const init = await runInitCommand({
      repoRoot,
      now: new Date("2026-06-13T12:00:00.000Z"),
      tools: mockTools
    });

    expect(init.output).toContain(`Project:\n${basename(repoRoot)}`);
    expect(init.output).toContain("agentflight verify -- npm run typecheck");
  });
});
