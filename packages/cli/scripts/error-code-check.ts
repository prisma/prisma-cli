/**
 * The error-code part of `pnpm check:compat`. A script may branch on
 * `error.code` (ADR 0008), so a code that the last release's published
 * JavaScript holds must still be in the build's, unless
 * `packages/cli/removed-error-codes.json` records its removal.
 */
import { compareVersions, isVersion } from "./versions";

export const REMOVED_CODES_FILE = "packages/cli/removed-error-codes.json";

export interface RemovedCode {
  readonly code: string;
  /** The release the removal is measured from. */
  readonly lastRelease: string;
  /** The codes raised in its place; empty when none is. */
  readonly replacedBy: readonly string[];
  readonly reason: string;
}

export interface CodeComparison {
  readonly lastRelease: string;
  readonly releaseCount: number;
  readonly buildCount: number;
  readonly unrecorded: readonly string[];
  readonly recorded: readonly RemovedCode[];
  readonly removable: readonly RemovedCode[];
  readonly problems: readonly string[];
}

const CODE = /^[A-Z][A-Z0-9]*\.[A-Z][A-Z0-9_]*$/;
const isCode = (value: unknown): value is string =>
  typeof value === "string" && CODE.test(value);
const FIELDS = ["code", "lastRelease", "replacedBy", "reason"];

export function parseRemovedCodes(
  value: unknown,
): { readonly records: readonly RemovedCode[] } | { readonly error: string } {
  if (!Array.isArray(value)) {
    return { error: `expected a list of records { ${FIELDS.join(", ")} }` };
  }
  for (const [index, entry] of value.entries()) {
    const problem = recordProblem(entry);
    if (problem !== undefined) return { error: `record ${index}: ${problem}` };
  }
  return { records: value as RemovedCode[] };
}

function recordProblem(entry: unknown): string | undefined {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return "expected an object";
  }
  const unknown = Object.keys(entry).find((key) => !FIELDS.includes(key));
  if (unknown !== undefined) {
    return `"${unknown}" is not a field of a record; the fields are ${FIELDS.join(", ")}`;
  }
  const { code, lastRelease, replacedBy, reason } = entry as Record<
    string,
    unknown
  >;
  if (!isCode(code)) {
    return '"code" must be an error code such as "POSTGRES.USAGE_ERROR"';
  }
  if (typeof lastRelease !== "string" || !isVersion(lastRelease)) {
    return '"lastRelease" must name the release the code was in, such as "8.0.0-rc.45"';
  }
  if (!Array.isArray(replacedBy) || !replacedBy.every(isCode)) {
    return '"replacedBy" must list the codes raised in its place, or be empty';
  }
  if (typeof reason !== "string" || reason.trim().length === 0) {
    return '"reason" must say why the code is removed';
  }
  return undefined;
}

export function compareErrorCodes(input: {
  readonly lastRelease: string;
  readonly release: ReadonlySet<string>;
  readonly build: ReadonlySet<string>;
  readonly records: readonly RemovedCode[];
}): CodeComparison {
  const { lastRelease, release, build } = input;
  const removable: RemovedCode[] = [];
  const problems: string[] = [];
  const covering = new Map<string, RemovedCode>();
  for (const record of input.records) {
    const order = compareVersions(record.lastRelease, lastRelease);
    if (order < 0) {
      removable.push(record);
      continue;
    }
    const problem = recordedProblem(record, order, input, covering);
    if (problem === undefined) covering.set(record.code, record);
    else problems.push(`${record.code}: ${problem}`);
  }
  return {
    lastRelease,
    releaseCount: release.size,
    buildCount: build.size,
    unrecorded: [...release]
      .filter((code) => !build.has(code) && !covering.has(code))
      .sort(),
    recorded: [...covering.values()],
    removable,
    problems,
  };
}

function recordedProblem(
  record: RemovedCode,
  order: number,
  { lastRelease, release, build }: Parameters<typeof compareErrorCodes>[0],
  covering: ReadonlyMap<string, RemovedCode>,
): string | undefined {
  if (order > 0) {
    return `the record is for ${record.lastRelease}, which is later than the last release ${lastRelease}.`;
  }
  if (build.has(record.code)) {
    return "it still appears in this build. Remove the record.";
  }
  if (!release.has(record.code)) {
    return `it does not appear in the last release ${lastRelease}. Remove the record.`;
  }
  if (covering.has(record.code)) {
    return "it has more than one record. Keep one.";
  }
  const absent = record.replacedBy.filter((code) => !build.has(code));
  if (absent.length > 0) {
    return `it names ${absent.join(", ")} in replacedBy, which this build does not have.`;
  }
  return undefined;
}

export function errorCodesExitCode(comparison: CodeComparison): 0 | 1 {
  return comparison.unrecorded.length > 0 || comparison.problems.length > 0
    ? 1
    : 0;
}

export function renderErrorCodes(comparison: CodeComparison): string {
  const { lastRelease } = comparison;
  const lines = [
    `error codes: ${comparison.releaseCount} in the last release ${lastRelease}, ${comparison.buildCount} in this build; ${comparison.unrecorded.length} removed and not recorded, ${comparison.recorded.length} recorded`,
  ];
  for (const code of comparison.unrecorded) {
    lines.push(`✘ removed: ${code}: no longer appears in this build`);
  }
  for (const record of comparison.recorded) {
    const replaced =
      record.replacedBy.length === 0
        ? "nothing replaces it"
        : `replaced by ${record.replacedBy.join(", ")}`;
    lines.push(`✔ recorded: ${record.code}: ${replaced}`);
  }
  for (const problem of comparison.problems) {
    lines.push(`✘ problem in ${REMOVED_CODES_FILE}: ${problem}`);
  }
  for (const record of comparison.removable) {
    lines.push(
      `- removable from ${REMOVED_CODES_FILE}: ${record.code}: recorded against ${record.lastRelease}, before the last release`,
    );
  }
  if (comparison.unrecorded.length > 0) {
    lines.push(
      "",
      `A script that branches on these codes of ${lastRelease} would break. If that is intended, add these records to ${REMOVED_CODES_FILE}, list in "replacedBy" the codes raised in their place, and say why in each "reason" (see docs/oss/release-automation.md):`,
      JSON.stringify(
        comparison.unrecorded.map(
          (code): RemovedCode => ({
            code,
            lastRelease,
            replacedBy: [],
            reason: "",
          }),
        ),
        null,
        2,
      ),
    );
  }
  return `${lines.join("\n")}\n`;
}
