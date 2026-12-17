/**
 * A product command runs only when the project's copy of each Prisma
 * package it loads is the copy this CLI would load. Values made by one
 * copy of the ORM framework are refused by another, and what a command
 * writes is read later by the project's own copy, so a second copy
 * stops the command before the project's config is evaluated.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AnyCommand,
  type CommandFamily,
  type MountedTree,
  realpathOr,
} from "@prisma/cli-engine";
import {
  CliStructuredError,
  type NextAction,
} from "@prisma/cli-engine/protocol";
import { Result } from "better-result";
import {
  composerCommandFamily,
  deployCommand,
  mountedCommands,
  ormCommandFamily,
  type RefusedCommands,
} from "./cli";
import { CLI_NAME, DOCS_ERRORS_BASE_URL } from "./cli-name";
import {
  detectPackageManagerSync,
  installedBinRunner,
} from "./lib/agent/package-manager";
import { configPathFromArgv, flagTokens } from "./lib/argv";
import {
  type CheckedPackage,
  COMPOSER_COMMAND_PACKAGES,
  findProjectInstall,
  findSecondCopies,
  ORM_COMMAND_PACKAGES,
  type ProjectInstall,
  projectPackageDir,
  type SecondCopy,
} from "./lib/package-copies";
import { formatShellCommand } from "./shell-command";

export const SECOND_PACKAGE_COPY_CODE = "CLI.SECOND_PACKAGE_COPY";

export interface ProductFamily {
  readonly family: CommandFamily;
  readonly packages: readonly CheckedPackage[];
}

export const PRODUCT_FAMILIES: readonly ProductFamily[] = [
  { family: ormCommandFamily, packages: ORM_COMMAND_PACKAGES },
  { family: composerCommandFamily, packages: COMPOSER_COMMAND_PACKAGES },
];

/**
 * Commands refused although they declare no config section. `orm init`
 * imports the project's own ORM packages into this process (each
 * target's init module, through the project) and writes the config and
 * contract the project's runtime reads; `lsp` loads the project's
 * config itself.
 */
const REFUSED_WITHOUT_CONFIG_SECTION: ReadonlySet<string> = new Set([
  "orm init",
  "lsp",
]);

/**
 * The mount paths of a family's commands, read from the mount table.
 * The shell's `deploy` counts as Composer's: it reads the project's
 * config and runs Composer's deploy.
 */
export function mountedPathsOf(
  family: CommandFamily,
  commands: MountedTree = mountedCommands,
): readonly string[] {
  const owned = new Set<AnyCommand>(Object.values(family.commands));
  if (family === composerCommandFamily) {
    owned.add(deployCommand);
  }
  return Object.keys(commands).filter((mountPath) =>
    owned.has(commands[mountPath] as AnyCommand),
  );
}

/** The family's commands a second copy refuses: those that read the
 *  project's config, and those that load the project's packages or
 *  write files its runtime reads without declaring a config section. */
export function refusedPathsOf(family: CommandFamily): readonly string[] {
  return mountedPathsOf(family).filter(
    (mountPath) =>
      mountedCommands[mountPath]?.needs.config !== undefined ||
      REFUSED_WITHOUT_CONFIG_SECTION.has(mountPath),
  );
}

function firstWord(mountPath: string): string {
  return mountPath.split(" ")[0] as string;
}

/** Every product family whose commands start with a word the invocation
 *  contains. Any token counts, not only the command path: a family
 *  matched by an argument value only costs a check, because only that
 *  family's commands are replaced. */
export function invokedProductFamilies(
  argv: readonly string[],
): readonly ProductFamily[] {
  const tokens = new Set(flagTokens(argv));
  return PRODUCT_FAMILIES.filter((product) =>
    refusedPathsOf(product.family).some((mountPath) =>
      tokens.has(firstWord(mountPath)),
    ),
  );
}

export interface SecondCopyCheckRequest {
  readonly argv: readonly string[];
  readonly cwd: string;
  /** The file the shell resolves its own packages from. */
  readonly shellModuleFile?: string;
  /** The platform whose shells the advice is written for. */
  readonly platform?: string;
}

