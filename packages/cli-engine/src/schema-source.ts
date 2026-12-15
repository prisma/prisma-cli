/**
 * The JSON Schemas, generated from the arktype types at build time only.
 * scripts/write-schema-files.mjs writes them as the package's
 * `.schema.json` files and as the data-only module behind the
 * ./schemas subpath, whose types are src/exports/schemas.d.ts.
 */
import {
  commandListType,
  diagnosticType,
  envelopeType,
  streamEventType,
} from "./schemas";

/** A bare envelope, or a stream's `result` event's `envelope`. */
export const envelopeSchema = envelopeType.toJsonSchema();
/** One line of a stream. */
export const streamEventSchema = streamEventType.toJsonSchema();
export const diagnosticSchema = diagnosticType.toJsonSchema();
/** The `result` of `--help --json`. */
export const commandListSchema = commandListType.toJsonSchema();
