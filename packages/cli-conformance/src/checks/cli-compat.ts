/**
 * The compatibility check of ADR 0008: compares the command list and
 * schemas of the last release with the current build's, and sorts every
 * difference into one that breaks a script, one recorded on purpose,
 * one below GA, one a person must check, or a compatible one.
 *
 * Pure: the caller gathers both sides. The command list types are
 * restated here, not imported, because this package depends on no
 * package it checks.
 */
import {
  BREAKING_SCHEMA_CHANGES,
  compareSchemas,
  deepEqual,
  type JsonSchema,
  type SchemaChangeKind,
} from "./schema-compat";

export type { JsonSchema } from "./schema-compat";

export type Maturity = "ga" | "rc" | "preview" | "ea";

export interface ListedFlag {
  readonly name: string;
  readonly type: string;
  readonly brief?: string;
  readonly alias?: string;
  readonly values?: readonly string[];
  readonly default?: string | number | boolean;
  readonly arity?: number;
  readonly optional: boolean;
  readonly repeated: boolean;
  readonly negatable: boolean;
  readonly maturity: Maturity;
}

export interface ListedPositional {
  readonly name: string;
  readonly type: string;
  readonly optional: boolean;
  readonly variadic: boolean;
}

export interface ListedCommand {
  readonly commandPath: string;
  readonly commandId: string;
  readonly kind: string;
  readonly summary?: string;
  readonly maturity: Maturity;
  readonly streams: boolean;
  readonly runsUntilStopped: boolean;
  readonly maySpawn: boolean;
  readonly printsDocument: boolean;
  readonly takesSharedFlags: boolean;
  readonly promisedEvents: readonly string[];
  readonly outputSchema?: string;
  readonly flags: readonly ListedFlag[];
  readonly positionals: readonly ListedPositional[];
  readonly exitCodes: readonly {
    readonly code: number;
    readonly meaning: string;
  }[];
}

/** The `result` of `prisma --help --json`. */
export interface CommandList {
  readonly sharedFlags: readonly ListedFlag[];
  readonly groups: readonly unknown[];
  readonly commands: readonly ListedCommand[];
}

export interface CompatSide {
  readonly commandList: CommandList;
  /** The engine's schema documents, by file name: `envelope.schema.json`. */
  readonly engineSchemas: Readonly<Record<string, JsonSchema>>;
  /** Each command's result schema, by the entrypoint its `outputSchema`
   *  names; undefined when the file could not be read. */
  readonly outputSchemas: Readonly<Record<string, JsonSchema | undefined>>;
}

const BREAKING_KINDS = [
  "command-removed",
  "command-id-changed",
  "command-kind-changed",
  "command-streams-changed",
  "command-runs-until-stopped-changed",
  "command-prints-document-changed",
  "command-shared-flags-dropped",
  "promised-event-removed",
  "exit-code-removed",
  "maturity-lowered",
  "output-schema-removed",
  "output-schema-renamed",
  "flag-removed",
  "flag-alias-removed",
  "flag-type-changed",
  "flag-default-changed",
  "flag-value-removed",
  "flag-made-required",
  "flag-added-required",
  "flag-arity-changed",
  "flag-no-longer-repeatable",
  "flag-no-longer-negatable",
  "positional-removed",
  "positional-moved",
  "positional-made-required",
  "positional-made-variadic",
  "positional-added-required",
  "positional-type-changed",
  "schema-removed",
  ...BREAKING_SCHEMA_CHANGES,
] as const;

const COMPATIBLE_KINDS = [
  "command-added",
  "promised-event-added",
  "exit-code-added",
  "maturity-raised",
  "output-schema-added",
  "flag-added",
  "flag-made-optional",
  "flag-value-added",
  "positional-added",
  "schema-property-added",
  "schema-value-removed",
  "schema-variant-removed",
] as const;

export type ChangeKind =
  | (typeof BREAKING_KINDS)[number]
  | (typeof COMPATIBLE_KINDS)[number]
  | SchemaChangeKind;

/** The kinds a record entry may name: those that fail the run. */
const RECORDABLE: ReadonlySet<string> = new Set<string>([
  ...BREAKING_KINDS,
  "schema-needs-manual-check",
]);

export type CompatStatus =
  | "breaking"
  | "needs-manual-check"
  | "recorded"
  | "below-ga"
  | "compatible";

