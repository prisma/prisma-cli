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
  noDataLines,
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
  type AppDeclaration,
  type AppEntry,
  addDatabase,
  addDeploySection,
  appDeclaration,
  parseConfig,
} from "./config-edit";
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
  configChangedError,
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
  serviceUrlOwner,
  variableInvalidError,
  variableTakenError,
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
  readonly variable: string;
}

interface ConfigFile {
  readonly path: string;
  readonly dir: string;
  /** The path from the working directory. */
  readonly shown: string;
  /** Undefined when the file does not exist yet. */
  readonly text: string | undefined;
}

/** What this command reads of the `deploy` section that `config()` returns. */
interface ComposerApp {
  readonly app: { readonly name: string };
}

/** The app with the database in it: the new text of the file and what the output says about it. */
interface ChangedApp {
  readonly text: string;
  readonly manager: PackageManagerId;
  readonly app: string;
  /** Where the app's name came from, when this command wrote it into the file. */
  readonly nameFrom?: string;
  readonly services: readonly string[];
  readonly migrations: FoundMigrations;
  /** The tsconfig with which `tsc` also compiles a new file. */
  readonly tsconfig?: string | undefined;
}

/** What the app has for `migrate`: a command and the file that shows it, or migrations that no command runs. */
interface FoundMigrations {
  readonly command?: string;
  readonly found?: string;
  readonly unusable?: { readonly folder: string; readonly missing: string };
  /** Why `found` is not used: the database of the app that it belongs to. */
  readonly owner?: string;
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
  const database: NewDatabase = { key, id, variable };
  const cwd = realpathOr(ctx.cwd);
  await refusePrisma7(cwd);
  const files = await loadedConfigFiles(ctx);
  const existing = configInUse(files, cwd);
  if (existing !== undefined && declaresDeploy(existing)) {
    const file = await configFile(existing.path, cwd);
    return ok(await addToApp(file, existing, database, request, ctx));
  }

  const file = await configFile(
    existing?.path ?? path.join(cwd, CONFIG_FILE),
    cwd,
  );
  if (request.service !== SERVICE_ENTRY) {
    throw serviceNotFoundError(
      request,
      [SERVICE_ENTRY],
      file.text === undefined ? "here" : `in ${file.shown}`,
      file.text === undefined
        ? `Without a ${CONFIG_FILE}, this folder deploys as one Service named "${SERVICE_ENTRY}".`
        : `The file has no deploy section, so its folder deploys as one Service named "${SERVICE_ENTRY}".`,
    );
  }
  if (key === SERVICE_ENTRY) {
    throw variableTakenError(
      request,
      variable,
      serviceUrlOwner(SERVICE_ENTRY, variable),
      [SERVICE_ENTRY],
    );
  }
  if (id === SERVICE_ENTRY) {
    throw nameTakenError(request, `The Service is named "${SERVICE_ENTRY}".`);
  }
  refuseOtherServiceSection(files, file, cwd);
  return ok(
    await changeFile(file, database, request, ctx, () =>
      newApp(file, existing, database, ctx),
    ),
  );
}

async function configFile(at: string, cwd: string): Promise<ConfigFile> {
  const file = realpathOr(at);
  return {
    path: file,
    dir: path.dirname(file),
    shown: shownPath(cwd, file),
    text: existsSync(file) ? await readFile(file, "utf8") : undefined,
  };
}

