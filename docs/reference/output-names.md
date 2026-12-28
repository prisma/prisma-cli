# Output names

This is the one list of field names in the JSON output of `prisma`, for every command from all three repositories that build it: this one, prisma/orm and prisma/composer. It is kept here. [ADR 0008](../architecture/adrs/0008-what-scripts-may-depend-on.md) records why: one concept has one name in every command that reports it, so a script that learns a name once can read it anywhere. Before this list, `migration plan` called a migration's hash `migrationHash` and `migration list` called it `hash`.

How to use it:

- Before naming a field in a command's result, look for the concept here and use its name.
- A command that reports a concept not listed here adds the name in the same change. Take the name from the type in the code that owns the concept.
- When two commands, or two repositories, want different names for one concept, or one name for two concepts, settle it here first, then change the commands.

The engine's own names come first. They are kept by `@prisma/cli-engine` and published as JSON Schema files under `@prisma/cli-engine/schemas/` (see [output conventions](../product/output-conventions.md#the-command-list-and-json-schemas)). A reader must ignore fields it does not know, because a later 8.x release may add one.

## Envelope

The one object a result command prints under `--json`, and the `envelope` of a stream's `result` event.

| Name | Meaning | Where |
| --- | --- | --- |
| `formatVersion` | The version of the envelope, event and diagnostic shapes: `1`. Changes only in a major release | Every envelope; the `start` event |
| `ok` | `true`: the command did its job and `result` holds its answer. `false`: it could not, and `error` holds why | Every envelope |
| `commandId` | The command's path joined by dots, such as `project.list`. `help` (the command list, from `--help --json`) and `version` (from `--version --json`) are the engine's own ids. When the run reached no command, such as an unknown command, it is the words typed joined by dots, and names no command | Every envelope; every stream event; each command in the command list |
| `exitCode` | The process's exit code | Every envelope |
| `result` | The command's answer. Always an object; `{}` when there is nothing to report. Its shape is the command's own result schema | Envelope with `ok: true` |
| `error` | The diagnostic that stopped the command | Envelope with `ok: false` |
| `diagnostics` | Findings, each a diagnostic. Always present | Every envelope |
| `nextActions` | Suggested follow-up actions, each a next action. Always present. On a failure it repeats `error.nextActions` | Every envelope |

## Diagnostic

A finding, or the error that stopped a command.

| Name | Meaning | Where |
| --- | --- | --- |
| `code` | A stable dotted code, `NAMESPACE.SUBCODE`, listed in the [error reference](error-reference.md). An open set: a reader must expect new codes | Every diagnostic |
| `severity` | `error`, `warn` or `info` | Every diagnostic |
| `summary` | A one-line headline for people. Not promised | Every diagnostic |
| `why` | The immediate cause, for people. Not promised | When known |
| `nextActions` | Follow-up actions for this diagnostic. Always present, even if empty | Every diagnostic |
| `where` | The location it concerns: `path`, and `line` when known | When it applies |
| `meta` | Structured data about the failure, such as a server's `apiCode` and HTTP `status`, or a child's `exitCode` and `signal`. Its fields are listed per code in the error reference | When the code defines it |
| `docsUrl` | The address of the code's entry in the error reference | When an entry exists |

## Next action

| Name | Meaning | Where |
| --- | --- | --- |
| `kind` | What the action asks for: `run-command`, `open-url`, `user-choice`, `edit-file` or `done`. An open set | Every next action |
| `label` | What the action does, for people. Not promised | Every next action |
| `command` | One command to run | `run-command` actions |
| `commands` | Commands to choose between or run in order | When there are several |
| `url` | The address an `open-url` action sends the user to. Never put in `command` | `open-url` actions |
| `reason` | Why the action is suggested | Optional |

## Stream events

One JSON object per line, from a command that streams under `--json`.

### Fields on every event

| Name | Meaning | Where |
| --- | --- | --- |
| `kind` | The kind of event, from the table below. An open set: a reader ignores a kind it does not know | Every event |
| `commandId` | As on the envelope | Every event |
| `timestamp` | When the event was written, ISO 8601 UTC | Every event |
| `data` | The command's own extra data for the event, passed through by the engine. Its shape is the command's | Optional on every event the command reports |

### Kinds

| Kind | Meaning | Its own fields |
| --- | --- | --- |
| `start` | The first line of every stream | `formatVersion` |
| `result` | The last line of every stream | `envelope` |
| `step-started` | A step of the work began | `step`, optional `id`, `parentId` |
| `step-finished` | A step ended | `step`, `outcome` (`ok`, `failed`, `skipped` or `warning`), optional `id` |
| `progress` | How far a step has got | `completed`, optional `step`, `total` |
| `message` | Commentary for people | `severity` (`warn`, `info` or `verbose`), `text` |
| `output` | One line of output from a child process or tool | `source`, `channel` (`data` or `diagnostic`), `line` |
| `remediation` | A suggested action, reported while the command runs | `action` (a next action) |
| `endpoint` | An address the command made available | `name`, `url` |
| `status` | Something changed state | `subject`, `status`, optional `from` |
| `artifact` | A file the command produced | `path`, optional `description` |

