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
    advice:
      "Add a start script to package.json, or set start (a command) or static (a folder of static files) in the service section of prisma.config.ts.",
  },
  files_outside_service: {
    code: "DEPLOY.SERVICE_FILES_OUTSIDE_FOLDER",
    why: "The server imports files from outside the Service folder, so the build output cannot hold them. This is the case for a member of a workspace, whose packages are installed at the workspace root. Nothing was deployed.",
    advice:
      "Deploy a Service that installs its packages in its own folder. A member of an npm, pnpm, yarn or Bun workspace cannot be deployed yet.",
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
        "advice" in failure
          ? failure.advice
          : `Run ${failedStep?.command ?? `the ${failure.setting} command`} in this folder and fix what it reports. Or set ${failure.setting} in the service section of prisma.config.ts.`,
      ),
    ],
  });
}