/** Installs what the file imports and writes it. When a step fails, every file is put back. */
async function changeFile(
  file: ConfigFile,
  database: NewDatabase,
  request: InConfigRequest,
  ctx: InConfigContext,
  plan: () => Promise<ChangedApp>,
): Promise<PresentedResult<unknown>> {
  const planned = await plan();
  const { manager } = planned;
  const cwd = realpathOr(ctx.cwd);
  const before = await readFiles(
    repositoryDirs(file.dir).flatMap((dir) =>
      INSTALL_FILES.map((name) => path.join(dir, name)),
    ),
  );
  try {
    const added = await installPackages(file, manager, request, ctx);
    const installed = await changedFiles(before, cwd, manager);
    // An install can create the lockfile that decides the install command.
    const changed = installed.length === 0 ? planned : await plan();
    if ((await configFile(file.path, cwd)).text !== file.text) {
      throw configChangedError(file.shown);
    }
    const written = await writeConfigFile(file.path, changed.text);
    if (written.isErr()) {
      throw configWriteError(written.error, file.shown);
    }
    const edited = { path: file.shown, before: file.text, after: changed.text };
    return present(ctx, request, {
      ...changed,
      ...database,
      file: file.shown,
      changes: [...installed, edited],
      added,
    });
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

/** A setting must not be in two files, and the new deploy section states every setting. */
function refuseOtherServiceSection(
  files: readonly LoadedConfigFile[],
  file: ConfigFile,
  cwd: string,
): void {
  const other = files.find(
    ({ path: at, sections }) =>
      "service" in sections && realpathOr(at) !== file.path,
  );
  if (other !== undefined) {
    const shown = shownPath(cwd, other.path);
    throw editUnsupportedError(
      shown,
      `Its service section says how this app is built and started, and the new deploy section in ${file.shown} would say it too. No file was changed.`,
      `Move the service section from ${shown} to ${file.shown}, then run the command again.`,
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

/** The app of a file with no `deploy` section: one Service, as `prisma deploy` finds it, and the database. */
async function newApp(
  file: ConfigFile,
  loaded: LoadedConfigFile | undefined,
  { key, id }: NewDatabase,
  ctx: InConfigContext,
): Promise<ChangedApp> {
  const { dir } = file;
  const { settings, start } = await knownStart(
    dir,
    loaded === undefined ? {} : readServiceConfig([loaded]),
    ctx,
  );
  const manager = settings.packageManager;
  const migrations = await findMigrations(dir, manager);
  const app = inferServiceName(dir);
  const service = serviceTemplateOptions(settings, start);
  const database = { key, id, migrate: migrations.command };
  const read = await readManifest(dir);
  const named = read.kind === "parsed" && Boolean(read.file.object.name);
  const described = {
    manager,
    app,
    nameFrom: named ? "package.json" : "the folder",
    services: [SERVICE_ENTRY],
    migrations,
    tsconfig:
      file.text === undefined ? await tsconfigThatCompiles(dir) : undefined,
  };
  if (file.text === undefined) {
    return { ...described, text: newConfigText(app, service, database) };
  }
  const source = parseConfig(file.text);
  const edited =
    source === undefined
      ? { problem: "The file can't be read as TypeScript." }
      : addDeploySection(source, app, service, database);
  if ("problem" in edited) {
    throw editUnsupportedError(
      file.shown,
      [
        `${edited.problem} No file was changed.`,
        `To add the database, import config, prismaPostgres and service from "${COMPOSER_CONTROL_MODULE}" and add this section:`,
        "",
        deploySectionText(app, service, database, "  "),
        ...(loaded !== undefined && "service" in loaded.sections
          ? [
              "",
              "Remove the service section. The lines above have its settings.",
            ]
          : []),
      ].join("\n"),
      `Add the section to ${file.shown}, then run ${CLI_NAME} deploy.`,
    );
  }
  return { ...described, text: edited.text };
}

/** Adds the database to the list of the app that the file declares. */
async function addToApp(
  file: ConfigFile,
  loaded: LoadedConfigFile,
  database: NewDatabase,
  request: InConfigRequest,
  ctx: InConfigContext,
): Promise<PresentedResult<unknown>> {
  const { dir, shown, text } = file;
  const { packageManager: manager } = await resolveBuildSettings(
    dir,
    {},
    ctx.signal,
  );
  const migrations = await findMigrations(dir, manager);
  const declaration = appDeclaration(parseConfig(text ?? ""));
  if (declaration.kind !== "list") {
    throw notAListError(
      shown,
      declaration,
      { ...database, migrate: migrations.command },
      request,
    );
  }

  const { source, entries, list } = declaration;
  const services = entries
    .filter(({ template }) => template === "service")
    .map(({ key }) => key);
  if (!services.includes(request.service)) {
    throw serviceNotFoundError(
      request,
      services,
      `in ${shown}`,
      `The file has: ${services.join(", ")}.`,
    );
  }
  const app = (loaded.sections[composerSection.name] as ComposerApp).app.name;
  const databases = entries.filter(
    ({ template }) => template === "prismaPostgres",
  );
  const same = databases.find(({ id }) => id === database.id);
  if (
    same !== undefined &&
    (request.variable === undefined || variableOf(same) === request.variable)
  ) {
    return presentUnchanged(ctx, request, { app, services, file: shown }, same);
  }
  refuseTakenNames({ app, entries, file: shown }, database, request);
  await refusePrisma7(dir);

  // Migrations that the project shows can belong to a database the app has already.
  const owner =
    databases.find(({ migrate }) => migrate !== undefined) ?? databases[0];
  const usable =
    owner === undefined
      ? migrations
      : {
          ...migrations,
          command: undefined,
          owner: `${owner.migrate === undefined ? "may belong" : "already belongs"} to @${app}.${owner.id}`,
        };
  return changeFile(file, database, request, ctx, async () => ({
    text: addDatabase(source, list, { ...database, migrate: usable.command }),
    manager,
    app,
    services,
    migrations: usable,
  }));
}

/** The variable that holds the URL of an entry's database or Service. */
function variableOf({ key }: AppEntry): string {
  return `${key.toUpperCase()}_URL`;
}

function refuseTakenNames(
  {
    app,
    entries,
    file,
  }: {
    readonly app: string;
    readonly entries: readonly AppEntry[];
    readonly file: string;
  },
  { id, variable }: NewDatabase,
  request: InConfigRequest,
): void {
  const named = entries.find((entry) => entry.id === id);
  if (named !== undefined) {
    throw nameTakenError(
      request,
      named.template === "prismaPostgres"
        ? `In ${file}, @${app}.${id} fills ${variableOf(named)}.`
        : `In ${file}, the entry ${named.key} is a ${named.template}() with this name.`,
    );
  }
  const owner = entries.find((entry) => variableOf(entry) === variable);
  if (owner === undefined) {
    return;
  }
  const owners: Readonly<Record<string, ReturnType<typeof serviceUrlOwner>>> = {
    service: serviceUrlOwner(owner.key, variable),
    prismaPostgres: {
      summary: "another database",
      why: `In ${file}, @${app}.${owner.id} fills ${variable}.`,
      where: { path: file, line: owner.line },
    },
  };
  throw variableTakenError(
    request,
    variable,
    owners[owner.template] ?? {
      summary: "another entry",
      why: `The database would need the entry name ${owner.key}, which a ${owner.template}() has in ${file}.`,
      where: { path: file, line: owner.line },
    },
    entries.map(({ key }) => key),
  );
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
  { dir, text }: ConfigFile,
  manager: PackageManagerId,
  request: InConfigRequest,
  ctx: InConfigContext,
): Promise<readonly string[]> {
  const installed = await installConfigPackages(dir, manager, ctx);
  if (installed.isErr()) {
    throw InstallFailed.is(installed.error)
      ? installFailedError(
          installed.error,
          manager,
          request,
          text === undefined ? "created" : "changed",
        )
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

/** Why the database must be added by hand, with the lines to add. */
function notAListError(
  file: string,
  declaration: Exclude<AppDeclaration, { kind: "list" }>,
  database: NewDatabase & { readonly migrate: string | undefined },
  { service }: InConfigRequest,
): CliStructuredError {
  const problem = `${declaration.problem} No file was changed.`;
  return declaration.kind === "code"
    ? editUnsupportedError(
        file,
        [
          problem,
          `To add the database, import rawPostgres from "@prisma/composer-prisma-cloud", provision the database in ${declaration.isFunction ? "that function" : "the app's code"} and pass it to ${service}:`,
          "",
          `  const db = provision(rawPostgres({ name: "${database.id}" }));`,
          `  provision(${service}, { id: "${service}", deps: { db } });`,
          "",
          `In the Service, declare deps: { db: rawPostgres() }. The Service then reads the URL from load(), not from ${database.variable}.`,
        ].join("\n"),
        `Add these lines to ${declaration.isFunction ? file : "the app's code"}, then run ${CLI_NAME} deploy.`,
      )
    : editUnsupportedError(
        file,
        [
          problem,
          `To add the database, import prismaPostgres from "${COMPOSER_CONTROL_MODULE}" and add this entry:`,
          "",
          databaseEntryText(database, "  "),
        ].join("\n"),
        `Add the entry to ${file}, then run ${CLI_NAME} deploy.`,
      );
}

const LIST_FORMAT = new Intl.ListFormat("en-GB");
const EITHER_FORMAT = new Intl.ListFormat("en-GB", { type: "disjunction" });

function variablesText(variable: string, services: readonly string[]): string {
  return `${variable}, ${variable}_POOLED on ${LIST_FORMAT.format(services)}${
    services.length > 1 ? " (every Service in the file gets them)" : ""
  }`;
}

function resultJson(
  { service }: InConfigRequest,
  database: { readonly app: string; readonly id: string },
  variable: string,
  migrate: string | null | undefined,
): Omit<PostgresCreateJson, "changed" | "filesWritten"> {
  return {
    target: "config",
    service: { name: service },
    database: { name: database.id, address: `${database.app}.${database.id}` },
    variables: [{ key: variable }, { key: `${variable}_POOLED` }],
    ...(typeof migrate === "string" ? { migrate } : {}),
  };
}

/** The file already has the database: a rerun, or an entry the user wrote. */
function presentUnchanged(
  ctx: InConfigContext,
  request: InConfigRequest,
  place: {
    readonly app: string;
    readonly services: readonly string[];
    readonly file: string;
  },
  entry: AppEntry,
): PresentedResult<unknown> {
  const { app, services, file } = place;
  const { id, migrate } = entry;
  const variable = variableOf(entry);
  const json: PostgresCreateJson = {
    ...resultJson(request, { app, id }, variable, migrate),
    changed: false,
    filesWritten: [],
  };
  return ctx.present(
    { data: json },
    {
      human: () => [
        {
          kind: "summary",
          status: "info",
          text: `Database "${request.name}" is already in ${file}. No file was changed.`,
        },
        {
          kind: "fields",
          rows: [
            { label: "address", value: `@${app}.${id}` },
            { label: "variables", value: variablesText(variable, services) },
            {
              label: "migrate",
              value:
                migrate === null
                  ? `set by code in ${file}`
                  : (migrate ?? "none"),
            },
          ],
        },
      ],
      stdout: noDataLines(
        "The command changed no file, so it has none to list.",
      ),
      json: () => json,
      next: () => [
        {
          kind: "run-command",
          label: "Deploy",
          command: `${CLI_NAME} deploy`,
        },
      ],
    },
  );
}

interface Created extends NewDatabase, Omit<ChangedApp, "text" | "manager"> {
  readonly file: string;
  readonly changes: readonly FileChange[];
  readonly added: readonly string[];
}

function present(
  ctx: InConfigContext,
  request: InConfigRequest,
  created: Created,
): PresentedResult<unknown> {
  const { app, id, file, nameFrom, services, migrations, changes, added } =
    created;
  const { command } = migrations;
  const json: PostgresCreateJson = {
    ...resultJson(request, created, created.variable, command),
    changed: true,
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
          text: `Added database "${request.name}" to ${file}.`,
        },
        {
          kind: "summary",
          status: "info",
          text: "The database does not exist yet. The next deploy creates it.",
        },
        {
          kind: "summary",
          status: "info",
          text: `If ${EITHER_FORMAT.format(services)} already has a ${created.variable} variable, the deploy replaces it. The app then uses the new, empty database, and no data is moved.`,
        },
        ...noMigrationsBlocks(migrations),
        ...compiledConfigBlocks(created.tsconfig),
        ...changes.map(fileChangeBlock),
        {
          kind: "fields",
          rows: [
            ...(nameFrom === undefined
              ? []
              : [
                  { label: "project", value: `${app} (name from ${nameFrom})` },
                ]),
            { label: "address", value: `@${app}.${id}` },
            {
              label: "variables",
              value: variablesText(created.variable, services),
            },
            { label: "migrate", value: migrateText(migrations) },
          ],
        },
        ...(nameFrom === undefined
          ? []
          : [
              {
                kind: "summary" as const,
                status: "info" as const,
                text: `${CLI_NAME} deploy now takes the install, build and start commands from ${file}. Change them there.`,
              },
            ]),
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
        ...(command === undefined ? [setMigrateAction(created)] : []),
        {
          kind: "run-command",
          label: `Create the database and deploy ${LIST_FORMAT.format(services)}`,
          command: `${CLI_NAME} deploy`,
        },
      ],
    },
  );
}

function migrateText({ command, found, owner }: FoundMigrations): string {
  if (command !== undefined) {
    return `${command} (found ${found}; runs on every deploy)`;
  }
  return found === undefined || owner === undefined
    ? "none"
    : `none (${found} ${owner})`;
}

function setMigrateAction({ key, id, file }: Created): NextAction {
  return {
    kind: "edit-file",
    label:
      id === key
        ? `To run migrations on every deploy, set ${key}: prismaPostgres({ migrate: "<command>" }) in ${file}.`
        : `To run migrations on every deploy, set migrate: "<command>" on ${key} in ${file}.`,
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

function noMigrationsBlocks({ found, unusable }: FoundMigrations): Block[] {
  if (found !== undefined) {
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
