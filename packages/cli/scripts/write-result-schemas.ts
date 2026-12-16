/**
 * Writes each command's result schema into a package's dist:
 * `<outDir>/cli/<command path>-output.schema.json`. Run by the build of
 * `@prisma/cli` and of `prisma`. Refuses a schema that uses a keyword the
 * compatibility check does not compare.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { schemaFileFor } from "../src/result-schemas";
import { generateResultSchemas, schemaProblems } from "./result-schemas-lib";

const outDir = path.resolve(process.argv[2] ?? "dist");
const schemas = generateResultSchemas();
const writes: Promise<void>[] = [];
for (const [command, schema] of schemas) {
  const problems = schemaProblems(schema);
  if (problems.length > 0) {
    throw new Error(
      `the schema of "${command}" cannot be published: ${problems.join("; ")}`,
    );
  }
  const file = path.join(outDir, schemaFileFor(command));
  writes.push(
    mkdir(path.dirname(file), { recursive: true }).then(() =>
      writeFile(file, `${JSON.stringify(schema, null, 2)}\n`),
    ),
  );
}
await Promise.all(writes);
process.stdout.write(`wrote ${schemas.size} result schemas to ${outDir}/cli\n`);
