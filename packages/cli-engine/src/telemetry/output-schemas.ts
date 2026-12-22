/** Each telemetry command's result schema file, as this package exports it. */
export const TELEMETRY_OUTPUT_SCHEMA_FILES = {
  "telemetry status": "cli/telemetry-status-output.schema.json",
  "telemetry enable": "cli/telemetry-enable-output.schema.json",
  "telemetry disable": "cli/telemetry-disable-output.schema.json",
} as const;

export type TelemetryCommandPath = keyof typeof TELEMETRY_OUTPUT_SCHEMA_FILES;

export function telemetryOutputSchema(command: TelemetryCommandPath): string {
  return `@prisma/cli-engine/${TELEMETRY_OUTPUT_SCHEMA_FILES[command]}`;
}
