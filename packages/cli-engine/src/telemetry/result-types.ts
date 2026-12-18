/**
 * The telemetry commands' results as arktype types, from which the build
 * generates their result schemas. tests/schemas.type-test.ts holds each
 * equal to the TypeScript type the command reports. Used at build time
 * only.
 */
import { type } from "arktype";

const configPath = type("string").describe(
  "The user-level config file that stores the telemetry preference.",
);

export const telemetryStatusResultType = type({
  enabled: "boolean",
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

export const telemetryDecisionResultType = type({
  enableTelemetry: type("boolean").describe(
    "The preference the command stored.",
  ),
  configPath,
});
