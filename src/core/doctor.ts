import type { DoctorCheck, DoctorResult } from "../types/index.js";

export type DoctorConfigState =
  | "missing"
  | "invalid_json"
  | "invalid_schema"
  | "unreadable"
  | "valid";

export interface DoctorEvaluationInput {
  nodeVersion: string;
  npmVersion: string | null;
  gitAvailable: boolean;
  gitInWorktree?: boolean | undefined;
  packageManager: string | null;
  repoRoot: string | null;
  agentFlightExists: boolean;
  configValid: boolean;
  configState?: DoctorConfigState | undefined;
  configErrors?: string[] | undefined;
  configWarnings?: string[] | undefined;
  writable: boolean;
  currentSessionExists: boolean;
  projscanAvailable: boolean;
  projscanVersion?: string | undefined;
  projscanWarnings?: string[] | undefined;
  agentloopkitAvailable: boolean;
  agentloopkitVersion?: string | undefined;
  agentloopkitWarnings?: string[] | undefined;
  configuredVerificationCommands?: number | undefined;
  detectedVerificationCommands?: string[] | undefined;
  projscanMemoryPresent?: boolean | undefined;
  projscanMemoryIgnored?: boolean | undefined;
  scripts: {
    test: boolean;
    build: boolean;
    typecheck: boolean;
    lint: boolean;
  };
}

export function evaluateDoctorChecks(input: DoctorEvaluationInput): DoctorResult {
  const checks: DoctorCheck[] = [];
  const nodeMajor = parseNodeMajor(input.nodeVersion);

  checks.push(
    nodeMajor >= 20
      ? ok("Node.js version", `${input.nodeVersion} satisfies AgentFlight's Node.js 20+ target.`)
      : error(
          "Node.js version",
          `${input.nodeVersion} is below AgentFlight's Node.js 20+ target.`,
          "Install Node.js 20 or newer."
        )
  );

  checks.push(
    input.npmVersion
      ? ok("npm availability", `npm ${input.npmVersion} is available.`)
      : error("npm availability", "npm is not available.", "Install npm with Node.js 20 or newer.")
  );

  checks.push(gitAvailabilityCheck(input));

  checks.push(
    input.repoRoot
      ? ok("repository root", "Repository root detected.")
      : error(
          "repository root",
          "Unable to determine repository root.",
          "Run AgentFlight from inside a git repository or project directory."
        )
  );

  checks.push(
    input.packageManager
      ? ok("package manager", input.packageManager)
      : warning(
          "package manager",
          "No package manager lockfile was detected.",
          "Run npm install or add a package manager lockfile."
        )
  );

  checks.push(
    input.agentFlightExists
      ? ok(".agentflight presence", ".agentflight exists.")
      : warning(
          ".agentflight presence",
          ".agentflight has not been initialized.",
          "Run agentflight init."
        )
  );

  checks.push(configValidityCheck(input));

  checks.push(
    input.writable
      ? ok(
          ".agentflight writable",
          input.agentFlightExists
            ? ".agentflight is writable."
            : "Repository directory is writable for .agentflight initialization."
        )
      : error(
          ".agentflight writable",
          input.agentFlightExists
            ? ".agentflight is not writable."
            : "Repository directory is not writable for .agentflight initialization.",
          "Check filesystem permissions."
        )
  );

  checks.push(
    input.currentSessionExists
      ? ok("current session", "A current session exists.")
      : ok(
          "current session",
          'No current session is active. Run agentflight start --task "..." when you begin work.'
        )
  );

  checks.push(
    toolAvailabilityCheck(
      "ProjScan",
      input.projscanAvailable,
      "projscan@latest",
      "projscan --help",
      input.projscanVersion,
      input.projscanWarnings
    )
  );

  checks.push(
    toolAvailabilityCheck(
      "AgentLoopKit",
      input.agentloopkitAvailable,
      "agentloopkit@latest",
      "agentloopkit doctor",
      input.agentloopkitVersion,
      input.agentloopkitWarnings
    )
  );

  if (input.configuredVerificationCommands !== undefined) {
    checks.push(verificationCommandsCheck(input));
  }

  if (input.projscanMemoryPresent) {
    checks.push(
      input.projscanMemoryIgnored
        ? ok(
            "generated tool state",
            ".projscan-memory/memory.json is filtered by changedFileFilters.ignore."
          )
        : warning(
            "generated tool state",
            ".projscan-memory/memory.json is present and remains reviewable.",
            'If ProjScan memory is generated evidence in this repo, add ".projscan-memory/**" to changedFileFilters.ignore in .agentflight/config.json.'
          )
    );
  }

  for (const script of ["test", "build", "typecheck", "lint"] as const) {
    checks.push(rootScriptCheck(script, input));
  }

  return {
    status: checks.some((check) => check.status === "error")
      ? "error"
      : checks.some((check) => check.status === "warning")
        ? "warning"
        : "ok",
    checks
  };
}

function gitAvailabilityCheck(input: DoctorEvaluationInput): DoctorCheck {
  if (!input.gitAvailable) {
    return warning(
      "git availability",
      "git is not available or this repo cannot run git commands.",
      "Install git or run AgentFlight inside a git repository."
    );
  }

  if (input.gitInWorktree === false) {
    return warning(
      "git availability",
      "git is installed, but this directory is not inside a git repository.",
      "Run git init or run AgentFlight inside a git repository."
    );
  }

  return ok("git availability", "git is available.");
}

