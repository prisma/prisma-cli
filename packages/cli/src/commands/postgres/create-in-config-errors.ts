/** The failures of `postgres create --service`. Each one leaves the files as they were. */
import type { PackageManagerId } from "@prisma/cli-engine";
import {
  CliStructuredError,
  type NextAction,
} from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import { formatShellCommand } from "../../shell-command";
import type { ConfigTextInvalid, ConfigWriteFailed } from "./config-file";
import type { InstallFailed, ManifestUnusable } from "./config-packages";

const UPGRADE_GUIDE_URL =
  "https://www.prisma.io/docs/guides/upgrade-prisma-orm/postgresql";
const NOT_VARIABLE_CHARACTERS = /[^A-Z0-9]/g;
const LEADING_DIGITS = /^\d+/;
const URL_ENDING = /_?URL$/;

export interface InConfigRequest {
  readonly name: string;
  readonly service: string;
  readonly variable: string | undefined;
}

/** The command the user typed, with some of its values replaced. */
function rerun(
  request: InConfigRequest,
  changed: Partial<InConfigRequest> = {},
): string {
  const { name, service, variable } = { ...request, ...changed };
  return formatShellCommand([
    CLI_NAME,
    "postgres",
    "create",
    name,
    "--service",
    service,
    ...(variable === undefined ? [] : ["--variable", variable]),
  ]);
}

function runAction(label: string, command: string): NextAction {
  return { kind: "run-command", label, command };
}

function adviceAction(label: string): NextAction {
  return { kind: "user-choice", label };
}

export function flagWithServiceError(
  flag: string,
  request: InConfigRequest,
): CliStructuredError {
  return new CliStructuredError(
    "CLI.INVALID_ARGUMENTS",
    `--${flag} can't be used with --service.`,
    {
      why: "The next deploy creates the database, in the project's region. No file was changed.",
      nextActions: [runAction(`Run it without --${flag}`, rerun(request))],
    },
  );
}

export function variableWithoutServiceError(
  name: string,
  variable: string,
): CliStructuredError {
  return new CliStructuredError(
    "CLI.INVALID_ARGUMENTS",
    "--variable needs --service.",
    {
      why: "--variable names the variable that a Service reads the database URL from. No database was created.",
      nextActions: [
        runAction(
          "Name the Service",
          rerun({ name, service: "<service>", variable }),
        ),
      ],
    },
  );
}

export function nameInvalidError(request: InConfigRequest): CliStructuredError {
  return new CliStructuredError(
    "POSTGRES.NAME_INVALID",
    `"${request.name}" can't be used as a database name in prisma.config.ts.`,
    {
      why: "The name must have at least one letter or digit. No file was changed.",
      nextActions: [
        runAction("Use another name", rerun(request, { name: "app-db" })),
      ],
    },
  );
}

export function nameTakenError(
  request: InConfigRequest,
  why: string,
): CliStructuredError {
  return new CliStructuredError(
    "POSTGRES.NAME_TAKEN",
    `The name "${request.name}" is already used in this app.`,
    {
      why: `${why} No file was changed.`,
      nextActions: [
        runAction(
          "Use another name",
          rerun(request, { name: `${request.name}-db` }),
        ),
      ],
    },
  );
}

export function variableInvalidError(
  request: InConfigRequest,
  variable: string,
): CliStructuredError {
  const stem = variable
    .toUpperCase()
    .replace(URL_ENDING, "")
    .replace(NOT_VARIABLE_CHARACTERS, "")
    .replace(LEADING_DIGITS, "");
  const suggestion = `${stem || "DATABASE"}_URL`;
  return new CliStructuredError(
    "VARIABLE.KEY_INVALID",
    `${variable} can't be used for a database in prisma.config.ts.`,
    {
      why: "The name must be letters and digits followed by _URL, such as ORDERS_URL. No file was changed.",
      nextActions: [
        runAction(
          `Use ${suggestion}`,
          rerun(request, { variable: suggestion }),
        ),
      ],
    },
  );
}

/** The entry of the app that the variable already belongs to. */
interface VariableOwner {
  readonly summary: string;
  readonly why: string;
  readonly where?: { readonly path: string; readonly line: number };
}

/** Every Service gets its own URL as `<KEY>_URL`, so no database can use that variable. */
export function serviceUrlOwner(
  service: string,
  variable: string,
): VariableOwner {
  return {
    summary: `Service "${service}"`,
    why: `The deploy gives every Service the URL of ${service} in ${variable}.`,
  };
}

export function variableTakenError(
  request: InConfigRequest,
  variable: string,
  owner: VariableOwner,
  /** The keys of the app's entries: `orders` for `ORDERS_URL`. */
  keys: readonly string[],
): CliStructuredError {
  const taken = keys.map((key) => `${key.toUpperCase()}_URL`);
  const [free = variable] = [request.name, `${request.name}db`]
    .map(variableFor)
    .filter((candidate) => !taken.includes(candidate));
  return new CliStructuredError(
    "VARIABLE.ALREADY_EXISTS",
    `${variable} already belongs to ${owner.summary}.`,
    {
      why: `${owner.why} No file was changed.`,
      nextActions: [
        runAction("Use another variable", rerun(request, { variable: free })),
      ],
      ...(owner.where === undefined ? {} : { where: owner.where }),
      meta: { keys: [variable] },
    },
  );
}

/** `orders` gives `ORDERS_URL`. */
function variableFor(name: string): string {
  const stem = name
    .toUpperCase()
    .replace(NOT_VARIABLE_CHARACTERS, "")
    .replace(LEADING_DIGITS, "");
  return `${stem || "DATABASE"}_URL`;
}

