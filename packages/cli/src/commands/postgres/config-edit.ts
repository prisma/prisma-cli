/**
 * Adds a database to the text of an existing prisma.config.ts. Text is only
 * inserted, at positions a parser gives, so the rest of the file keeps its
 * formatting and comments. A file whose app is not a plain list is not edited.
 */
import { parse } from "@babel/parser";
import type { ServiceOptions } from "@prisma/composer-prisma-cloud/control";
import {
  COMPOSER_CONTROL_MODULE,
  type DatabaseEntry,
  databaseEntryText,
  deploySectionText,
  type TextStyle,
} from "./config-file";

type Ast = ReturnType<typeof parse>;
type Statement = Ast["program"]["body"][number];
type ImportStatement = Extract<Statement, { type: "ImportDeclaration" }>;
type Exported = Extract<
  Statement,
  { type: "ExportDefaultDeclaration" }
>["declaration"];
type Call = Extract<Exported, { type: "CallExpression" }>;
type ObjectLiteral = Extract<
  Call["arguments"][number],
  { type: "ObjectExpression" }
>;
type Property = Extract<
  ObjectLiteral["properties"][number],
  { type: "ObjectProperty" }
>;
type Value = Property["value"];

const LINE_BREAK = /\r?\n/;
const LEADING_SPACE = /^[ \t]*/;
const NOT_SPACE = /\S/;
const ONLY_BLANKS = /^[ \t]*$/;
const WHITESPACE = /\s+/g;
const SAME_OR_NEXT_LINE = /^[ \t]*(?:\r?\n)?[ \t]*$/;

/** One entry of `config(name, { ... })`. */
export interface AppEntry {
  readonly key: string;
  /** The name its function has in Composer, such as `service` or `prismaPostgres`. */
  readonly template: string;
  readonly id: string;
  /** Undefined when the entry has none, null when code works it out. */
  readonly migrate: string | null | undefined;
  readonly line: number;
}

/** How the file declares the app that is deployed. */
export type AppDeclaration =
  | {
      readonly kind: "list";
      readonly source: ConfigSource;
      readonly entries: readonly AppEntry[];
      readonly list: ObjectLiteral;
    }
  /** The app is a function or a module. */
  | {
      readonly kind: "code";
      readonly problem: string;
      /** The function is in this file. */
      readonly isFunction: boolean;
    }
  /** The app is a list that this can't add to. */
  | { readonly kind: "elsewhere"; readonly problem: string };

export interface ConfigSource {
  readonly text: string;
  readonly ast: Ast;
  /** The object given to `definePrismaConfig()`. Undefined when it is not written in place. */
  readonly config: ObjectLiteral | undefined;
}

interface Edit {
  readonly from: number;
  /** Equal to `from` for an insertion. */
  readonly to: number;
  readonly text: string;
}

/** Undefined when the text does not parse. */
export function parseConfig(text: string): ConfigSource | undefined {
  try {
    const ast = parse(text, { sourceType: "module", plugins: ["typescript"] });
    const exported = ast.program.body.find(
      (statement) => statement.type === "ExportDefaultDeclaration",
    )?.declaration;
    const argument =
      exported?.type === "CallExpression" ? exported.arguments[0] : undefined;
    return {
      text,
      ast,
      config:
        argument?.type === "ObjectExpression" && isPlain(argument)
          ? argument
          : undefined,
    };
  } catch {
    return undefined;
  }
}

/** Every property is `name: value`, so nothing outside the braces can add or replace one. */
function isPlain({ properties }: ObjectLiteral): boolean {
  return properties.every(
    (property) =>
      property.type !== "SpreadElement" && nameOf(property) !== undefined,
  );
}

function nameOf(
  property: Exclude<
    ObjectLiteral["properties"][number],
    { type: "SpreadElement" }
  >,
): string | undefined {
  if (property.computed) {
    return undefined;
  }
  if (property.key.type === "Identifier") {
    return property.key.name;
  }
  return property.key.type === "StringLiteral" ? property.key.value : undefined;
}

function propertyOf(
  object: ObjectLiteral | undefined,
  name: string,
): Property | undefined {
  return object?.properties.find(
    (property): property is Property =>
      property.type === "ObjectProperty" && nameOf(property) === name,
  );
}

function sourceOf(
  { text }: ConfigSource,
  { start, end }: Pick<Value, "start" | "end">,
): string {
  return text.slice(start ?? 0, end ?? 0);
}

