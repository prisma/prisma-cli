/**
 * An ORM or Composer command runs only when the project's copy of each
 * Prisma package it loads is the copy this CLI would load. Values made
 * by one copy of the ORM framework are refused by another, and what a
 * command writes is read later by the project's own copy, so a second
 * copy stops the command before the project's config is evaluated.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AnyCommand,
  type CommandFamily,
  defineCommandFamily,
  realpathOr,
} from "@prisma/cli-engine";
import {
  CliStructuredError,
  type NextAction,
} from "@prisma/cli-engine/protocol";
import {
  composerCommandFamily,
  mountedCommands,
  ormCommandFamily,
} from "./cli";
import { CLI_NAME, DOCS_ERRORS_BASE_URL } from "./cli-name";
import {
  detectPackageManagerSync,
  installedBinRunner,
} from "./lib/agent/package-manager";
import { configPathFromArgv, flagTokens } from "./lib/argv";
import {
  type CheckedPackage,
  COMPOSER_PACKAGES,
  findProjectPackage,
  findSecondPackageCopies,
  ORM_PACKAGES,
  type SecondPackageCopy,
} from "./lib/package-copies";

export const SECOND_PACKAGE_COPY_CODE = "CLI.SECOND_PACKAGE_COPY";

export interface ProductFamily {
  readonly family: CommandFamily;
  readonly packages: readonly CheckedPackage[];
  /** The packages a user aligns, in words. */
  readonly packagesLabel: string;
}

export const PRODUCT_FAMILIES: readonly ProductFamily[] = [
  {
    family: ormCommandFamily,
    packages: ORM_PACKAGES,
    packagesLabel: "Prisma ORM packages",
  },
  {
    family: composerCommandFamily,
    packages: COMPOSER_PACKAGES,
    packagesLabel: "Prisma ORM and Composer packages",
  },
];

/** The mount paths of a family's commands, read from the mount table. */
export function mountedPathsOf(
  family: CommandFamily,
  commands: Readonly<Record<string, AnyCommand>> = mountedCommands,
): readonly string[] {
  const owned = new Set(Object.values(family.commands));
  return Object.keys(commands).filter((mountPath) =>
    owned.has(commands[mountPath] as AnyCommand),
  );
}

function firstWord(mountPath: string): string {
  return mountPath.split(" ")[0] as string;
}

/** The product family whose commands start with a word the invocation
 *  contains. Any token counts, not only the command path: a family
 *  matched by an argument value only costs a check that refuses
 *  nothing, because only that family's commands are replaced. */
export function invokedProductFamily(
  argv: readonly string[],
): ProductFamily | undefined {
  const byFirstWord = new Map<string, ProductFamily>();
  for (const product of PRODUCT_FAMILIES) {
    for (const mountPath of mountedPathsOf(product.family)) {
      byFirstWord.set(firstWord(mountPath), product);
    }
  }
  for (const token of flagTokens(argv)) {
    const product = byFirstWord.get(token);
    if (product !== undefined) {
      return product;
    }
  }
  return undefined;
}

export interface SecondCopyCheckRequest {
  readonly argv: readonly string[];
  readonly cwd: string;
  /** The file the shell resolves its own packages from. */
  readonly shellModuleFile?: string;
}

/**
 * The commands to mount in place of the invoked product family's, keyed
 * by mount path, when the project holds a second copy of one of its
 * packages; null when the invocation names no product family or every
 * copy is the CLI's own. They form a family of their own with the
 * product's docs base, so their help links where the product's does;
 * the product family stays mounted, so its config section and
 * redirects are unchanged.
 */
export async function secondCopyReplacements(
  request: SecondCopyCheckRequest,
): Promise<CommandFamily | null> {
  const product = invokedProductFamily(request.argv);
  if (product === undefined) {
    return null;
  }
  const shellModuleFile =
    request.shellModuleFile ?? fileURLToPath(import.meta.url);
  const configPath = configPathFromArgv(request.argv);
  const anchorDir =
    configPath === undefined || configPath === ""
      ? request.cwd
      : path.dirname(path.resolve(request.cwd, configPath));
  const copies = await findSecondPackageCopies({
    anchorDir,
    shellModuleFile,
    packages: product.packages,
  });
  if (copies.length === 0) {
    return null;
  }
  const recovery = await recoveryFor(anchorDir, shellModuleFile);
  const replacements: Record<string, AnyCommand> = {};
  for (const mountPath of mountedPathsOf(product.family)) {
    replacements[mountPath] = refusingStandIn(
      mountedCommands[mountPath] as AnyCommand,
      () =>
        secondPackageCopyError({
          commandPath: mountPath,
          copies,
          packagesLabel: product.packagesLabel,
          recovery,
        }),
    );
  }
  return defineCommandFamily({
    commands: replacements,
    docsBaseUrl: product.family.docsBaseUrl,
  });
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
  if (def.kind === "result-command") {
    return Object.freeze({ ...def, needs, maySpawn: false, handler: refuse });
  }
  if (def.kind === "session-command") {
    return Object.freeze({ ...def, needs, maySpawn: false, handler: refuse });
  }
  return Object.freeze({ ...def, needs, handler: refuse });
}