/** A break made on purpose, as `packages/cli/cli-breaks.json` lists it. */
export interface RecordedBreak {
  /** The command path, `(shared flags)`, or an engine schema's file name. */
  readonly command: string;
  readonly kind: ChangeKind;
  /** The flag, positional, exit code, event kind or schema path, when the
   *  finding names one. */
  readonly at?: string;
  readonly reason: string;
}

export interface BreakRecord {
  /** The release the entries are breaks since. Once a later release is
   *  out, the entries no longer apply. */
  readonly since: string;
  readonly breaks: readonly RecordedBreak[];
}

export interface CompatFinding {
  readonly command: string;
  readonly kind: ChangeKind;
  readonly at?: string;
  readonly summary: string;
  readonly old?: unknown;
  readonly new?: unknown;
  readonly status: CompatStatus;
  readonly recordedBy?: RecordedBreak;
}

export interface CompatReport {
  readonly findings: readonly CompatFinding[];
  /** Entries that match no break that would fail. */
  readonly removableEntries: readonly RecordedBreak[];
  /** The record names an earlier release than the last one. */
  readonly recordIsStale: boolean;
  readonly lastRelease: string;
  readonly recordSince: string;
}

export interface CompatInput {
  readonly old: CompatSide;
  readonly new: CompatSide;
  readonly record: BreakRecord;
  /** The version the old side is from. */
  readonly lastRelease: string;
}

export const SHARED_FLAGS = "(shared flags)";

type Change = Omit<CompatFinding, "status" | "recordedBy" | "command"> & {
  readonly command?: string;
};

interface Collected {
  readonly change: Change & { readonly command: string };
  readonly belowGa: boolean;
}

export function compareCli(input: CompatInput): CompatReport {
  const collected: Collected[] = [];
  const add = (
    command: string,
    belowGa: boolean,
    changes: readonly Change[],
  ) => {
    for (const change of changes) {
      collected.push({ change: { ...change, command }, belowGa });
    }
  };

  compareCommands(input, add);
  for (const { flagBelowGa, changes } of compareFlagLists(
    input.old.commandList.sharedFlags,
    input.new.commandList.sharedFlags,
    [],
    false,
  )) {
    add(SHARED_FLAGS, flagBelowGa, changes);
  }
  compareEngineSchemas(input, add);

  const recordIsStale = input.record.since !== input.lastRelease;
  const entries = recordIsStale ? [] : input.record.breaks;
  const used = new Set<RecordedBreak>();
  const findings = collected.map(({ change, belowGa }): CompatFinding => {
    if (!RECORDABLE.has(change.kind))
      return { ...change, status: "compatible" };
    if (belowGa) return { ...change, status: "below-ga" };
    const entry = entries.find(
      (e) =>
        e.command === change.command &&
        e.kind === change.kind &&
        e.at === change.at,
    );
    if (entry !== undefined) {
      used.add(entry);
      return { ...change, status: "recorded", recordedBy: entry };
    }
    return {
      ...change,
      status:
        change.kind === "schema-needs-manual-check"
          ? "needs-manual-check"
          : "breaking",
    };
  });
  return {
    findings,
    removableEntries: input.record.breaks.filter((e) => !used.has(e)),
    recordIsStale,
    lastRelease: input.lastRelease,
    recordSince: input.record.since,
  };
}

type Add = (
  command: string,
  belowGa: boolean,
  changes: readonly Change[],
) => void;

function compareCommands(input: CompatInput, add: Add): void {
  const newCommands = new Map(
    input.new.commandList.commands.map((c) => [c.commandPath, c]),
  );
  const oldPaths = new Set(
    input.old.commandList.commands.map((c) => c.commandPath),
  );
  for (const oldCommand of input.old.commandList.commands) {
    const belowGa = oldCommand.maturity !== "ga";
    const newCommand = newCommands.get(oldCommand.commandPath);
    if (newCommand === undefined) {
      add(oldCommand.commandPath, belowGa, [
        { kind: "command-removed", summary: "the command was removed" },
      ]);
      continue;
    }
    add(
      oldCommand.commandPath,
      belowGa,
      compareCommand(oldCommand, newCommand),
    );
    add(
      oldCommand.commandPath,
      belowGa,
      compareOutputSchemas(oldCommand, newCommand, input),
    );
    for (const { flagBelowGa, changes } of compareFlagLists(
      oldCommand.flags,
      newCommand.flags,
      newCommand.takesSharedFlags ? input.new.commandList.sharedFlags : [],
      belowGa,
    )) {
      add(oldCommand.commandPath, flagBelowGa, changes);
    }
    add(
      oldCommand.commandPath,
      belowGa,
      comparePositionals(oldCommand.positionals, newCommand.positionals),
    );
  }
  for (const newCommand of input.new.commandList.commands) {
    if (oldPaths.has(newCommand.commandPath)) continue;
    add(newCommand.commandPath, false, [
      { kind: "command-added", summary: "a command was added" },
    ]);
  }
}