function toolAvailabilityCheck(
  label: "ProjScan" | "AgentLoopKit",
  available: boolean,
  packageName: string,
  inspectCommand: string,
  version?: string,
  warnings?: string[]
): DoctorCheck {
  const name = `${label} availability`;
  if (!available) {
    return warning(
      name,
      `${label} is not currently available.`,
      `Install ${label.toLowerCase()} locally or allow AgentFlight to use npx ${packageName}.`
    );
  }

  const versionLabel = version ? ` ${version}` : "";
  const activeWarnings = (warnings ?? []).map((item) => item.trim()).filter(Boolean);
  if (activeWarnings.length > 0) {
    return warning(
      name,
      `${label}${versionLabel} is available with warnings: ${activeWarnings.join("; ")}`,
      `Run ${inspectCommand} for details.`
    );
  }

  return ok(name, `${label}${versionLabel} is available.`);
}

function configValidityCheck(input: DoctorEvaluationInput): DoctorCheck {
  if (!input.configValid) {
    const detail =
      input.configErrors && input.configErrors.length > 0
        ? ` (${input.configErrors.join("; ")})`
        : "";
    if (input.configState === "missing") {
      return error(
        "config validity",
        ".agentflight/config.json is missing.",
        "Run agentflight init."
      );
    }
    if (input.configState === "invalid_json") {
      return error(
        "config validity",
        `.agentflight/config.json contains invalid JSON${detail}.`,
        "Fix the JSON syntax in .agentflight/config.json or remove the file before running agentflight init (init will not overwrite an existing file)."
      );
    }
    if (input.configState === "unreadable") {
      return error(
        "config validity",
        `.agentflight/config.json could not be read${detail}.`,
        "Check filesystem permissions and verify .agentflight/config.json is a readable regular file."
      );
    }
    if (input.configState === "invalid_schema") {
      return error(
        "config validity",
        `.agentflight/config.json is invalid${detail}.`,
        "Fix the invalid fields in .agentflight/config.json or remove the file before running agentflight init (init will not overwrite an existing file)."
      );
    }
    return error(
      "config validity",
      `.agentflight/config.json is missing or invalid${detail}.`,
      "Run agentflight init or fix config.json."
    );
  }

  if (input.configWarnings && input.configWarnings.length > 0) {
    return warning(
      "config validity",
      `.agentflight/config.json is valid with warnings: ${input.configWarnings.join("; ")}`,
      "Remove or rename unknown keys in .agentflight/config.json."
    );
  }

  return ok("config validity", ".agentflight/config.json is valid.");
}

function verificationCommandsCheck(input: DoctorEvaluationInput): DoctorCheck {
  const count = Math.max(0, input.configuredVerificationCommands ?? 0);
  if (count > 0) {
    return ok(
      "verification commands",
      `.agentflight/config.json has ${count} configured verification ${count === 1 ? "command" : "commands"}.`
    );
  }

  if (hasPackageProofScript(input.scripts)) {
    return warning(
      "verification commands",
      ".agentflight/config.json has no configured verification commands, but package proof scripts are available.",
      buildVerificationCommandsSuggestedFix(input.detectedVerificationCommands)
    );
  }

  return ok(
    "verification commands",
    "No configured verification commands and no package proof scripts detected."
  );
}

function hasPackageProofScript(input: DoctorEvaluationInput["scripts"]): boolean {
  return input.test || input.build || input.typecheck || input.lint;
}

function rootScriptCheck(
  script: "test" | "build" | "typecheck" | "lint",
  input: DoctorEvaluationInput
): DoctorCheck {
  if (input.scripts[script]) {
    return ok(`${script} script`, `npm run ${script} is configured.`);
  }

  if ((input.configuredVerificationCommands ?? 0) > 0) {
    return ok(
      `${script} script`,
      `No root npm run ${script} script detected; configured verification commands will be used.`
    );
  }

  return warning(
    `${script} script`,
    `npm run ${script} is not configured.`,
    `Add a ${script} script to package.json.`
  );
}

function buildVerificationCommandsSuggestedFix(commands: string[] | undefined): string {
  const suggestions = (commands ?? [])
    .filter((command) => command.trim().length > 0)
    .slice(0, 4)
    .map((command) => `agentflight verify -- ${command}`);

  if (suggestions.length === 0) {
    return "Add commands under verification.commands or run agentflight verify -- <command> explicitly.";
  }

  return [
    "Try one of:",
    ...suggestions.map((suggestion) => `- ${suggestion}`),
    "To make one command the default, add it under verification.commands."
  ].join("\n");
}

function parseNodeMajor(version: string): number {
  const match = /^v?(\d+)/.exec(version);
  return match ? Number(match[1]) : 0;
}

function ok(name: string, message: string): DoctorCheck {
  return { name, status: "ok", message };
}

function warning(name: string, message: string, suggestedFix?: string): DoctorCheck {
  return suggestedFix
    ? { name, status: "warning", message, suggestedFix }
    : { name, status: "warning", message };
}

function error(name: string, message: string, suggestedFix?: string): DoctorCheck {
  return suggestedFix
    ? { name, status: "error", message, suggestedFix }
    : { name, status: "error", message };
}
