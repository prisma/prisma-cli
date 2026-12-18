/**
 * The JSON Schemas, generated from the arktype types at build time only.
 * scripts/write-schema-files.ts writes them as the package's
 * `.schema.json` files: the four protocol documents also as the
 * data-only module behind the ./schemas subpath, whose types are
 * src/exports/schemas.d.ts, and the telemetry commands' result schemas
 * under `cli/`.
 */
import {
  commandListType,
  diagnosticType,
  envelopeType,
  streamEventType,
} from "./schemas";
import type { TelemetryCommandPath } from "./telemetry/output-schemas";
import {
  telemetryDecisionResultType,
  telemetryStatusResultType,
} from "./telemetry/result-types";

/** A bare envelope, or a stream's `result` event's `envelope`. */
export const envelopeSchema = envelopeType.toJsonSchema();
/** One line of a stream. */
export const streamEventSchema = streamEventType.toJsonSchema();
export const diagnosticSchema = diagnosticType.toJsonSchema();
/** The `result` of `--help --json`. */
export const commandListSchema = commandListType.toJsonSchema();

export const telemetryOutputSchemas: Readonly<
  Record<TelemetryCommandPath, object>
> = {
  "telemetry status": telemetryStatusResultType.toJsonSchema(),
  "telemetry enable": telemetryDecisionResultType.toJsonSchema(),
  "telemetry disable": telemetryDecisionResultType.toJsonSchema(),
};
