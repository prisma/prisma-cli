import { stripVTControlCharacters } from "node:util";
import type { NextAction } from "@prisma/cli-engine/protocol";

/** What the Management API's build record says about a failed build. */
export interface BuildFailure {
  readonly source: string;
  readonly branchName: string;
  readonly failingStep: string | null;
  readonly errorMessage: string | null;
}

/** With the newline they may precede: progress output redraws its line
 *  with a lone one. */
const CARRIAGE_RETURNS = /\r+\n?/g;
const CONTROL_EXCEPT_NEWLINE_AND_TAB = /[^\P{Cc}\n\t]/gu;

/** The message can end in a failed command's raw terminal output. */
function printable(text: string): string {
  return stripVTControlCharacters(text)
    .replace(CARRIAGE_RETURNS, "\n")
    .replace(CONTROL_EXCEPT_NEWLINE_AND_TAB, "")
    .trimEnd();
}

/** The platform's explanation as given, or undefined when it has none. */
export function failureReason(build: BuildFailure): string | undefined {
  const reason = printable(build.errorMessage ?? "");
  return reason.trim() === "" ? undefined : reason;
}

export const NO_RECORDED_REASON = "Prisma recorded no reason.";

/** ` at step install`, or nothing when no step was recorded. */
export function atFailingStep(build: BuildFailure): string {
  const step = printable(build.failingStep ?? "");
  return step === "" ? "" : ` at step ${step}`;
}

/** The sources of builds Prisma runs from a connected repository. */
const BUILT_FROM_REPOSITORY: ReadonlySet<string> = new Set([
  "webhook",
  "setup",
  "manual",
]);

export function buildAgainActions(build: BuildFailure): NextAction[] {
  return BUILT_FROM_REPOSITORY.has(build.source)
    ? [
        {
          kind: "user-choice",
          label: `To build again, push to branch ${build.branchName}. If the fix leaves nothing to commit, push an empty commit.`,
        },
      ]
    : [];
}
