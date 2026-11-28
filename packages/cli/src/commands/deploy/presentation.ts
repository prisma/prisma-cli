import type { Presentations } from "@prisma/cli-engine";
import { dataLine } from "@prisma/composer-cli/family";
import type {
  BuildSettings,
  BuildStep,
  DeployAttempt,
  Source,
  StartReport,
} from "@prisma/compute-sdk/app";
import { runCommandAction } from "../service/errors";

/** What `deploy` returns for a single-app deploy. */
export interface SingleAppDeployResult {
  readonly app: string;
  readonly workspace: { readonly id: string; readonly name: string };
  readonly project: { readonly id: string; readonly name: string };
  readonly branch: { readonly name: string; readonly production: boolean };
  readonly service: {
    readonly id: string;
    readonly name: string;
    /** False when this deploy created the service. */
    readonly existing: boolean;
  };
  readonly settings: BuildSettings;
  readonly steps: readonly BuildStep[];
  readonly versionId: string;
  readonly url: string;
  readonly port: number;
  readonly start: StartReport;
  readonly promoted: boolean;
  /** One entry for each version this deploy uploaded. */
  readonly attempts: readonly DeployAttempt[];
  readonly durationMs: number;
}

const SOURCE_TEXT: Readonly<Record<Source, string>> = {
  config: "from prisma.config.ts",
  "package.json": "from package.json",
  lockfile: "from the lockfile",
  "build output": "from build output",
  "entry file": "from the entry file",
  default: "",
};

type Row = readonly [label: string, value: string, source?: string];

/** The longest label: `Install` and `Project`. */
const LABEL_WIDTH = 7;

function table(rows: readonly Row[]): string[] {
  const valueWidth = Math.max(
    ...rows.filter(([, , source]) => source).map(([, value]) => value.length),
    0,
  );
  return rows.map(([label, value, source]) =>
    `  ${label.padEnd(LABEL_WIDTH)}  ${source ? `${value.padEnd(valueWidth)}  ${source}` : value}`.trimEnd(),
  );
}

/** The Start or Static folder row, or undefined while only the build output can decide it. */
function startRow(settings: BuildSettings): Row | undefined {
  if (settings.start) {
    return ["Start", settings.start.value, SOURCE_TEXT[settings.start.from]];
  }
  if (settings.static) {
    return ["Static", settings.static.value, SOURCE_TEXT[settings.static.from]];
  }
  return undefined;
}

/** What is deployed and where, then the Build settings known before the build runs. */
export function settingsCard(input: {
  readonly app: string;
  readonly project: string;
  readonly branch: { readonly name: string; readonly production: boolean };
  readonly settings: BuildSettings;
}): string {
  const { settings } = input;
  const start = startRow(settings);
  const target = table([
    ["App", input.app],
    ["Project", input.project],
    [
      "Branch",
      input.branch.production
        ? `${input.branch.name} (production)`
        : input.branch.name,
    ],
  ]);
  const build = table([
    [
      "Install",
      settings.install.value || "(nothing to install)",
      settings.install.value ? SOURCE_TEXT[settings.install.from] : "",
    ],
    [
      "Build",
      settings.build.value ?? "(no build step)",
      settings.build.value ? SOURCE_TEXT[settings.build.from] : "",
    ],
    ...(start === undefined ? [] : [start]),
    settings.port
      ? ["Port", String(settings.port.value), SOURCE_TEXT[settings.port.from]]
      : ["Port", "$PORT"],
  ]);
  return ["", ...target, "", ...build, ""].join("\n");
}

/** The Start or Static folder row on its own, for a start that only the build output decided. */
export function startLine(settings: BuildSettings): string | undefined {
  const row = startRow(settings);
  return row === undefined ? undefined : table([row]).join("\n");
}

function seconds(value: number): string {
  return `${value}s`;
}

export function buildStepText(step: BuildStep): string {
  const name = step.name === "install" ? "Install" : "Build";
  const done = step.name === "install" ? "Installed" : "Built";
  return `${step.ok ? done : `${name} failed`}  ${seconds(step.seconds)}`;
}

export function uploadedStepText(attemptSeconds: number): string {
  return `Uploaded  ${seconds(attemptSeconds)}`;
}

export function startStepText(
  start: StartReport,
  startTimeoutSeconds: number,
): string {
  switch (start.state) {
    case "listening":
      return `Started  listening on port ${start.port}`;
    case "exited":
      return `Start failed  exited with code ${start.code}`;
    case "silent":
      return `Start failed  no port opened within ${seconds(startTimeoutSeconds)}`;
  }
}

export function portChangedText(from: number, to: number): string {
  return `⚠ App listens on port ${to}, not ${from}. Deploying again with port ${to}.`;
}

export function singleAppPresentations(
  result: SingleAppDeployResult,
): Presentations {
  return {
    human: () => [{ kind: "drawing", lines: ["", result.url] }],
    // The same fields as a Composer deploy's lines: address, kind, id, URL.
    stdout: () => [
      dataLine([
        result.service.name,
        "compute-service",
        result.service.id,
        result.url,
      ]),
    ],
    json: () => result,
    next: () => [
      runCommandAction(
        "Read the app's logs",
        `service logs ${result.service.id}`,
      ),
    ],
  };
}
