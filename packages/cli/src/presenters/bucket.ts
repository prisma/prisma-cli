/**
 * What the `bucket` commands print under `--json`, named as
 * docs/reference/output-names.md lists them, with an absent value left
 * out.
 */
import type {
  BucketCreateResult,
  BucketKeyCreateResult,
  BucketKeyListResult,
  BucketListResult,
  BucketSummary,
} from "../types/bucket";

export interface BucketOutput {
  id: string;
  name: string;
  /** The Management API's status, such as `ready` or `creating`. The API
   *  owns the set: a reader must expect new values. */
  status: string;
  /** The branch the bucket belongs to. */
  branch?: { id: string };
  createdAt: string;
}

export interface KeyOutput {
  id: string;
  name: string;
  /** Known values: read, read_write. The Management API owns the set. */
  role: string;
  valueHint: string;
  createdAt: string;
}

function bucketOutput(bucket: BucketSummary): BucketOutput {
  return {
    id: bucket.id,
    name: bucket.name,
    status: bucket.status,
    branch: bucket.branchId === null ? undefined : { id: bucket.branchId },
    createdAt: bucket.createdAt,
  };
}

export function serializeBucketList(result: BucketListResult) {
  return {
    context: {
      project: { id: result.projectId, name: result.projectName },
      branch:
        result.branchName === null ? undefined : { name: result.branchName },
    },
    items: result.buckets.map(bucketOutput),
    count: result.buckets.length,
  };
}

export function serializeBucketCreate(result: BucketCreateResult) {
  return {
    project: { id: result.projectId, name: result.projectName },
    bucket: bucketOutput(result.bucket),
  };
}

export function serializeBucketKeyList(result: BucketKeyListResult) {
  return {
    context: { bucket: { id: result.bucketId } },
    items: result.keys.map((key): KeyOutput => ({ ...key })),
    count: result.keys.length,
  };
}

export function serializeBucketKeyCreate(result: BucketKeyCreateResult) {
  return {
    bucket: { id: result.bucketId, name: result.bucketName },
    key: { ...result.key } satisfies KeyOutput,
    accessKeyId: result.accessKeyId,
    secretAccessKey: result.secretAccessKey,
    endpoint: result.endpoint,
  };
}
