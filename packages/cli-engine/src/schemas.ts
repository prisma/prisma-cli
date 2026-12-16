/**
 * The shapes a script reads from `prisma --json`, as arktype types and
 * the JSON Schemas generated from them. tests/schemas.type-test.ts holds
 * each type equal to the TypeScript interface it describes.
 *
 * Every object accepts keys it does not declare: a later 8.x release may
 * add a field, and a reader must ignore fields it does not know. Sets a
 * reader must expect to grow (a diagnostic's code, a next action's kind,
 * an event's kind) accept any value.
 *
 * Imports nothing from the engine at runtime, so loading the
 * `./schemas` subpath loads arktype and nothing else.
 */
import { type } from "arktype";

const NOT_PROMISED =
  "Help text, written for people. Not promised: it may change in any release.";

export const nextActionType = type({
  kind: type("string").describe(
    "What the action asks for. Known values: run-command, open-url, user-choice, edit-file, done. An open set: a reader must expect new kinds.",
  ),
  label: type("string").describe(NOT_PROMISED),
  "command?": "string",
  "commands?": "string[]",
  "url?": "string",
  "reason?": "string",
});

export const diagnosticType = type({
  code: type(/\./).describe(
    "A stable dotted code, NAMESPACE.SUBCODE. An open set: a reader must expect new codes.",
  ),
  severity: "'error' | 'warn' | 'info'",
  summary: type("string").describe(NOT_PROMISED),
  "why?": type("string").describe(NOT_PROMISED),
  nextActions: nextActionType.array(),
  "where?": { "path?": "string", "line?": "number" },
  "meta?": "Record<string, unknown>",
  "docsUrl?": "string",
});

const envelopeBase = {
  formatVersion: type("1").describe(
    "The version of the envelope, event and diagnostic shapes. Changes only in a major release.",
  ),
  commandId: "string",
  exitCode: type("number.integer").describe("The process's exit code."),
  diagnostics: diagnosticType.array(),
  nextActions: nextActionType.array(),
} as const;

export const completedEnvelopeType = type({
  ...envelopeBase,
  ok: "true",
  result: type("Record<string, unknown>").describe(
    "The command's answer. Its shape is the command's own result schema.",
  ),
});

export const erroredEnvelopeType = type({
  ...envelopeBase,
  ok: "false",
  error: diagnosticType,
});

export const envelopeType = completedEnvelopeType.or(erroredEnvelopeType);

const streamMeta = {
  commandId: "string",
  timestamp: type("string").describe("ISO 8601, UTC."),
} as const;

const KNOWN_EVENT_KINDS = [
  "start",
  "result",
  "step-started",
  "step-finished",
  "progress",
  "message",
  "output",
  "remediation",
  "endpoint",
  "status",
  "artifact",
] as const;

export const knownStreamEventType = type({
  ...streamMeta,
  kind: "'start'",
  formatVersion: "1",
})
  .or({ ...streamMeta, kind: "'result'", envelope: envelopeType })
  .or({
    ...streamMeta,
    kind: "'step-started'",
    step: "string",
    "id?": "string",
    "parentId?": "string",
    "data?": "unknown",
  })
  .or({
    ...streamMeta,
    kind: "'step-finished'",
    step: "string",
    "id?": "string",
    outcome: "'ok' | 'failed' | 'skipped' | 'warning'",
    "data?": "unknown",
  })
  .or({
    ...streamMeta,
    kind: "'progress'",
    "step?": "string",
    completed: "number",
    "total?": "number",
    "data?": "unknown",
  })
  .or({
    ...streamMeta,
    kind: "'message'",
    severity: "'warn' | 'info' | 'verbose'",
    text: "string",
    "data?": "unknown",
  })
  .or({
    ...streamMeta,
    kind: "'output'",
    source: "string",
    channel: "'data' | 'diagnostic'",
    line: "string",
    "data?": "unknown",
  })
  .or({
    ...streamMeta,
    kind: "'remediation'",
    action: nextActionType,
    "data?": "unknown",
  })
  .or({
    ...streamMeta,
    kind: "'endpoint'",
    name: "string",
    url: "string",
    "data?": "unknown",
  })
  .or({
    ...streamMeta,
    kind: "'status'",
    subject: "string",
    status: "string",
    "from?": "string",
    "data?": "unknown",
  })
  .or({
    ...streamMeta,
    kind: "'artifact'",
    path: "string",
    "description?": "string",
    "data?": "unknown",
  });

/** An event of a kind this version does not know, from a later release.
 *  Its kind is any string but the known ones, so a known event is held
 *  to its own shape. */
export const unknownStreamEventType = type({
  ...streamMeta,
  kind: type(new RegExp(`^(?!(?:${KNOWN_EVENT_KINDS.join("|")})$)`)).describe(
    "A kind added after this version.",
  ),
});

export const streamEventType = knownStreamEventType.or(unknownStreamEventType);

const maturity = "'ga' | 'rc' | 'preview' | 'ea'";

export const commandListFlagType = type({
  name: "string",
  type: type("string").describe(
    "Known values: string, number, boolean, enum, statement. An open set: a reader must expect new types.",
  ),
  brief: type("string").describe(NOT_PROMISED),
  "alias?": "string",
  "values?": "string[]",
  "default?": "string | number | boolean",
  "arity?": "number",
  optional: "boolean",
  repeated: "boolean",
  negatable: "boolean",
  maturity,
  printsDocument: "boolean",
});

export const commandListType = type({
  sharedFlags: commandListFlagType.array(),
  groups: type({
    groupPath: "string",
    brief: type("string").describe(NOT_PROMISED),
  }).array(),
  commands: type({
    commandPath: "string",
    commandId: "string",
    kind: type("string").describe(
      "Known values: result, session, server. An open set: a reader must expect new kinds.",
    ),
    summary: type("string").describe(NOT_PROMISED),
    maturity,
    streams: "boolean",
    runsUntilStopped: "boolean",
    maySpawn: "boolean",
    printsDocument: "boolean",
    takesSharedFlags: "boolean",
    promisedEvents: type("string[]").describe(
      "Event kinds the command promises to print before it ends.",
    ),
    "outputSchema?": "string",
    flags: commandListFlagType.array(),
    positionals: type({
      name: "string",
      type: type("string").describe(
        "Known values: string. An open set: a reader must expect new types.",
      ),
      optional: "boolean",
      variadic: "boolean",
    }).array(),
    exitCodes: type({ code: "number", meaning: "string" }).array(),
  }).array(),
});