function composerImports({ ast }: ConfigSource): readonly ImportStatement[] {
  return ast.program.body.filter(
    (statement) =>
      statement.type === "ImportDeclaration" &&
      statement.importKind !== "type" &&
      statement.source.value === COMPOSER_CONTROL_MODULE,
  ) as readonly ImportStatement[];
}

/** What the file calls each thing it imports from Composer, by Composer's own name for it. */
function composerNames(source: ConfigSource): ReadonlyMap<string, string> {
  return new Map(
    composerImports(source)
      .flatMap(({ specifiers }) => specifiers)
      .flatMap((specifier) =>
        specifier.type === "ImportSpecifier" && specifier.importKind !== "type"
          ? [
              [
                specifier.imported.type === "Identifier"
                  ? specifier.imported.name
                  : specifier.imported.value,
                specifier.local.name,
              ] as const,
            ]
          : [],
      ),
  );
}

/** Composer's name for the function a value calls: `variable` for `variable.secret()`. */
function calledTemplate(
  source: ConfigSource,
  value: Value,
): string | undefined {
  if (value.type !== "CallExpression") {
    return undefined;
  }
  const callee =
    value.callee.type === "MemberExpression"
      ? value.callee.object
      : value.callee;
  return callee.type === "Identifier"
    ? [...composerNames(source)].find(([, local]) => local === callee.name)?.[0]
    : undefined;
}

/** Reads the `deploy` section, or `composer`, its older name. */
export function appDeclaration(
  source: ConfigSource | undefined,
): AppDeclaration {
  const [section, deploy] =
    ["deploy", "composer"]
      .map((name) => [name, propertyOf(source?.config, name)?.value] as const)
      .find(([, value]) => value !== undefined) ?? [];
  if (source === undefined || deploy === undefined) {
    return {
      kind: "elsewhere",
      problem: "The deploy section is not written in place.",
    };
  }
  if (
    deploy.type !== "CallExpression" ||
    calledTemplate(source, deploy) !== "config"
  ) {
    return {
      kind: "code",
      problem: `The ${section} section is not a config(name, { ... }) call.`,
      isFunction: false,
    };
  }
  const [name, app] = deploy.arguments;
  const shownName = name === undefined ? "" : sourceOf(source, name);
  if (
    app?.type === "ArrowFunctionExpression" ||
    app?.type === "FunctionExpression"
  ) {
    const parameters = app.params
      .map((parameter) => sourceOf(source, parameter))
      .join(", ")
      .replace(WHITESPACE, " ");
    return {
      kind: "code",
      problem: `The app is written in code: config(${shownName}, (${parameters}) => ...).`,
      isFunction: true,
    };
  }
  if (section === "composer") {
    return {
      kind: "elsewhere",
      problem: "The app is in a composer section, the older name of deploy.",
    };
  }
  const entries =
    app?.type === "ObjectExpression" ? entriesOf(source, app) : undefined;
  if (app?.type === "ObjectExpression" && entries !== undefined) {
    return { kind: "list", source, entries, list: app };
  }
  const shownApp = app?.type === "Identifier" ? app.name : "{ ... }";
  return {
    kind: "elsewhere",
    problem: `The entries of config(${shownName}, ${shownApp}) are not written in place.`,
  };
}

function entriesOf(
  source: ConfigSource,
  list: ObjectLiteral,
): readonly AppEntry[] | undefined {
  const entries = isPlain(list)
    ? list.properties.map((property) =>
        property.type === "ObjectProperty"
          ? entryOf(source, property)
          : undefined,
      )
    : [];
  return entries.length > 0 && entries.every((entry) => entry !== undefined)
    ? entries
    : undefined;
}

function entryOf(
  source: ConfigSource,
  property: Property,
): AppEntry | undefined {
  const { value } = property;
  const key = nameOf(property);
  const template = calledTemplate(source, value);
  if (
    key === undefined ||
    template === undefined ||
    value.type !== "CallExpression"
  ) {
    return undefined;
  }
  const entry = { key, template, line: property.loc?.start.line ?? 1 };
  const [options] = value.arguments;
  if (options === undefined) {
    return { ...entry, id: key, migrate: undefined };
  }
  if (options.type !== "ObjectExpression" || !isPlain(options)) {
    return undefined;
  }
  const id = propertyOf(options, "id")?.value;
  if (id !== undefined && id.type !== "StringLiteral") {
    return undefined;
  }
  const migrate = propertyOf(options, "migrate")?.value;
  const command = migrate?.type === "StringLiteral" ? migrate.value : null;
  return {
    ...entry,
    id: id?.value ?? key,
    migrate: migrate === undefined ? undefined : command,
  };
}

