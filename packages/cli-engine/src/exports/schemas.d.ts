/**
 * The ./schemas subpath: JSON Schemas (draft 2020-12) for what a script
 * reads from `--json`. The same documents ship as files:
 * `@prisma/cli-engine/schemas/<name>.schema.json`. The module is data:
 * importing it loads nothing else.
 */
export type JsonSchemaDocument = { readonly [key: string]: unknown };

/** A bare envelope, or a stream's `result` event's `envelope`. */
export declare const envelopeSchema: JsonSchemaDocument;
/** One line of a stream. */
export declare const streamEventSchema: JsonSchemaDocument;
export declare const diagnosticSchema: JsonSchemaDocument;
/** The `result` of `--help --json`. */
export declare const commandListSchema: JsonSchemaDocument;
