// biome-ignore-all lint/performance/useTopLevelRegex: The key checks keep their regexes next to the code that uses them.
/** Reads the KEY=VALUE input of `prisma project variable add` and `update`:
 *  one positional assignment, or every assignment in a dotenv file. Also
 *  checks the key that `delete` names. */
import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  CliStructuredError,
  type NextAction,
} from "@prisma/cli-engine/protocol";
import {
  formatCommandArgument,
  projectArgument,
} from "../../command-arguments";

export interface VariableAssignment {
  readonly key: string;
  readonly value: string;
}

type WriteCommand = "add" | "update";

/** The group and project a command was run against, as the user gave
 *  them, so that a command it suggests acts on the same ones. */
export interface VariableTarget {
  readonly group: string;
  readonly project: string | undefined;
}

/** The target's `--group`, and its `--project` when the user gave one,
 *  quoted for the shell. */
export function targetFlags(target: VariableTarget): string {
  return `--group ${formatCommandArgument(target.group)}${projectArgument(target.project)}`;
}

const KEY_SHAPE = /^[A-Z_][A-Z0-9_]*$/;
const MAX_KEY_LENGTH = 256;
const MAX_VALUE_BYTES = 8192;

/** A command that needs a key or value only the user has is named in the
 *  fix's text, never as a run-command: run as given, it would write the
 *  example value. */
function usageError(
  code: `VARIABLE.${string}`,
  summary: string,
  why: string,
  fix: string,
  commands: readonly NextAction[] = [],
): CliStructuredError {
  return new CliStructuredError(code, summary, {
    why,
    nextActions: [{ kind: "user-choice", label: fix }, ...commands],
  });
}

/** Returns why `key` is not a valid variable key, or null when it is. */
function invalidKeyReason(key: string): string | null {
  if (key.length === 0) {
    return "The key is empty.";
  }
  if (key.length > MAX_KEY_LENGTH) {
    return `The key is longer than ${MAX_KEY_LENGTH} characters.`;
  }
  if (/^[0-9]/.test(key)) {
    return "The key starts with a digit. Keys start with an uppercase letter or an underscore.";
  }
  if (!KEY_SHAPE.test(key)) {
    return "Keys contain only uppercase letters, digits, and underscores, and start with a letter or an underscore.";
  }
  return null;
}

/** Fails with VARIABLE.KEY_INVALID unless `key` is a valid variable key. */
export function validateKey(
  key: string,
  command: WriteCommand | "delete",
  target: VariableTarget,
): void {
  const reason = invalidKeyReason(key);
  if (reason === null) {
    return;
  }
  if (command === "delete") {
    const list = `prisma project variable list ${targetFlags(target)}`;
    throw usageError(
      "VARIABLE.KEY_INVALID",
      `Variable key "${key}" is not valid`,
      reason,
      "Pass a key that the group has.",
      [{ kind: "run-command", label: list, command: list }],
    );
  }
  throw usageError(
    "VARIABLE.KEY_INVALID",
    `Variable key "${key}" is not valid`,
    reason,
    `Use a key such as STRIPE_KEY: \`prisma project variable ${command} STRIPE_KEY=<value> ${targetFlags(target)}\`.`,
  );
}

/** Parses `KEY=VALUE`, or `KEY` alone to read the value from `env`. */
export function parseAssignment(
  raw: string | undefined,
  command: WriteCommand,
  env: Readonly<Record<string, string | undefined>>,
  target: VariableTarget,
): VariableAssignment {
  if (raw === undefined || raw.length === 0) {
    throw usageError(
      "VARIABLE.ASSIGNMENT_REQUIRED",
      `prisma project variable ${command} requires KEY=VALUE or --file`,
      "No variable was given.",
      `Pass the variable as KEY=VALUE, as in \`prisma project variable ${command} KEY=<value> ${targetFlags(target)}\`, or a dotenv file with --file.`,
    );
  }

  const separatorIndex = raw.indexOf("=");
  if (separatorIndex === -1) {
    validateKey(raw, command, target);
    const value = env[raw];
    if (value === undefined || value.length === 0) {
      throw usageError(
        "VARIABLE.VALUE_MISSING",
        `No value for "${raw}"`,
        `Only the key was given, and ${raw} is not set in the current environment.`,
        `Pass KEY=VALUE, as in \`prisma project variable ${command} ${raw}=<value> ${targetFlags(target)}\`, or set ${raw} in your shell first.`,
      );
    }
    if (Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES) {
      throw usageError(
        "VARIABLE.VALUE_TOO_LONG",
        `"${raw}" exceeds the ${MAX_VALUE_BYTES}-byte UTF-8 value limit`,
        "The value from the shell environment is too long.",
        "Shorten the value or store it in a secret manager.",
      );
    }
    return { key: raw, value };
  }

  const key = raw.slice(0, separatorIndex);
  const value = raw.slice(separatorIndex + 1);
  validateKey(key, command, target);
  if (value.length === 0) {
    throw usageError(
      "VARIABLE.VALUE_EMPTY",
      `"${key}" has an empty value`,
      "Nothing follows the = sign.",
      "Pass a value, or use prisma project variable delete to remove the variable.",
    );
  }
  if (Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES) {
    throw usageError(
      "VARIABLE.VALUE_TOO_LONG",
      `"${key}" exceeds the ${MAX_VALUE_BYTES}-byte UTF-8 value limit`,
      "The value is too long.",
      "Shorten the value or store it in a secret manager.",
    );
  }
  return { key, value };
}