/** The new text of the file, with the database as the last entry of the list. */
export function addDatabase(
  source: ConfigSource,
  list: ObjectLiteral,
  database: DatabaseEntry,
): string {
  const names = importNames(source, ["prismaPostgres"]);
  return applyEdits(source, [
    ...names.edits,
    ...appendProperty(source, list, (indent, style) =>
      databaseEntryText(
        database,
        indent,
        style,
        names.localName("prismaPostgres"),
      ),
    ),
  ]);
}

/**
 * The new text of a file with no `deploy` section, with one in place of the
 * `service` section, whose settings it states. `problem` says why there is
 * no such text.
 */
export function addDeploySection(
  source: ConfigSource,
  app: string,
  service: ServiceOptions,
  database: DatabaseEntry,
): { readonly text: string } | { readonly problem: string } {
  const { config } = source;
  if (config === undefined || config.properties.length === 0) {
    return {
      problem:
        "The file does not give definePrismaConfig() a list of sections written in place.",
    };
  }
  const names = importNames(source, ["config", "prismaPostgres", "service"]);
  const section = (indent: string, style: TextStyle) =>
    deploySectionText(app, service, database, indent, style, names.localName);
  const replaced = propertyOf(config, "service");
  if (replaced === undefined) {
    return {
      text: applyEdits(source, [
        ...names.edits,
        ...appendProperty(source, config, section),
      ]),
    };
  }
  const from = replaced.start ?? 0;
  const to = replaced.end ?? 0;
  const hasComment = source.ast.comments?.some(
    ({ start }) => (start ?? 0) > from && (start ?? 0) < to,
  );
  if (hasComment || !isLiteralObject(replaced.value)) {
    return {
      problem:
        "The service section has comments or code that moving its settings would lose.",
    };
  }
  const indent = indentAt(source.text, from);
  const text = section(indent, styleOf(source, config, indent));
  return {
    text: applyEdits(source, [
      ...names.edits,
      { from, to, text: text.slice(indent.length, -1) },
    ]),
  };
}

function isLiteralObject(value: Value): boolean {
  return (
    value.type === "ObjectExpression" &&
    isPlain(value) &&
    value.properties.every(
      (property) =>
        property.type === "ObjectProperty" &&
        (property.value.type === "StringLiteral" ||
          property.value.type === "NumericLiteral" ||
          property.value.type === "NullLiteral"),
    )
  );
}

interface ImportedNames {
  readonly edits: readonly Edit[];
  /** What the edited file calls the function. */
  readonly localName: (name: string) => string;
}

/** Imports the functions that the file does not import from Composer yet. */
function importNames(
  source: ConfigSource,
  needed: readonly string[],
): ImportedNames {
  const known = composerNames(source);
  const localName = (name: string) => known.get(name) ?? name;
  const missing = needed.filter((name) => !known.has(name));
  if (missing.length === 0) {
    return { edits: [], localName };
  }
  const specifiers = composerImports(source)
    .map((statement) =>
      statement.specifiers.filter(({ type }) => type === "ImportSpecifier"),
    )
    .find(({ length }) => length > 0);
  return {
    edits:
      specifiers === undefined
        ? [newImport(source, missing)]
        : missing
            .map((name) => newSpecifier(source, specifiers, name))
            .reverse(),
    localName,
  };
}

/** Puts the name before the first one that sorts after it, on a line of its own when that one has its own. */
function newSpecifier(
  { text }: ConfigSource,
  specifiers: ImportStatement["specifiers"],
  name: string,
): Edit {
  const next = specifiers.find(
    ({ local }) => local.name.toLowerCase() > name.toLowerCase(),
  );
  const at = next?.start ?? specifiers.at(-1)?.end ?? 0;
  const neighbor = (next ?? specifiers.at(-1))?.start ?? 0;
  const space = isFirstOnLine(text, neighbor)
    ? `\n${indentAt(text, neighbor)}`
    : " ";
  return {
    from: at,
    to: at,
    text: next === undefined ? `,${space}${name}` : `${name},${space}`,
  };
}