export function serviceNotFoundError(
  request: InConfigRequest,
  services: readonly string[],
  /** Such as `in prisma.config.ts`. */
  place: string,
  why: string,
): CliStructuredError {
  return new CliStructuredError(
    "SERVICE.SELECTION_INVALID",
    `There is no Service "${request.service}" ${place}.`,
    {
      why: `${why} No file was changed.`,
      nextActions: services.map((service) =>
        runAction(`Use ${service}`, rerun(request, { service })),
      ),
    },
  );
}

export function editUnsupportedError(
  file: string,
  why: string,
  action: string,
): CliStructuredError {
  return new CliStructuredError(
    "CONFIG.EDIT_UNSUPPORTED",
    `${file} can't be edited by this command.`,
    {
      why,
      nextActions: [{ kind: "edit-file", label: action }],
      where: { path: file },
    },
  );
}

export function prismaVersionError(
  major: number,
  found: string,
): CliStructuredError {
  return new CliStructuredError(
    "CONFIG.PRISMA_VERSION_UNSUPPORTED",
    `This app uses Prisma ${major}, and prisma.config.ts needs Prisma 8.`,
    {
      why: `${found} No file was changed.`,
      nextActions: [
        {
          kind: "open-url",
          label: "Set up Prisma 8 in this app, then run the command again",
          url: UPGRADE_GUIDE_URL,
        },
      ],
    },
  );
}

const NO_START = "DEPLOY.SERVICE_NO_START";

export function noAppError(dir: string): CliStructuredError {
  return new CliStructuredError(NO_START, "This folder has no app to deploy.", {
    why: `${dir} has no prisma.config.ts, no package.json and no file to start. No file was changed.`,
    nextActions: [adviceAction("Run the command again in your app's folder.")],
  });
}

export function noStartError(): CliStructuredError {
  return new CliStructuredError(
    NO_START,
    "No start command was found for this folder.",
    {
      why: "package.json has no start script that runs the Service in production. No file was changed.",
      nextActions: [
        adviceAction(
          'Add a start script to package.json, such as "start": "node dist/server.js", then run the command again.',
        ),
      ],
    },
  );
}

export function nextjsWithoutStartError(): CliStructuredError {
  return new CliStructuredError(
    NO_START,
    "This Next.js app has no start script.",
    {
      why: "prisma deploy can deploy it without one, but prisma.config.ts needs a start command. No file was changed.",
      nextActions: [
        adviceAction(
          'Add "start": "next start" to the scripts in package.json, then run the command again.',
        ),
      ],
    },
  );
}

const MANIFEST_PROBLEMS = {
  missing: {
    code: "CONFIG.PACKAGE_JSON_MISSING",
    summary: "There is no package.json to add the prisma package to.",
    why: "prisma.config.ts imports the prisma package. No file was changed.",
    action: runAction(
      "Create package.json, then run the command again",
      "npm init -y",
    ),
  },
  unreadable: {
    code: "CONFIG.PACKAGE_JSON_UNREADABLE",
    summary: "package.json can't be read.",
    why: "It is not a JSON object, or its devDependencies field is not one. No file was changed.",
    action: adviceAction("Fix package.json, then run the command again."),
  },
  unwritable: {
    code: "CONFIG.FILE_UNWRITABLE",
    summary: "package.json can't be written.",
    why: "The system refused the write. No file was changed.",
    action: adviceAction(
      "Make package.json writable, then run the command again.",
    ),
  },
} as const;

export function manifestUnusableError(
  problem: ManifestUnusable["problem"],
): CliStructuredError {
  const { code, summary, why, action } = MANIFEST_PROBLEMS[problem];
  return new CliStructuredError(code, summary, { why, nextActions: [action] });
}

export function installFailedError(
  { cause, added }: InstallFailed,
  manager: PackageManagerId,
  request: InConfigRequest,
  /** What did not happen to prisma.config.ts: `created` or `changed`. */
  verb: string,
): CliStructuredError {
  return new CliStructuredError("CLI.PACKAGE_MANAGER_FAILED", cause.message, {
    why: `${cause.why}\n${
      added.length === 0
        ? `prisma.config.ts was not ${verb}.`
        : `package.json was put back as it was, and prisma.config.ts was not ${verb}.`
    }`,
    nextActions: [
      ...(added.length === 0
        ? cause.nextActions
        : [
            runAction(
              "See the full error",
              formatShellCommand([
                manager,
                ...(manager === "npm"
                  ? ["install", "--save-dev"]
                  : ["add", "-D"]),
                ...added,
              ]),
            ),
          ]),
      runAction("When the install works, run this again", rerun(request)),
    ],
    meta: cause.meta,
  });
}

export function configChangedError(file: string): CliStructuredError {
  return new CliStructuredError(
    "CONFIG.FILE_CHANGED",
    `${file} changed while this command was running, so it was not written.`,
    {
      why: "Writing the file would have removed that change.",
      nextActions: [adviceAction("Run the command again.")],
    },
  );
}

export function configWriteError(
  problem: ConfigTextInvalid | ConfigWriteFailed,
  file: string,
): CliStructuredError {
  return problem._tag === "ConfigWriteFailed"
    ? new CliStructuredError(
        "CONFIG.FILE_UNWRITABLE",
        `${file} can't be written.`,
        {
          why: `${problem.message}\nNo file was changed.`,
          nextActions: [
            adviceAction(
              "Make the folder and the file writable, then run the command again.",
            ),
          ],
        },
      )
    : new CliStructuredError(
        "CONFIG.EDIT_INVALID",
        `With the database in it, ${file} does not load, so it was not written.`,
        {
          why: `${problem.message}\nNo file was changed.`,
          nextActions: [
            adviceAction("Fix what it names, then run the command again."),
          ],
        },
      );
}