export type SecondCopyRecovery =
  | { readonly kind: "run-project-prisma"; readonly runner: string }
  | { readonly kind: "install-project-prisma" }
  | { readonly kind: "align-releases" };

async function recoveryFor(
  anchorDir: string,
  shellModuleFile: string,
): Promise<SecondCopyRecovery> {
  const projectPrisma = await findProjectPackage(anchorDir, CLI_NAME);
  if (projectPrisma === null) {
    return { kind: "install-project-prisma" };
  }
  if (isInside(realpathOr(shellModuleFile), projectPrisma.path)) {
    return { kind: "align-releases" };
  }
  let manager: Parameters<typeof installedBinRunner>[0] = "npm";
  try {
    manager = detectPackageManagerSync(anchorDir) ?? "npm";
  } catch {
    // An unreadable manifest leaves npm's spelling, which every manager
    // installs alongside Node.
  }
  return { kind: "run-project-prisma", runner: installedBinRunner(manager) };
}

function isInside(file: string, dir: string): boolean {
  const relative = path.relative(dir, file);
  return (
    relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
  );
}

export function secondPackageCopyError(input: {
  readonly commandPath: string;
  readonly copies: readonly SecondPackageCopy[];
  readonly packagesLabel: string;
  readonly recovery: SecondCopyRecovery;
}): CliStructuredError {
  const [first] = input.copies as [SecondPackageCopy];
  const command = `${CLI_NAME} ${input.commandPath}`;
  const summary =
    first.project.version === first.cli.version
      ? `${command} cannot run here: the project and this ${CLI_NAME} each have their own copy of ${first.name} ${first.cli.version}.`
      : `${command} cannot run here: the project uses ${first.name} ${first.project.version}, and this ${CLI_NAME} uses ${first.cli.version}.`;
  const why = [
    ...input.copies.flatMap(describeCopies),
    `A command can only work with the project's own copy of these packages: values made by one copy are refused by another, and the files a command writes are read later by the project's copy.`,
  ].join("\n");
  return new CliStructuredError(SECOND_PACKAGE_COPY_CODE, summary, {
    why,
    nextActions: [nextAction(input, first)],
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

function describeCopies(copy: SecondPackageCopy): string[] {
  const lines = [
    `The project's ${copy.name} ${copy.project.version} is at ${copy.project.path}.`,
    `This ${CLI_NAME}'s ${copy.name} ${copy.cli.version} is at ${copy.cli.path}.`,
  ];
  if (copy.project.version === copy.cli.version) {
    lines.push(
      `They are the same version installed twice, and two installed copies do not work together even then.`,
    );
  }
  return lines;
}

function nextAction(
  input: {
    readonly commandPath: string;
    readonly packagesLabel: string;
    readonly recovery: SecondCopyRecovery;
  },
  first: SecondPackageCopy,
): NextAction {
  if (input.recovery.kind === "run-project-prisma") {
    const command = `${input.recovery.runner} ${CLI_NAME} ${input.commandPath}`;
    return {
      kind: "run-command",
      label: `Run the project's own ${CLI_NAME} instead`,
      command,
    };
  }
  const versions =
    first.project.version === first.cli.version
      ? `both are ${first.name} ${first.cli.version}`
      : `the project has ${first.name} ${first.project.version}, this ${CLI_NAME} has ${first.cli.version}`;
  if (input.recovery.kind === "install-project-prisma") {
    return {
      kind: "user-choice",
      label: `Install ${CLI_NAME} in the project, at the same release as the project's ${input.packagesLabel} (${versions}), and run the project's own ${CLI_NAME}.`,
    };
  }
  const label =
    first.project.version === first.cli.version
      ? `Reinstall the project's dependencies so that ${CLI_NAME} and the project share one copy of the ${input.packagesLabel} (${versions}), then run the command again.`
      : `Install the same release of ${CLI_NAME} and of the project's ${input.packagesLabel} (${versions}), then run the command again.`;
  return { kind: "user-choice", label };
}
