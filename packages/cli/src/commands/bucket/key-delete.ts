/** The `bucket key delete` command. */

import {
  type Block,
  defineCommand,
  noDataLines,
  type Presentations,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import { formatCommandArgument } from "../../command-arguments";
import type { BucketKeyDeleteJson } from "../../presenters/bucket";
import { outputSchemaFor } from "../../result-schemas";
import type { BucketKeyDeleteResult } from "../../types/bucket";
import {
  bucketPositional,
  LIST_BUCKETS_COMMAND,
  resolveBucket,
  resolveBucketProviderOnly,
} from "./context";

function deletePresentations(result: BucketKeyDeleteResult): Presentations {
  return {
    stdout: noDataLines("A delete has no data; its exit code is the result."),
    json: (): BucketKeyDeleteJson => result,
    next: () => [],
    human: (): Block[] => [
      { kind: "summary", status: "ok", text: "Deleting bucket access key." },
      { kind: "fields", rows: [{ label: "key", value: result.key.id }] },
      { kind: "list", items: ["The access key was revoked and removed."] },
    ],
  };
}

export const bucketKeyDeleteCommand = defineCommand({
  outputSchema: outputSchemaFor("bucket key delete"),
  args: {
    positionals: {
      bucketId: bucketPositional,
      keyId: positional.string({ brief: "Key id", placeholder: "key-id" }),
    },
  },
  help: {
    summary: "Revoke and delete a bucket access key",
    description:
      "The key's credentials stop working immediately; anything still using them loses access to the bucket. The bucket and its other keys are untouched. The key id is the consent token; pass it with --confirm to run non-interactively.",
    examples: ["bucket key delete bkt_123 bkey_456 --confirm bkey_456"],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const bucketRef = args.positionals.bucketId.trim();
    const keyId = args.positionals.keyId.trim();
    if (!bucketRef) {
      throw new CliStructuredError("BUCKET.ID_REQUIRED", "Bucket id required", {
        why: "Bucket key deletion needs a bucket id.",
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
    if (!keyId) {
      const listKeysCommand = `${CLI_NAME} bucket key list ${formatCommandArgument(bucketRef)}`;
      throw new CliStructuredError(
        "BUCKET.KEY_ID_REQUIRED",
        "Key id required",
        {
          why: "Bucket key deletion needs a key id.",
          nextActions: [
            { kind: "user-choice", label: "Pass the key id to delete." },
            {
              kind: "run-command",
              label: listKeysCommand,
              command: listKeysCommand,
            },
          ],
        },
      );
    }
    const { id: bucketId } = await resolveBucket(ctx, bucketRef);

    await ctx.prompt.consent(
      `Deleting access key ${keyId} stops its credentials working at once.`,
      { token: keyId },
    );

    await resolveBucketProviderOnly(ctx).deleteKey(bucketId, keyId, {
      signal: ctx.signal,
    });

    const result: BucketKeyDeleteResult = {
      key: { id: keyId },
      bucket: { id: bucketId },
    };
    return ok(ctx.present({ data: result }, deletePresentations(result)));
  },
});
