/**
 * The ./schemas subpath: JSON Schemas (draft 2020-12) for what a script
 * reads from `--json`. The same documents ship as files:
 * `@prisma/cli-engine/schemas/<name>.schema.json`.
 */
import {
  commandListType,
  diagnosticType,
  envelopeType,
  streamEventType,
} from "../schemas";

/** A bare envelope, or a stream's `result` event's `envelope`. */
export const envelopeSchema = envelopeType.toJsonSchema();
/** One line of a stream. */
export const streamEventSchema = streamEventType.toJsonSchema();
export const diagnosticSchema = diagnosticType.toJsonSchema();
/** The `result` of `--help --json`. */
export const commandListSchema = commandListType.toJsonSchema();
