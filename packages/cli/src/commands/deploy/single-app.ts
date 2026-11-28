import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  type CommandContext,
  type CredentialManager,
  credentialsRequiredError,
  type PresentedResult,
} from "@prisma/cli-engine";
import {
  type CliStructuredError,
  notOk,
  ok,
  type Result,
} from "@prisma/cli-engine/protocol";
import type {
  AppArtifact,
  AppConfig,
  BuildAppResult,
  BuildSettings,
  DeployAppEvent,
  DeployAppResult,
} from "@prisma/compute-sdk/app";
import { getApiBaseUrl } from "../../auth/client";
import type { AppRecord } from "../../lib/app/app-provider";
import { getCliVersion } from "../../lib/version";
import { deployFailedError, runCommandAction } from "../service/errors";
import {
  listServices,
  type ResolvedServiceProjectContext,
  resolveServiceProjectContext,
  serviceProvider,
} from "../service/target";
import { readAppConfig } from "./config";
import {
  buildFailedError,
  installFailedError,
  noStartError,
  startFailedError,
} from "./errors";
import {
  buildStepText,
  portChangedText,
  type SingleAppDeployResult,
  settingsCard,
  singleAppPresentations,
  startLine,
  startStepText,
  uploadedStepText,
} from "./presentation";

/** The environment that means the project's default Branch, as in a Composer deploy. */
const PRODUCTION_ENVIRONMENT = "production";

/** How long the app has to open a port after its first start. */
const START_TIMEOUT_SECONDS = 60;

/** A token read for the deployment's log must stay valid while the upload and the start run. */
const TOKEN_MINIMUM_VALIDITY_MS = 5 * 60_000;

/** How many lines of a failed command's output are shown. */
const OUTPUT_TAIL_LINES = 40;

const NOT_NAME_CHARACTERS = /[^a-zA-Z0-9._-]+/g;
const NOT_NAME_EDGES = /^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g;
const PACKAGE_SCOPE = /^@[^/]*\//;

export type SingleAppContext = CommandContext<unknown> & {
  readonly credentialManager: CredentialManager;
};

export interface SingleAppInput {
  /** `--project`: the project id or name, when the directory's link is not the target. */
  readonly project: string | undefined;
  /** `--name`: the service name, in place of the one taken from package.json. */
  readonly name: string | undefined;
  /** `--environment`: `production`, or the name of a Branch. */
  readonly environment: string | undefined;
}

interface Branch {
  readonly name: string;
  readonly production: boolean;
}

/** A name with only letters, digits, dots, dashes and underscores, starting and ending with a letter or digit. */
function toServiceName(text: string): string {
  return text.replace(NOT_NAME_CHARACTERS, "-").replace(NOT_NAME_EDGES, "");
}

function packageName(dir: string): string {
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(path.join(dir, "package.json"), "utf8"),
    );
    return typeof manifest === "object" &&
      manifest !== null &&
      "name" in manifest &&
      typeof manifest.name === "string"
      ? manifest.name
      : "";
  } catch {
    return "";
  }
}

/** The service name: `name` from package.json without its scope, else the folder name. */
export function inferServiceName(dir: string): string {
  return (
    toServiceName(packageName(dir).replace(PACKAGE_SCOPE, "")) ||
    toServiceName(path.basename(dir)) ||
    "app"
  );
}

/** The request headers the Management API records in its deploy analytics. */
export function deploySourceHeaders(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return {
    "x-prisma-deploy-source":
      env.GITHUB_ACTIONS === "true" ? "github-action" : "cli",
    "x-prisma-client-name": "prisma-cli",
    "x-prisma-client-version": getCliVersion(),
  };
}

function reportOutputTail(
  ctx: SingleAppContext,
  source: string,
  output: string,
): void {
  for (const line of output.trimEnd().split("\n").slice(-OUTPUT_TAIL_LINES)) {
    ctx.report({ kind: "output", source, channel: "diagnostic", line });
  }
}

