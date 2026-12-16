import type { Maturity } from "./args";

/**
 * The result of `--help --json`: the commands as data. Summaries and
 * briefs are help text, written for people, and not promised.
 */
export interface CommandList {
  /** The flags every command but a server command takes. */
  readonly sharedFlags: readonly CommandListFlag[];
  readonly groups: readonly CommandListGroup[];
  readonly commands: readonly CommandListEntry[];
}

export interface CommandListGroup {
  /** As typed: `migration`. */
  readonly groupPath: string;
  readonly brief: string;
}

export interface CommandListEntry {
  /** As typed: `migration status`. */
  readonly commandPath: string;
  /** The envelope's `commandId`: `migration.status`. */
  readonly commandId: string;
  readonly kind: "result" | "session" | "server";
  readonly summary: string;
  readonly maturity: Maturity;
  readonly streams: boolean;
  readonly runsUntilStopped: boolean;
  readonly maySpawn: boolean;
  readonly printsDocument: boolean;
  /** False for a server command, which takes none of `sharedFlags`. */
  readonly takesSharedFlags: boolean;
  /** The event kinds it promises to print before it ends; `[]` when it
   *  promises none. */
  readonly promisedEvents: readonly string[];
  /** The JSON Schema file of the result, as its package exports it,
   *  when declared. A server command has none. */
  readonly outputSchema?: string;
  readonly flags: readonly CommandListFlag[];
  readonly positionals: readonly CommandListPositional[];
  /** The codes from 4 to 99 the command declares. */
  readonly exitCodes: readonly CommandListExitCode[];
}

export interface CommandListFlag {
  /** As typed: `--dry-run`. */
  readonly name: string;
  /** `statement` is a flag that answers a question the command may
   *  ask: `--<verb>` followed by `arity` values. */
  readonly type: "string" | "number" | "boolean" | "enum" | "statement";
  readonly brief: string;
  /** As typed: `-n`. */
  readonly alias?: string;
  readonly values?: readonly string[];
  readonly default?: string | number | boolean;
  readonly arity?: number;
  readonly optional: boolean;
  readonly repeated: boolean;
  /** Takes a `--no-` form. */
  readonly negatable: boolean;
  readonly maturity: Maturity;
  /** Giving the flag makes the command print a document. */
  readonly printsDocument: boolean;
}

export interface CommandListPositional {
  readonly name: string;
  readonly type: "string";
  readonly optional: boolean;
  readonly variadic: boolean;
}

export interface CommandListExitCode {
  readonly code: number;
  readonly meaning: string;
}
