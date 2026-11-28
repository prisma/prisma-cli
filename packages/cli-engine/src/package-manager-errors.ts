import type { PackageManagerId } from "./package-manager";
import { CliStructuredError } from "./protocol";

interface PackageManagerOutcome {
  readonly manager: PackageManagerId;
  /** The commands left to run, in order: the one that failed or never
   *  ran first. The only spelling that leaves the engine: secrets
   *  redacted. */
  readonly commands: readonly [string, ...string[]];
  readonly exitCode: number;
  /** Bounded and redacted by the time it gets here. */
  readonly stderrTail: string;
  /** Set when nothing ran at all: this host wires no runner. */
  readonly reason?: "runner-unavailable";
}

/** What the engine knows about a package-manager invocation that did
 *  not succeed. */
export type PackageManagerFailure =
  | (PackageManagerOutcome & {
      readonly form: "install";
      /** A command after the first failed. Only npm runs one, to pin
       *  the exact versions the first command already installed. */
      readonly savingExactVersions: boolean;
    })
  | (PackageManagerOutcome & {
      readonly form: "run";
      readonly package: string;
    });

function why(failure: PackageManagerFailure): string {
  if (failure.reason === "runner-unavailable") {
    return "This host wires no package-manager runner, so nothing was run.";
  }
  const exited = `${failure.manager} exited with code ${failure.exitCode}`;
  if (failure.form === "install" && failure.savingExactVersions) {
    return `The packages are installed, but ${exited} while saving the exact versions, so package.json and the lockfile may record them as ranges, as npm saves them by default.`;
  }
  return `${exited}.`;
}

function summary(failure: PackageManagerFailure): string {
  if (failure.form === "run") {
    return `Running ${failure.package} with ${failure.manager} failed.`;
  }
  return failure.savingExactVersions
    ? `Saving the exact versions with ${failure.manager} failed.`
    : `Installing packages with ${failure.manager} failed.`;
}

function soleLabel(failure: PackageManagerFailure): string {
  if (failure.form === "run") {
    return "Run the command yourself";
  }
  return failure.savingExactVersions
    ? "Save the exact versions yourself"
    : "Run the install yourself";
}

/**
 * The single constructor of CLI.PACKAGE_MANAGER_FAILED — both forms of
 * ctx.packages, and the host that can run neither.
 */
export function packageManagerFailedError(
  failure: PackageManagerFailure,
): CliStructuredError {
  return new CliStructuredError(
    "CLI.PACKAGE_MANAGER_FAILED",
    summary(failure),
    {
      why: why(failure),
      nextActions: failure.commands.map((command, index) => ({
        kind: "run-command",
        label:
          failure.commands.length > 1
            ? `Step ${index + 1}`
            : soleLabel(failure),
        command,
      })),
      meta: {
        form: failure.form,
        manager: failure.manager,
        command: failure.commands[0],
        commands: failure.commands,
        exitCode: failure.exitCode,
        stderrTail: failure.stderrTail,
        ...(failure.reason === undefined ? {} : { reason: failure.reason }),
      },
    },
  );
}