function buildFailure(
  ctx: SingleAppContext,
  built: BuildAppResult,
  output: string,
): CliStructuredError {
  const failedStep = built.steps.find((step) => !step.ok);
  if (failedStep === undefined) {
    return noStartError(built.failure?.message ?? "No start command.");
  }
  reportOutputTail(ctx, failedStep.name, output);
  return failedStep.name === "install"
    ? installFailedError(failedStep)
    : buildFailedError(failedStep);
}

/** Prints the Start row when only the build output could decide it. */
function reportStartFromBuild(
  ctx: SingleAppContext,
  planned: BuildSettings,
  settings: BuildSettings,
): void {
  const line =
    planned.start === null && planned.static === null
      ? startLine(settings)
      : undefined;
  if (line !== undefined) {
    ctx.report({ kind: "message", severity: "info", text: line });
  }
}

/** Prints the Build settings, runs install and build, and prints each step. */
async function build(
  ctx: SingleAppContext,
  config: AppConfig,
  card: {
    readonly app: string;
    readonly project: { readonly id: string; readonly name: string };
    readonly branch: Branch;
  },
): Promise<
  Result<BuildAppResult & { artifact: AppArtifact }, CliStructuredError>
> {
  const { buildApp, resolveBuildSettings } = await import(
    "@prisma/compute-sdk/app"
  );
  const read = (file: string) =>
    existsSync(path.join(ctx.cwd, file))
      ? readFileSync(path.join(ctx.cwd, file), "utf8")
      : null;
  const planned = await resolveBuildSettings(read, config);
  ctx.report({
    kind: "message",
    severity: "info",
    text: settingsCard({
      app: card.app,
      project: card.project.name,
      branch: card.branch,
      settings: planned,
    }),
    data: { ...card, settings: planned },
  });
  for (const note of planned.notes) {
    ctx.report({ kind: "message", severity: "warn", text: `⚠ ${note}` });
  }

  let output = "";
  const built = await buildApp({
    dir: ctx.cwd,
    config,
    log: (text) => {
      output += text;
      ctx.report({ kind: "message", severity: "verbose", text });
    },
    signal: ctx.signal,
  });
  for (const step of built.steps) {
    ctx.report({
      kind: "step-finished",
      step: buildStepText(step),
      id: `deploy.${step.name}`,
      outcome: step.ok ? "ok" : "failed",
      data: step,
    });
  }
  const { artifact } = built;
  if (!built.ok || artifact === undefined) {
    return notOk(buildFailure(ctx, built, output));
  }

  reportStartFromBuild(ctx, planned, built.settings);
  return ok({ ...built, artifact });
}

/**
 * The service to deploy to: the one on the Branch with the app's name, or
 * a new one. It is looked up first because creating a service fails when
 * the name is taken.
 */
async function findOrCreateService(
  ctx: SingleAppContext,
  target: ResolvedServiceProjectContext,
  app: string,
): Promise<{ service: AppRecord; existing: boolean }> {
  const provider = serviceProvider(ctx);
  const services =
    target.branch.id === null
      ? []
      : await listServices(
          ctx,
          provider,
          target.project.id,
          target.branch.name,
        );
  const existing = services.find((service) => service.name === app);
  if (existing !== undefined) {
    return { service: existing, existing: true };
  }

  return provider
    .createApp({
      projectId: target.project.id,
      branchName: target.branch.name,
      name: app,
      signal: ctx.signal,
    })
    .catch((error) => {
      throw deployFailedError("Failed to create service", error, [
        runCommandAction("List services", "service list"),
      ]);
    });
}

function reportDeployEvent(ctx: SingleAppContext, event: DeployAppEvent): void {
  if (event.type === "started") {
    ctx.report({
      kind: "step-finished",
      step: uploadedStepText(event.seconds),
      id: `deploy.upload.${event.deploymentId}`,
      outcome: "ok",
      data: event,
    });
  }
  if (event.type === "port-changed") {
    ctx.report({
      kind: "message",
      severity: "warn",
      text: portChangedText(event.from, event.to),
      data: event,
    });
  }
}

