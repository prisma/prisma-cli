/**
 * A vitest reporter that fails the run when a result command's printed
 * result was never validated by printedResult. printedResult records, on
 * the running test, each command whose output it validated against its
 * closed schema; this reads those records once every file has run.
 *
 * It checks only a run of every test file that calls printedResult, with
 * no test name filter: a narrower run cannot show what the others check.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Reporter, TestModule, Vitest } from "vitest/node";
import { RESULT_TYPES, type ResultCommandPath } from "../../src/result-schemas";

/** Result commands no unit test validates, and why. Empty today. */
export const NOT_CHECKED: Readonly<Partial<Record<ResultCommandPath, string>>> =
  {};

export interface CheckedResultsMeta {
  checkedResults?: string[];
}

/** The commands that should have been validated and were not, and the
 *  exclusions whose command was validated after all. */
export function coverageProblems(checked: ReadonlySet<string>): string[] {
  const unchecked = Object.keys(RESULT_TYPES)
    .filter((command) => !(checked.has(command) || command in NOT_CHECKED))
    .map((command) => `no test validates the printed result of "${command}"`);
  const stale = Object.keys(NOT_CHECKED)
    .filter((command) => checked.has(command))
    .map((command) => `"${command}" is validated; remove it from NOT_CHECKED`);
  return [...unchecked, ...stale];
}

const TESTS_DIR = path.resolve(import.meta.dirname, "..");
/** The helper's own tests validate made-up output, which checks no
 *  command. */
const HELPER_TESTS = path.join(TESTS_DIR, "printed-result.test.ts");

function filesCallingPrintedResult(): string[] {
  return readdirSync(TESTS_DIR)
    .filter((file) => file.endsWith(".test.ts"))
    .map((file) => path.join(TESTS_DIR, file))
    .filter(
      (file) =>
        file !== HELPER_TESTS &&
        readFileSync(file, "utf8").includes("printedResult("),
    );
}

export default class PrintedResultCoverage implements Reporter {
  private vitest: Vitest | undefined;

  onInit(vitest: Vitest): void {
    this.vitest = vitest;
  }

  onTestRunEnd(testModules: ReadonlyArray<TestModule>): void {
    if (this.vitest?.config.testNamePattern !== undefined) return;
    const ran = new Set(testModules.map((module) => module.moduleId));
    if (!filesCallingPrintedResult().every((file) => ran.has(file))) return;
    const checked = new Set<string>();
    for (const module of testModules) {
      if (module.moduleId === HELPER_TESTS) continue;
      for (const test of module.children.allTests()) {
        const meta = test.meta() as CheckedResultsMeta;
        for (const command of meta.checkedResults ?? []) checked.add(command);
      }
    }
    const problems = coverageProblems(checked);
    if (problems.length === 0) return;
    process.stderr.write(
      `\nprintedResult coverage failed (tests/helpers/printed-result-coverage.ts):\n${problems.map((problem) => `  ${problem}`).join("\n")}\n`,
    );
    process.exitCode = 1;
  }
}
