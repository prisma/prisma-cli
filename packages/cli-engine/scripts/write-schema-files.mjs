// Writes the JSON Schemas the ./schemas subpath exports as files beside
// it, so a reader can use them without running the package.
import { mkdir, writeFile } from "node:fs/promises";
import {
  commandListSchema,
  diagnosticSchema,
  envelopeSchema,
  streamEventSchema,
} from "../dist/schemas.js";

const outDir = new URL("../dist/schemas/", import.meta.url);
await mkdir(outDir, { recursive: true });
const files = {
  "envelope.schema.json": envelopeSchema,
  "stream-event.schema.json": streamEventSchema,
  "diagnostic.schema.json": diagnosticSchema,
  "command-list.schema.json": commandListSchema,
};
await Promise.all(
  Object.entries(files).map(([name, schema]) =>
    writeFile(new URL(name, outDir), `${JSON.stringify(schema, null, 2)}\n`),
  ),
);
