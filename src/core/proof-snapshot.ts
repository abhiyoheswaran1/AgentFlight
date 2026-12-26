import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readlink, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { ProofFileFingerprint, ProofSnapshot, ProofSnapshotSource } from "../types/index.js";

export interface BuildProofSnapshotOptions {
  repoRoot: string;
  changedFiles: string[];
  capturedAt: string;
  gitCommit: string | null;
  source?: ProofSnapshotSource | undefined;
  unavailableReason?: string | undefined;
}

export interface ProofSnapshotComparison {
  current: boolean;
  staleFiles: string[];
  reason: string;
}

export async function buildProofSnapshot(
  options: BuildProofSnapshotOptions
): Promise<ProofSnapshot> {
  const changedFiles = normalizeChangedFiles(options.changedFiles);
  const realRepo = await resolveRealRepoRoot(options.repoRoot);
  const files = await Promise.all(
    changedFiles.map((file) => fingerprintChangedFile(options.repoRoot, realRepo, file))
  );
  const sortedFiles = files.sort((left, right) => left.path.localeCompare(right.path));

  const snapshot: ProofSnapshot = {
    schemaVersion: 1,
    capturedAt: options.capturedAt,
    gitCommit: options.gitCommit,
    source: options.source ?? "git_status",
    changedFiles,
    hashAlgorithm: "sha256",
    files: sortedFiles,
    fingerprintHash: hashFingerprintRows(sortedFiles)
  };
  if (options.unavailableReason !== undefined) {
    snapshot.unavailableReason = options.unavailableReason;
  }
  return snapshot;
}

export function compareProofSnapshotToCurrent(
  proof: ProofSnapshot,
  current: ProofSnapshot
): ProofSnapshotComparison {
  if (!proof || typeof proof !== "object" || !Array.isArray(proof.files)) {
    const staleFiles = Array.isArray(current?.files)
      ? current.files.map((file) => file.path).sort((left, right) => left.localeCompare(right))
      : [];
    return {
      current: false,
      staleFiles,
      reason: "Proof snapshot is malformed or missing recorded file fingerprints."
    };
  }

  const proofFiles = new Map(proof.files.map((file) => [file.path, file]));
  const currentFiles = new Map(current.files.map((file) => [file.path, file]));
  const allPaths = new Set([...proofFiles.keys(), ...currentFiles.keys()]);

  if (
    typeof proof.fingerprintHash === "string" &&
    /^[a-f0-9]{64}$/i.test(proof.fingerprintHash) &&
    proof.fingerprintHash !== hashFingerprintRows(proof.files)
  ) {
    const staleFiles = [...allPaths].sort((left, right) => left.localeCompare(right));
    return {
      current: false,
      staleFiles,
      reason:
        "Proof snapshot fingerprint hash mismatch (proof snapshot was modified after capture)."
    };
  }

  const staleFiles: string[] = [];

  for (const path of allPaths) {
    const proofFile = proofFiles.get(path);
    const currentFile = currentFiles.get(path);
    if (!currentFile || !fingerprintsEqual(proofFile, currentFile)) {
      staleFiles.push(path);
    }
  }

  staleFiles.sort((left, right) => left.localeCompare(right));

  if (staleFiles.length === 0) {
    return {
      current: true,
      staleFiles,
      reason: "Verification proof matches the current changed-file state."
    };
  }

  return {
    current: false,
    staleFiles,
    reason: "Changed files were added or changed after proof was captured."
  };
}

function normalizeChangedFiles(files: string[]): string[] {
  return [...new Set(files.map(normalizeFilePath).filter(Boolean))].sort((left, right) =>
    left.localeCompare(right)
  );
}

function normalizeFilePath(file: string): string {
  return file
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/, "");
}

async function resolveRealRepoRoot(repoRoot: string): Promise<string> {
  const resolved = resolve(repoRoot);
  try {
    return await realpath(resolved);
  } catch {
    return resolved;
  }
}

function hasParentTraversalPrefix(rel: string): boolean {
  return rel === ".." || rel.startsWith("../") || rel.startsWith("..\\");
}

function isUnsafeRelativePath(repoRoot: string, file: string): boolean {
  if (file.includes("\0")) return true;
  if (isAbsolute(file) || /^[A-Za-z]:\//.test(file)) return true;
  if (file === ".." || file.startsWith("../") || file.split("/").includes("..")) return true;
  const repo = resolve(repoRoot);
  const absolutePath = resolve(repo, file);
  const rel = relative(repo, absolutePath);
  return hasParentTraversalPrefix(rel) || isAbsolute(rel);
}

function isInsideRealRepo(realRepo: string, targetPath: string): boolean {
  const rel = relative(realRepo, targetPath);
  return rel === "" || (!hasParentTraversalPrefix(rel) && !isAbsolute(rel));
}

async function fingerprintChangedFile(
  repoRoot: string,
  realRepo: string,
  file: string
): Promise<ProofFileFingerprint> {
  if (isUnsafeRelativePath(repoRoot, file)) {
    return {
      path: file,
      state: "unreadable",
      reason: "unsafe path outside repository root"
    };
  }

  const absolutePath = resolve(repoRoot, file);

  try {
    const stats = await lstat(absolutePath);
    if (stats.isSymbolicLink()) {
      const parentReal = await realpath(dirname(absolutePath));
      if (!isInsideRealRepo(realRepo, parentReal)) {
        return {
          path: file,
          state: "unreadable",
          reason: "path escapes repository root via symlink"
        };
      }
      const target = await readlink(absolutePath);
      return {
        path: file,
        state: "present",
        size: Buffer.byteLength(target, "utf8"),
        sha256: hashSymlinkTarget(target)
      };
    }

    if (!stats.isFile()) {
      return {
        path: file,
        state: "unreadable",
        reason: "not a regular file"
      };
    }

    const realTarget = await realpath(absolutePath);
    if (!isInsideRealRepo(realRepo, realTarget)) {
      return {
        path: file,
        state: "unreadable",
        reason: "path escapes repository root via symlink"
      };
    }

    return {
      path: file,
      state: "present",
      size: stats.size,
      sha256: await hashFile(realTarget)
    };
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return {
        path: file,
        state: "deleted"
      };
    }

    return {
      path: file,
      state: "unreadable",
      reason: error instanceof Error ? error.message : String(error)
    };
  }
}

function hashSymlinkTarget(target: string): string {
  return createHash("sha256").update(`symlink:${target}`).digest("hex");
}

function hashFile(path: string): Promise<string> {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolveHash(hash.digest("hex")));
  });
}

export function hashProofFingerprintRows(files: ProofFileFingerprint[]): string {
  return hashFingerprintRows(files);
}

function hashFingerprintRows(files: ProofFileFingerprint[]): string {
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(JSON.stringify(normalizeFingerprintForHash(file)));
    hash.update("\n");
  }
  return hash.digest("hex");
}

function normalizeFingerprintForHash(file: ProofFileFingerprint): Record<string, unknown> {
  return {
    path: file.path,
    state: file.state,
    size: file.size ?? null,
    sha256: file.sha256 ?? null,
    reason: file.reason ?? null
  };
}

function fingerprintsEqual(
  proof: ProofFileFingerprint | undefined,
  current: ProofFileFingerprint
): boolean {
  if (!proof) return false;
  if (proof.state === "unreadable" || current.state === "unreadable") return false;
  return (
    proof.path === current.path &&
    proof.state === current.state &&
    proof.size === current.size &&
    proof.sha256 === current.sha256
  );
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}