/**
 * For each invoked product family with a second copy in the project,
 * its refused commands, replaced by stand-ins that keep their help and
 * arguments and fail with CLI.SECOND_PACKAGE_COPY. Empty when nothing
 * is refused. A package whose copy cannot be read is not compared: the
 * check never stops a command it cannot judge.
 */
export async function refusedCommandsFor(
  request: SecondCopyCheckRequest,
): Promise<readonly RefusedCommands[]> {
  const products = invokedProductFamilies(request.argv);
  if (products.length === 0) {
    return [];
  }
  const shellModuleFile =
    request.shellModuleFile ?? fileURLToPath(import.meta.url);
  const configPath = configPathFromArgv(request.argv) || undefined;
  const projectDir = projectPackageDir(request.cwd, configPath);
  const refused = await Promise.all(
    products.map(async (product) => {
      const { secondCopies: copies } = await findSecondCopies({
        projectDir,
        shellModuleFile,
        packages: product.packages,
      });
      if (copies.length === 0) {
        return [];
      }
      const recovery = await recoveryFor({
        cwd: request.cwd,
        platform: request.platform ?? process.platform,
        configPath,
        projectDir,
        shellModuleFile,
        packages: product.packages,
      });
      const commands: Record<string, AnyCommand> = {};
      for (const mountPath of refusedPathsOf(product.family)) {
        commands[mountPath] = refusingStandIn(
          mountedCommands[mountPath] as AnyCommand,
          () =>
            secondPackageCopyError({
              commandPath: mountPath,
              copies,
              recovery,
            }),
        );
      }
      return [{ commands, docsBaseUrl: product.family.docsBaseUrl }];
    }),
  );
  return refused.flat();
}

/** The command's help and arguments, so `--help` reads the same, with
 *  no preconditions and a handler that only refuses. */
function refusingStandIn(
  def: AnyCommand,
  error: () => CliStructuredError,
): AnyCommand {
  const refuse = async (): Promise<never> => {
    throw error();
  };
  const needs = Object.freeze({
    config: undefined,
    credentials: false,
    dependencies: [],
    interaction: false,
  });
  if (def.kind === "server-command") {
    return Object.freeze({ ...def, needs, handler: refuse });
  }
  return Object.freeze({ ...def, needs, maySpawn: false, handler: refuse });
}

export type SecondCopyRecovery =
  /** The project's own prisma, found from the current directory, would
   *  run the command. */
  | {
      readonly kind: "run-project-prisma";
      /** What runs it from the current directory, ready to paste: the
       *  package manager's runner when that finds this prisma, otherwise
       *  the path of its bin. */
      readonly invocation: string;
      /** The `--config` the user gave, kept so the command reads the
       *  same config. */
      readonly configPath: string | undefined;
    }
  /** The project's own prisma would run the command, but it is not
   *  reachable from the current directory. */
  | {
      readonly kind: "run-project-prisma-elsewhere";
      readonly path: string;
      /** The absolute path of the `--config` file, which is how that
       *  prisma is reached. */
      readonly configFile: string | undefined;
    }
  | { readonly kind: "install-project-prisma" }
  /** The prisma the user would run is refused too: these copies differ
   *  between it and the project. */
  | {
      readonly kind: "align-versions";
      readonly prisma: "running" | "project";
      readonly copies: readonly SecondCopy[];
    };

async function recoveryFor(request: {
  readonly cwd: string;
  readonly platform: string;
  readonly configPath: string | undefined;
  readonly projectDir: string;
  readonly shellModuleFile: string;
  readonly packages: readonly CheckedPackage[];
}): Promise<SecondCopyRecovery> {
  const fromCwd = await projectPrismaAt(request.cwd);
  const projectPrisma = (fromCwd ?? (await projectPrismaAt(request.projectDir)))
    ?.copy;
  if (projectPrisma === undefined) {
    return { kind: "install-project-prisma" };
  }
  if (isInside(realpathOr(request.shellModuleFile), projectPrisma.path)) {
    const { secondCopies } = await findSecondCopies(request);
    return { kind: "align-versions", prisma: "running", copies: secondCopies };
  }
  const { secondCopies } = await findSecondCopies({
    ...request,
    shellModuleFile: path.join(projectPrisma.path, "package.json"),
  });
  if (secondCopies.length > 0) {
    return { kind: "align-versions", prisma: "project", copies: secondCopies };
  }
  if (fromCwd === null) {
    return {
      kind: "run-project-prisma-elsewhere",
      path: projectPrisma.path,
      configFile:
        request.configPath === undefined
          ? undefined
          : path.resolve(request.cwd, request.configPath),
    };
  }
  return {
    kind: "run-project-prisma",
    invocation: runnerFinds(request.cwd, fromCwd.nodeModules)
      ? `${runnerAt(request.cwd)} ${CLI_NAME}`
      : binPathFrom(request.cwd, fromCwd.nodeModules, request.platform),
    configPath: request.configPath,
  };
}

