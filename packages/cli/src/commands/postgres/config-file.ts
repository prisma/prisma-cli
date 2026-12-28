/** The text of prisma.config.ts for `postgres create --service`, and how it is written. */
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, chmod, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadConfig } from "@prisma/cli-engine";
import { composerSection } from "@prisma/composer-cli/family";
import type { ServiceOptions } from "@prisma/composer-prisma-cloud/control";
import { Result, TaggedError } from "better-result";
import { getCliVersion } from "../../lib/version";
import { SERVICE_ENTRY } from "../deploy/service";

export const COMPOSER_CONTROL_MODULE = "@prisma/composer-prisma-cloud/control";

const PRINT_WIDTH = 100;
const NEEDS_ESCAPE = /[\\\n\r]/;

export interface TextStyle {
  readonly quote: '"' | "'";
  /** One level of indentation. */
  readonly indent: string;
}

const NEW_FILE_STYLE: TextStyle = { quote: '"', indent: "  " };

/** The `prismaPostgres()` entry a database becomes. */
export interface DatabaseEntry {
  readonly key: string;
  readonly id: string;
  readonly migrate: string | undefined;
}

type Options = Readonly<Record<string, string | number | null | undefined>>;

/** In the style's quotes, or in the other ones when the value holds those. */
function literal(
  value: string | number | null,
  quote: TextStyle["quote"],
): string {
  const other = quote === '"' ? "'" : '"';
  const usable =
    typeof value === "string" && !NEEDS_ESCAPE.test(value)
      ? [quote, other].find((candidate) => !value.includes(candidate))
      : undefined;
  return usable === undefined
    ? JSON.stringify(value)
    : `${usable}${value}${usable}`;
}

/** `<start><callee>({ ... })`, on one line when it fits. */
function callText(
  start: string,
  callee: string,
  options: Options,
  indent: string,
  style: TextStyle,
): string {
  const fields = Object.entries(options).flatMap(([name, value]) =>
    value === undefined ? [] : [`${name}: ${literal(value, style.quote)}`],
  );
  if (fields.length === 0) {
    return `${indent}${start}${callee}(),`;
  }
  const line = `${indent}${start}${callee}({ ${fields.join(", ")} }),`;
  return line.length <= PRINT_WIDTH
    ? line
    : [
        `${indent}${start}${callee}({`,
        ...fields.map((field) => `${indent}${style.indent}${field},`),
        `${indent}}),`,
      ].join("\n");
}

export function databaseEntryText(
  { key, id, migrate }: DatabaseEntry,
  indent = "",
  style = NEW_FILE_STYLE,
  callee = "prismaPostgres",
): string {
  return callText(
    `${key}: `,
    callee,
    { id: id === key ? undefined : id, migrate },
    indent,
    style,
  );
}

/** The `deploy` section with one Service and one database. */
export function deploySectionText(
  name: string,
  service: ServiceOptions,
  database: DatabaseEntry,
  indent = "",
  style = NEW_FILE_STYLE,
  localName = (imported: string) => imported,
): string {
  const { install, build, start, static: staticDir, port } = service;
  return [
    `${indent}deploy: ${localName("config")}(${literal(name, style.quote)}, {`,
    callText(
      `${SERVICE_ENTRY}: `,
      localName("service"),
      { install, build, start, static: staticDir, port },
      `${indent}${style.indent}`,
      style,
    ),
    databaseEntryText(
      database,
      `${indent}${style.indent}`,
      style,
      localName("prismaPostgres"),
    ),
    `${indent}}),`,
  ].join("\n");
}

export function newConfigText(
  name: string,
  service: ServiceOptions,
  database: DatabaseEntry,
): string {
  return `import { config, prismaPostgres, service } from "${COMPOSER_CONTROL_MODULE}";
import { definePrismaConfig } from "prisma/config";

export default definePrismaConfig({
${deploySectionText(name, service, database, NEW_FILE_STYLE.indent)}
});
`;
}

/** The new text of prisma.config.ts does not load, or Composer refuses it. */
export class ConfigTextInvalid extends TaggedError("ConfigTextInvalid")<{
  message: string;
}>() {}

/** The system refused the write. */
export class ConfigWriteFailed extends TaggedError("ConfigWriteFailed")<{
  message: string;
}>() {}

/**
 * Writes prisma.config.ts only when the new text loads. The text goes to a
 * file beside it first, is loaded from there, and then takes its place, so
 * the user's file is never broken or half-written.
 */
export async function writeConfigFile(
  file: string,
  text: string,
): Promise<Result<void, ConfigTextInvalid | ConfigWriteFailed>> {
  const candidate = path.join(
    path.dirname(file),
    `prisma.config.${randomUUID()}.ts`,
  );
  try {
    const existing = await stat(file).catch(() => undefined);
    if (existing !== undefined) {
      await access(file, constants.W_OK);
    }
    await writeFile(candidate, text, { flag: "wx" });
    if (existing !== undefined) {
      await chmod(candidate, existing.mode);
    }
    const problem = await problemOf(candidate);
    if (problem !== undefined) {
      return Result.err(
        new ConfigTextInvalid({ message: problem.replaceAll(candidate, file) }),
      );
    }
    await rename(candidate, file);
    return Result.ok(undefined);
  } catch (cause) {
    return Result.err(
      new ConfigWriteFailed({
        message: cause instanceof Error ? cause.message : String(cause),
      }),
    );
  } finally {
    await rm(candidate, { force: true });
  }
}

async function problemOf(file: string): Promise<string | undefined> {
  const loaded = await loadConfig(path.dirname(file), file, getCliVersion());
  const unloadable = loaded.diagnostics.find(({ section }) => section === null);
  if (unloadable !== undefined) {
    const { summary, why } = unloadable.diagnostic;
    return why ?? summary;
  }
  const checked = composerSection.validate(
    loaded.files[0]?.sections[composerSection.name],
    { files: [file], keys: {} },
  );
  return checked.ok ? undefined : checked.diagnostics[0]?.summary;
}
