// Writes the JSON Schemas as the package's .schema.json files, and the
// ./schemas subpath as a module of the protocol documents, so the two are
// one document and importing the subpath loads nothing. The telemetry
// commands' result schemas are files only. The documents are
// generated from the source, never from dist/: turbo can run this
// package's build twice at once (its own build task, and the build its
// test script runs), and each build empties dist/ before writing.
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import {
  commandListSchema,
  diagnosticSchema,
  envelopeSchema,
  streamEventSchema,
} from "../src/schema-source";
import {
  TELEMETRY_OUTPUT_SCHEMA_FILES,
  type TelemetryCommandPath,
} from "../src/telemetry/output-schemas";
import { telemetryOutputSchemas } from "../src/telemetry/result-types";

const dist = new URL("../dist/", import.meta.url);
const documents = [
  ["envelopeSchema", "envelope.schema.json", envelopeSchema],
  ["streamEventSchema", "stream-event.schema.json", streamEventSchema],
  ["diagnosticSchema", "diagnostic.schema.json", diagnosticSchema],
  ["commandListSchema", "command-list.schema.json", commandListSchema],
] as const;

const outDir = new URL("schemas/", dist);
const cliDir = new URL("cli/", dist);
await Promise.all([
  mkdir(outDir, { recursive: true }),
  mkdir(cliDir, { recursive: true }),
]);
await Promise.all([
  ...documents.map(([, file, schema]) =>
    writeFile(new URL(file, outDir), `${JSON.stringify(schema, null, 2)}\n`),
  ),
  ...(
    Object.entries(telemetryOutputSchemas) as [TelemetryCommandPath, object][]
  ).map(([command, schema]) =>
    writeFile(
      new URL(TELEMETRY_OUTPUT_SCHEMA_FILES[command], dist),
      `${JSON.stringify(schema, null, 2)}\n`,
    ),
  ),
]);
await writeFile(
  new URL("schemas.js", dist),
  documents
    .map(
      ([name, , schema]) =>
        `export const ${name} = ${JSON.stringify(schema, null, 2)};\n`,
    )
    .join("\n"),
);
await copyFile(
  new URL("../src/exports/schemas.d.ts", import.meta.url),
  new URL("schemas.d.ts", dist),
);
