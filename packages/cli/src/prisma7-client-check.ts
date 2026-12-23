/**
 * Tells a new app that installed `prisma` 8 together with
 * `@prisma/client`, Prisma 7's client, how to set up Prisma 8.
 *
 * Someone who does use Prisma 7 must not be talked into deleting their
 * client, so any sign of Prisma 7, and anything that cannot be read,
 * keeps the notice silent.
 */
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  type NoticeRuntime,
  noticesAreOff,
  writeNotice,
} from "./advisory-notice";
import { commandWords } from "./lib/argv";
import { findProjectPackage, searchDirs } from "./lib/package-copies";
import { findEnclosingWorkspace } from "./lib/skills/anchor";
import { workspaceMemberDirs } from "./lib/skills/workspace-members";
import { getCliName } from "./lib/version";

export async function maybeWritePrisma7ClientNotice(
  runtime: NoticeRuntime & { readonly cwd: string },
): Promise<void> {
  if (noticesAreOff(runtime) || isOrmInit(runtime.argv)) {
    return;
  }
  const applies = await isNewAppWithPrisma7Client(runtime.cwd).catch(
    () => false,
  );
  if (!applies) {
    return;
  }
  const mismatch =
    "This project has prisma 8 and @prisma/client, which is Prisma 7's client. Prisma 8 doesn't use @prisma/client.";
  const ormInit = `${getCliName()} orm init`;
  writeNotice(runtime, {
    text: `${mismatch} To set up Prisma ORM, run '${ormInit}', which installs the packages Prisma 8 needs. After that, remove @prisma/client only if nothing in your code imports it.`,
    markdown: `${mismatch}\n- Set up Prisma ORM and install the packages Prisma 8 needs: \`${ormInit}\`\n- After that, remove \`@prisma/client\` only if nothing in your code imports it.`,
  });
}

function isOrmInit(argv: readonly string[]): boolean {
  const [group, command] = commandWords(argv);
  return group === "orm" && command === "init";
}

async function isNewAppWithPrisma7Client(cwd: string): Promise<boolean> {
  const packageDir = searchDirs(path.resolve(cwd)).find((dir) =>
    existsSync(path.join(dir, "package.json")),
  );
  if (packageDir === undefined) {
    return false;
  }
  const manifest = await readManifest(packageDir);
  const installable = dependenciesIn(manifest, INSTALLED_FIELDS);
  const clients = installable.filter(({ key }) => key === "@prisma/client");
  if (
    clients.length === 0 ||
    !installable.some(({ key }) => key === "prisma") ||
    installable.some(({ key }) => key.startsWith("@prisma/orm-")) ||
    !(await everyMajor(packageDir, clients, (major) => major === 7))
  ) {
    return false;
  }
  const signs = await Promise.all(
    (await projectDirs(packageDir)).map(showsPrisma7Use),
  );
  return !signs.includes(true);
}

/** The package, and every package of the workspace it is in. The
 *  workspace is looked for past the repository boundary, because a copy
 *  of a repository without its `.git`, as in a container build, is
 *  still the same project. */
async function projectDirs(packageDir: string): Promise<readonly string[]> {
  const ancestors = ancestorDirs(packageDir);
  // Rejects on a manifest that cannot be read, which could be the one
  // that declares the workspace.
  await Promise.all(ancestors.map(readManifest));
  const workspace = await findEnclosingWorkspace(packageDir, ancestors, {
    strict: true,
  });
  const others =
    workspace === null
      ? await workspaceMemberDirs(packageDir, { strict: true })
      : [workspace.dir, ...workspace.members];
  return [...new Set([packageDir, ...others])];
}

function ancestorDirs(start: string): readonly string[] {
  const parent = path.dirname(start);
  return parent === start ? [start] : [start, ...ancestorDirs(parent)];
}

async function showsPrisma7Use(dir: string): Promise<boolean> {
  const manifest = await readManifest(dir);
  const dependencies = dependenciesIn(manifest, DEPENDENCY_FIELDS);
  return (
    manifest.prisma !== undefined ||
    Object.values(manifest.scripts ?? {}).some((script) =>
      SCHEMA_FLAG_IN_SCRIPT.test(script),
    ) ||
    dependencies.some(({ name }) => name === "@prisma/prisma7") ||
    !(await everyMajor(
      dir,
      dependencies.filter(({ name }) => name === "prisma"),
      (major) => major >= 8,
    )) ||
    (await hasPrisma7Schema(dir)) ||
    (await hasPrisma7Config(dir))
  );
}

