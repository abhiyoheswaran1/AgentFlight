import type { VerificationRun } from "../types/index.js";

interface CommandParseState {
  args: string[];
  current: string;
  quote: "'" | '"' | null;
  escaping: boolean;
  hasToken: boolean;
}

export function parseCommandLine(command: string): string[] {
  const state: CommandParseState = {
    args: [],
    current: "",
    quote: null,
    escaping: false,
    hasToken: false
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    if (!state.escaping && state.quote === null) {
      const operator = readUnquotedShellOperator(command, index);
      if (operator) {
        throw new Error(
          `Unsupported shell operator "${operator}" in verification command "${command}". AgentFlight executes commands without a shell; split chained commands into separate entries.`
        );
      }
    }
    consumeCommandChar(state, char);
  }

  finishCommandParse(state);

  return state.args;
}

export function normalizeCommandString(command: string): string {
  try {
    const parsed = parseCommandLine(command);
    return parsed.length > 0 ? formatCommand(parsed) : command.trim();
  } catch {
    return command.trim().replace(/\s+/g, " ");
  }
}

export function getUnresolvedFailedRuns(runs: VerificationRun[]): VerificationRun[] {
  const laterPassedCommands = new Set<string>();
  const unresolved: VerificationRun[] = [];

  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    if (!run) continue;

    const command = normalizeCommandString(run.command);
    if (run.status === "passed") {
      laterPassedCommands.add(command);
      continue;
    }

    if (!laterPassedCommands.has(command)) {
      unresolved.unshift(run);
    }
  }

  return unresolved;
}

export function formatCommand(args: string[]): string {
  return args.map(formatCommandArg).join(" ");
}

function formatCommandArg(arg: string): string {
  if (/^[A-Za-z0-9_./:=@+-]+$/.test(arg)) return arg;
  return JSON.stringify(arg);
}

function consumeCommandChar(state: CommandParseState, char: string): void {
  if (consumeEscapedChar(state, char)) return;
  if (state.quote === "'") {
    if (char === "'") {
      state.quote = null;
    } else {
      state.current += char;
    }
    return;
  }
  if (beginEscape(state, char)) return;
  if (consumeQuotedChar(state, char)) return;
  if (beginQuote(state, char)) return;
  if (consumeWhitespace(state, char)) return;

  state.current += char;
  state.hasToken = true;
}

function readUnquotedShellOperator(command: string, index: number): string | null {
  const twoChar = command.slice(index, index + 2);
  if (twoChar === "&&" || twoChar === "||") return twoChar;
  const char = command[index];
  if (char === ";" || char === "|" || char === ">" || char === "<") return char;
  return null;
}

function consumeEscapedChar(state: CommandParseState, char: string): boolean {
  if (!state.escaping) return false;
  if (state.quote === '"') {
    if (char === '"' || char === "\\" || char === "$" || char === "`") {
      state.current += char;
    } else {
      state.current += `\\${char}`;
    }
  } else {
    state.current += char;
  }
  state.escaping = false;
  state.hasToken = true;
  return true;
}

function beginEscape(state: CommandParseState, char: string): boolean {
  if (char !== "\\") return false;
  state.escaping = true;
  state.hasToken = true;
  return true;
}

function consumeQuotedChar(state: CommandParseState, char: string): boolean {
  if (!state.quote) return false;
  if (char === state.quote) {
    state.quote = null;
  } else {
    state.current += char;
  }
  return true;
}

function beginQuote(state: CommandParseState, char: string): boolean {
  if (char !== "'" && char !== '"') return false;
  state.quote = char;
  state.hasToken = true;
  return true;
}

function consumeWhitespace(state: CommandParseState, char: string): boolean {
  if (!/\s/.test(char)) return false;
  pushCurrentArg(state);
  return true;
}

function finishCommandParse(state: CommandParseState): void {
  if (state.escaping) state.current += "\\";
  pushCurrentArg(state);
}

function pushCurrentArg(state: CommandParseState): void {
  if (!state.hasToken) return;
  state.args.push(state.current);
  state.current = "";
  state.hasToken = false;
}
