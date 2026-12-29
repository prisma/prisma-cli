/**
 * Each command's `--json` result has one named type, and a JSON Schema
 * generated from it at build (scripts/write-result-schemas.ts), published
 * as `cli/<command path>-output.schema.json` by `prisma` and
 * `@prisma/cli`. A command names its schema in `outputSchema`, which
 * `prisma --help --json` lists and the compatibility check reads.
 *
 * Not here: `deploy`, whose result is Composer's and which names
 * Composer's schema, and the `telemetry` commands, whose schemas
 * `@prisma/cli-engine` publishes.
 */
export const RESULT_TYPES = {
  "auth login": "AuthLoginJson",
  "auth logout": "AuthLogoutJson",
  "auth whoami": "AuthWhoamiJson",
  "auth workspace list": "WorkspaceListJson",
  "auth workspace use": "WorkspaceUseJson",
  "auth workspace logout": "WorkspaceLogoutJson",
  "project list": "ProjectListJson",
  "project show": "ProjectShowJson",
  "project create": "ProjectSetupJson",
  "project link": "ProjectSetupJson",
  "project rename": "ProjectRenameJson",
  "project delete": "ProjectDeleteJson",
  "project transfer": "ProjectTransferJson",
  "project env add": "EnvWriteJson",
  "project env update": "EnvWriteJson",
  "project env list": "EnvListJson",
  "project env delete": "EnvDeleteJson",
  "project variable add": "VariableWriteJson",
  "project variable update": "VariableWriteJson",
  "project variable delete": "VariableDeleteJson",
  "project variable list": "VariableListJson",
  "project variable group list": "VariableGroupListJson",
  "project variable group create": "VariableGroupJson",
  "project variable group update": "VariableGroupJson",
  "project variable group delete": "VariableGroupDeleteJson",
  "postgres list": "DatabaseListJson",
  "postgres show": "DatabaseShowJson",
  "postgres create": "DatabaseCreateJson",
  "postgres add": "PostgresAddJson",
  "postgres usage": "DatabaseUsageJson",
  "postgres delete": "DatabaseDeleteJson",
  "postgres backup list": "BackupListJson",
  "postgres backup restore": "DatabaseRestoreJson",
  "postgres pitr show": "PitrShowJson",
  "postgres pitr restore": "PitrRestoreJson",
  "postgres connection list": "ConnectionListJson",
  "postgres connection create": "DatabaseCreateJson",
  "postgres connection rotate": "ConnectionRotateJson",
  "postgres connection delete": "ConnectionDeleteJson",
  "bucket list": "BucketListJson",
  "bucket create": "BucketCreateJson",
  "bucket delete": "BucketDeleteJson",
  "bucket key list": "BucketKeyListJson",
  "bucket key create": "BucketKeyCreateJson",
  "bucket key delete": "BucketKeyDeleteJson",
  "branch list": "BranchListJson",
  "build list": "BuildListJson",
  "build logs": "BuildLogsJson",
  "git connect": "GitConnectionJson",
  "git disconnect": "GitConnectionJson",
  "service list": "ServiceListJson",
  "service create": "ServiceCreateJson",
  "service show": "ServiceShowJson",
  "service open": "ServiceOpenJson",
  "service version list": "VersionListJson",
  "service version show": "VersionShowJson",
  "service version promote": "VersionPromoteJson",
  "service version rollback": "VersionRollbackJson",
  "service version start": "VersionRunStateJson",
  "service version stop": "VersionRunStateJson",
  "service version delete": "VersionDeleteJson",
  "service delete": "ServiceDeleteJson",
  "service domain add": "DomainAddJson",
  "service domain show": "DomainShowJson",
  "service domain delete": "DomainDeleteJson",
  "service domain retry": "DomainShowJson",
  "service domain wait": "DomainWaitJson",
  init: "InitJson",
  feedback: "FeedbackJson",
  studio: "StudioJson",
  "service logs": "ServiceLogsJson",
  "skills sync": "SkillsSyncJson",
  "skills list": "SkillsListJson",
} as const;

export type ResultCommandPath = keyof typeof RESULT_TYPES;

declare const __PRISMA_SCHEMA_PACKAGE__: string | undefined;

/** The package whose schemas outputSchema names: the one this build ships
 *  in. Both `prisma` and `@prisma/cli` publish the same files, and a user
 *  who installed one cannot resolve the other's. Each package's build sets
 *  its own name; unbundled source is `@prisma/cli`'s. */
export const SCHEMA_PACKAGE: string =
  typeof __PRISMA_SCHEMA_PACKAGE__ === "string"
    ? __PRISMA_SCHEMA_PACKAGE__
    : "@prisma/cli";

/** The schema file's path inside a package: the command's whole path,
 *  joined by hyphens, so `orm init` and `db init` cannot clash. */
export function schemaFileFor(path: ResultCommandPath): string {
  return `cli/${path.replaceAll(" ", "-")}-output.schema.json`;
}

export function outputSchemaFor(path: ResultCommandPath): string {
  return `${SCHEMA_PACKAGE}/${schemaFileFor(path)}`;
}