/** A new import statement before the others, or after them when a comment directly above the first one belongs to it. */
function newImport(source: ConfigSource, names: readonly string[]): Edit {
  const { text, ast } = source;
  const imports = ast.program.body.filter(
    ({ type }) => type === "ImportDeclaration",
  );
  const [first] = imports;
  const quote = importQuote(source);
  const end = first === undefined || sourceOf(source, first).endsWith(";");
  const statement = `import { ${names.join(", ")} } from ${quote}${COMPOSER_CONTROL_MODULE}${quote}${end ? ";" : ""}`;
  const firstStart = first?.start ?? 0;
  const hasCommentAbove = ast.comments?.some(
    ({ end: commentEnd }) =>
      (commentEnd ?? 0) <= firstStart &&
      SAME_OR_NEXT_LINE.test(text.slice(commentEnd ?? 0, firstStart)),
  );
  const lastEnd = imports.at(-1)?.end;
  return hasCommentAbove && typeof lastEnd === "number"
    ? { from: lastEnd, to: lastEnd, text: `\n${statement}` }
    : { from: firstStart, to: firstStart, text: `${statement}\n` };
}

function importQuote(source: ConfigSource): TextStyle["quote"] {
  const first = source.ast.program.body.find(
    (statement) => statement.type === "ImportDeclaration",
  );
  return first !== undefined && sourceOf(source, first.source).startsWith("'")
    ? "'"
    : '"';
}

/** Two edits at one position end up in the reverse of their order here. */
function applyEdits({ text }: ConfigSource, edits: readonly Edit[]): string {
  const lineBreak = LINE_BREAK.exec(text)?.[0] ?? "\n";
  // From the end, so an edit never moves the position of the next one.
  return [...edits]
    .sort((a, b) => b.from - a.from)
    .reduce(
      (result, edit) =>
        result.slice(0, edit.from) +
        edit.text.replaceAll("\n", lineBreak) +
        result.slice(edit.to),
      text,
    );
}

function lineStart(text: string, at: number): number {
  return text.lastIndexOf("\n", at - 1) + 1;
}

function indentAt(text: string, at: number): string {
  return LEADING_SPACE.exec(text.slice(lineStart(text, at)))?.[0] ?? "";
}

function isFirstOnLine(text: string, at: number): boolean {
  return !NOT_SPACE.test(text.slice(lineStart(text, at), at));
}

/** The quotes the file's imports use, and one level of its indentation. */
function styleOf(
  source: ConfigSource,
  object: ObjectLiteral,
  indent: string,
): TextStyle {
  const outer = indentAt(source.text, object.start ?? 0);
  return {
    quote: importQuote(source),
    indent: indent.slice(outer.length) || "  ",
  };
}

/** Adds `<text>,` after the last property: on its own line when the closing brace is on a later one, else on the same line. */
function appendProperty(
  source: ConfigSource,
  object: ObjectLiteral,
  property: (indent: string, style: TextStyle) => string,
): readonly Edit[] {
  const { text } = source;
  const last = object.properties.at(-1);
  const lastEnd = last?.end ?? 0;
  const comma = object.extra?.trailingComma;
  const afterComma = typeof comma === "number" ? comma + 1 : undefined;
  const at = endOfTrailingComments(source, afterComma ?? lastEnd);
  const indent = indentAt(text, last?.start ?? 0);
  const style = styleOf(source, object, indent);
  const [restOfLine = ""] = text.slice(at).split(LINE_BREAK, 1);
  const separator =
    afterComma === undefined ? [{ from: lastEnd, to: lastEnd, text: "," }] : [];
  if (!NOT_SPACE.test(restOfLine)) {
    return [
      { from: at, to: at, text: `\n${property(indent, style)}` },
      ...separator,
    ];
  }
  const inline = property(indent, style).slice(indent.length);
  return [
    {
      from: at,
      to: at,
      text: ` ${afterComma === undefined ? inline.slice(0, -1) : inline}`,
    },
    ...separator,
  ];
}

/** The position after the comments that start on the same line. */
function endOfTrailingComments(
  { text, ast }: ConfigSource,
  position: number,
): number {
  return (ast.comments ?? []).reduce(
    (at, { start, end }) =>
      (start ?? 0) >= at && ONLY_BLANKS.test(text.slice(at, start ?? 0))
        ? (end ?? at)
        : at,
    position,
  );
}