const MATURITY_ORDER: Record<Maturity, number> = {
  ea: 0,
  preview: 1,
  rc: 2,
  ga: 3,
};

function compareMaturity(
  oldLevel: Maturity,
  newLevel: Maturity,
  at?: string,
): Change[] {
  const atField = at === undefined ? {} : { at };
  if (MATURITY_ORDER[newLevel] < MATURITY_ORDER[oldLevel]) {
    return [
      {
        kind: "maturity-lowered",
        ...atField,
        summary: "the maturity level was lowered",
        old: oldLevel,
        new: newLevel,
      },
    ];
  }
  if (MATURITY_ORDER[newLevel] > MATURITY_ORDER[oldLevel]) {
    return [
      {
        kind: "maturity-raised",
        ...atField,
        summary: "the maturity level was raised",
        old: oldLevel,
        new: newLevel,
      },
    ];
  }
  return [];
}

function compareCommand(
  oldCommand: ListedCommand,
  newCommand: ListedCommand,
): Change[] {
  const changes: Change[] = [];
  const field = (
    kind: ChangeKind,
    key:
      | "commandId"
      | "kind"
      | "streams"
      | "runsUntilStopped"
      | "printsDocument",
    summary: string,
  ) => {
    if (oldCommand[key] !== newCommand[key]) {
      changes.push({
        kind,
        summary,
        old: oldCommand[key],
        new: newCommand[key],
      });
    }
  };
  field("command-id-changed", "commandId", "the envelope's commandId changed");
  field("command-kind-changed", "kind", "the kind of command changed");
  field(
    "command-streams-changed",
    "streams",
    "whether it streams under --json changed",
  );
  field(
    "command-runs-until-stopped-changed",
    "runsUntilStopped",
    "whether it runs until stopped changed",
  );
  field(
    "command-prints-document-changed",
    "printsDocument",
    "whether it prints a document changed",
  );
  if (oldCommand.takesSharedFlags && !newCommand.takesSharedFlags) {
    changes.push({
      kind: "command-shared-flags-dropped",
      summary: "it no longer takes the shared flags",
    });
  }
  changes.push(...compareMaturity(oldCommand.maturity, newCommand.maturity));
  for (const event of oldCommand.promisedEvents) {
    if (!newCommand.promisedEvents.includes(event)) {
      changes.push({
        kind: "promised-event-removed",
        at: event,
        summary: "it no longer promises this event",
      });
    }
  }
  for (const event of newCommand.promisedEvents) {
    if (!oldCommand.promisedEvents.includes(event)) {
      changes.push({
        kind: "promised-event-added",
        at: event,
        summary: "it promises a new event",
      });
    }
  }
  const newCodes = new Set(newCommand.exitCodes.map((e) => e.code));
  const oldCodes = new Set(oldCommand.exitCodes.map((e) => e.code));
  for (const { code, meaning } of oldCommand.exitCodes) {
    if (!newCodes.has(code)) {
      changes.push({
        kind: "exit-code-removed",
        at: String(code),
        summary: "a declared exit code was removed",
        old: meaning,
      });
    }
  }
  for (const { code, meaning } of newCommand.exitCodes) {
    if (!oldCodes.has(code)) {
      changes.push({
        kind: "exit-code-added",
        at: String(code),
        summary: "an exit code was declared",
        new: meaning,
      });
    }
  }
  return changes;
}

