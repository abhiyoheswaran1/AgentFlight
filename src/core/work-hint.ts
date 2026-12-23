export const WORK_HINT_LINE =
  "Using this at work? https://www.baseframelabs.com/team (set BASEFRAME_NO_WORK_HINT=1 to hide)";

export const CI_ENV_VARS = [
  "CI",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "CIRCLECI",
  "BUILDKITE",
  "JENKINS_URL",
  "TF_BUILD"
] as const;

const SUPPRESSED_COMMANDS = new Set(["report", "resume"]);
const HELP_OR_VERSION_FLAGS = new Set(["--help", "-h", "--version", "-V"]);
const NO_WORK_HINT_TRUE_VALUES = new Set(["1", "true", "yes"]);

export interface WorkHintContext {
  argv?: readonly string[] | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  commandName?: string | undefined;
  format?: string | undefined;
  exitCode?: number | undefined;
  noWorkHint?: boolean | undefined;
}

export function isCiEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return CI_ENV_VARS.some((name) => isTruthyCiValue(env[name]));
}

export function isWorkHintDisabledByEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.BASEFRAME_NO_WORK_HINT;
  if (raw === undefined) return false;
  return NO_WORK_HINT_TRUE_VALUES.has(raw.trim().toLowerCase());
}

export function stripNoWorkHintArg(args: readonly string[]): {
  args: string[];
  disabled: boolean;
} {
  const cleaned: string[] = [];
  let disabled = false;
  let afterDoubleDash = false;

  for (const arg of args) {
    if (afterDoubleDash) {
      cleaned.push(arg);
      continue;
    }
    if (arg === "--") {
      afterDoubleDash = true;
      cleaned.push(arg);
      continue;
    }
    if (arg === "--no-work-hint") {
      disabled = true;
      continue;
    }
    cleaned.push(arg);
  }

  return { args: cleaned, disabled };
}

export function shouldShowWorkHint(context: WorkHintContext = {}): boolean {
  const exitCode = context.exitCode ?? 0;
  if (exitCode !== 0) return false;

  if (context.noWorkHint === true) return false;

  const env = context.env ?? process.env;
  if (isCiEnvironment(env)) return false;
  if (isWorkHintDisabledByEnv(env)) return false;

  if (context.format?.trim().toLowerCase() === "json") return false;
  if (context.commandName && SUPPRESSED_COMMANDS.has(context.commandName)) return false;

  const args = context.argv ?? [];
  if (isSuppressedByArgs(args, context.commandName === undefined)) return false;

  return true;
}

function isTruthyCiValue(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 && normalized !== "0" && normalized !== "false";
}

function isSuppressedByArgs(args: readonly string[], inspectSubcommand: boolean): boolean {
  let subcommand: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg === "--") break;

    if (arg === "--no-work-hint" || arg === "--json" || HELP_OR_VERSION_FLAGS.has(arg)) {
      return true;
    }

    if (arg === "--format") {
      const next = args[i + 1];
      if (next?.trim().toLowerCase() === "json") {
        return true;
      }
      i += 1;
      continue;
    }

    if (arg.startsWith("--format=")) {
      const value = arg.slice("--format=".length).trim().toLowerCase();
      if (value === "json") {
        return true;
      }
      continue;
    }

    if (inspectSubcommand && subcommand === undefined && !arg.startsWith("-")) {
      subcommand = arg;
      if (SUPPRESSED_COMMANDS.has(subcommand)) {
        return true;
      }
    }
  }

  return false;
}
