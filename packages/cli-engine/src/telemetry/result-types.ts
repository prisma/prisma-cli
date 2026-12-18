/**
 * The telemetry commands' results as arktype types, and the result
 * schemas the build generates from them. tests/schemas.type-test.ts holds each
 * equal to the TypeScript type the command reports. Used at build time
 * only.
 */
import { type } from "arktype";
import type { TelemetryCommandPath } from "./output-schemas";

const configPath = type("string").describe(
  "The user-level config file that stores the telemetry preference.",
);

export const telemetryStatusResultType = type({
  enabled: type("boolean").describe(
    "Whether telemetry is enabled for this run, after CI and environment opt-outs are applied. Not the stored preference: `reason` says where it came from.",
  ),
  reason: type(
    "'ci' | 'env-opt-out' | 'stored-opt-out' | 'stored-opt-in' | 'default-on'",
  ).configure(
    {
      description:
        "Why telemetry is enabled or disabled: CI, an environment opt-out, a stored opt-out or opt-in, or no stored choice.",
    },
    "self",
  ),
  configPath,
  installationIdStored: type("boolean").describe(
    "Whether an installation ID is stored. The ID itself is never reported.",
  ),
});

export const telemetryPreferenceResultType = type({
  enableTelemetry: type("boolean").describe(
    "The preference the command stored.",
  ),
  configPath,
});

export const telemetryOutputSchemas: Readonly<
  Record<TelemetryCommandPath, object>
> = {
  "telemetry status": telemetryStatusResultType.toJsonSchema(),
  "telemetry enable": telemetryPreferenceResultType.toJsonSchema(),
  "telemetry disable": telemetryPreferenceResultType.toJsonSchema(),
};
