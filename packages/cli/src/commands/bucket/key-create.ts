/** The `bucket key create` command. */

import {
  type Block,
  defineCommand,
  flag,
  type Presentations,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { serializeBucketKeyCreate } from "../../presenters/bucket";
import { outputSchemaFor } from "../../result-schemas";
import type { BucketKeyCreateResult } from "../../types/bucket";
import {
  bucketPositional,
  LIST_BUCKETS_COMMAND,
  resolveBucket,
  resolveBucketProviderOnly,
} from "./context";

/** Legacy `resolveKeyRole`: anything that is not exactly `read` — the
 *  omitted flag included — is `read_write`. */
function resolveKeyRole(role: string | undefined): "read" | "read_write" {
  return role === "read" ? "read" : "read_write";
}

const PLAIN = /^[\w@%+=:,./-]*$/;
const SHELL_SPECIAL = /[\\"$`]/g;

/**
 * A line of the dotenv document this command prints, for a user to
 * append to `.env` or source in a shell. A value either reader would
 * misread goes in single quotes, which both read literally. A value
 * holding a single quote goes in double quotes escaped for a shell. No
 * quoting reads back the same in both once such a value also holds a
 * backslash, `"`, `$` or backquote: a dotenv parser keeps the added
 * backslashes, so `\` reads back as `\\` and `$` as `\$`, and it turns
 * `\n` into a newline. S3 credentials hold none of these characters.
 */
function dotenvLine(name: string, value: string): string {
  if (PLAIN.test(value)) return `${name}=${value}`;
  if (!value.includes("'")) return `${name}='${value}'`;
  return `${name}="${value.replace(SHELL_SPECIAL, (char) => `\\${char}`)}"`;
}

function createPresentations(result: BucketKeyCreateResult): Presentations {
  return {
    json: () => serializeBucketKeyCreate(result),
    next: () => [],
    human: (): Block[] => [
      {
        kind: "summary",
        status: "ok",
        text: `Created key "${result.key.name}" for bucket "${result.bucketName}".`,
      },
      {
        kind: "list",
        items: [
          "The credentials below are shown once — copy them now.",
          "Set these environment variables to use this bucket:",
        ],
      },
      {
        kind: "fields",
        rows: [
          { label: "S3_ENDPOINT", value: result.endpoint },
          { label: "S3_ACCESS_KEY_ID", value: result.accessKeyId },
          { label: "S3_SECRET_ACCESS_KEY", value: result.secretAccessKey },
          { label: "S3_BUCKET", value: result.bucketName },
        ],
      },
    ],
    stdout: () => [
      dotenvLine("S3_ENDPOINT", result.endpoint),
      dotenvLine("S3_ACCESS_KEY_ID", result.accessKeyId),
      dotenvLine("S3_SECRET_ACCESS_KEY", result.secretAccessKey),
      dotenvLine("S3_BUCKET", result.bucketName),
    ],
  };
}

export const bucketKeyCreateCommand = defineCommand({
  outputSchema: outputSchemaFor("bucket key create"),
  printsDocument: true,
  args: {
    positionals: { bucketId: bucketPositional },
    flags: {
      role: flag.enum({
        brief:
          "Access role; read_write unless set, use read for consumers that only download",
        values: ["read", "read_write"],
      }),
      name: flag.string({
        brief:
          "Key display name; use it to record which consumer holds the key (auto-generated if omitted)",
        placeholder: "name",
      }),
    },
  },
  help: {
    summary: "Create a bucket access key and print its one-time credentials",
    description:
      "Mints S3-compatible credentials for one bucket, shown exactly once; store them now, nothing prints them again. Give each consumer its own key so one can be revoked without breaking the others, and grant read-only consumers --role read.",
    examples: [
      "bucket key create bkt_123",
      "bucket key create bkt_123 --role read",
      "bucket key create bkt_123 --name ci-key --role read_write",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const bucketRef = args.positionals.bucketId.trim();
    if (!bucketRef) {
      throw new CliStructuredError("BUCKET.ID_REQUIRED", "Bucket id required", {
        why: "Bucket key creation needs a bucket id.",
        nextActions: [
          { kind: "user-choice", label: "Pass the bucket id." },
          {
            kind: "run-command",
            label: LIST_BUCKETS_COMMAND,
            command: LIST_BUCKETS_COMMAND,
          },
        ],
      });
    }
    const { id: bucketId } = await resolveBucket(ctx, bucketRef);

    const created = await resolveBucketProviderOnly(ctx).createKey({
      bucketId,
      name: args.flags.name?.trim() || undefined,
      role: resolveKeyRole(args.flags.role),
      signal: ctx.signal,
    });

    const result: BucketKeyCreateResult = { bucketId, ...created };
    return ok(ctx.present({ data: result }, createPresentations(result)));
  },
});