/**
 * Whether the package manager's runner, run from `cwd`, runs the prisma
 * found in `nodeModules`. The runners do not search parent folders the
 * way Node does. Tried with pnpm 10.27: from a folder with a
 * `package.json` and no prisma, `pnpm exec` runs the workspace root's
 * prisma, and from a folder with `node_modules` but no `package.json`
 * it fails. So only a prisma installed in `cwd`, beside a
 * `package.json`, is certain.
 */
function runnerFinds(cwd: string, nodeModules: string): boolean {
  return (
    existsSync(path.join(cwd, "package.json")) &&
    nodeModules === path.join(path.resolve(cwd), "node_modules")
  );
}

function runnerAt(cwd: string): string {
  const manager = Result.try(() => detectPackageManagerSync(cwd));
  return installedBinRunner((manager.isOk() ? manager.value : null) ?? "npm");
}

/** The prisma bin in `nodeModules`, by its path from `cwd`. Its words
 *  are only `.`, `..`, `node_modules`, `.bin` and `prisma`, so it needs
 *  no quoting; on Windows the backslash form runs in cmd.exe and
 *  PowerShell alike. */
function binPathFrom(
  cwd: string,
  nodeModules: string,
  platform: string,
): string {
  const segments = path
    .relative(path.resolve(cwd), path.join(nodeModules, ".bin", CLI_NAME))
    .split(path.sep);
  const fromCwd = segments[0] === ".." ? segments : [".", ...segments];
  return fromCwd.join(platform === "win32" ? "\\" : "/");
}

/** The project's own prisma; an unreadable one counts as none. */
async function projectPrismaAt(dir: string): Promise<ProjectInstall | null> {
  const found = await findProjectInstall(dir, CLI_NAME);
  return found.isOk() ? found.value : null;
}

function isInside(file: string, dir: string): boolean {
  const relative = path.relative(dir, file);
  return (
    relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
  );
}

export function secondPackageCopyError(input: {
  readonly commandPath: string;
  readonly copies: readonly SecondCopy[];
  readonly recovery: SecondCopyRecovery;
}): CliStructuredError {
  const [first] = input.copies as [SecondCopy];
  const command = `${CLI_NAME} ${input.commandPath}`;
  const summary =
    first.project.version === first.cli.version
      ? `${command} cannot run here: the project and this ${CLI_NAME} each have their own copy of ${first.name} ${first.cli.version}.`
      : `${command} cannot run here: the project uses ${first.name} ${first.project.version}, and this ${CLI_NAME} uses ${first.cli.version}.`;
  const why = [
    ...input.copies.flatMap(describeCopies),
    "A command can only work with the project's own copy of these packages: values made by one copy are refused by another, and the files a command writes are read later by the project's copy.",
  ].join("\n");
  return new CliStructuredError(SECOND_PACKAGE_COPY_CODE, summary, {
    why,
    nextActions: nextActions(input.commandPath, input.recovery),
    meta: {
      command: input.commandPath,
      packages: input.copies.map((copy) => ({
        name: copy.name,
        project: { version: copy.project.version, path: copy.project.path },
        cli: { version: copy.cli.version, path: copy.cli.path },
      })),
    },
    docsUrl: `${DOCS_ERRORS_BASE_URL}${SECOND_PACKAGE_COPY_CODE}`,
  });
}

