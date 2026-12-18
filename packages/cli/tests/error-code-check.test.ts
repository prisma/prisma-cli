/**
 * The error-code part of the compatibility check: a code the last
 * release's published JavaScript holds must still be in the build's, or
 * `removed-error-codes.json` must record its removal.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { codesInBuiltText } from "../../../scripts/list-error-codes.mjs";
import {
  compareErrorCodes,
  errorCodesExitCode,
  parseRemovedCodes,
  type RemovedCode,
  renderErrorCodes,
} from "../scripts/error-code-check";

const LAST = "8.0.0-rc.50";

function record(overrides: Partial<RemovedCode> = {}): RemovedCode {
  return {
    code: "POSTGRES.USAGE_ERROR",
    lastRelease: LAST,
    replacedBy: ["POSTGRES.NAME_REQUIRED"],
    reason: "split into one code per situation",
    ...overrides,
  };
}

function compare(
  release: string[],
  build: string[],
  records: RemovedCode[] = [],
) {
  return compareErrorCodes({
    lastRelease: LAST,
    release: new Set(release),
    build: new Set(build),
    records,
  });
}

describe("compareErrorCodes", () => {
  test("a code that is gone and unrecorded fails, and its record is printed with an empty reason", () => {
    const result = compare(["AUTH.X", "POSTGRES.USAGE_ERROR"], ["AUTH.X"]);
    expect(result.unrecorded).toEqual(["POSTGRES.USAGE_ERROR"]);
    expect(errorCodesExitCode(result)).toBe(1);
    expect(renderErrorCodes(result)).toContain(
      JSON.stringify(
        [
          {
            code: "POSTGRES.USAGE_ERROR",
            lastRelease: LAST,
            replacedBy: [],
            reason: "",
          },
        ],
        null,
        2,
      ),
    );
  });

  test("a recorded removal passes", () => {
    const result = compare(
      ["POSTGRES.USAGE_ERROR"],
      ["POSTGRES.NAME_REQUIRED"],
      [record()],
    );
    expect(result.unrecorded).toEqual([]);
    expect(result.problems).toEqual([]);
    expect(result.recorded).toEqual([record()]);
    expect(errorCodesExitCode(result)).toBe(0);
  });

  test("a removal with nothing in its place passes", () => {
    const result = compare(
      ["POSTGRES.USAGE_ERROR"],
      ["AUTH.X"],
      [record({ replacedBy: [] })],
    );
    expect(errorCodesExitCode(result)).toBe(0);
  });

  test("a code that did not change passes with no record", () => {
    const result = compare(["AUTH.X"], ["AUTH.X", "AUTH.NEW"]);
    expect(errorCodesExitCode(result)).toBe(0);
    expect(renderErrorCodes(result)).toContain(
      "1 in the last release 8.0.0-rc.50, 2 in this build",
    );
  });

  test("a record whose code still appears is a problem", () => {
    const result = compare(
      ["POSTGRES.USAGE_ERROR"],
      ["POSTGRES.USAGE_ERROR", "POSTGRES.NAME_REQUIRED"],
      [record()],
    );
    expect(result.problems).toEqual([
      expect.stringContaining("POSTGRES.USAGE_ERROR: it still appears"),
    ]);
    expect(errorCodesExitCode(result)).toBe(1);
  });

  test("a record whose code was never in the last release is a problem", () => {
    const result = compare(["AUTH.X"], ["AUTH.X"], [record()]);
    expect(result.problems).toEqual([
      expect.stringContaining(
        "POSTGRES.USAGE_ERROR: it does not appear in the last release 8.0.0-rc.50",
      ),
    ]);
    expect(errorCodesExitCode(result)).toBe(1);
  });

  test("a record whose replacement is not in the build is a problem, and leaves the code unrecorded", () => {
    const result = compare(
      ["POSTGRES.USAGE_ERROR"],
      ["AUTH.X"],
      [record({ replacedBy: ["POSTGRES.NAME_REQUIRED", "AUTH.X"] })],
    );
    expect(result.problems).toEqual([
      expect.stringContaining(
        "POSTGRES.USAGE_ERROR: it names POSTGRES.NAME_REQUIRED in replacedBy",
      ),
    ]);
    expect(result.unrecorded).toEqual(["POSTGRES.USAGE_ERROR"]);
    expect(errorCodesExitCode(result)).toBe(1);
  });

  test("two records of one code are a problem", () => {
    const result = compare(
      ["POSTGRES.USAGE_ERROR"],
      ["POSTGRES.NAME_REQUIRED"],
      [record(), record()],
    );
    expect(result.problems).toEqual([
      expect.stringContaining("more than one record"),
    ]);
  });

  test("a record for an earlier release is removable and does not fail", () => {
    const older = record({ code: "AUTH.OLD", lastRelease: "8.0.0-rc.49" });
    const result = compare(["AUTH.X"], ["AUTH.X"], [older]);
    expect(result.removable).toEqual([older]);
    expect(errorCodesExitCode(result)).toBe(0);
    expect(renderErrorCodes(result)).toContain(
      "removable from packages/cli/removed-error-codes.json: AUTH.OLD",
    );
  });

  test("a record for an earlier release does not cover a code removed since", () => {
    const older = record({ lastRelease: "8.0.0-rc.49" });
    const result = compare(
      ["POSTGRES.USAGE_ERROR"],
      ["POSTGRES.NAME_REQUIRED"],
      [older],
    );
    expect(result.unrecorded).toEqual(["POSTGRES.USAGE_ERROR"]);
  });

  test("a record for a later release is a problem", () => {
    const result = compare(
      ["AUTH.X"],
      ["AUTH.X"],
      [record({ lastRelease: "8.0.0-rc.51" })],
    );
    expect(result.problems).toEqual([
      expect.stringContaining("later than the last release"),
    ]);
  });
});

describe("parseRemovedCodes", () => {
  test("reads a list of records", () => {
    expect(parseRemovedCodes([record()])).toEqual({ records: [record()] });
  });

  test.each([
    ["not a list", { removed: [] }, "a list"],
    ["a code that is not dotted", [record({ code: "usage" })], '"code"'],
    [
      "a replacement that is not a list",
      [{ ...record(), replacedBy: "POSTGRES.NAME_REQUIRED" }],
      '"replacedBy"',
    ],
    [
      "a replacement that is not a code",
      [record({ replacedBy: ["name required"] })],
      '"replacedBy"',
    ],
    ["an empty reason", [record({ reason: " " })], '"reason"'],
    [
      "no lastRelease",
      [{ ...record(), lastRelease: undefined }],
      "lastRelease",
    ],
    ["an unknown field", [{ ...record(), note: "x" }], '"note"'],
  ])("refuses %s", (_name, value, says) => {
    const parsed = parseRemovedCodes(value);
    expect(parsed).toHaveProperty("error");
    expect((parsed as { error: string }).error).toContain(says);
  });
});

describe("codesInBuiltText", () => {
  test("finds codes in any JavaScript quotes, on the repository's namespaces only", () => {
    const text = [
      `code: "POSTGRES.NAME_REQUIRED"`,
      `code: 'AUTH.SESSION_WORKSPACE_MISSING'`,
      "code: `CLI.PROMPT_CANCELLED`",
      `code: "ORM.ARGUMENT_INVALID"`,
      `code: "AUTH.MISMATCHED'`,
      `message: "see POSTGRES.NAME_REQUIRED"`,
    ].join("\n");
    expect(codesInBuiltText(text)).toEqual([
      "POSTGRES.NAME_REQUIRED",
      "AUTH.SESSION_WORKSPACE_MISSING",
      "CLI.PROMPT_CANCELLED",
    ]);
  });
});

describe("the repository's record", () => {
  test("is valid", () => {
    const value = JSON.parse(
      readFileSync(
        path.resolve(import.meta.dirname, "../removed-error-codes.json"),
        "utf8",
      ),
    );
    expect(parseRemovedCodes(value)).toHaveProperty("records");
  });
});