function compareOutputSchemas(
  oldCommand: ListedCommand,
  newCommand: ListedCommand,
  input: CompatInput,
): Change[] {
  const oldName = oldCommand.outputSchema;
  const newName = newCommand.outputSchema;
  if (oldName === undefined) {
    return newName === undefined
      ? []
      : [
          {
            kind: "output-schema-added",
            summary: "it declares a result schema",
            new: newName,
          },
        ];
  }
  if (newName === undefined) {
    return [
      {
        kind: "output-schema-removed",
        summary: "it no longer declares a result schema",
        old: oldName,
      },
    ];
  }
  const renamed: Change[] =
    oldName === newName
      ? []
      : [
          {
            kind: "output-schema-renamed",
            summary: "its result schema's entrypoint changed",
            old: oldName,
            new: newName,
          },
        ];
  const oldDoc = input.old.outputSchemas[oldName];
  const newDoc = input.new.outputSchemas[newName];
  if (oldDoc === undefined || newDoc === undefined) {
    return [
      ...renamed,
      {
        kind: "schema-needs-manual-check",
        summary: `the result schema could not be read from the ${oldDoc === undefined ? "last release" : "current build"}`,
        ...(oldDoc === undefined ? { old: oldName } : { new: newName }),
      },
    ];
  }
  return [...renamed, ...compareSchemas(oldDoc, newDoc)];
}

function compareEngineSchemas(input: CompatInput, add: Add): void {
  for (const [file, oldDoc] of Object.entries(input.old.engineSchemas)) {
    const newDoc = input.new.engineSchemas[file];
    if (newDoc === undefined) {
      add(file, false, [
        {
          kind: "schema-removed",
          summary: "the engine no longer publishes this schema",
        },
      ]);
      continue;
    }
    add(file, false, compareSchemas(oldDoc, newDoc));
  }
}

function compareFlagLists(
  oldFlags: readonly ListedFlag[],
  newFlags: readonly ListedFlag[],
  newShared: readonly ListedFlag[],
  commandBelowGa: boolean,
): { flagBelowGa: boolean; changes: Change[] }[] {
  const byName = new Map(newFlags.map((f) => [f.name, f]));
  const sharedByName = new Map(newShared.map((f) => [f.name, f]));
  const oldNames = new Set(oldFlags.map((f) => f.name));
  const results: { flagBelowGa: boolean; changes: Change[] }[] = [];
  for (const oldFlag of oldFlags) {
    const flagBelowGa = commandBelowGa || oldFlag.maturity !== "ga";
    const newFlag = byName.get(oldFlag.name) ?? sharedByName.get(oldFlag.name);
    results.push({
      flagBelowGa,
      changes:
        newFlag === undefined
          ? [
              {
                kind: "flag-removed",
                at: oldFlag.name,
                summary: "the flag was removed or renamed",
              },
            ]
          : compareFlag(oldFlag, newFlag),
    });
  }
  for (const newFlag of newFlags) {
    if (oldNames.has(newFlag.name)) continue;
    results.push({
      flagBelowGa: false,
      changes: [
        newFlag.optional
          ? {
              kind: "flag-added",
              at: newFlag.name,
              summary: "an optional flag was added",
            }
          : {
              kind: "flag-added-required",
              at: newFlag.name,
              summary: "a required flag was added",
            },
      ],
    });
  }
  return results;
}

function compareFlag(oldFlag: ListedFlag, newFlag: ListedFlag): Change[] {
  const at = oldFlag.name;
  const changes: Change[] = [];
  if (oldFlag.alias !== undefined && oldFlag.alias !== newFlag.alias) {
    changes.push({
      kind: "flag-alias-removed",
      at,
      summary: "its short alias was removed or changed",
      old: oldFlag.alias,
      new: newFlag.alias,
    });
  }
  if (oldFlag.type !== newFlag.type) {
    changes.push({
      kind: "flag-type-changed",
      at,
      summary: "its type changed",
      old: oldFlag.type,
      new: newFlag.type,
    });
  }
  if (oldFlag.optional && !deepEqual(oldFlag.default, newFlag.default)) {
    changes.push({
      kind: "flag-default-changed",
      at,
      summary: "its default changed",
      old: oldFlag.default,
      new: newFlag.default,
    });
  }
  changes.push(...compareFlagValues(oldFlag, newFlag));
  if (oldFlag.optional && !newFlag.optional) {
    changes.push({
      kind: "flag-made-required",
      at,
      summary: "the flag is now required",
    });
  } else if (!oldFlag.optional && newFlag.optional) {
    changes.push({
      kind: "flag-made-optional",
      at,
      summary: "the flag is now optional",
    });
  }
  if (oldFlag.arity !== newFlag.arity) {
    changes.push({
      kind: "flag-arity-changed",
      at,
      summary: "the number of values it takes changed",
      old: oldFlag.arity,
      new: newFlag.arity,
    });
  }
  if (oldFlag.repeated && !newFlag.repeated) {
    changes.push({
      kind: "flag-no-longer-repeatable",
      at,
      summary: "it can no longer be given more than once",
    });
  }
  if (oldFlag.negatable && !newFlag.negatable) {
    changes.push({
      kind: "flag-no-longer-negatable",
      at,
      summary: `its --no- form was removed`,
    });
  }
  changes.push(...compareMaturity(oldFlag.maturity, newFlag.maturity, at));
  return changes;
}

