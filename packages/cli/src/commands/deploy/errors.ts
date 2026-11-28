import { CliStructuredError } from "@prisma/cli-engine/protocol";
import type { BuildStep, StartReport } from "@prisma/compute-sdk/app";
import { adviceAction, runCommandAction } from "../service/errors";

const APP_CONFIG_ADVICE =
  "Or set the command in the app section of prisma.config.ts.";

/** `--project` names the target of a single-app deploy only, so a Composer deploy refuses it instead of ignoring it. */
export function projectFlagOnComposerDeployError(): CliStructuredError {
  return new CliStructuredError(
    "DEPLOY.APP_USAGE_ERROR",
    "--project applies only to a single-app deploy",
    {
      why: "This repository has a `composer` section in prisma.config.ts, so this is a Prisma Composer deploy. A Composer app is deployed into the project named after the app.",
      nextActions: [
        adviceAction(
          "Remove --project. To deploy the app under another name, pass --name.",
        ),
      ],
    },
  );
}

export function installFailedError(step: BuildStep): CliStructuredError {
  return new CliStructuredError(
    "DEPLOY.APP_INSTALL_FAILED",
    `Install failed: ${step.command}`,
    {
      why: "The install command exited with an error. Its output is above.",
      meta: { command: step.command, seconds: step.seconds },
      nextActions: [
        adviceAction(
          `Run ${step.command} in this folder and fix what it reports. ${APP_CONFIG_ADVICE}`,
        ),
      ],
    },
  );
}

export function buildFailedError(step: BuildStep): CliStructuredError {
  return new CliStructuredError(
    "DEPLOY.APP_BUILD_FAILED",
    `Build failed: ${step.command}`,
    {
      why: "The build command exited with an error. Its output is above.",
      meta: { command: step.command, seconds: step.seconds },
      nextActions: [
        adviceAction(
          `Run ${step.command} in this folder and fix what it reports. ${APP_CONFIG_ADVICE}`,
        ),
      ],
    },
  );
}

export function noStartError(message: string): CliStructuredError {
  return new CliStructuredError("DEPLOY.APP_NO_START", message, {
    why: "Nothing was uploaded. The app has no start script that runs it in production, the build wrote no server file or static site, and the folder holds no entry file.",
  });
}

interface FailedStart {
  readonly service: { readonly id: string; readonly name: string };
  readonly versionId: string;
  readonly url: string;
  readonly port: number;
  readonly start: StartReport;
  readonly startTimeoutSeconds: number;
}

function startMeta(failed: FailedStart): Record<string, unknown> {
  return {
    serviceId: failed.service.id,
    versionId: failed.versionId,
    url: failed.url,
    port: failed.port,
    start: failed.start,
  };
}

function logsAction(failed: FailedStart) {
  return runCommandAction(
    "Read the version's logs",
    `service logs ${failed.service.id} --version-id ${failed.versionId}`,
  );
}

/** The app did not start listening on the routed port, so its version was not promoted. */
export function startFailedError(failed: FailedStart): CliStructuredError {
  const { start } = failed;
  if (start.state === "exited") {
    return new CliStructuredError(
      "DEPLOY.APP_EXITED",
      `App exited with code ${start.code}. Not promoted.`,
      {
        why: "The app stopped when it was started on Prisma Cloud. Its output is above. The version that serves traffic did not change.",
        meta: startMeta(failed),
        nextActions: [
          adviceAction(
            "Fix the error in the app's output. A missing environment variable is set with project env add.",
          ),
          logsAction(failed),
        ],
      },
    );
  }
  if (start.state === "silent") {
    return new CliStructuredError(
      "DEPLOY.APP_SILENT",
      `App did not open a port within ${failed.startTimeoutSeconds}s. Not promoted.`,
      {
        why: "The app kept running on Prisma Cloud but did not listen on any port. The version that serves traffic did not change.",
        meta: startMeta(failed),
        nextActions: [
          adviceAction(
            "Make the app listen on the port in the PORT environment variable.",
          ),
          logsAction(failed),
        ],
      },
    );
  }
  return new CliStructuredError(
    "DEPLOY.APP_PORT_MISMATCH",
    `App listens on port ${start.port}, not ${failed.port}. Not promoted.`,
    {
      why: `Requests are sent to port ${failed.port}, and the app does not listen there. The version that serves traffic did not change.`,
      meta: startMeta(failed),
      nextActions: [
        adviceAction(
          `Set port: ${start.port} in the app section of prisma.config.ts, or make the app listen on the port in the PORT environment variable.`,
        ),
      ],
    },
  );
}