/** Uploads the Artifact, waits for the app's first start, and promotes the version when the app listens. */
async function upload(
  ctx: SingleAppContext,
  service: AppRecord,
  artifact: AppArtifact,
  settings: BuildSettings,
): Promise<Result<DeployAppResult, CliStructuredError>> {
  const { ComputeClient } = await import("@prisma/compute-sdk");
  const { deployApp } = await import("@prisma/compute-sdk/app");
  const token = await ctx.credentialManager.activeAccessToken({
    minimumValidityMs: TOKEN_MINIMUM_VALIDITY_MS,
    now: new Date(),
    signal: ctx.signal,
  });
  if (token === null) {
    return notOk(credentialsRequiredError("session-ended"));
  }

  const deployed = await deployApp({
    artifact,
    client: new ComputeClient(ctx.api),
    logs: { baseUrl: getApiBaseUrl(ctx.env), token },
    target: { appId: service.id },
    ...(settings.port ? { port: settings.port.value } : {}),
    startTimeoutSeconds: START_TIMEOUT_SECONDS,
    onEvent: (event) => reportDeployEvent(ctx, event),
    signal: ctx.signal,
  });
  if (deployed.isErr()) {
    return notOk(
      deployFailedError("Failed to deploy the app", deployed.error, [
        runCommandAction(
          "List the service's versions",
          `service version list ${service.id}`,
        ),
      ]),
    );
  }

  const outcome = deployed.value;
  ctx.report({
    kind: "step-finished",
    step: startStepText(outcome.start, START_TIMEOUT_SECONDS),
    id: "deploy.start",
    outcome: outcome.ok ? "ok" : "failed",
    data: outcome.start,
  });
  if (outcome.ok) {
    ctx.report({
      kind: "step-finished",
      step: "Promoted",
      id: "deploy.promote",
      outcome: "ok",
    });
    return ok(outcome);
  }

  if (outcome.start.state !== "listening") {
    reportOutputTail(ctx, "app", outcome.start.output);
  }
  return notOk(
    startFailedError({
      service,
      versionId: outcome.deploymentId,
      url: outcome.url,
      port: outcome.port,
      start: outcome.start,
      startTimeoutSeconds: START_TIMEOUT_SECONDS,
    }),
  );
}

/**
 * Deploys the app in the current folder from its own install, build and
 * start commands: no Composer config and no framework rules.
 */
export async function deploySingleApp(
  input: SingleAppInput,
  ctx: SingleAppContext,
): Promise<Result<PresentedResult<unknown>, CliStructuredError>> {
  const startedAt = Date.now();
  const headers = deploySourceHeaders(ctx.env);
  ctx.api.use({
    onRequest: ({ request }) => {
      for (const [name, value] of Object.entries(headers)) {
        request.headers.set(name, value);
      }
      return request;
    },
  });

  const config = readAppConfig(ctx.configFiles);
  const app = input.name?.trim() || inferServiceName(ctx.cwd);
  const environment = input.environment?.trim() || PRODUCTION_ENVIRONMENT;
  const production = environment === PRODUCTION_ENVIRONMENT;
  const target = await resolveServiceProjectContext(ctx, input.project, {
    commandName: "deploy",
    ...(production ? {} : { branchName: environment }),
  });
  const project = { id: target.project.id, name: target.project.name };
  const branch: Branch = {
    name: target.branch.name,
    production: production || target.branch.isDefault,
  };

  const built = await build(ctx, config, { app, project, branch });
  if (!built.ok) {
    return built;
  }

  const { service, existing } = await findOrCreateService(ctx, target, app);
  const uploaded = await upload(
    ctx,
    service,
    built.value.artifact,
    built.value.settings,
  );
  if (!uploaded.ok) {
    return uploaded;
  }

  const outcome = uploaded.value;
  const result: SingleAppDeployResult = {
    app,
    workspace: target.workspace,
    project,
    branch,
    service: { id: service.id, name: service.name, existing },
    settings: built.value.settings,
    steps: built.value.steps,
    versionId: outcome.deploymentId,
    url: outcome.url,
    port: outcome.port,
    start: outcome.start,
    promoted: outcome.promoted,
    attempts: outcome.attempts,
    durationMs: Date.now() - startedAt,
  };
  return ok(ctx.present({ data: result }, singleAppPresentations(result)));
}