/** Reads every KEY=VALUE assignment from a dotenv file, in file order. */
export async function readDotenvFile(
  cwd: string,
  filePath: string,
  command: WriteCommand,
  target: VariableTarget,
): Promise<VariableAssignment[]> {
  let contents: string;
  try {
    contents = await readFile(path.resolve(cwd, filePath), "utf8");
  } catch (error) {
    throw usageError(
      "VARIABLE.FILE_UNREADABLE",
      `Could not read "${filePath}"`,
      error instanceof Error ? error.message : "The file could not be read.",
      `Pass the path of a readable dotenv file, as in \`prisma project variable ${command} --file <path> ${targetFlags(target)}\`.`,
    );
  }

  return parseDotenvContents(contents, filePath);
}

export function parseDotenvContents(
  contents: string,
  filePath: string,
): VariableAssignment[] {
  const assignments = readDotenvAssignments(contents);
  if (assignments.length === 0) {
    throw usageError(
      "VARIABLE.FILE_EMPTY",
      `No variables found in "${filePath}"`,
      "The file has no KEY=VALUE lines.",
      "Pass a dotenv file with at least one KEY=VALUE line.",
    );
  }

  const firstLine = new Map<string, number>();
  for (const { key, line } of assignments) {
    const reason = invalidKeyReason(key);
    if (reason !== null) {
      throw usageError(
        "VARIABLE.KEY_INVALID",
        `Variable key "${key}" in "${filePath}" is not valid`,
        `Line ${line}: ${reason}`,
        "Fix the key in the file and run the command again.",
      );
    }
    const earlier = firstLine.get(key);
    if (earlier !== undefined) {
      throw usageError(
        "VARIABLE.FILE_DUPLICATE_KEY",
        `"${key}" is set twice in "${filePath}"`,
        `Lines ${earlier} and ${line} both set ${key}.`,
        "Keep one line for each key.",
      );
    }
    firstLine.set(key, line);
  }

  return assignments.map(({ key, value, line }) => {
    if (value.length === 0) {
      throw usageError(
        "VARIABLE.VALUE_EMPTY",
        `"${key}" in "${filePath}" has an empty value`,
        `Line ${line} sets ${key} to an empty value.`,
        "Give the key a value, or remove its line from the file.",
      );
    }
    if (Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES) {
      throw usageError(
        "VARIABLE.VALUE_TOO_LONG",
        `"${key}" in "${filePath}" exceeds the ${MAX_VALUE_BYTES}-byte UTF-8 value limit`,
        `Line ${line}: the value is too long.`,
        "Shorten the value or store it in a secret manager.",
      );
    }
    return { key, value };
  });
}

/** dotenv 17's line pattern. dotenv's `parse` keeps only the last value of
 *  a key, so a key set twice cannot be seen through it; this reads every
 *  assignment with the same pattern and the same value rules instead. */
const DOTENV_LINE =
  /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gm;

/** Every assignment in a dotenv file, in file order, with the line its key
 *  is on and the value dotenv would give it. */
function readDotenvAssignments(
  contents: string,
): Array<{ key: string; value: string; line: number }> {
  const text = contents.replace(/\r\n?/gm, "\n");
  return [...text.matchAll(DOTENV_LINE)].map((match) => {
    const raw = (match[2] ?? "").trim();
    let value = raw.replace(/^(['"`])([\s\S]*)\1$/gm, "$2");
    if (raw.startsWith('"')) {
      value = value.replace(/\\n/g, "\n").replace(/\\r/g, "\r");
    }
    const keyStart = match.index + match[0].search(/\S/);
    const line = text.slice(0, keyStart).split("\n").length;
    return { key: match[1] ?? "", value, line };
  });
}