function compareFlagValues(oldFlag: ListedFlag, newFlag: ListedFlag): Change[] {
  const at = oldFlag.name;
  const changes: Change[] = [];
  const oldValues = oldFlag.values ?? [];
  const newValues = newFlag.values ?? [];
  const removedValues =
    newFlag.values === undefined
      ? []
      : oldValues.filter((v) => !newValues.includes(v));
  const addedValues =
    oldFlag.values === undefined
      ? []
      : newValues.filter((v) => !oldValues.includes(v));
  if (removedValues.length > 0) {
    changes.push({
      kind: "flag-value-removed",
      at,
      summary: `it no longer accepts ${removedValues.join(", ")}`,
      old: oldValues,
      new: newValues,
    });
  }
  if (addedValues.length > 0) {
    changes.push({
      kind: "flag-value-added",
      at,
      summary: `it accepts ${addedValues.join(", ")}`,
      old: oldValues,
      new: newValues,
    });
  }
  return changes;
}

/** Positionals are given by place, so a rename in place is help text. */
function comparePositionals(
  oldPositionals: readonly ListedPositional[],
  newPositionals: readonly ListedPositional[],
): Change[] {
  const changes: Change[] = [];
  for (const [index, oldPositional] of oldPositionals.entries()) {
    const at = oldPositional.name;
    const movedTo = newPositionals.findIndex(
      (p) => p.name === oldPositional.name,
    );
    if (movedTo !== -1 && movedTo !== index) {
      changes.push({
        kind: "positional-moved",
        at,
        summary: "the argument moved to another place",
        old: index + 1,
        new: movedTo + 1,
      });
      continue;
    }
    const newPositional = newPositionals[index];
    if (newPositional === undefined) {
      changes.push({
        kind: "positional-removed",
        at,
        summary: "the argument was removed",
      });
      continue;
    }
    changes.push(...comparePositional(oldPositional, newPositional));
  }
  for (const newPositional of newPositionals.slice(oldPositionals.length)) {
    changes.push(
      newPositional.optional
        ? {
            kind: "positional-added",
            at: newPositional.name,
            summary: "an optional argument was added",
          }
        : {
            kind: "positional-added-required",
            at: newPositional.name,
            summary: "a required argument was added",
          },
    );
  }
  return changes;
}

function comparePositional(
  oldPositional: ListedPositional,
  newPositional: ListedPositional,
): Change[] {
  const at = oldPositional.name;
  const changes: Change[] = [];
  if (oldPositional.type !== newPositional.type) {
    changes.push({
      kind: "positional-type-changed",
      at,
      summary: "its type changed",
      old: oldPositional.type,
      new: newPositional.type,
    });
  }
  if (oldPositional.optional && !newPositional.optional) {
    changes.push({
      kind: "positional-made-required",
      at,
      summary: "the argument is now required",
    });
  }
  if (!oldPositional.variadic && newPositional.variadic) {
    changes.push({
      kind: "positional-made-variadic",
      at,
      summary: "the argument now takes any number of values",
    });
  }
  return changes;
}

export function compatExitCode(report: CompatReport): number {
  return report.findings.some(
    (f) => f.status === "breaking" || f.status === "needs-manual-check",
  )
    ? 1
    : 0;
}

const MARKS: Record<CompatStatus, string> = {
  breaking: "✘",
  "needs-manual-check": "?",
  recorded: "•",
  "below-ga": "•",
  compatible: "+",
};

const STATUS_ORDER: readonly CompatStatus[] = [
  "breaking",
  "needs-manual-check",
  "recorded",
  "below-ga",
  "compatible",
];

