/**
 * Every command's `--json` result type, in one place for the schema
 * generator (scripts/write-result-schemas.ts). result-schemas.ts maps each
 * command to its type's name.
 */
export type { AuthLoginJson } from "./commands/auth/login";
export type { AuthLogoutJson } from "./commands/auth/logout";
export type { AuthWhoamiJson } from "./commands/auth/whoami";
export type { WorkspaceListJson } from "./commands/auth/workspace-list";
export type { WorkspaceLogoutJson } from "./commands/auth/workspace-logout";
export type { WorkspaceUseJson } from "./commands/auth/workspace-use";
export type { BranchListJson } from "./commands/branch/list";
export type { BuildListJson } from "./commands/build/list";
export type { BuildLogsJson } from "./commands/build/logs";
export type { FeedbackJson } from "./commands/feedback";
export type { InitJson } from "./commands/init";
export type { VariableDeleteJson } from "./commands/project/variable/delete";
export type { VariableGroupDeleteJson } from "./commands/project/variable/group-delete";
export type { VariableGroupListJson } from "./commands/project/variable/group-list";
export type { VariableListJson } from "./commands/project/variable/list";
export type {
  VariableGroupJson,
  VariableWriteJson,
} from "./commands/project/variable/shared";
export type { ServiceLogsJson } from "./commands/service/logs";
export type {
  DomainAddJson,
  DomainDeleteJson,
  DomainShowJson,
  DomainWaitJson,
  ServiceCreateJson,
  ServiceDeleteJson,
  ServiceListJson,
  ServiceOpenJson,
  ServiceShowJson,
  VersionDeleteJson,
  VersionListJson,
  VersionPromoteJson,
  VersionRollbackJson,
  VersionRunStateJson,
  VersionShowJson,
} from "./commands/service/output";
export type { SkillsListJson, SkillsSyncJson } from "./commands/skills/json";
export type { StudioJson } from "./commands/studio/command";
export type {
  EnvDeleteJson,
  EnvListJson,
  EnvWriteJson,
} from "./presenters/app-env";
export type {
  BucketCreateJson,
  BucketDeleteJson,
  BucketKeyCreateJson,
  BucketKeyDeleteJson,
  BucketKeyListJson,
  BucketListJson,
} from "./presenters/bucket";
export type {
  BackupListJson,
  ConnectionCreateJson,
  ConnectionDeleteJson,
  ConnectionListJson,
  ConnectionRotateJson,
  DatabaseCreateJson,
  DatabaseDeleteJson,
  DatabaseListJson,
  DatabaseRestoreJson,
  DatabaseShowJson,
  DatabaseUsageJson,
  PitrRestoreJson,
  PitrShowJson,
} from "./presenters/database";
export type {
  GitConnectionJson,
  ProjectDeleteJson,
  ProjectRenameJson,
  ProjectSetupJson,
  ProjectShowJson,
  ProjectTransferJson,
} from "./presenters/project";
export type { ProjectListJson } from "./types/project";
