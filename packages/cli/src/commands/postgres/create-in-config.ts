/**
 * `postgres create --service`: adds the database to prisma.config.ts, which
 * the next `prisma deploy` reads. It changes only files and calls no
 * platform API.
 */
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type Block,
  type LoadedConfigFile,
  loadConfig,
  type PackageManagerId,
  type PackageOperations,
  type PresentedResult,
  realpathOr,
} from "@prisma/cli-engine";
import {
  CliStructuredError,
  type NextAction,
  ok,
  type Result,
} from "@prisma/cli-engine/protocol";
import { composerSection } from "@prisma/composer-cli/family";
import type { ServiceBuildSettings, Start } from "@prisma/compute-sdk/service";
import { CLI_NAME } from "../../cli-name";
import { installedBinRunner } from "../../lib/agent/package-manager";
import { getCliVersion } from "../../lib/version";
import { repositoryDirs } from "../../lib/workspace";
import type { PostgresCreateJson } from "../../presenters/database";
import { presentComposerSection } from "../../runtime";
import {
  composerSectionMissingError,
  isComposerApp,
  readServiceConfig,
} from "../deploy/config";
import {
  inferServiceName,
  resolveBuildSettings,
  SERVICE_ENTRY,
  serviceFileReader,
  serviceTemplateOptions,
} from "../deploy/service";
import { readManifest } from "../init";
import {
  COMPOSER_CONTROL_MODULE,
  databaseEntryText,
  deploySectionText,
  newConfigText,
  writeConfigFile,
} from "./config-file";
import {
  declaredRange,
  INSTALL_FILES,
  InstallFailed,
  installConfigPackages,
  installedPackage,
} from "./config-packages";
import type { PostgresCommandContext } from "./context";
import {
  configWriteError,
  editUnsupportedError,
  type InConfigRequest,
  installFailedError,
  manifestUnusableError,
  nameInvalidError,
  nameTakenError,
  nextjsWithoutStartError,
  noAppError,
  noStartError,
  prismaVersionError,
  serviceNotFoundError,
  serviceVariableError,
  variableInvalidError,
} from "./create-in-config-errors";
import { type FileChange, fileChangeBlock } from "./file-changes";

const CONFIG_FILE = "prisma.config.ts";
const DATABASE_VARIABLE = /^[A-Z][A-Z0-9]*_URL$/;
const URL_SUFFIX = /_URL$/;
const NOT_ID_CHARACTERS = /[^A-Za-z0-9]+/;
const FIRST_NUMBER = /\d+/;

/** The files this command changes itself; the package manager writes the others. */
const OWN_EDITS = new Set(["package.json", "pnpm-workspace.yaml"]);

type InConfigContext = PostgresCommandContext & {
  readonly packages: PackageOperations;
};

/** The database as the config file names it. */
interface NewDatabase {
  readonly key: string;
  readonly id: string;
}

/** What the app has for `migrate`: a command and the file that shows it, or migrations that no command runs. */
interface FoundMigrations {
  readonly command?: string;
  readonly found?: string;
  readonly unusable?: { readonly folder: string; readonly missing: string };
}

export async function createInConfig(
  request: InConfigRequest,
  ctx: InConfigContext,
): Promise<Result<PresentedResult<unknown>, CliStructuredError>> {
  const id = databaseId(request);
  const variable = request.variable ?? "DATABASE_URL";
  if (!DATABASE_VARIABLE.test(variable)) {
    throw variableInvalidError(request, variable);
  }
  const key = variable.replace(URL_SUFFIX, "").toLowerCase();
  const cwd = realpathOr(ctx.cwd);
  await refusePrisma7(cwd);
  const files = await loadedConfigFiles(ctx);
  const existing = configInUse(files, cwd);
  if (existing !== undefined) {
    throw await existingConfigError(existing, { key, id }, request, ctx);
  }
  if (request.service !== SERVICE_ENTRY) {
    throw serviceNotFoundError(request);
  }
  if (key === SERVICE_ENTRY) {
    throw serviceVariableError(request, variable, SERVICE_ENTRY);
  }
  if (id === SERVICE_ENTRY) {
    throw nameTakenError(request, id);
  }
  refuseServiceSectionAbove(files, cwd);
  const { settings } = await knownStart(cwd, {}, ctx);
  const manager = settings.packageManager;

  const before = await readFiles(
    repositoryDirs(cwd).flatMap((dir) =>
      INSTALL_FILES.map((name) => path.join(dir, name)),
    ),
  );
  try {
    const added = await installPackages(cwd, manager, request, ctx);
    const { text, ...described } = await newConfig(
      cwd,
      { key, id },
      manager,
      ctx,
    );
    const written = await writeConfigFile(path.join(cwd, CONFIG_FILE), text);
    if (written.isErr()) {
      throw configWriteError(written.error);
    }
    const changes = [
      ...(await changedFiles(before, cwd, manager)),
      { path: CONFIG_FILE, before: undefined, after: text },
    ];
    return ok(
      present(ctx, request, {
        ...described,
        id,
        key,
        variable,
        changes,
        added,
      }),
    );
  } catch (cause) {
    await putBack(before);
    throw cause;
  }
}

