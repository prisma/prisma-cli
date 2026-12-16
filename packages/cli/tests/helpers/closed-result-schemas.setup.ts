/**
 * Vitest global setup: generates each command's closed result schema
 * once per run, from the current types, before any test starts, and
 * hands them to the test workers. Generating them inside a test took
 * longer than a test's timeout on a loaded CI runner.
 */
import type { TestProject } from "vitest/node";
import {
  closedSchema,
  generateResultSchemas,
} from "../../scripts/result-schemas-lib";

declare module "vitest" {
  export interface ProvidedContext {
    closedResultSchemas: Record<string, Record<string, unknown>>;
  }
}

export default function setup(project: TestProject): void {
  const closed: Record<string, Record<string, unknown>> = {};
  for (const [command, schema] of generateResultSchemas()) {
    closed[command] = closedSchema(schema) as Record<string, unknown>;
  }
  project.provide("closedResultSchemas", closed);
}
