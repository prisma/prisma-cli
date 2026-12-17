import {
  type FlagRuntimeSpec,
  flagRuntime,
  kebabCase,
  type PositionalSpec,
  positionalRuntime,
} from "../args";
import type {
  CommandList,
  CommandListEntry,
  CommandListFlag,
  CommandListPositional,
} from "../command-list";
import type { AnyCommand } from "../commands";
import type { EngineSpec } from "./engine";
import { SHARED_ALIASES, SHARED_FLAG_PARAMETERS } from "./shared-flags";
import { statementBrief, statementsOf } from "./statement-flags";

/** The commands at or beneath `path`, or every command for the root. */
export function buildCommandList(
  spec: EngineSpec,
  path: readonly string[],
): CommandList {
  const prefix = path.join(" ");
  const within = (candidate: string): boolean =>
    prefix === "" || candidate === prefix || candidate.startsWith(`${prefix} `);
  return {
    sharedFlags: sharedFlags(),
    groups: Object.entries(spec.groups)
      .filter(([groupPath]) => within(groupPath))
      .sort(([a], [b]) => compare(a, b))
      .map(([groupPath, group]) => ({ groupPath, brief: group.brief })),
    commands: Object.entries(spec.commands)
      .filter(([commandPath]) => within(commandPath))
      .sort(([a], [b]) => compare(a, b))
      .map(([commandPath, def]) => commandEntry(commandPath, def)),
  };
}

function compare(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

const SHARED_TYPES = {
  parsed: "string",
  enum: "enum",
  boolean: "boolean",
} as const;

const KINDS = {
  "result-command": "result",
  "session-command": "session",
  "server-command": "server",
} as const;

function commandEntry(path: string, def: AnyCommand): CommandListEntry {
  const result = def.kind === "result-command" ? def : undefined;
  const outputSchema =
    def.kind === "server-command" ? undefined : def.outputSchema;
  const promised =
    def.kind === "server-command" ? [] : (def.promisedEvents ?? []);
  return {
    commandPath: path,
    commandId: path.replaceAll(" ", "."),
    kind: KINDS[def.kind],
    summary: def.help.summary,
    maturity: def.maturity ?? "ga",
    streams:
      def.kind === "session-command" ||
      def.streams === true ||
      def.runsUntilStopped === true,
    runsUntilStopped:
      def.kind === "session-command" || def.runsUntilStopped === true,
    maySpawn: def.maySpawn,
    printsDocument: def.printsDocument === true,
    takesSharedFlags: def.kind !== "server-command",
    promisedEvents: [...promised],
    ...(outputSchema === undefined ? {} : { outputSchema }),
    flags: [
      ...Object.entries(def.args.flags).map(([key, flagSpec]) =>
        declaredFlag(key, flagRuntime(flagSpec)),
      ),
      ...Object.entries(statementsOf(def)).map(
        ([verb, statement]): CommandListFlag => ({
          name: `--${verb}`,
          type: "statement",
          brief: statementBrief(verb, statement),
          arity: statement.arity,
          optional: true,
          repeated: true,
          negatable: false,
          maturity: "ga",
          printsDocument: false,
        }),
      ),
    ],
    positionals: Object.entries<PositionalSpec<unknown>>(
      def.args.positionals,
    ).map(([name, positionalSpec]): CommandListPositional => {
      const runtime = positionalRuntime(positionalSpec);
      return {
        name,
        type: "string",
        optional: runtime.type !== "string",
        variadic: runtime.type === "variadic",
      };
    }),
    exitCodes: Object.entries(result?.exitCodes ?? {})
      .map(([code, meaning]) => ({ code: Number(code), meaning }))
      .sort((a, b) => a.code - b.code),
  };
}

const FLAG_TYPES: Readonly<
  Record<FlagRuntimeSpec["type"], CommandListFlag["type"]>
> = {
  string: "string",
  requiredString: "string",
  number: "number",
  boolean: "boolean",
  optionalBoolean: "boolean",
  enum: "enum",
  repeated: "string",
};

function declaredFlag(key: string, runtime: FlagRuntimeSpec): CommandListFlag {
  const fallback = runtime.type === "boolean" ? false : undefined;
  const value = runtime.default ?? fallback;
  return {
    name: `--${kebabCase(key)}`,
    type: FLAG_TYPES[runtime.type],
    brief: runtime.brief,
    ...(runtime.alias === undefined ? {} : { alias: `-${runtime.alias}` }),
    ...(runtime.values === undefined ? {} : { values: runtime.values }),
    ...(isDefault(value) ? { default: value } : {}),
    optional: runtime.type !== "requiredString",
    repeated: runtime.type === "repeated",
    negatable: runtime.type === "optionalBoolean",
    maturity: runtime.maturity ?? "ga",
    printsDocument: runtime.printsDocument === true,
  };
}

function isDefault(value: unknown): value is string | number | boolean {
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

type SharedParameter =
  | {
      readonly kind: "enum";
      readonly values: readonly string[];
      readonly brief: string;
    }
  | {
      readonly kind: "boolean";
      readonly brief: string;
      readonly default?: boolean;
      readonly withNegated?: boolean;
    }
  | {
      readonly kind: "parsed";
      readonly brief: string;
      readonly variadic?: boolean;
    };

function sharedFlags(): readonly CommandListFlag[] {
  const aliases = new Map<string, string>(
    Object.entries(SHARED_ALIASES).map(([alias, key]) => [key, alias]),
  );
  const parameters = SHARED_FLAG_PARAMETERS as Readonly<
    Record<string, SharedParameter>
  >;
  const declared = Object.entries(parameters).map(
    ([key, parameter]): CommandListFlag => {
      const alias = aliases.get(key);
      return {
        name: `--${kebabCase(key)}`,
        type: SHARED_TYPES[parameter.kind],
        brief: parameter.brief,
        ...(alias === undefined ? {} : { alias: `-${alias}` }),
        ...(parameter.kind === "enum" ? { values: parameter.values } : {}),
        ...(parameter.kind === "boolean" && parameter.default !== undefined
          ? { default: parameter.default }
          : {}),
        optional: true,
        repeated: parameter.kind === "parsed" && parameter.variadic === true,
        negatable:
          parameter.kind === "boolean" && parameter.withNegated === true,
        maturity: "ga",
        printsDocument: false,
      };
    },
  );
  const engineFlag = (
    name: string,
    brief: string,
    alias?: string,
  ): CommandListFlag => ({
    name,
    type: "boolean",
    brief,
    ...(alias === undefined ? {} : { alias }),
    default: false,
    optional: true,
    repeated: false,
    negatable: false,
    maturity: "ga",
    printsDocument: false,
  });
  return [
    ...declared,
    engineFlag("--help", "Print help for a command", "-h"),
    engineFlag("--version", "Print the CLI version and exit"),
  ];
}
