/**
 * What the `bucket` commands print under `--json`, named as
 * docs/reference/output-names.md lists them, with an absent value left
 * out.
 */
import type {
  BucketCreateResult,
  BucketDeleteResult,
  BucketKeyCreateResult,
  BucketKeyDeleteResult,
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

export interface BucketListJson {
  context: {
    project: { id: string; name: string };
    branch?: { name: string };
  };
  items: BucketOutput[];
  count: number;
}

export interface BucketCreateJson {
  project: { id: string; name: string };
  bucket: BucketOutput;
}

/** `bucket delete`: what it deleted. */
export type BucketDeleteJson = BucketDeleteResult;

export interface BucketKeyListJson {
  context: { bucket: { id: string } };
  items: KeyOutput[];
  count: number;
}

export interface BucketKeyCreateJson {
  bucket: { id: string; name: string };
  key: KeyOutput;
  /** The S3 access key id. */
  accessKeyId: string;
  /** The S3 secret access key. Shown once. */
  secretAccessKey: string;
  /** The S3 API endpoint the credentials sign against. */
  endpoint: string;
}

/** `bucket key delete`: what it deleted, and its bucket. */
export type BucketKeyDeleteJson = BucketKeyDeleteResult;

function bucketOutput(bucket: BucketSummary): BucketOutput {
  return {
    id: bucket.id,
    name: bucket.name,
    status: bucket.status,
    branch: bucket.branchId === null ? undefined : { id: bucket.branchId },
    createdAt: bucket.createdAt,
  };
}

export function serializeBucketList(result: BucketListResult): BucketListJson {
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

export function serializeBucketCreate(
  result: BucketCreateResult,
): BucketCreateJson {
  return {
    project: { id: result.projectId, name: result.projectName },
    bucket: bucketOutput(result.bucket),
  };
}

export function serializeBucketKeyList(
  result: BucketKeyListResult,
): BucketKeyListJson {
  return {
    context: { bucket: { id: result.bucketId } },
    items: result.keys.map((key): KeyOutput => ({ ...key })),
    count: result.keys.length,
  };
}

export function serializeBucketKeyCreate(
  result: BucketKeyCreateResult,
): BucketKeyCreateJson {
  return {
    bucket: { id: result.bucketId, name: result.bucketName },
    key: { ...result.key },
    accessKeyId: result.accessKeyId,
    secretAccessKey: result.secretAccessKey,
    endpoint: result.endpoint,
  };
}