### Event fields

| Name | Meaning | Where |
| --- | --- | --- |
| `envelope` | The run's envelope | `result` |
| `step` | The name of a step of the work | `step-started`, `step-finished`, `progress` |
| `id` | An identifier for the step, which `parentId` and `step-finished` can refer to | `step-started`, `step-finished` |
| `parentId` | The `id` of the step this one is part of | `step-started` |
| `outcome` | How a step ended | `step-finished` |
| `completed`, `total` | Units done, and units in all when known | `progress` |
| `severity` | How important the commentary is | `message` |
| `text` | The commentary, for people. Not promised | `message` |
| `source` | What produced an output line | `output` |
| `channel` | `data` for a line of the source's data, `diagnostic` for its commentary | `output` |
| `line` | One line of output | `output` |
| `action` | A next action | `remediation` |
| `name` | The name of an endpoint | `endpoint` |
| `url` | An absolute address | `endpoint` |
| `subject`, `status`, `from` | What changed state, its new state, and its old one | `status` |
| `path` | A file path. Not a command path: the command list uses `commandPath` and `groupPath` | `artifact`; a diagnostic's `where` |
| `description` | What a file is, for people | `artifact` |

## Command list

The `result` of `prisma --help --json`.

| Name | Meaning | Where |
| --- | --- | --- |
| `sharedFlags` | The flags every command except a server command takes, listed once | Result |
| `groups` | The command groups: `groupPath` and `brief` | Result |
| `commands` | The commands, sorted by path | Result |
| `groupPath` | A group's path as typed: `migration` | Group |
| `commandPath` | A command's path as typed: `migration status` | Command |
| `brief` | One line for people. Not promised | Group, flag |
| `kind` | `result`, `session` or `server`. An open set: the engine may gain kinds of command | Command |
| `summary` | The command's one-line summary for people. Not promised | Command |
| `maturity` | Its maturity level, on the ORM's scale: `ea` (Early Access), `preview`, `rc` (Release Candidate) or `ga`. `ga` when undeclared, which the compatibility check does not treat as a promise until levels are decided | Command, flag |
| `streams` | Prints a stream of events under `--json`, not one envelope | Command |
| `promisedEvents` | The event kinds a streaming command promises to print before it ends, such as `["endpoint"]` for `auth login`. Always present, `[]` when it promises none. Removing a kind is breaking | Command |
| `runsUntilStopped` | Runs until a signal stops it; being stopped is its normal end | Command |
| `maySpawn` | May start a child process | Command |
| `printsDocument` | Prints a document raw on stdout rather than data lines; on a flag, giving the flag makes the command print one | Command, flag |
| `takesSharedFlags` | Takes the `sharedFlags`. `false` for a server command | Command |
| `outputSchema` | The JSON Schema file of the command's result, as the owning package exports it, such as `@prisma/orm-toolchain/cli/orm-init-output.schema.json`. The file is named after the command's whole path, joined by hyphens, so `orm init` and `db init` cannot clash | Command, when declared |
| `flags` | The command's own flags | Command |
| `positionals` | The command's positional arguments, in order | Command |
| `exitCodes` | The codes from 4 to 99 the command declares: `code` and `meaning` | Command |
| `name` | A flag as typed (`--dry-run`), or a positional's name | Flag, positional |
| `type` | A flag: `string`, `number`, `boolean`, `enum` or `statement`. A positional: `string`. An open set: a reader treats an unknown type as a string | Flag, positional |
| `alias` | A flag's short form as typed: `-n` | Flag, when it has one |
| `values` | The values an `enum` flag accepts | Flag |
| `default` | The value a flag has when it is not given | Flag, when it has one |
| `arity` | How many values a `statement` flag takes | Statement flag |
| `optional` | Whether it may be left out | Flag, positional |
| `repeated` | Whether a flag may be given more than once | Flag |
| `negatable` | Whether a flag also takes a `--no-` form. A plain boolean flag does not | Flag |
| `variadic` | Whether a positional takes any number of values | Positional |
| `code`, `meaning` | A declared exit code and what it means | Exit code |

## Command results

The `result` a command prints. A concept with a name here keeps that name in every command; a new concept is added here in the change that first reports it. Every name a result of this repository's commands uses is listed below.

### How a result is shaped