/** Prisma 6 and 7 projects that keep their schema elsewhere often name
 *  it only here. */
const SCHEMA_FLAG_IN_SCRIPT = /\bprisma\b.*\s--schema\b(?!-)/;

async function hasPrisma7Schema(dir: string): Promise<boolean> {
  const inRoot = await entriesOf(dir);
  const inPrismaDir = await entriesOf(path.join(dir, "prisma"));
  return (
    inRoot.includes("schema.prisma") ||
    inPrismaDir.includes("schema.prisma") ||
    inPrismaDir.includes("schema")
  );
}

/** Every place Prisma 7 looks for its config. Only `prisma.config.*`
 *  can also be Prisma 8's, which its text tells without running it. */
async function hasPrisma7Config(dir: string): Promise<boolean> {
  const dotConfig = path.join(dir, ".config");
  const files = [
    ...(await entriesOf(dir))
      .filter((name) => CONFIG_NAME.test(name))
      .map((name) => path.join(dir, name)),
    ...(await entriesOf(dotConfig))
      .filter((name) => DOT_CONFIG_NAME.test(name))
      .map((name) => path.join(dotConfig, name)),
  ];
  const fromPrisma7 = await Promise.all(
    files.map(
      async (file) =>
        path.basename(file).startsWith("prisma7") ||
        !PRISMA8_CONFIG_MARKER.test(await readFile(file, "utf8")),
    ),
  );
  return fromPrisma7.includes(true);
}

const CONFIG_NAME = /^prisma7?\.config(\.|$)/;
const DOT_CONFIG_NAME = /^prisma7?(\.|$)/;
const PRISMA8_CONFIG_MARKER = /definePrismaConfig|\$prismaConfig/;

const INSTALLED_FIELDS = ["dependencies", "devDependencies"] as const;
const DEPENDENCY_FIELDS = [
  ...INSTALLED_FIELDS,
  "optionalDependencies",
  "peerDependencies",
] as const;

type Manifest = {
  readonly [field in (typeof DEPENDENCY_FIELDS)[number] | "scripts"]?: Readonly<
    Record<string, string>
  >;
} & { readonly prisma?: unknown };

interface Dependency {
  /** The name it is listed and installed under. */
  readonly key: string;
  /** The package it is: another one when the range is an `npm:` alias. */
  readonly name: string;
  readonly range: string;
}

function dependenciesIn(
  manifest: Manifest,
  fields: readonly (typeof DEPENDENCY_FIELDS)[number][],
): readonly Dependency[] {
  return fields
    .flatMap((field) => Object.entries(manifest[field] ?? {}))
    .map(([key, range]) => {
      const alias = NPM_ALIAS.exec(range);
      return {
        key,
        name: alias?.[1] ?? key,
        range: alias === null ? range : (alias[2] ?? ""),
      };
    });
}

const NPM_ALIAS = /^npm:(@?[^@]+)(?:@(.*))?$/;

/** Whether each dependency's major is known and accepted, by its
 *  installed version and by its range, as far as each can be read. */
async function everyMajor(
  dir: string,
  dependencies: readonly Dependency[],
  accepts: (major: number) => boolean,
): Promise<boolean> {
  const results = await Promise.all(
    dependencies.map(async ({ key, range }) => {
      const installed = (await findProjectPackage(dir, key)).unwrap();
      const majors = [installed?.version ?? "", range]
        .map((version) => SINGLE_MAJOR.exec(version)?.[1])
        .filter((major) => major !== undefined);
      return (
        majors.length > 0 && majors.every((major) => accepts(Number(major)))
      );
    }),
  );
  return !results.includes(false);
}

const SINGLE_MAJOR = /^(?:\^|~|>=|=|v)?(\d+)(?:\.[\dx*]+){0,2}(?:-[\w.-]+)?$/;

async function readManifest(dir: string): Promise<Manifest> {
  const text = await unlessMissing(
    readFile(path.join(dir, "package.json"), "utf8"),
    "{}",
  );
  return JSON.parse(text) as Manifest;
}

function entriesOf(dir: string): Promise<readonly string[]> {
  return unlessMissing<readonly string[]>(readdir(dir), []);
}

async function unlessMissing<T>(read: Promise<T>, fallback: T): Promise<T> {
  try {
    return await read;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") {
      return fallback;
    }
    throw cause;
  }
}
