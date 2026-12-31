/** Shows what a command changed in the user's files: each changed line with its number. */
import type { Block, Span } from "@prisma/cli-engine";

export interface FileChange {
  /** Relative to the working directory. */
  readonly path: string;
  /** Undefined for a file that did not exist. */
  readonly before: string | undefined;
  readonly after: string;
  /** The command that changed the file, for a file whose lines are not shown. */
  readonly by?: string;
}

const NUMBER_WIDTH = 4;
const LINE_BREAK = /\r?\n/;

export function fileChangeBlock(change: FileChange): Block {
  const verb = change.before === undefined ? "Created" : "Edited";
  return {
    kind: "drawing",
    lines:
      change.by === undefined
        ? [
            `${verb} ${change.path}`,
            ...changedLines(linesOf(change.before), linesOf(change.after)),
          ]
        : [`${verb} ${change.path} (by ${change.by})`],
  };
}

function linesOf(text: string | undefined): readonly string[] {
  if (text === undefined) {
    return [];
  }
  const lines = text.split(LINE_BREAK);
  return lines.at(-1) === "" ? lines.slice(0, -1) : lines;
}

function lineSpans(
  number: number,
  sign: "+" | "-",
  text: string,
): readonly Span[] {
  return [
    { text: `${String(number).padStart(NUMBER_WIDTH)} `, tone: "muted" },
    {
      text: text === "" ? sign : `${sign} ${text}`,
      tone: sign === "+" ? "ok" : "error",
    },
  ];
}

/** The removed lines with their old numbers and the added lines with their new ones, from the longest common subsequence. */
function changedLines(
  before: readonly string[],
  after: readonly string[],
): ReadonlyArray<readonly Span[]> {
  const common = commonLengths(before, after);
  const lines: Array<readonly Span[]> = [];
  let [oldAt, newAt] = [0, 0];
  while (oldAt < before.length || newAt < after.length) {
    if (
      oldAt < before.length &&
      newAt < after.length &&
      before[oldAt] === after[newAt]
    ) {
      oldAt += 1;
      newAt += 1;
    } else if (
      oldAt < before.length &&
      (newAt === after.length ||
        (common[oldAt + 1]?.[newAt] ?? 0) >= (common[oldAt]?.[newAt + 1] ?? 0))
    ) {
      lines.push(lineSpans(oldAt + 1, "-", before[oldAt] ?? ""));
      oldAt += 1;
    } else {
      lines.push(lineSpans(newAt + 1, "+", after[newAt] ?? ""));
      newAt += 1;
    }
  }
  return lines;
}

/** `lengths[i][j]`: how many lines `before` from `i` and `after` from `j` have in common, in order. */
function commonLengths(
  before: readonly string[],
  after: readonly string[],
): readonly number[][] {
  const lengths = Array.from({ length: before.length + 1 }, () =>
    new Array<number>(after.length + 1).fill(0),
  );
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      (lengths[i] as number[])[j] =
        before[i] === after[j]
          ? (lengths[i + 1]?.[j + 1] ?? 0) + 1
          : Math.max(lengths[i + 1]?.[j] ?? 0, lengths[i]?.[j + 1] ?? 0);
    }
  }
  return lengths;
}
