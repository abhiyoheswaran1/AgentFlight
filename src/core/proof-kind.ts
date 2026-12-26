import { parseCommandLine } from "./verification-runs.js";
import type { VerificationProofKind } from "../types/index.js";

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const PACKAGE_EXEC_RUNNERS = new Set(["npx", "pnpx", "bunx"]);
const TEST_EXECUTABLES = new Set(["vitest", "jest", "mocha", "playwright", "cypress"]);

const PACKAGE_MANAGER_VALUE_FLAGS = new Set([
  "--prefix",
  "-C",
  "--cwd",
  "--dir",
  "--filter",
  "-F",
  "--filter-prod",
  "--workspace",
  "-w",
  "--config",
  "--registry",
  "--loglevel",
  "--log-level",
  "--reporter",
  "--store-dir",
  "--cache",
  "--userconfig",
  "--globalconfig",
  "--workspace-concurrency",
  "--mode"
]);

const PACKAGE_EXEC_VALUE_FLAGS = new Set(["-p", "--package", "-c", "--call", "--cwd"]);

export function classifyVerificationProofKind(command: string): VerificationProofKind {
  const tokens = tokenizeCommand(command);
  if (tokens.length === 0) return "unknown";

  const commandIndex = skipLeadingEnvAssignments(tokens, 0);
  if (commandIndex >= tokens.length) return "unknown";

  const matched = classifyFromIndex(tokens, commandIndex);
  if (matched) return matched;

  return classifyFallbackTokens(tokens, commandIndex);
}

function tokenizeCommand(command: string): string[] {
  try {
    return parseCommandLine(command);
  } catch {
    return command.trim().split(/\s+/).filter(Boolean);
  }
}

function skipLeadingEnvAssignments(tokens: string[], startIndex: number): number {
  let index = startIndex;
  while (index < tokens.length) {
    const token = tokens[index]!;
    if (index === startIndex && normalizeExecutableName(token) === "env") {
      index += 1;
      continue;
    }
    if (/^[a-z_][a-z0-9_]*=/i.test(token)) {
      index += 1;
      continue;
    }
    break;
  }
  return index;
}

function classifyFromIndex(tokens: string[], index: number): VerificationProofKind | null {
  const token = tokens[index];
  if (!token) return null;

  const executable = normalizeExecutableName(token);

  if (PACKAGE_EXEC_RUNNERS.has(executable)) {
    const targetIndex = skipFlags(tokens, index + 1, PACKAGE_EXEC_VALUE_FLAGS);
    return targetIndex < tokens.length ? classifyFromIndex(tokens, targetIndex) : null;
  }

  if (PACKAGE_MANAGERS.has(executable)) {
    return classifyPackageManagerCommand(tokens, index + 1, executable);
  }

  return classifyExecutable(executable);
}

function classifyPackageManagerCommand(
  tokens: string[],
  startIndex: number,
  packageManager: string
): VerificationProofKind | null {
  let index = skipFlags(tokens, startIndex, PACKAGE_MANAGER_VALUE_FLAGS);
  if (index >= tokens.length) return null;

  let subcommand = tokens[index]!.toLowerCase();

  if (packageManager === "yarn" && subcommand === "workspace") {
    // Skip `workspace <name>` before inspecting the workspace subcommand.
    index = skipFlags(tokens, index + 2, PACKAGE_MANAGER_VALUE_FLAGS);
    if (index >= tokens.length) return null;
    subcommand = tokens[index]!.toLowerCase();
  }

  if (subcommand === "ci" || subcommand === "install") return "install";
  if (subcommand === "test" || subcommand === "t" || subcommand === "tst") return "test";

  if (
    subcommand === "exec" ||
    subcommand === "dlx" ||
    (packageManager === "bun" && subcommand === "x")
  ) {
    const targetIndex = skipFlags(tokens, index + 1, PACKAGE_EXEC_VALUE_FLAGS);
    return targetIndex < tokens.length ? classifyFromIndex(tokens, targetIndex) : null;
  }

  if (subcommand === "run" || subcommand === "run-script") {
    const scriptIndex = skipFlags(tokens, index + 1, PACKAGE_MANAGER_VALUE_FLAGS);
    const scriptName = tokens[scriptIndex];
    if (!scriptName) return null;
    return classifyProofToken(scriptName);
  }

  const directScriptKind = classifyProofToken(subcommand);
  if (directScriptKind) return directScriptKind;

  return classifyExecutable(normalizeExecutableName(tokens[index]!));
}

function classifyExecutable(executable: string): VerificationProofKind | null {
  if (TEST_EXECUTABLES.has(executable)) return "test";
  if (executable === "tsc") return "typecheck";
  if (executable === "eslint") return "lint";
  return null;
}

function skipFlags(tokens: string[], startIndex: number, valueFlags: Set<string>): number {
  let index = startIndex;
  while (index < tokens.length) {
    const token = tokens[index]!;
    if (token === "--") {
      return index + 1;
    }
    if (!token.startsWith("-") || token === "-") {
      return index;
    }
    const flagName = token.includes("=") ? token.slice(0, token.indexOf("=")) : token;
    const hasInlineValue = token.includes("=");
    const normalizedFlag = flagName.startsWith("--") ? flagName.toLowerCase() : flagName;
    index += 1;
    if (!hasInlineValue && valueFlags.has(normalizedFlag) && index < tokens.length) {
      index += 1;
    }
  }
  return index;
}

function classifyFallbackTokens(tokens: string[], startIndex: number): VerificationProofKind {
  for (let index = startIndex; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token === "--" || token.startsWith("-") || isPathToken(token)) continue;
    const kind = classifyProofToken(token);
    if (kind) return kind;
  }
  return "unknown";
}

function classifyProofToken(token: string): VerificationProofKind | null {
  const parts = token
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (
    parts.some(
      (part) =>
        part === "vitest" ||
        part === "jest" ||
        part === "mocha" ||
        part === "playwright" ||
        part === "cypress" ||
        part === "e2e" ||
        part === "test" ||
        part === "verify"
    )
  ) {
    return "test";
  }
  if (parts.some((part) => part === "build")) return "build";
  if (parts.some((part) => part === "typecheck" || part === "tsc")) return "typecheck";
  if (parts.some((part) => part === "lint" || part === "eslint")) return "lint";
  return null;
}

function normalizeExecutableName(token: string): string {
  const normalized = token.toLowerCase().replaceAll("\\", "/");
  const lastSlash = normalized.lastIndexOf("/");
  const base = lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1);
  return base.replace(/\.(cmd|exe|ps1|bat)$/, "");
}

function isPathToken(token: string): boolean {
  return (
    token.includes("/") ||
    token.includes("\\") ||
    token === "." ||
    token === ".." ||
    /\.[a-z0-9]+$/i.test(token)
  );
}