- **A list of resources** is `{ context, items, count }`. `items` holds the listed resources, each with all its fields: `id`, `name` where it has one, and the rest. `count` is the number of items. Fields about the list as a whole, such as `hasMore` or `retentionDays`, sit beside them. This shape is for results that list resources of one kind. A result that reports on a set of things of several kinds, such as `skills list` (the project's agents, packages and skills, and the state of each skill in each agent's directory), is a report, not a list, and has its own fields. Composer's `nodes` and `emulators` are Composer's own (see below).
- **`context` is what a list is of**: the parents that hold the listed resources and the filters that chose them, each as an object (`context.project{id, name}`, `context.database{id, name}`, `context.service{id, name}`, `context.bucket{id}`, `context.branch`, `context.scope`, `context.variableGroup{id, name}`). A list with neither has `context: {}`. Anything else about the list sits beside `items`.
- **A result about one resource names its parents** at the top level beside it, the same objects as a list's `context`: the parents the command resolved to find the resource, each as `{id, name}`: the project, the branch where it resolved one, and the workspace where it resolved that too (the `project` commands and the `service domain` commands do). A command addressed by the resource's own id (`service version promote dep_1`, `postgres connection rotate con_1`) resolves no project, and names only the parents it found on the way, such as the version's service.
- **A reference to another resource** is its object with at least `id`, such as `liveVersion{id}`; where the command has more of the resource, the object carries more of its fields.
- **A branch** is `branch{id, name}`, with `role` where the command knows it. `id` is left out when the branch does not exist yet, and `name` when the Management API reported only the id.
- **A delete names what it deleted** as an object (`database{id, name}`, `domain{hostname}`) beside its parents, and nothing more. Its exit code is its result, so it has no `deleted` field.
- **A result holds data.** Text the platform wrote for people, such as a build's `errorMessage` or a domain's `failureReason`, is passed on as it came, and its schema marks it as not promised (ADR 0008, rule 2).
- **A value that is absent is left out.** No field is ever `null`. A field that may be absent is optional in the command's schema. Three exceptions, until create-prisma reads an absent field: `auth whoami` and `project show` write `null` for what is absent, and so does `auth workspace use` for an unknown `workspace.name`.
- **A set of values the Management API owns** (a database's, bucket's, backup's or version's `status`, a build's or domain's `state`, a key's `role`) is a string. Its schema lists the known values in its description, and a reader must expect new ones. A set this CLI owns is closed.

### Names

| Name | Meaning | Where |
| --- | --- | --- |
| `context` | What a list is of: its parents and filters | Every list of resources |
| `items` | The listed resources | Every list of resources |
| `count` | The number of items | Every list of resources |
| `hasMore` | More items exist than were listed | `build list`, `postgres backup list` |
| `workspace` | A workspace: `id`, `name` | Every command that names one; `auth workspace list` items |
| `currentWorkspace` | The workspace commands use now | `auth workspace list` |
| `previousWorkspace` | The workspace that was current before | `auth workspace use` |
| `current` | Whether a workspace session is the current one | `auth workspace list` items |
| `wasCurrent` | Whether the workspace ended was the current one | `auth workspace logout` |
| `environmentCredentialInForce` | Whether a `PRISMA_SERVICE_TOKEN` credential overrides the stored sessions | `auth login`, `auth workspace list` |
| `user` | The signed-in user: `id`, `email`, `name`, each when known | `auth` commands |
| `authenticated`, `verified` | Whether a credential is in force, and whether the API accepted it this run | `auth whoami` |
| `expiresAt` | When a credential expires | `auth whoami`, `auth workspace list` items |
| `workspaces` | The workspaces whose sessions `auth logout` ended, each `{id}`; the list's length is how many | `auth logout` |
| `project` | A project: `id`, `name`, and `defaultRegion` and `url` where shown | Every command that names one |
| `defaultRegion` | Where a project creates resources unless told otherwise: the Management API's name | Projects |
| `region` | Where a resource runs, such as `eu-central-1` | Databases, services |
| `url` | Where the thing itself answers: a version's or project's own address, a job's page. In Composer's results, where a node answers, whatever its kind (see Composer's rows) | Versions, projects, `build logs` `job`; Composer's entities and `dev url` |
| `link{path, status, changed}` | This directory's link to a project: `path` (the file that holds it), `status` (`linked`, `not-linked` or `invalid`) and `changed` (whether this command wrote or removed it) | `project list`, `create`, `link`, `delete`, `transfer` |
| `directory` | The directory a setup command linked | `project create`, `project link` |
| `action` | What a setup command did: `created` or `linked` | `project create`, `project link` |
| `resolution{projectSource, targetName, targetNameSource}` | How the command chose the project: `projectSource` (one of `explicit`, `local-pin`, `platform-mapping`, `created`, `prompt`, `unbound`), and `targetName` and `targetNameSource` when it matched a name | `project show`, `git connect`, `git disconnect` |
| `setup{suggestedProjectName, suggestedProjectNameSource, candidates}` | What `project create` or `project link` would use when the directory is not linked: `suggestedProjectName`, `suggestedProjectNameSource` (`package-name` or `directory-name`), `candidates` (projects) | `project show` |
| `recipient` | Who receives a transferred project: `workspace` when known, and `source` | `project transfer` |
| `previousName` | A project's name before a rename | `project rename` |
| `repositoryConnection{id, provider, repoId, repository{owner, name, fullName, url}, defaultBranch, isPrivate, status, builder, installation{id, status}, automation{branches, pullRequests, comments}, connectedAt, updatedAt}` | A project's connected Git repository: `id`, `provider`, `repoId`, `repository{owner, name, fullName, url}`, `defaultBranch`, `isPrivate`, `status`, `builder`, `installation{id, status}`, `automation{branches, pullRequests, comments}`, `connectedAt`, `updatedAt` | `git connect`, `git disconnect` |
| `branch` | A branch: `id`, `name`, and `role` and `variableGroup` where known | Every command that names one |
| `role` | A branch's role: `production` or `preview`. A bucket key's role: `read` or `read_write` | Branches; bucket keys |
| `scope` | Which variables an env command acted on: `{kind: "role", role}`, `{kind: "branch", branch}` or `{kind: "overview"}` (every role's) | `project env` commands; each variable |
| `variable{id, key, scope, source, isManagedBySystem, updatedAt}`, `variables` | An environment variable: `id`, `key`, `scope`, `source`, `isManagedBySystem`, `updatedAt`. In the `project variable` commands, a variable in a group: `key`, `isManagedBySystem`, `createdAt`, `updatedAt`; `project variable list` adds where each key comes from, `source`, with the `variableGroup` or `service` (`id`, and `name` when the service is on the branch) that holds it, and leaves out `createdAt` with `--branch`, where the API reports only when a key last changed. In `postgres create --service`, the variables that the next deploy sets on the Service: `key`. A value is never shown | `project env` commands, `project variable` commands, `postgres create --service` |
| `file{path, count}` | The dotenv file the variables came from: `path`, `count` | `project env add`, `update` and `project variable add`, `update` with `--file` |
| `variableGroup{id, name, builtIn, rule, branches, createdAt, updatedAt}` | A variable group: a set of variables that every branch receiving the group gets. A branch that a rule matches can receive another group, one with an `equals` rule or a longer prefix. A built-in group has no `rule` or times. Where a command knows only the group's name, or its id and name, it has only those. On a branch, the group the branch receives: `id`, `name` | `project variable` commands; `branch list` items |
| `builtIn` | Whether a variable group is one every project has: `production` or `preview` | Variable groups |
| `rule{type, value}` | Which branches a custom variable group matches by git name: `type` (`equals` or `startsWith`, the Management API's set) and `value` | Variable groups |
| `branches` | The branches that receive a variable group's variables now, each `{id}` | Variable groups |
| `service` | A service: `id`, `name`. In `postgres create --service`, the Service that reads the database URL: `name`, its key in `prisma.config.ts` | Every `service` command; `postgres create --service` |
| `version` | A version of a service (the Management API calls it a deployment): `id`, `status`, `url`, `createdAt`, `live` | `service version` commands |
| `live` | Whether a version is the live one | Versions |
| `liveVersion` | The version a service serves | `service list`, `service show` |
| `previousLiveVersion` | The version a rollback replaced | `service version rollback` |
| `recentVersions` | A service's newest versions | `service show` |
| `liveUrl` | The address a service serves on | `service list`, `show`, `open`, `create`, `version promote`, `version rollback`, `domain wait` |
| `opened` | Whether the command opened the address in a browser | `service open` |
| `versionsDeleted` | How many versions a service deletion removed with it | `service delete` |
| `domain{id, hostname, service, status, state, conditions, firstUnmetCondition, failureReason, dnsDetail, certExpiresAt, ownershipExpiresAt, heldBy, setupUrl, createdAt, updatedAt, dnsRecords}` | A custom hostname of a service: `id`, `hostname`, `service`, `status` (`pending` or `active`), `state` (what the hostname is doing now), `conditions` (each `met`, `unmet` or `unknown`), `firstUnmetCondition`, `failureReason`, `dnsDetail`, `certExpiresAt`, `ownershipExpiresAt`, `heldBy`, `setupUrl`, `createdAt`, `updatedAt`, `dnsRecords` | `service domain` commands |
| `dnsRecords{condition, type, name, value, ttl}` | DNS records still to publish: `condition`, `type`, `name`, `value`, `ttl` | Domains |
| `heldBy{workspace, project, service, message}` | Who holds a hostname another service has: `workspace`, `project`, `service`, and the platform's `message` | Domains |
| `waitedMs` | How long the command waited, in milliseconds | `service domain wait` |
| `database` | A Postgres database: `id`, `name`, `branch`, `region`, `status`, `isDefault`, `createdAt`. In `postgres create --service`, where the database does not exist yet: `name` and `address` | `postgres` commands |
| `target` | What `postgres create` created: `platform` (a database on the platform) or `config` (an entry in `prisma.config.ts`, from which the next deploy creates the database) | `postgres create` |
| `address` | The address of the database in the app, `<app>.<id>`, as `prisma deploy` prints it | `postgres create --service` |
| `migrate` | The migration command that runs on every deploy. Left out when there is none, or when code in `prisma.config.ts` works it out | `postgres create --service` |
| `filesWritten` | The files the command created or changed, the package manager's included, each as a path from the current folder. Empty when it changed nothing | `postgres create --service` |
| `packagesInstalled{status, devDeps}` | The packages the command added to `package.json`: `status` (`installed`) and `devDeps`, each as `name@version`. Left out when it added none | `postgres create --service` |
| `isDefault` | Whether a database is its project's default | Databases |
| `connection`, `connections` | A database connection: `id`, `name`, `createdAt` | `postgres` commands |
| `connectionString` | A Prisma Postgres database's credentials, as the URL a client connects with: through the connection pooler when the API gives a pooled URL. Shown once | `postgres create` without `--service`, `pitr restore`, `connection create`, `connection rotate` |
| `directConnectionString` | The same credentials as a URL that skips the connection pooler, for tools that need their own session such as `pg_dump` and `pg_restore`. Left out when the API gives no separate direct URL. Shown once | `postgres create` without `--service`, `pitr restore`, `connection create`, `connection rotate` |
| `restoredFrom{database{id}, backup{id}}`, `restoredFrom{database{id, name}, targetTime}` | What a restore read: the database and backup (`postgres backup restore`), or the database and the time, in UTC, its data was restored as of (`postgres pitr restore`) | `postgres backup restore`, `postgres pitr restore` |
| `backupType`, `size` | A backup's kind (the Management API's set) and its size in bytes | `postgres backup list` items |
| `retentionDays` | How many days backups are kept | `postgres backup list` |
| `pointInTimeRecovery{availableOnPlan, window{oldest, newest}}` | Point-in-time recovery: whether the plan includes it, and the oldest and newest times the database's data can be restored to into a new database. `window` is left out until the first backup completes, or when the database does not support it. In `pitr show`, `availableOnPlan` is left out when the API does not report it | `postgres backup list`, `postgres pitr show` |
| `period{start, end}`, `metrics{operations{used, unit}, storage{used, unit}}`, `generatedAt` | A usage report's window (`start`, `end`), its measurements (`operations` and `storage`, each `used` and `unit`) and when it was made | `postgres usage` |
| `bucket` | A bucket: `id`, `name`, `status`, `branch`, `createdAt` | `bucket` commands |
| `key{id, name, role, valueHint, createdAt}` | A bucket access key: `id`, `name`, `role`, `valueHint`, `createdAt` | `bucket key` commands |
| `accessKeyId`, `secretAccessKey`, `endpoint` | A new key's credentials: the S3 access key id, its secret (shown once), and the S3 API endpoint they sign against. Flat, beside `key`, under the S3 names a user sets as environment variables | `bucket key create` |
| `build` | A build: `id`, `state`, `trigger`, `branch`, `commitSha`, `createdAt`, `failingStep`, `errorMessage` | `build` commands |
| `state` | A build's state, or a domain's: the Management API's name and set. A skill directory's state: `synced`, `stale`, `absent` or `unmanaged` | Builds, domains, `skills list` targets |
| `trigger` | What started a build: the Management API's `source` | Builds |
| `commitSha`, `failingStep` | The commit a build built, and the step it failed at | Builds |
| `errorMessage` | The platform's explanation of a build's failure, for people. Not promised | Builds |
| `job{name, url, conclusion}` | The CI job a build log came from: `name`, `url`, `conclusion` | `build logs` |
| `lines`, `errorLines`, `truncated` | A build log's lines, the lines the job marked as errors, and whether earlier lines are left out | `build logs` |
| `changed` | `false` when the command found the state it was asked for already in place, and changed nothing: a service or hostname that existed, a version already running, stopped or live; on `link`, whether the command wrote or removed it. In `postgres create --service`, `false` when `prisma.config.ts` already had the database | `postgres create --service`; `service create`, `domain add`, `version start`, `stop`, `promote`, `rollback`; `link` |
| `outcome` | How something ended, or what a check found, as a named value. Each command's schema lists its values: `init`'s steps (such as `added`, `exists`, `skipped`), the run report (`succeeded` or `failed`), and a check's finding (ADR 0008) | `init`; Composer's deploy report |
| `reason` | Why a step was skipped: `governing-config` or `workspace-member` | `init` steps |
| `source` | Where something came from. Its values depend on where it appears, and each schema lists them: a credential's (`stored` or `environment`, in `auth whoami`), a variable's class (the Management API's), a variable's in `project variable list` (`group`, `override` or `service`), a transfer recipient's (`workspace-session` or `recipient-token`). The compounds `projectSource`, `targetNameSource` and `suggestedProjectNameSource` say where `project show` found a project or a name | `auth whoami`, variables, `project transfer`, `project show` |
| `status` | A resource's state: a string the Management API owns, unless the command's schema closes it | Resources |
| `client{cliVersion, runtime{name, version}, platform, arch}` | The client the feedback was sent from: `cliVersion`, `runtime{name, version}`, `platform`, `arch` | `feedback` |
| `id`, `email` | The feedback's id, and the email given with it | `feedback` |
| `postinstall{outcome, reason, script, dependency}`, `config{outcome, agents}`, `skillsSync{outcome, reason, sync}` | `init`'s steps: the postinstall hook (`outcome`, `reason`, `script`, `dependency`), the config scaffold (`outcome`, `agents`), the skills sync (`outcome`, `reason`, `sync`). Not `skills`, which is a skills report's list | `init` |
| `projectRoot`, `agents`, `packages{package, version, conflictingVersions}`, `skills`, `checkDisabled`, `upToDate` | A skills report: the project root, the agents covered, the installed packages (`package`, `version`, `conflictingVersions`), the skills, whether the install-time check is off, and whether every copy is current | `skills sync`, `skills list` |
| `synced{skill, library, version, dirs}`, `pruned`, `refused`, `orphaned` | Skills a sync wrote, removed, left alone (unmanaged), or that nothing wants any more: each `skill`, `library`, `version` where known, `dirs` | `skills sync`, `skills list` |
| `targets{dir, syncedVersion, state}` | A skill's copy in each agent's directory: `dir`, `syncedVersion`, `state` | `skills list` |
| `createdAt`, `updatedAt` | ISO 8601 times | Resources |
| `enabled`, `reason`, `installationIdStored` | Whether telemetry is on; why, one of `ci`, `env-opt-out`, `stored-opt-out`, `stored-opt-in`, `default-on` (a closed set); and whether an installation ID is stored | `telemetry status` |
| `enableTelemetry` | The telemetry preference the command stored | `telemetry enable`, `telemetry disable` |
| `configPath` | The user-level config file that stores the telemetry preference | `telemetry` commands |

### Composer's results

Names in the results of Composer's commands (`deploy`, `deploy list`, `dev url`, `dev stop`, `emulator list`) and its run report, the file `deploy --report` writes for a program to read (schema `@prisma/composer-cli/cli/run-report.schema.json`). Composer calls what `deploy` prints the deploy report.

| Name | Meaning | Where |
| --- | --- | --- |
| `app` | The app: `name`, its root module's name or `--name` | `deploy`, `dev stop`, the run report |
| `environment` | A place the app runs, such as `production`, `pr-42`, or `dev` on a developer's machine; the one the command acted on, after the default. Distinct from `branch`: on Prisma Cloud a deploy resolves an environment to a branch, and under `prisma dev` there is no branch | `deploy`, `dev stop`, the run report |
| `nodes` | The app's nodes | `deploy`, `deploy list`, the run report |
| `address` | A node's address: its path from the app name, joined by dots, such as `shop.catalog.database` | Every Composer command |
| `kind` | On a node: what it is, such as `project`, `service`, `database`, `bucket` or `module`. On an entity: what it became, such as `compute-service`, `postgres-database`, `public-url` or `bucket`. Open sets the target names | Nodes, entities |
| `entities` | What a node became on the platform: `kind`, `id`, and `url` and `details` (a map of strings) when there are any. `[]` for a node with nothing on the platform | `deploy`, `deploy list`, the run report |
| `url` | Where a node answers, whatever its kind. For a database, its `postgres://…` address: a local database's (from `prisma dev`) may hold credentials, and it is still this `url`, not `connectionString`, which is a Prisma Postgres database's credentials on the platform. For a bucket, one value: the bucket's address, made of the S3 endpoint followed by `/<bucket>`; it is not `bucket key create`'s `endpoint`, which is the S3 API endpoint alone | Entities, `dev url` |
| `status` | A node's or instance's running state, as the emulator reports it | `dev url`, `emulator list` instances |
| `runs` | What a service runs under `dev`: `artifact` or `dev-server` | `dev url` |
| `stopped` | The nodes the command stopped | `dev stop` |
| `emulators`, `running`, `instances`, `labels`, `id` | The local emulators, whether each runs, the instances it holds, their labels, and an emulator's or instance's id | `emulator list` |
| `durationMs` | How long the command took, in milliseconds | `deploy` |
| `version` | The run report's format version, the field readers dispatch on. Distinct from a service's `version{id}` in this repository's results. The report keeps `version`, not the engine's `formatVersion`, because readers of formats 1 and 2 already dispatch on it, so it cannot be renamed | The run report |
| `outcome`, `failure` | `succeeded` or `failed`; the diagnostic that failed it, in the engine's shape | The run report |

### The ORM's results

Names in the results of the ORM's commands (`contract`, `db`, `migration` and `orm init`), contributed by `@prisma/orm-toolchain`. The ORM owns these names. They match the result schemas of prisma/orm#31446, which the ORM exports as `@prisma/orm-toolchain/cli/<command path, joined by hyphens>-output.schema.json`, such as `migration-ref-policy-set-output.schema.json`. The first ORM release published after prisma/orm#31446 merged on 2026-12-16 is the first to ship them. The unit tests here check only this repository's names, above.

| Name | Meaning | Where |
| --- | --- | --- |
| `spaces{spaceId, …}` | One entry per contract space, holding that space's part of the result | `migration status`, `migration list`, `migration graph`, `db sign`, `db verify` |
| `spaceId` | A contract space; also in a diagnostic's `meta`. Flat, not `space{id}`: a contract space appears only as its id | Every command that reports per space |
| `migrations` | Migrations: in each space (`migration status`, `migration list`, `migration graph`), or those `db migrate` ran or would run | `migration status`, `migration list`, `migration graph`, `db migrate` |
| `migration` | The one migration `migration show` shows | `migration show` |
| `dirName`, `migrationHash` | A migration's folder name, not a path, and its hash | `migration status`, `migration list`, `migration graph`, `migration log`, `migration show`, `db migrate`; `dirName` also in `migration plan`'s `emittedExtensionMigrations` |
| `from`, `to` | Two meanings. The storage hashes a migration or plan goes from and to; `from` is absent for a baseline. Also a renamed file's old and new path in `filesRenamed`, and a `status` event's old and new state | `migration status`, `migration list`, `migration graph`, `migration log`, `migration show`, `migration new`, `migration plan`, `db init`, `db update`, `db migrate`, `orm init`, stream events |
| `providedInvariants` | The invariants a migration provides | `migration status`, `migration list`, `db migrate` |
| `operationCount`, `operationsExecuted` | How many operations a migration holds, and how many ran | `migration status`, `migration list`, `migration log`, `db migrate` |
| `createdAt`, `appliedAt` | When a migration was created, and applied | `migration status`, `migration list`, `migration show`, `migration log` |
| `records` | The log's records | `migration log` |
| `origin` | Where a space's status starts: `signed` (the database's signature), `unsigned` or `signature-not-in-graph` | `migration status` |
| `state` | Where a space stands against `targetContract`: `up-to-date`, `pending` or `no-path` | `migration status` |
| `currentContract`, `targetContract` | The contract the space is at, when known, and the one it is moving to | `migration status` |
| `status` | Two meanings. A migration's state: `applied` or `pending`, absent when the migration is on neither side of the path (`migration status`). Whether packages were installed: `installed` or `skipped` (`orm init`'s `packagesInstalled`) | `migration status`, `orm init` |
| `policiesUnreadable{code, databaseConfigLocation}` | Present when the database was read but its policies could not be. `code` is the code of the error the read failed with, an open set; `databaseConfigLocation` says where the database keeps its policies, as text for people | `migration status` |
| `policyDifferences{setting, declared, inForce}`, `databasePoliciesUpdated{setting, declared, inForce}` | Policies whose declared value differs from the one in force; and the policies a run updated in the database | `migration status`; `db init`, `db update`, `db migrate` |
| `target{familyId, id}` | The database target | `contract infer`, `contract print`, `db init`, `db update`, `db schema`, `db verify` |
| `ref{name, hash, invariants, policies}` | A ref; `policies` when it has any. Commands that report only the name give `ref{name}` | `migration ref` commands, `db migrate` |
| `refs` | An array of refs (`migration ref list`), or of ref names on a migration or contract | `migration ref list`, `migration status`, `migration list`, `migration graph` |
| `advancedRef{name, hash}` | The ref a run moved, or under `--dry-run` would move | `db init`, `db update`, `db migrate` |
| `advancedRefs{spaceId, name, hash}` | The refs a command moved, one per space | `db sign` |
| `policies{change, dataProtection{dataLoss, accessWidening}}` | A ref's policies; each undeclared one left out. In `migration status`, the database's, with an unrecorded one at its default | `migration ref` commands, `migration status` |
| `invariants`, `added`, `deleted` | The invariants a ref requires after the command, and those the command added or deleted | `migration ref invariant add`, `migration ref invariant delete` |
| `addedInvariants` | The invariants a ref took from the ref it was pointed at; empty when the contract was not given as a ref | `migration ref set` |
| `changes{setting, before, after, effect}` | Policy changes; `effect` is `tightens`, `loosens` or `unchanged` | `migration ref policy set`, `migration ref policy delete` |
| `mode` | `plan` (`--dry-run`: nothing applied) or `apply`; in `db verify`, `full`, `signature-only` or `schema-only` | `db init`, `db update`, `db migrate`, `db verify` |
| `outcome` | `db verify`: `match`, `signature-mismatch`, `schema-drift`. `migration check`: `passed`, `failed`. Each `db sign` space: an open set, today `created`, `updated` or `unchanged`. Each of `orm init`'s `requiredPeers`: `already-listed`, `installed`, `left-at-another-version`, `to-install` | `db verify`, `migration check`, `db sign`, `orm init` |
| `schemaVerification`, `strict`, `issues`, `warnings`, `unclaimed`, `missingCodecs`, `codecCoverageSkipped` | Whether the schema was verified (`performed` or `skipped`), the strict setting, each space's issues and warnings, what no space claims, codecs missing, and whether codec coverage was skipped | `db verify` |
| `path`, `expected`, `actual`, `dependsOn`, `explanation{cause, notProvided}` | A schema issue: where (an array of names), what was expected and found, what it depends on, and why | `db verify` |
| `signature{storageHash, profileHash}` | A database's signature after a run, or as `db verify` found it; `profileHash` when present. In `db verify` both fields may be absent, and `signature` is absent under `--schema-only` or when the database has none | `db init`, `db update`, `db migrate` (and each of `perSpace`), `db verify` |
| `removedSignatures{spaceId, storageHash}`, `signaturesNotRemoved{spaceId, storageHash, reason}` | Signatures of contract spaces the project no longer has: those the run removed, and those it was to remove and did not | `db init`, `db update`, `db migrate`, `db sign` |
| `signaturesToRemove{spaceId, storageHash}`, `leftoverSignatures{spaceId, storageHash}` | The same signatures before they are removed: what a run would remove, under `--dry-run`; and what `db verify` found | `db init`, `db update`, `db migrate`; `db verify` |
| `contract{storageHash, profileHash, executionHash}`, `previous{storageHash, profileHash}` | A contract's hashes; `executionHash` from `contract emit` only. `previous` is the signature `db sign` replaced | `contract emit`, `db sign`, `db verify` |
| `operations{id, label, operationClass}` | Operations; `label` is text for people, not promised; `operationClass` is an open set | `db init`, `db update`, `db migrate` (in `perSpace`), `migration plan`, `migration show` |
| `preview{statements{body, language}}` | The statements a plan runs; `language` is the database family's own name | `db init`, `db update`, `migration plan`, `migration show` |
| `execution{operationsPlanned, operationsExecuted}` | What a run did | `db init`, `db update` |
| `perSpace{spaceId, kind, operations, signature}` | Each space's part of a run; `kind` is `app` or `extension`, an open set | `db init`, `db update`, `db migrate` |
| `pathDecision{from, to, alternativeCount, ref, requiredInvariants, satisfiedInvariants, selectedPath}` | How the migration path was chosen; `from` absent from a baseline | `db migrate` |
| `appliedStatements{operationIndexes, statement}` | The statements given to the plan. `statement` has `kind`, and as the kind needs `entity`, `coordinate`, `fromCoordinate`, `toCoordinate` or `subject` | `db update`, `migration plan` |
| `coordinate`, `fromCoordinate`, `toCoordinate` | A place in the contract: `namespaceId`, `model`, `field`, `enum`, `member`, `valueObject`, as many as it needs | `db update`, `migration plan` |
| `temporaryValues{field, value}` | Values used to fill a column for the change | `db update`, `migration plan` |
| `dataLoss`, `accessChanges` | Changes that need consent: `operationIndex`, `subject{kind, …coordinate, name}`, `argument` (the subject as `--delete` or `--allow` takes it), `answered`, `answeredBy{verb, argument}` (`verb` is `allow` or `delete`), `loss` (an open set: `drop`, `typeChange`), `removedNamespace` | `db update` |
| `permitted`, `removedNamespaces{namespaceId, answeredBy{verb, argument}}`, `addedNamespaces` | The kinds of change the run was allowed to make (`dataLoss`, `accessWidening`); the namespaces removed, each with `answeredBy` (`verb` is `delete`) when consent was given; and the namespaces added, by name | `db update` |
| `changedStorageEntities{plane, namespaceId, entityKind, entityName}` | What changed in storage; `plane` is `domain` or `storage` | `db update`, `migration plan` |
| `noOp`, `path`, `baselinePath`, `baselineOperations`, `placeholderPaths`, `fromDefaulted` | What `migration plan` wrote. `noOp` is `true` when the plan starts and ends at the same contract, so nothing was written. `path`, `baselinePath` and `placeholderPaths` are the migration's folder, the baseline's, and those with unfilled placeholders, as paths from the working directory; `baselineOperations` are the baseline's operations. `fromDefaulted` is `true` when no `--from` was given and there was no `db` ref, so the plan starts from an empty contract. `migration new` gives `path` too | `migration plan`, `migration new` |
| `emittedExtensionMigrations{spaceId, dirName}` | The extension spaces' migrations a plan wrote beside the application's | `migration plan` |
| `dbRefOutsideGraph` | `true` when the `db` ref points at a contract that no migration ends at, this plan's included; absent otherwise | `migration plan` |
| `files{json, dts}`, `pinnedFiles{spaceId, path}` | The contract files written, and the pinned files | `contract emit` |
| `removedSpaceFolders{spaceId, path}` | Folders under the migrations directory removed because no configured extension has their contract space any more | `contract emit`, `migration plan` |
| `rewrittenSnapshot{path, previousProfileHash, profileHash}` | A snapshot the command rewrote | `contract emit` |
| `psl` | `path` or `text` of the schema | `contract infer`, `contract print` |
| `sourcePaths`, `sourceSettings{defaultControlPolicy}`, `formatted`, `paths` | The files the contract came from (`contract print`), its settings, whether it was formatted, and the paths formatted | `contract print`, `contract format` |
| `schema` | The database's schema, as the database family's own tree. Not promised | `db schema` |
| `targetPackage{name, shortName}`, `authoring`, `schemaPath` | The target package, how the contract is written (`psl`, `typescript` or `prisma7`), and the schema file | `orm init` |
| `filesWritten`, `filesDeleted`, `filesRenamed{from, to}` | Files `orm init` changed | `orm init` |
| `packagesInstalled{status, deps, devDeps, requiredPeers}` | Packages installed; `requiredPeers` with `name`, `version`, `outcome` | `orm init` |
| `contractEmitted` | Whether the contract was emitted | `orm init` |
| `prisma7{schemaPath, configRenamedTo, scriptsRewritten, packagesMoved}` | What `orm init` changed in a Prisma 7 project | `orm init` |
| `contracts{storageHash, refs}`, `dot` | The migration graph's contracts, and the graph in DOT | `migration graph` |

## Data lines

Data lines are not JSON, but scripts read them, so their conventions are listed here too; the rules are in [output conventions](../product/output-conventions.md#data-lines). Fields are separated by a tab. In each field the engine writes a backslash as `\\`, a tab as `\t`, a newline as `\n` and a carriage return as `\r`, and an absent value as an empty field.