function describeCopies(copy: SecondCopy): string[] {
  const lines = [
    `The project's ${copy.name} ${copy.project.version} is at ${copy.project.path}.`,
    `This ${CLI_NAME}'s ${copy.name} ${copy.cli.version} is at ${copy.cli.path}.`,
  ];
  if (copy.project.version === copy.cli.version) {
    lines.push(
      "They are the same version installed twice, and two installed copies do not work together even then.",
    );
  }
  return lines;
}

function nextActions(
  commandPath: string,
  recovery: SecondCopyRecovery,
): readonly NextAction[] {
  switch (recovery.kind) {
    case "run-project-prisma":
      return [
        {
          kind: "run-command",
          label: `Run the project's own ${CLI_NAME} instead, adding your other arguments after the command`,
          command: [
            recovery.invocation,
            formatShellCommand([
              ...commandPath.split(" "),
              ...(recovery.configPath === undefined
                ? []
                : ["--config", recovery.configPath]),
            ]),
          ].join(" "),
        },
      ];
    case "run-project-prisma-elsewhere":
      return [
        {
          kind: "user-choice",
          label:
            recovery.configFile === undefined
              ? `From the project's directory, run the project's own ${CLI_NAME} (installed at ${recovery.path}) with the same command and arguments.`
              : `From the project's directory, run the project's own ${CLI_NAME} (installed at ${recovery.path}) with the same command and arguments, giving --config ${recovery.configFile}.`,
        },
      ];
    case "install-project-prisma":
      return [
        {
          kind: "user-choice",
          label: `Install ${CLI_NAME} in the project, with the same kind of version range (^, ~ or an exact version) as the project's database package, such as @prisma/orm-postgres, so that the two move together. Then run the project's own ${CLI_NAME} from the project's directory. If that one is refused too, its error names the versions to change.`,
        },
      ];
    case "align-versions":
      return alignActions(recovery);
  }
}

const COMPOSER_PACKAGE = "@prisma/composer";

function alignActions(recovery: {
  readonly prisma: "running" | "project";
  readonly copies: readonly SecondCopy[];
}): readonly NextAction[] {
  const whose =
    recovery.prisma === "running"
      ? `this ${CLI_NAME}`
      : `the project's own ${CLI_NAME}`;
  const differing = recovery.copies.filter(
    (copy) => copy.project.version !== copy.cli.version,
  );
  if (differing.length === 0) {
    const names = recovery.copies.map((copy) => copy.name).join(" and ");
    return [
      {
        kind: "user-choice",
        label: `Reinstall the project's dependencies so that ${whose} and the project share one copy of ${names}, then run the command again.`,
      },
    ];
  }
  const toCli = differing
    .map((copy) => `${copy.name} to ${copy.cli.version}`)
    .join(" and ");
  const projectVersions = differing
    .map((copy) => `${copy.name} ${copy.project.version}`)
    .join(" and ");
  return [
    {
      kind: "user-choice",
      label: differing.some((copy) => copy.name === COMPOSER_PACKAGE)
        ? `Update ${CLI_NAME} and Composer together. In package.json, list ${COMPOSER_PACKAGE} and ${CLI_NAME} at exact versions, choosing a ${CLI_NAME} release whose dependencies name that ${COMPOSER_PACKAGE} version (npm view ${CLI_NAME}@<version> dependencies shows them), and any Prisma ORM packages the project lists at the exact version that ${COMPOSER_PACKAGE} release names. Then install.`
        : `Update ${CLI_NAME} and the project's Prisma packages together. In package.json, give the ${CLI_NAME} line the same kind of version range as the line for the project's database package, such as @prisma/orm-postgres: the same ^ or ~, or an exact version if that line has one. Then update them together, so that both move to releases that match. If the lines are exact versions, change both by hand to the same release.`,
    },
    {
      kind: "user-choice",
      label: `Or change the project's ${toCli}, the ${differing.length === 1 ? "version" : "versions"} ${whose} uses, then run the command again.`,
    },
    {
      kind: "user-choice",
      label: `Or install a release of ${CLI_NAME} in the project that uses ${projectVersions}, the ${differing.length === 1 ? "version" : "versions"} the project has.`,
    },
  ];
}