export function renderCompat(report: CompatReport): string {
  const lines: string[] = [];
  const sorted = [...report.findings].sort(
    (a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status),
  );
  for (const finding of sorted) {
    const where = finding.at === undefined ? "" : ` ${finding.at}`;
    lines.push(
      `${MARKS[finding.status]} ${finding.status}: ${finding.command}${where}: ${finding.summary} [${finding.kind}]`,
    );
    if (finding.old !== undefined)
      lines.push(`    old: ${JSON.stringify(finding.old)}`);
    if (finding.new !== undefined)
      lines.push(`    new: ${JSON.stringify(finding.new)}`);
    if (finding.recordedBy !== undefined) {
      lines.push(
        `    recorded in cli-breaks.json: ${finding.recordedBy.reason}`,
      );
    }
  }
  if (report.recordIsStale && report.removableEntries.length > 0) {
    lines.push(
      `cli-breaks.json lists breaks since ${report.recordSince}, but the last release is ${report.lastRelease}, so none of its entries apply. Set "since" to "${report.lastRelease}" and remove them.`,
    );
  }
  for (const entry of report.removableEntries) {
    const where = entry.at === undefined ? "" : ` ${entry.at}`;
    lines.push(
      `- removable from cli-breaks.json: ${entry.command}${where} [${entry.kind}]: no current break matches it`,
    );
  }
  const count = (status: CompatStatus) =>
    report.findings.filter((f) => f.status === status).length;
  lines.push(
    `compat: against ${report.lastRelease}: ${count("breaking")} breaking, ${count("needs-manual-check")} to check by hand, ${count("recorded")} recorded, ${count("below-ga")} below GA, ${count("compatible")} compatible; ${report.removableEntries.length} record entries removable`,
  );
  return `${lines.join("\n")}\n`;
}

/** Checks the shape of `cli-breaks.json`. */
export function parseBreakRecord(
  value: unknown,
): { readonly record: BreakRecord } | { readonly error: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { error: 'expected an object with "since" and "breaks"' };
  }
  const { since, breaks } = value as { since?: unknown; breaks?: unknown };
  if (typeof since !== "string" || since.length === 0) {
    return {
      error: '"since" must name the last release, such as "8.0.0-rc.43"',
    };
  }
  if (!Array.isArray(breaks)) {
    return { error: '"breaks" must be a list' };
  }
  for (const [index, entry] of breaks.entries()) {
    const problem = entryProblem(entry);
    if (problem !== undefined) return { error: `breaks[${index}]: ${problem}` };
  }
  return { record: { since, breaks: breaks as RecordedBreak[] } };
}

function entryProblem(entry: unknown): string | undefined {
  if (typeof entry !== "object" || entry === null) return "expected an object";
  const { command, kind, at, reason } = entry as Record<string, unknown>;
  if (typeof command !== "string" || command.length === 0) {
    return '"command" must name the command';
  }
  if (typeof kind !== "string" || !RECORDABLE.has(kind)) {
    return `"kind" must be one of the kinds that fail the check: ${[...RECORDABLE].join(", ")}`;
  }
  if (at !== undefined && typeof at !== "string")
    return '"at" must be a string';
  if (typeof reason !== "string" || reason.trim().length === 0) {
    return '"reason" must say why the break is made';
  }
  return undefined;
}

/** The highest version under `latest` or `next`. */
export function highestRelease(
  distTags: Readonly<Record<string, string>>,
): string | undefined {
  const candidates = [distTags.latest, distTags.next].filter(
    (v): v is string => typeof v === "string",
  );
  return candidates.sort(compareVersions).at(-1);
}

function compareVersions(a: string, b: string): number {
  const [aCore = "", aPre] = splitVersion(a);
  const [bCore = "", bPre] = splitVersion(b);
  const core = compareIdentifiers(aCore.split("."), bCore.split("."));
  if (core !== 0) return core;
  if (aPre === bPre) return 0;
  if (aPre === undefined) return 1;
  if (bPre === undefined) return -1;
  return compareIdentifiers(aPre.split("."), bPre.split("."));
}

function splitVersion(version: string): [string, string | undefined] {
  const dash = version.indexOf("-");
  return dash === -1
    ? [version, undefined]
    : [version.slice(0, dash), version.slice(dash + 1)];
}

const NUMERIC = /^\d+$/;

function compareIdentifiers(
  a: readonly string[],
  b: readonly string[],
): number {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const order = compareIdentifier(a[i], b[i]);
    if (order !== 0) return order;
  }
  return 0;
}

function compareIdentifier(
  x: string | undefined,
  y: string | undefined,
): number {
  if (x === undefined) return y === undefined ? 0 : -1;
  if (y === undefined) return 1;
  if (NUMERIC.test(x) && NUMERIC.test(y)) return Number(x) - Number(y);
  if (x === y) return 0;
  return x < y ? -1 : 1;
}