/** `app-db` becomes `appDb`, because an id in prisma.config.ts takes only letters and digits. */
function databaseId(request: InConfigRequest): string {
  const [first, ...rest] = request.name
    .split(NOT_ID_CHARACTERS)
    .filter((word) => word !== "");
  if (first === undefined) {
    throw nameInvalidError(request);
  }
  return [
    first,
    ...rest.map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`),
  ].join("");
}

async function loadedConfigFiles(
  ctx: InConfigContext,
): Promise<readonly LoadedConfigFile[]> {
  const { files, diagnostics } = presentComposerSection(
    await loadConfig(ctx.cwd, ctx.configPath, getCliVersion()),
    composerSection.name,
  );
  const broken = diagnostics.find(({ section }) => section === null);
  if (broken !== undefined) {
    const { code, summary, ...options } = broken.diagnostic;
    throw new CliStructuredError(code, summary, options);
  }
  if (
    !files.some(declaresDeploy) &&
    isComposerApp({ entry: undefined, cwd: ctx.cwd, configFiles: files })
  ) {
    throw composerSectionMissingError(files);
  }
  return files;
}

function declaresDeploy({ sections }: LoadedConfigFile): boolean {
  return composerSection.name in sections;
}

/**
 * The prisma.config.ts the database belongs in: the one that says what is
 * deployed, else the nearest one. A folder with its own package.json below
 * a config file that deploys nothing is an app without a config file.
 */
function configInUse(
  files: readonly LoadedConfigFile[],
  cwd: string,
): LoadedConfigFile | undefined {
  const [nearest] = files;
  const isOwn =
    nearest !== undefined &&
    (path.dirname(nearest.path) === cwd ||
      !existsSync(path.join(cwd, "package.json")));
  return files.find(declaresDeploy) ?? (isOwn ? nearest : undefined);
}

function shownPath(cwd: string, file: string): string {
  return path.relative(cwd, file).split(path.sep).join("/");
}

/** A setting must not be in two files, and the new file states every setting. */
function refuseServiceSectionAbove(
  files: readonly LoadedConfigFile[],
  cwd: string,
): void {
  const file = files.find(({ sections }) => "service" in sections);
  if (file !== undefined) {
    const shown = shownPath(cwd, file.path);
    throw editUnsupportedError(
      shown,
      `Its service section says how this app is built and started, and a new ${CONFIG_FILE} here would say it too. No file was changed.`,
      `Move the service section from ${shown} into a ${CONFIG_FILE} in this folder, then run the command again.`,
    );
  }
}

/** Runs before the config is loaded, because this CLI can't load an older Prisma's config. */
async function refusePrisma7(dir: string): Promise<void> {
  const read = await readManifest(dir);
  const range =
    read.kind === "parsed"
      ? declaredRange(read.file.object, "prisma")
      : undefined;
  const installed = await installedPackage(dir, "prisma");
  const major = Number(
    FIRST_NUMBER.exec(installed?.version ?? range ?? "")?.[0],
  );
  if (major < 8) {
    throw prismaVersionError(
      major,
      range === undefined
        ? `The installed prisma package is ${installed?.version}.`
        : `package.json lists "prisma": "${range}".`,
    );
  }
}

/**
 * The Build settings and the start of the Service in `dir`, as `prisma
 * deploy` finds them. This command runs no build, so it refuses an app
 * whose start only its build output shows.
 */
async function knownStart(
  dir: string,
  config: Parameters<typeof resolveBuildSettings>[1],
  ctx: InConfigContext,
): Promise<{ settings: ServiceBuildSettings; start: Start }> {
  const settings = await resolveBuildSettings(dir, config, ctx.signal);
  if (settings.start !== "after build") {
    return { settings, start: settings.start.value };
  }
  const read = await readManifest(dir);
  if (
    read.kind === "parsed" &&
    declaredRange(read.file.object, "next") !== undefined
  ) {
    throw nextjsWithoutStartError();
  }
  if (settings.build.value === null) {
    const { resolveStartAfterBuild } = await import(
      "@prisma/compute-sdk/service"
    );
    // With no build step there is no build output, so the source decides.
    const start = await resolveStartAfterBuild(
      serviceFileReader(dir),
      { newDirs: [], newStaticDirs: [] },
      ctx.signal,
    );
    if (start !== null) {
      return { settings, start: start.value };
    }
  }
  throw read.kind === "missing" ? noAppError(dir) : noStartError();
}

async function newConfig(
  dir: string,
  database: NewDatabase,
  manager: PackageManagerId,
  ctx: InConfigContext,
): Promise<{
  app: string;
  nameFrom: string;
  text: string;
  migrations: FoundMigrations;
  tsconfig: string | undefined;
}> {
  const { settings, start } = await knownStart(dir, {}, ctx);
  const migrations = await findMigrations(dir, manager);
  const app = inferServiceName(dir);
  const text = newConfigText(app, serviceTemplateOptions(settings, start), {
    ...database,
    migrate: migrations.command,
  });
  const read = await readManifest(dir);
  const named = read.kind === "parsed" && Boolean(read.file.object.name);
  return {
    app,
    nameFrom: named ? "package.json" : "the folder",
    text,
    migrations,
    tsconfig: await tsconfigThatCompiles(dir),
  };
}

const COMPILES_TYPESCRIPT = /\btsc\b(?![^&|;]*--noEmit)|\bnest build\b/;

const HANDLED_OR_NO_OUTPUT = /prisma\.config|"noEmit"\s*:\s*true/;
const TSCONFIG_INPUTS = /"(?:include|files)"\s*:\s*\[([^\]]*)\]/;
/** An input that is "." or starts with a star takes in the files in the app's own folder. */
const TAKES_IN_APP_FOLDER = /"(?:\.\/)?\*|"\.\/?"/;

function leavesConfigOut(tsconfig: string): boolean {
  const inputs = TSCONFIG_INPUTS.exec(tsconfig)?.[1];
  return (
    HANDLED_OR_NO_OUTPUT.test(tsconfig) ||
    (inputs !== undefined && !TAKES_IN_APP_FOLDER.test(inputs))
  );
}

/**
 * The tsconfig with which `tsc` also compiles a new prisma.config.ts. The
 * build then fails, or writes to dist/src instead of dist.
 */
async function tsconfigThatCompiles(dir: string): Promise<string | undefined> {
  const read = await readManifest(dir);
  const scripts =
    read.kind === "parsed" ? Object.values(read.file.object.scripts ?? {}) : [];
  if (!scripts.some((script) => COMPILES_TYPESCRIPT.test(String(script)))) {
    return undefined;
  }
  const configs = ["tsconfig.build.json", "tsconfig.json"].filter((name) =>
    existsSync(path.join(dir, name)),
  );
  const texts = await Promise.all(
    configs.map((name) => readFile(path.join(dir, name), "utf8")),
  );
  return texts.some(leavesConfigOut) ? undefined : configs[0];
}

async function installPackages(
  dir: string,
  manager: PackageManagerId,
  request: InConfigRequest,
  ctx: InConfigContext,
): Promise<readonly string[]> {
  const installed = await installConfigPackages(dir, manager, ctx);
  if (installed.isErr()) {
    throw InstallFailed.is(installed.error)
      ? installFailedError(installed.error, manager, request)
      : manifestUnusableError(installed.error.problem);
  }
  return installed.value;
}

const MIGRATE_RUNNERS: Readonly<Record<PackageManagerId, string>> = {
  npm: "npx",
  pnpm: installedBinRunner("pnpm"),
  bun: installedBinRunner("bun"),
  // `yarn exec` of Yarn 1 drops the flags of the command it runs.
  yarn: "yarn run",
};

/** Where Prisma 7 looks for its config first. It then reads prisma.config.ts, which it can't load when the file is Prisma 8's. */
const PRISMA_7_CONFIGS = ["js", "ts", "mjs", "cjs", "mts", "cts"].flatMap(
  (extension) => [
    `prisma7.config.${extension}`,
    `.config/prisma7.${extension}`,
  ],
);

/** The two migration tools whose deploy command is known and safe to run on every deploy. */
async function findMigrations(
  dir: string,
  manager: PackageManagerId,
): Promise<FoundMigrations> {
  const runner = MIGRATE_RUNNERS[manager];
  const productionRef = "migrations/app/refs/production.json";
  if (existsSync(path.join(dir, "prisma/migrations"))) {
    const folder = "prisma/migrations";
    if ((await installedPackage(dir, "@prisma/prisma7")) === null) {
      return { unusable: { folder, missing: "the package @prisma/prisma7" } };
    }
    return PRISMA_7_CONFIGS.some((file) => existsSync(path.join(dir, file)))
      ? { command: `${runner} prisma7 migrate deploy`, found: folder }
      : { unusable: { folder, missing: "prisma7.config.ts" } };
  }
  if (existsSync(path.join(dir, productionRef))) {
    return {
      command: `${runner} prisma db migrate --to production --db "$DATABASE_URL"`,
      found: productionRef,
    };
  }
  return existsSync(path.join(dir, "migrations/app"))
    ? { unusable: { folder: "migrations/app", missing: productionRef } }
    : {};
}

type FileContents = ReadonlyMap<string, Buffer | undefined>;

async function readFiles(files: readonly string[]): Promise<FileContents> {
  return new Map(
    await Promise.all(
      files.map(async (file) => [file, await contentOf(file)] as const),
    ),
  );
}

/** Only a missing file is `undefined`, because `putBack` deletes those. */
async function contentOf(file: string): Promise<Buffer | undefined> {
  try {
    return await readFile(file);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw cause;
  }
}

/** Never throws, because the caller reports the error that made the restore necessary. */
async function putBack(before: FileContents): Promise<void> {
  await Promise.allSettled(
    [...before].map(async ([file, content]) => {
      if (content === undefined) {
        await rm(file, { force: true });
        return;
      }
      const now = await contentOf(file).catch(() => undefined);
      if (now?.equals(content) !== true) {
        await writeFile(file, content);
      }
    }),
  );
}

async function changedFiles(
  before: FileContents,
  cwd: string,
  manager: PackageManagerId,
): Promise<readonly FileChange[]> {
  const now = await readFiles([...before.keys()]);
  return [...before].flatMap(([file, content]) => {
    const after = now.get(file);
    return after === undefined || content?.equals(after)
      ? []
      : [
          {
            path: shownPath(cwd, file),
            before: content?.toString("utf8"),
            after: after.toString("utf8"),
            ...(OWN_EDITS.has(path.basename(file))
              ? {}
              : { by: `${manager} install` }),
          },
        ];
  });
}

/** Why the deploy section must be written by hand, with the lines to add. */
async function existingConfigError(
  file: LoadedConfigFile,
  database: NewDatabase,
  request: InConfigRequest,
  ctx: InConfigContext,
): Promise<CliStructuredError> {
  const dir = path.dirname(file.path);
  const shown = shownPath(realpathOr(ctx.cwd), file.path);
  const unchanged = `This command can create a ${CONFIG_FILE}, but can't change one that exists. No file was changed.`;
  if (declaresDeploy(file)) {
    const { packageManager } = await resolveBuildSettings(dir, {}, ctx.signal);
    const { command } = await findMigrations(dir, packageManager);
    return editUnsupportedError(
      shown,
      [
        unchanged,
        `To add the database, import prismaPostgres from "${COMPOSER_CONTROL_MODULE}" and add this entry next to ${request.service}:`,
        "",
        databaseEntryText({ ...database, migrate: command }, "  "),
        "",
        'If the app is written in code, as config(name, ({ provision }) => ...), import rawPostgres from "@prisma/composer-prisma-cloud" and add these lines to that function instead:',
        "",
        `  const db = provision(rawPostgres({ name: "${database.id}" }));`,
        `  provision(${request.service}, { id: "${request.service}", deps: { db } });`,
        "",
        "In the Service, declare deps: { db: rawPostgres() }. The Service then reads the URL from load(), not from a variable.",
      ].join("\n"),
      `Add the lines to ${shown}, then run ${CLI_NAME} deploy.`,
    );
  }
  if (request.service !== SERVICE_ENTRY) {
    return serviceNotFoundError(request);
  }
  const { settings, start } = await knownStart(
    dir,
    readServiceConfig([file]),
    ctx,
  );
  const { command } = await findMigrations(dir, settings.packageManager);
  return editUnsupportedError(
    shown,
    [
      unchanged,
      `To add the database, import config, prismaPostgres and service from "${COMPOSER_CONTROL_MODULE}" and add this section:`,
      "",
      deploySectionText(
        inferServiceName(dir),
        serviceTemplateOptions(settings, start),
        { ...database, migrate: command },
        "  ",
      ),
      ...("service" in file.sections
        ? ["", "Remove the service section. The lines above have its settings."]
        : []),
    ].join("\n"),
    `Add the section to ${shown}, then run ${CLI_NAME} deploy.`,
  );
}

interface Created extends NewDatabase {
  readonly app: string;
  /** Where the app's name came from. */
  readonly nameFrom: string;
  readonly variable: string;
  readonly migrations: FoundMigrations;
  /** The tsconfig with which `tsc` also compiles the new file. */
  readonly tsconfig: string | undefined;
  readonly changes: readonly FileChange[];
  readonly added: readonly string[];
}

function present(
  ctx: InConfigContext,
  request: InConfigRequest,
  created: Created,
): PresentedResult<unknown> {
  const { app, id, key, migrations, changes, added } = created;
  const variables = [created.variable, `${created.variable}_POOLED`];
  const { command } = migrations;
  const json: PostgresCreateJson = {
    target: "config",
    changed: true,
    service: { name: request.service },
    database: { name: id, address: `${app}.${id}` },
    variables: variables.map((variable) => ({ key: variable })),
    ...(command === undefined ? {} : { migrate: command }),
    filesWritten: changes.map((change) => change.path),
    ...(added.length === 0
      ? {}
      : { packagesInstalled: { status: "installed", devDeps: [...added] } }),
  };
  return ctx.present(
    { data: json },
    {
      human: () => [
        {
          kind: "summary",
          status: "ok",
          text: `Added database "${request.name}" to ${CONFIG_FILE}.`,
        },
        {
          kind: "summary",
          status: "info",
          text: "The database does not exist yet. The next deploy creates it.",
        },
        {
          kind: "summary",
          status: "info",
          text: `If ${request.service} already has a ${created.variable} variable, the deploy replaces it. The app then uses the new, empty database, and no data is moved.`,
        },
        ...noMigrationsBlocks(migrations),
        ...compiledConfigBlocks(created.tsconfig),
        ...changes.map(fileChangeBlock),
        {
          kind: "fields",
          rows: [
            {
              label: "project",
              value: `${app} (name from ${created.nameFrom})`,
            },
            { label: "address", value: `@${app}.${id}` },
            {
              label: "variables",
              value: `${variables.join(", ")} on ${request.service}`,
            },
            {
              label: "migrate",
              value:
                command === undefined
                  ? "none"
                  : `${command} (found ${migrations.found}; runs on every deploy)`,
            },
          ],
        },
        {
          kind: "summary",
          status: "info",
          text: `${CLI_NAME} deploy now takes the install, build and start commands from ${CONFIG_FILE}. Change them there.`,
        },
      ],
      stdout: () =>
        changes.map((change) => [
          change.path,
          change.before === undefined ? "created" : "edited",
        ]),
      json: () => json,
      next: () => [
        ...(created.tsconfig === undefined
          ? []
          : [excludeConfigAction(created.tsconfig)]),
        ...(command === undefined ? [setMigrateAction(key)] : []),
        {
          kind: "run-command",
          label: `Create the database and deploy ${request.service}`,
          command: `${CLI_NAME} deploy`,
        },
      ],
    },
  );
}

function setMigrateAction(key: string): NextAction {
  return {
    kind: "edit-file",
    label: `To run migrations on every deploy, set migrate: "<command>" on ${key} in ${CONFIG_FILE}.`,
  };
}

function excludeConfigAction(tsconfig: string): NextAction {
  return {
    kind: "edit-file",
    label: `Add "${CONFIG_FILE}" to "exclude" in ${tsconfig}, and keep node_modules and the output folder in that list.`,
  };
}

function compiledConfigBlocks(tsconfig: string | undefined): Block[] {
  return tsconfig === undefined
    ? []
    : [
        {
          kind: "summary",
          status: "warn",
          text: `With ${tsconfig}, tsc now also compiles ${CONFIG_FILE}. This can break the build or change its output folder.`,
        },
      ];
}

function noMigrationsBlocks({ command, unusable }: FoundMigrations): Block[] {
  if (command !== undefined) {
    return [];
  }
  return [
    {
      kind: "summary",
      status: "warn",
      text:
        unusable === undefined
          ? "No Prisma migrations were found, so the deploy creates an empty database."
          : `${unusable.folder} was found, but not ${unusable.missing}, so the deploy creates an empty database.`,
    },
  ];
}
