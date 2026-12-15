# Slice 3 audit: this repository's commands against ADR 0008's rules for results

Read from the source at `4ad7a2c6` (branch `pippi-32/data-lines-as-fields`, after 3a). The fields are what each command's `json()` presentation returns. The rule numbers are ADR 0008's "Rules for every result":

1. a result is an object;
2. it holds data, not sentences, and does not repeat its input;
3. one concept has one name;
4. a field holds one kind of value;
5. no `null`;
6. a fixed set of values is a documented set of strings;
7. one command has one result type;
8. findings go in `diagnostics`.

## Which commands are counted

The brief says 59 own commands plus 3 telemetry commands. The mounted tree has 63 commands that this repository defines, so the table lists 66. The four commands the brief probably did not count:

- `deploy` (the shell's chooser, which runs Composer's deploy or deploys one Service);
- `studio`;
- `skills sync` and `skills list` (they mount from the shell's own skills family).

`deploy`'s result is Composer's (slice 5). Only the events the shell adds are in this audit.

## Findings across all commands

These apply to many rows. The table below refers to them by letter.

- **A. The list shape.** Every list has `{context, items[{name, id, status}], count}` and, beside it, a second full array of the same resources: `databases`, `connections`, `backups`, `buckets`, `keys`, `variables`.
  - `status` is `null` for every item in 5 of the 8 lists (rule 5).
  - In `postgres list` and `project env list`, `status` holds `"default"`, which means something else: the default database, or a system-managed variable (rule 4).
  - `context` values are display names, such as `context.workspace` = the workspace's name. Rule 3: elsewhere, `workspace` is an object with `id` and `name`.
  - **Proposal:** keep the list pattern, as the spec says. Each `items[]` entry carries the resource's full fields: `name`, `id`, and the rest of the resource, without `status: null`. Drop the duplicate full arrays. `context` names its subjects as objects, for example `context.workspace: {id, name}` and `context.project: {id, name}`. create-prisma reads only `items[].id`, `items[].name`, `items[].workspaceId`, `items[].workspaceName` and `items[].current`, so this keeps it working.
- **B. `null` for absent values (rule 5).** This happens nearly everywhere: optional API fields are copied through as `null`. Examples: `region`, `branchId`, `createdAt`, `liveUrl`, `user.email`, `expiresAt`, `previousWorkspaceId`, `retentionDays`, `job.conclusion`. Feedback's `id` and `email` too.
  - **Proposal:** leave absent fields out.
  - Where a reader needs to know why a value is absent, add a field with named values. Example: `postgres usage` `metrics.operations.used` is null when the API did not report it. Propose leaving `used` out and adding `reported: false`.
- **C. Project context as flat fields (rule 3).** `projectId` + `projectName` sit at the top of `postgres *`, `bucket *`, `branch list`, `build list` and `service *`. `project {id, name, ...}` is used by `project *`, `git *` and `service domain *`, and inside `verboseContext`. The service results use `projectId` without a name.
  - **Proposal:** use `project: {id, name}` everywhere. `--verbose` keeps adding `verboseContext` (rule 7 allows a flag to add fields). Rename it `resolution`, and drop its repeated `workspace` and `project`.
- **D. Free-text API statuses (rule 6).** These are typed `string`:
  - `database.status`, `bucket.status`, `backup.status`, `backupType`;
  - `version.status`, `build.state`, `job.conclusion`.
  - **Proposal:** declare each as an open set (a string with no `enum`, listing the known values in its description). The API owns them and adds values.
  - Sets the CLI owns are already closed unions: domain `state`/`status`/`conditions`, `role`, `source`, `outcome`. Those become `enum`s in 3c.
- **E. Sentences in results (rule 2).**
  - `service domain *`: `domain.failureReason`, `domain.dnsDetail` and `domain.heldBy.message` are the API's prose.
  - `project env list`: `items[].name` is `"KEY (source)"`.
  - `auth whoami` and the `project` resolution carry no prose.
  - **Proposal:** move the prose to the human output, or to a diagnostic's `why` when it explains a failure. Keep the data the prose describes as fields: the failing condition is already `firstUnmetCondition`, and the holder is `heldBy.*Id`. `items[].name` becomes `key`, with `source` as its own field.
- **F. Data only in events.** Under engine 0.11.0 a result command prints one envelope, so events these commands report are dropped from `--json`. The affected commands:
  - `service version promote` and `rollback` (the live URL from the `endpoint` event; a failed promotion as a `message`);
  - `service version start` and `stop` (the status transitions);
  - `service delete` (versions stopped and deleted);
  - `service domain wait` (`domainId`, the state history, and the elapsed time);
  - `deploy` (start command, build output kind, build steps and setting notes; see its row).
  - **Proposal:** move each into the result, as the row says. Warning `message` events become `diagnostics` (rule 8).
- **G. Idempotent outcomes under different names (rule 3).** Four spellings of one idea: `existing: boolean` (service create, domain add), `action: "created" | "linked"` (project create/link), `alreadyInState: boolean` (version start/stop) and `deleted: true` (constant, in three deletes).
  - **Proposal:** keep `existing` and `alreadyInState` as booleans. They are data a script branches on, and renaming them gains little. Drop the constant `deleted: true`, because a delete's exit code is its result. Settle one name in `output-names.md`.
- **H. Delete results take three shapes (rule 3).** `{bucket: {id}}`, `{key: {id}}`, `{connection: {id}}`, `{service, versionId, deleted}`, `{hostname, deleted, ...target}` and full summaries (`postgres delete`, `project delete`).
  - **Proposal:** a delete reports the resource it deleted as `<resource>: {id, name}`, plus its parent context. Nothing else.
- **I. Declared exit codes.** None of these commands declares any.
  - **Candidates, where a script acts differently:**
    - `service domain wait`: timed out (`SERVICE.DOMAIN_VERIFICATION_TIMEOUT`, retry later) versus cannot become active (a fix is needed);
    - `auth whoami` when signed out (today `ok` with `authenticated: false`; keep exit 0, because create-prisma branches on the field);
    - `skills list` when not up to date (a check command: `outcome`, plus a declared code).
  - **Proposal:** declare only these three. Every other failure stays exit 2.

## Commands

Readers marked "create-prisma" are those its source reads today: `src/tasks/composer/auth.ts` and `projects.ts`. create-prisma runs `orm init` and `init --yes --skills=…` but reads no result fields from them. It runs `auth login` and reads nothing; it calls `auth whoami` afterwards.

| Command | Result today | Rules broken | Proposed change | Readers | Only in events |
| --- | --- | --- | --- | --- | --- |
| `auth login` | `workspace{id, name\|null}`, `user{id,email,name}\|null`, `environmentCredentialInForce` | 5 | Leave out `name`, `user` and its fields when absent | create-prisma runs it, reads nothing | `endpoint` (promised), steps |
| `auth logout` | `endedCount`, `workspaceIds[]` | none | none | — | — |
| `auth whoami` | `authenticated`, `verified`, `workspace{id,name\|null}\|null`, `user{…}\|null`, `source\|null`, `expiresAt\|null` | 5 | Leave out absent fields. Signed out: `authenticated: false`, no `workspace` or `source` | **create-prisma**: `authenticated`, `workspace{id,name}`, `source`. Its schema has `NullOr`, so leaving fields out needs slice 6 to accept them as missing. Keep the names | — |
| `auth workspace list` | `context{scope:"local-sessions", environmentCredentialInForce, currentWorkspaceId\|null}`, `items[{workspaceId, workspaceName\|null, user\|null, current, expiresAt\|null}]`, `count` | 3 (flat `workspaceId`/`workspaceName` against `workspace{id,name}` elsewhere), 5 | Leave out nulls. A rename to `items[].workspace{id,name}` gains create-prisma nothing, so keep the names (spec decision 3) and record the exception in `output-names.md` | **create-prisma**: `items[].workspaceId`, `workspaceName`, `current` | — |
| `auth workspace use` | `workspace{id,name\|null}`, `user`, `previousWorkspaceId\|null` | 5; 3 (`previousWorkspaceId` against `previousWorkspace{…}` in the unused `types/auth.ts`) | `previousWorkspace: {id, name}`, left out when there was none | **create-prisma**: `workspace{id,name}` | — |
| `auth workspace logout` | `workspace`, `user`, `wasSelected` | 5; 3 (`wasSelected` against `current` in `workspace list`) | `wasCurrent` | — | — |
| `project list` | A: `context{workspace: name}`, `items[{name,id,status:null}]`, `count`, `localBinding{status}\|null` | 3, 5 | A. `context.workspace{id,name}`; `items[]` gain `region`; `localBinding` is always present (it is computed) | **create-prisma**: `items[].id`, `name` | — |
| `project show` | Bound: `workspace`, `project{id,name,url?,defaultRegion?}`, `resolution{projectSource,…}`. Unbound: also `project: null`, `localBinding`, `suggestedProjectName(Source)`, `candidates[]`, `recoveryCommands[]` | 5 (`project: null`); 7 (two shapes, told apart by `project === null`); 2 (`recoveryCommands` repeats next actions); 3 (`defaultRegion` against `region`) | One type: `linked: boolean` (or `localBinding.status`), `project` left out when unbound, `suggestion{…}` present only when unbound. Drop `recoveryCommands` (they are `nextActions`). `defaultRegion` becomes `region` | **create-prisma**: `workspace{id,name}`, `project{id,name}\|null`. Leaving out `project` needs slice 6 | — |
| `project create` | `workspace`, `project`, `directory`, `localPin{path, written:true}`, `action:"created"` | 2 (`written: true` constant; `directory` repeats cwd); G | Drop `localPin.written` and `directory`; keep `action` | — | — |
| `project link` | Same as create, with `action:"linked"` | as create | as create | — | — |
| `project rename` | `workspace`, `project`, `previousName` | none (3 at most: `previousName`) | none | — | — |
| `project delete` | `workspace`, `project`, `localPin{cleared}` | H | `project{id,name}`, `localPin.cleared` | — | — |
| `project transfer` | `workspace`, `project`, `recipient{workspaceId\|null, workspaceName\|null, source}`, `localPin{action}` | 3 (recipient's flat workspace fields), 5 | `recipient{workspace{id,name}, source}`, leaving out what is unknown | — | — |
| `project env add` | Without `--file`: `{projectId, scope, variable}`. With `--file`: `{projectId, scope, variables[], file{path,count}}` | 7 (`--file` swaps the result type); C | One type: `variables[]` always (one entry without `--file`), plus `file` only with `--file` | — | — |
| `project env update` | as add | 7, C | as add | — | — |
| `project env list` | `projectId`, `scope`, `target{source, envMap, branch…?}`, A with `context.target` = a display label, `items[].name` = `"KEY (source)"`, `items[].status` = `"default"\|null` for system-managed, `variables[]` | 2, 4, 5, A, C | `items[]` carry the variable: `key`, `id`, `source`, `isManagedBySystem`, `updatedAt`. `context.target` becomes the `target` object. Drop `variables[]` | — | — |
| `project env delete` | `projectId`, `scope`, `key` | C | `project{id,name}`, `variable{key}` | — | — |
| `postgres list` | A, plus `projectId`, `branchName\|null`, `databases[]` (`region`, `branchId`, `branchName`, `status`, `isDefault`, `createdAt` all `\|null`) | 3, 4 (`status:"default"`), 5, 6 (D), A, C | A; `items[]` carry the database; `isDefault` stays a field; `branch{name}` | — | — |
| `postgres show` | `projectId`, `projectName`, `database{…}`, `connections[]` | 5, C, D | Leave out nulls; `project{id,name}` | — | — |
| `postgres create` | `projectId`, `projectName`, `database`, `connection{id,name,databaseId,createdAt\|null}`, `connectionString` | 5, C | as show | — | — |
| `postgres usage` | `projectId`, `projectName`, `database`, `period{start\|null,end\|null}`, `metrics{operations,storage}{used\|null,unit\|null}`, `generatedAt\|null` | 5, C | Leave out unreported values, adding `reported: false` per metric (B) | — | — |
| `postgres delete` | `projectId`, `projectName`, `database{…}` | H, C | `project`, `database{id,name}` | — | — |
| `postgres backup list` | A, plus `projectId`, `database`, `backups[{id, backupType, status, size\|null, createdAt}]`, `retentionDays\|null`, `hasMore` | 5, A (`items[].name` repeats the id), D | `items[]` carry the backup, without `name` | — | — |
| `postgres backup restore` | `projectId`, `projectName`, `database`, `source{databaseId, backupId}` | C; 3 (`source` here means the backup restored from, while `source` elsewhere is "where a value came from") | `restoredFrom{database{id}, backup{id}}` | — | — |
| `postgres connection list` | A, plus `projectId`, `database`, `connections[]` | 5, A, C | A | — | — |
| `postgres connection create` | `projectId`, `projectName`, `database`, `connection`, `connectionString` | 5, C | `project{…}` | — | — |
| `postgres connection rotate` | `connection`, `database{id,name}\|null`, `connectionString` | 5; 3 (no project context, unlike create) | `database` left out when unknown | — | — |
| `postgres connection delete` | `{connection:{id}}` | H | `connection{id}` plus `database{id}` | — | — |
| `bucket list` | A (`items[].status` = the bucket's status), plus `projectId`, `branchName\|null`, `buckets[]` | 5, A, C, D | A | — | — |
| `bucket create` | `projectId`, `projectName`, `bucket{id,name,status,branchId\|null,createdAt}` | 5, C, D | `project{…}` | — | — |
| `bucket delete` | `{bucket:{id}}` | H | `bucket{id}` | — | — |
| `bucket key list` | A (`context.bucket` = the bucket's id), plus `bucketId`, `keys[]` | 3 (`bucketId` and `context.bucket` against `bucket{…}`), A | `bucket{id}`; A | — | — |
| `bucket key create` | `bucketId`, `key{…}`, `secretAccessKey`, `accessKeyId`, `endpoint`, `bucketName` | 3 (`bucketId` + `bucketName` against `bucket{id,name}`) | `bucket{id,name}`, `key{…}`, `credentials{accessKeyId, secretAccessKey, endpoint}` | — | — |
| `bucket key delete` | `{key:{id}}` | H | `key{id}`, `bucket{id}` | — | — |
| `branch list` | `projectId`, `projectName`, `branches[{id,name,role,envMap}]` | C; 2 (`envMap` always equals `role`; `BranchKind = BranchRole`) | `project{…}`; drop `envMap` | — | — |
| `build list` | `projectId`, `projectName`, `builds[{id, state, source, branchName, commitSha, createdAt, failingStep\|null, errorMessage\|null}]`, `hasMore` | 5, C, D; 2 (`errorMessage` is prose) | `project{…}`; `branch{name}`; leave out absent fields | — | — |
| `build logs` | `buildId`, `job{name,url,conclusion\|null}`, `lines[]`, `truncated`, `errors[]` | 5; 3 (`buildId` against `build{id}`) | `build{id}`; leave out `conclusion` when unknown | — | — |
| `git connect` | `workspace`, `project`, `resolution`, `repositoryConnection{id\|null, repoId\|null, defaultBranch\|null, isPrivate\|null, installation{id\|null}, connectedAt\|null, updatedAt\|null, …}` | 5 | Leave out absent fields | — | `endpoint` (promised) |
| `git disconnect` | as connect | 5 | as connect | — | — |
| `service list` | `projectId`, `projectName`, `branch` (a name), `services[{id,name,region\|null,liveVersionId\|null,liveUrl\|null}]` | 5, C; 3 (`branch` string against `branch{name,kind}`) | `project{…}`, `branch{name}`; leave out nulls | — | — |
| `service logs` | Session command: result `{}`; log lines are `output` events | none (it streams by design) | none | — | (by design) |
| `service create` | `projectId`, `branch`, `service{…}`, `existing` | 5, C, G | as list | — | — |
| `service show` | `projectId`, `service{id,name}`, `liveVersion\|null`, `liveUrl\|null`, `recentVersions[]` | 5, C | Leave out `liveVersion` and `liveUrl` before the first promotion | — | — |
| `service open` | `projectId`, `service`, `url`, `opened` | C; 3 (`url` here is the live URL, called `liveUrl` elsewhere) | `liveUrl` | — | — |
| `service version list` | `projectId`, `service`, `versions[{id,status,url\|null,createdAt,live\|null}]` | 5, C, D | Leave out nulls | — | — |
| `service version show` | `service\|null`, `version{…}` | 5 | Leave out `service` when not resolved | — | — |
| `service version promote` | `service`, `version` | F | Add `liveUrl` from the `endpoint` event; a failed promotion becomes a diagnostic | — | `endpoint` live URL, statuses, `message` warn |
| `service version rollback` | `projectId`, `branch`, `service`, `version`, `previousLiveVersionId\|null` | 5, F, C | `previousLiveVersion{id}` left out when none; add `liveUrl` | — | as promote |
| `service version start` | `service`, `version`, `alreadyInState` | F (transitions; the final status is already in `version.status`) | none beyond F | — | statuses |
| `service version stop` | as start | as start | as start | — | as start |
| `service version delete` | `service`, `versionId`, `deleted:true` | H; 3 (`versionId` against `version{id}`) | `version{id}` | — | — |
| `service delete` | `projectId`, `branch`, `service`, `deleted:true` | H, F, C | Add `versionsDeleted` (count) | — | progress counts, status |
| `service domain add` | target (`workspace`, `project`, `branch{name,kind}`, `service`), `domain{…}`, `existing` | 2 (E), 5 (`serviceId`, `failureReason`, `dnsDetail`, `certExpiresAt`, `ownershipExpiresAt`, `heldBy`, `setupUrl`, `firstUnmetCondition`) | Leave out nulls; E | — | — |
| `service domain show` | target, `domain` | 2, 5 | as add | — | — |
| `service domain delete` | target, `hostname`, `deleted:true` | H | `domain{id, hostname}` | — | — |
| `service domain retry` | target, `domain` | 2, 5 | as add | — | — |
| `service domain wait` | target, `hostname`, `status`, `state:"active"` (constant), `liveUrl` | F; 2 (`state` is always `active`); I | `domain{id, hostname, status}`, `liveUrl`; declare the timeout exit code | — | `status` events with `domainId`, state history, elapsed |
| `deploy` | Composer's result (slice 5) | F (shell's part) | Shell part: `service{startCommand\|staticDir, from}`, `buildOutput{kind}`; setting notes become diagnostics | — | `step`, `output` (build log), `message` (start, build output, notes) |
| `init` | `postinstall{outcome, reason?, script\|null, dependency}`, `config{outcome, agents\|null}`, `skills{outcome, reason?, sync\|null}` | 5 | Leave out `script`, `agents` and `sync` when absent | create-prisma runs it, reads nothing | — |
| `skills sync` | `projectRoot`, `agents[]`, `packages[]`, `skills[]`, `synced[]`, `pruned[{…library\|null}]`, `refused[]`, `checkDisabled` | 5 (`pruned[].library`) | Leave out `library` when unknown | — | — |
| `skills list` | `projectRoot`, `agents[]`, `packages[]`, `skills[{…, targets[{dir, syncedVersion\|null, state}]}]`, `orphaned[]`, `checkDisabled`, `upToDate` | 5; I (a check) | `outcome: "up-to-date" \| "stale"` and a declared exit code; leave out nulls | — | — |
| `feedback` | `id\|null`, `email\|null`, `context{cliVersion, runtime{name,version}, platform, arch}` | 5; 2 (`context` repeats what the run already knows) | Leave out nulls | — | — |
| `studio` | Session command: result `{}` | none | none | — | `endpoint` (Studio URL; not promised) |
| `telemetry status` | `enabled`, `reason`, `configPath`, `installationIdStored` | none | none | — | — |
| `telemetry enable` | `enableTelemetry: true`, `configPath` | 3 (`enableTelemetry` against `enabled`) | `enabled` | — | — |
| `telemetry disable` | `enableTelemetry: false`, `configPath` | 3 | `enabled` | — | — |

`types/auth.ts`'s `AuthStateResult`, `AuthWorkspaceListResult`, `AuthWorkspaceUseResult` and `AuthWorkspaceLogoutResult` are not what any command returns. Only `auth/operations.ts` imports `AuthStateResult`. Delete the unused ones in 3b, so they are not taken for the published shapes.

## One name per concept

Each owner is the Management API SDK's resource (`/v1/<resource>`), unless the cell says otherwise.

| Concept | Names in use | Proposed name | Owner, and why |
| --- | --- | --- | --- |
| Workspace | `workspace{id,name}`; `context.workspace` (a name); `workspaceId`/`workspaceName` (workspace list, transfer recipient, `heldBy`); `currentWorkspaceId`; `previousWorkspaceId` | `workspace{id, name}`; a reference is `<role>Workspace{id, name}`, such as `previousWorkspace` | SDK `/v1/workspaces`. `auth workspace list` keeps its flat names for create-prisma (spec decision 3) |
| Project | `project{id,name,url?,defaultRegion?}`; `projectId` + `projectName`; `projectId` alone | `project{id, name}`, plus `region` and `url` where shown | SDK `/v1/projects` |
| Region | `defaultRegion` (project), `region` (database, service) | `region` | SDK: `region{id}` on resources; `regionId` on create |
| Branch | `branch` (a name string); `branchName`; `branchId`; `branch{name, kind}`; `role`/`envMap`/`kind` for preview/production | `branch{id?, name, role}` | SDK `/v1/branches`. `role` is the CLI's existing name; drop `envMap` and `kind`, which repeat it |
| Service | `service{id,name}`; `serviceId` (domain) | `service{id, name}` | SDK `/v1/services` (the older `/v1/apps`) |
| Version (a deployment of a service) | `version{…}`, `versionId`, `liveVersion`, `liveVersionId`, `previousLiveVersionId`, `recentVersions` | `version{id, …}`; references `liveVersion{id}`, `previousLiveVersion{id}` | The SDK calls it a deployment (`/v1/deployments`). The CLI's word is "version" in every command path, so keep "version", and record the mapping in `output-names.md` |
| Live URL | `liveUrl`, `url` (service open), `version.url` | `liveUrl` for the service's live address; `url` for one version's own address | — |
| Database | `database{…}`, `databaseId`, `source.databaseId` | `database{id, name, …}` | SDK `/v1/databases` |
| Connection | `connection{id,name,databaseId,createdAt}`, `connectionString` | `connection{id, name}`, `connectionString` | SDK `/v1/connections` |
| Bucket | `bucket{…}`, `bucketId`, `bucketName`, `context.bucket` (an id) | `bucket{id, name}` | SDK `/v1/buckets` |
| Bucket key credentials | top-level `accessKeyId`, `secretAccessKey`, `endpoint` | `credentials{accessKeyId, secretAccessKey, endpoint}` | The S3 terms |
| Build | `build{…}`, `buildId` | `build{id, …}` | SDK `/v1/builds` |
| Domain | `domain{id, hostname, …}`, `hostname` (delete, wait) | `domain{id, hostname, …}` | SDK `/v1/domains` (the RoutingUrl; `hostname` is the SDK's field) |
| Environment variable | `variable`, `variables[]`, `key` (delete) | `variable{id, key, …}`; always the `variables[]` list (see `project env add`) | SDK `/v1/environment-variables` |
| "Already so, nothing changed" | `existing`, `alreadyInState`, `action`, `deleted: true` | `existing` (create-like) and `alreadyInState` (state changes); drop constant `deleted` | CLI's own |
| Current selection | `current` (workspace list), `wasSelected` (logout), `active` (unused types) | `current`, `wasCurrent` | CLI's own |
| Where a value came from | `source` (whoami: stored/environment; env var: platform source; restore: the backup; transfer: recipient source; build: trigger) | `source` for "where it came from"; the restore's source becomes `restoredFrom` | CLI's own; each `source` stays a documented set |
| Telemetry on or off | `enabled` (status), `enableTelemetry` (enable/disable) | `enabled` | Engine's own |

## Changed fields (3b)

Every field 3b renamed or removed in a `--json` result, compared with `main` before 3b, as the branch leaves it. Slice 6 and any `cli-breaks.json` entries are written from this list. "Left out" means the field is now absent where it was `null`. Fields create-prisma reads today are marked **create-prisma**.

### `auth`

- `auth logout`: `endedCount`, `workspaceIds` → `workspaces: [{id}]` (the list's length is the count).
- `auth login`: `workspace.name`, `user` and `user.{id, email, name}` left out when unknown.
- `auth workspace use` (**create-prisma** reads `workspace{id, name}`): `workspace.name` is still `null` when unknown, unchanged, until create-prisma accepts an absent field. `user` left out when unknown. `previousWorkspaceId` → `previousWorkspace{id, name}`.
- `auth workspace logout`: `workspace.name` and `user` left out when unknown. `wasSelected` → `wasCurrent`.
- `auth workspace list` (**create-prisma** reads `items[].workspaceId`, `workspaceName`, `current`): `items[].workspaceId`/`workspaceName` → `items[].workspace{id, name}`; `context.scope` removed; `context.environmentCredentialInForce` → `environmentCredentialInForce`, beside `items`; `context.currentWorkspaceId` → `currentWorkspace{id, name}`, beside `items`; `context` is now `{}`; `user`, `expiresAt` left out when unknown.

### `project`

- `project list` (**create-prisma** reads `items[].id`, `name`, both unchanged): `context.workspace` (a name) → `{id, name}`; `items[].status` removed; `items[]` gain `defaultRegion`, `url`; `localBinding` → `link{status}`, left out when not read.
- `project show` (**create-prisma** reads `workspace`, `project`, unchanged): one shape. `localBinding` and `recoveryCommands` (the same commands as `nextActions`) removed; `suggestedProjectName`, `suggestedProjectNameSource`, `candidates` move into `setup`, there only when the directory is not linked. `project` is still `null` when unlinked.
- `project create`, `link`: `localPin{path, written}` → `link{path, status: "linked", changed: true}`.
- `project delete`: `localPin{cleared}` → `link{path, status: "not-linked", changed: true}` when cleared, else `link{changed: false}`.
- `project transfer`: `localPin{action}` → `link`: `rewritten` → `{path, status: "linked", changed: true}`, `cleared` → `{path, status: "not-linked", changed: true}`, `none` → `{changed: false}`. `recipient.workspaceId`/`workspaceName` → `recipient.workspace{id, name}`, left out for a recipient token.
- `project env add`, `update`: `projectId` → `project{id, name}`; one shape with or without `--file`: `variable` → `variables` (one entry without `--file`), `file` only with `--file`. A branch scope `{kind: "branch", branchName, branchId}` → `{kind: "branch", branch{id, name, role}}`, in `scope` and in each variable's `scope`.
- `project env list`: `projectId` → `context.project`; `scope` → `context.scope` (branch scope as above); `target` removed (it repeated the scope: `source`, `envMap`, `branchName`, `branchId`, `branchRole`, `branchExists`); `items[]` were `{name: "KEY (source)", id, status}`, now the variables; `variables` removed.
- `project env delete`: `projectId` → `project{id, name}`; `scope`, `key` → `variable{id, key, scope}`.

### `postgres`

- All: `projectId`/`projectName` → `project{id, name}`.
- Database objects: `projectId` removed; `branchId`/`branchName` → `branch{id, name}`; null `region`, `status`, `isDefault`, `createdAt` left out.
- Connection objects (`show`, `create`, `connection list`, `connection create`, `rotate`): `databaseId` removed; null `createdAt` left out.
- `postgres list`: `branchName` → `context.branch{name}`; `databases` removed; `items[]` are the databases (were `{name, id, status}`); `items[].status: "default"` → `isDefault`.
- `postgres delete`: `database` holds `{id, name}` only.
- `postgres usage`: unreported `used`, `unit`, `period.start`, `period.end`, `generatedAt` left out.
- `postgres backup list`: `context.project`/`context.database` names → objects; `projectId`, `backups` removed; `items[]` are the backups (were `{name, id, status}`); `retentionDays` and each backup's `size` left out when unknown.
- `postgres backup restore`: `source{databaseId, backupId}` → `restoredFrom{database{id}, backup{id}}`.
- `postgres connection list`: `context` names → objects; `projectId`, `connections` removed; `items[]` are the connections.
- `postgres connection rotate`: `database` left out when unknown.

### `bucket`, `branch`, `build`

- `bucket list`: `projectId`/`projectName`/`branchName` → `context.project`, `context.branch{name}`; `buckets` removed; `items[]` are the buckets; `branchId` → `branch{id}`.
- `bucket create`: `projectId`/`projectName` → `project{id, name}`; `bucket.branchId` → `bucket.branch{id}`.
- `bucket key list`: `context.bucket` (an id) → `{id}`; `bucketId`, `keys` removed; `items[]` are the keys (`id`, `name`, `role`, `valueHint`, `createdAt`), were `{name, id, status}`.
- `bucket key create`: `bucketId`/`bucketName` → `bucket{id, name}`.
- `bucket key delete`: gains `bucket{id}`.
- `branch list`: `projectId`/`projectName` → `context.project`; `branches` → `items`; `envMap` removed.
- `build list`: `projectId`/`projectName` → `context.project`; `builds` → `items`; `branchName` → `branch{name}`; `source` → `trigger`; null `failingStep`, `errorMessage` left out.
- `build logs`: `buildId` → `build{id}`; `errors` → `errorLines`; null `job.conclusion` left out.

### `service`

- All: `projectId` → `project{id, name}`; `branch` (a name) → `branch{id, name, role}`.
- Versions everywhere: null `url`, `live` left out.
- `service list`: `projectName` removed (in `context.project`); `services` → `items`; `liveVersionId` → `liveVersion{id}`; null `region`, `liveUrl` left out.
- `service create`: the same for `service`; `existing` → `changed` (inverted).
- `service show`: null `liveVersion`, `liveUrl` left out.
- `service open`: `url` → `liveUrl`.
- `service version list`: `versions` → `items`, with `context{project, service}`.
- `service version show`: `service` left out when not resolved.
- `service version promote`: gains `liveUrl` and `changed`.
- `service version rollback`: `previousLiveVersionId` → `previousLiveVersion{id}`; gains `liveUrl` and `changed`.
- `service version start`, `stop`: `alreadyInState` → `changed` (inverted).
- `service version delete`: `versionId` → `version{id}`; `deleted` removed.
- `service delete`: `deleted` removed; gains `versionsDeleted`.
- `service domain` (all): `branch{name, kind}` → `branch{id, name, role}`; `project` is `{id, name}` only (it carried `url` and `defaultRegion` when the resolver had them). Domain objects: `serviceId` → `service{id}`; `heldBy.{workspaceId, projectId, serviceId}` → `heldBy.{workspace, project, service}{id}`; nulls left out.
- `service domain add`: `existing` → `changed` (inverted).
- `service domain delete`: `hostname` → `domain{hostname}`; `deleted` removed.
- `service domain wait`: `hostname`, `status`, `state` → `domain{id, hostname, status}` (`state` was always `active`); gains `waitedMs`.

### Others

- `init`: the skills step `skills` → `skillsSync` (`skills` is a skills report's list of skills); null `script`, `agents`, `sync` left out.
- `skills sync`, `skills list`: null `library`, `syncedVersion` left out.
- `feedback`: `context` → `client`; null `id`, `email` left out.
- `git connect`, `git disconnect`: unchanged.

### Decisions kept, and why

- Rule 2: `build list` `errorMessage` and the domain's `failureReason`, `dnsDetail` and `heldBy.message` are the platform's text for people about one item, passed on and marked not promised (ADR 0008 rule 2, amended). `feedback` `client` is what was sent with the feedback; `project rename` `previousName` is data (the name before).
- `bucket key create` keeps `accessKeyId`, `secretAccessKey` and `endpoint` flat, beside `key`, not grouped in `credentials`: they are the four values a user copies into S3 environment variables, the dotenv block prints them under the same names, and one level less keeps the most-read fields at the top.
- `build logs` `errorLines` are data, not findings (rule 8): they are lines of the build's log that its CI job marked as errors, the log's content. A finding is something this command concluded about its own run.
- Exit codes: `skills list` declares none. The audit proposed an `outcome` and a declared code for stale skills; that is withdrawn. `skills list` is a report, `upToDate` is its data, and `skills sync` is the action. A non-zero exit for stale skills would break scripts that run it under `set -e`. A `service domain wait` timeout is in `deferred.md`.
