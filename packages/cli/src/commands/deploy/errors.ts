import { CliStructuredError } from "@prisma/cli-engine/protocol";
import type { ServiceBuildError } from "@prisma/compute-sdk/service";
import { adviceAction } from "../service/errors";

const SERVICE_BUILD_FAILURES = {
  install_failed: {
    code: "DEPLOY.SERVICE_INSTALL_FAILED",
    why: "The install command exited with an error. Its output is above. Nothing was deployed.",
    setting: "install",
  },
  build_failed: {
    code: "DEPLOY.SERVICE_BUILD_FAILED",
    why: "The build command exited with an error. Its output is above. Nothing was deployed.",
    setting: "build",
  },
  no_start: {
    code: "DEPLOY.SERVICE_NO_START",
    why: "No start rule matched: package.json has no start script that runs the Service in production, the build wrote no folder with a server file or a static site, and the folder holds no entry file. Nothing was deployed.",
    setting: "start",
  },
} as const;

/** The CLI error for a build of the Service that produced no build output. Each SDK code has its own CLI code. */
export function serviceBuildError(
  error: ServiceBuildError,
): CliStructuredError {
  const failure = SERVICE_BUILD_FAILURES[error.code];
  const failedStep = error.steps.find((step) => !step.ok);
  return new CliStructuredError(failure.code, error.message, {
    why: failure.why,
    meta: {
      ...(failedStep === undefined
        ? {}
        : { command: failedStep.command, seconds: failedStep.seconds }),
      ...(error.commandOutput === undefined
        ? {}
        : { output: error.commandOutput }),
    },
    nextActions: [
      adviceAction(
        failedStep === undefined
          ? "Add a start script to package.json, or set start (a command) or static (a folder of static files) in the service section of prisma.config.ts."
          : `Run ${failedStep.command} in this folder and fix what it reports. Or set ${failure.setting} in the service section of prisma.config.ts.`,
      ),
    ],
  });
}
