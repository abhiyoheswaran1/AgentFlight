import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathExists } from "./fs-safe.js";
import type { PackageJsonLike } from "./verification.js";

const supportedPackageManagers = new Set(["npm", "pnpm", "yarn", "bun"]);

export async function readPackageJson(repoRoot: string): Promise<PackageJsonLike> {
  const raw = await readRawPackageJson(repoRoot);
  if (!raw) return {};

  const scripts = normalizeScripts(raw.scripts);
  return scripts ? { scripts } : {};
}

export async function detectPackageManager(repoRoot: string): Promise<string | null> {
  if (await pathExists(join(repoRoot, "package-lock.json"))) return "npm";
  if (await pathExists(join(repoRoot, "pnpm-lock.yaml"))) return "pnpm";
  if (await pathExists(join(repoRoot, "yarn.lock"))) return "yarn";
  if (await pathExists(join(repoRoot, "bun.lockb"))) return "bun";
  if (await pathExists(join(repoRoot, "bun.lock"))) return "bun";

  const rawPackageJson = await readRawPackageJson(repoRoot);
  if (!rawPackageJson) {
    return (await pathExists(join(repoRoot, "package.json"))) ? "npm" : null;
  }

  return parsePackageManagerField(rawPackageJson.packageManager) ?? "npm";
}

async function readRawPackageJson(repoRoot: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8"));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeScripts(value: unknown): Record<string, string> | undefined {
  if (!isPlainObject(value)) return undefined;

  const scripts: Record<string, string> = {};
  for (const [name, command] of Object.entries(value)) {
    if (typeof command === "string" && command.trim().length > 0) {
      scripts[name] = command;
    }
  }
  return scripts;
}

function parsePackageManagerField(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const name = trimmed.split("@")[0]?.trim().toLowerCase();
  return name && supportedPackageManagers.has(name) ? name : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
