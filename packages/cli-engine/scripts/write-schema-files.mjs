// Writes the JSON Schemas as the package's .schema.json files, and the
// ./schemas subpath as a module of the same data, so the two are one
// document and importing the subpath loads nothing. The arktype build
// of the schemas is removed once it has been read.
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";

const dist = new URL("../dist/", import.meta.url);
const source = new URL("schema-source.js", dist);
const schemas = await import(source.href);

const documents = [
  ["envelopeSchema", "envelope.schema.json"],
  ["streamEventSchema", "stream-event.schema.json"],
  ["diagnosticSchema", "diagnostic.schema.json"],
  ["commandListSchema", "command-list.schema.json"],
];

const outDir = new URL("schemas/", dist);
await mkdir(outDir, { recursive: true });
await Promise.all(
  documents.map(([name, file]) =>
    writeFile(
      new URL(file, outDir),
      `${JSON.stringify(schemas[name], null, 2)}\n`,
    ),
  ),
);
await writeFile(
  new URL("schemas.js", dist),
  documents
    .map(
      ([name]) =>
        `export const ${name} = ${JSON.stringify(schemas[name], null, 2)};\n`,
    )
    .join("\n"),
);
await copyFile(
  new URL("../src/exports/schemas.d.ts", import.meta.url),
  new URL("schemas.d.ts", dist),
);
await Promise.all(
  ["schema-source.js", "schema-source.d.ts"].map((file) =>
    rm(new URL(file, dist), { force: true }),
  ),
);
