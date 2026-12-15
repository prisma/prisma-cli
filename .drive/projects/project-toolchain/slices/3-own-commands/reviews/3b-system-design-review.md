# Slice 3b: system design review

Architect pass of `/drive-code-review`, § 3 only.

## Round 2 (`6526ab94`)

I read `git diff 8856a0e9..HEAD` again, with the updated `output-names.md`, `audit.md`, `deferred.md` and the ADR amendment.

### Resolved

- A1: `scope` is `{kind, role}`, `{kind, branch{id, name, role}}` or `{kind}`. The env list's `target` and `envMap` are gone.
- A2: one `link{path, status, changed}` replaces `localPin` and `localBinding`.
- A3: `context` holds parents and filters only. `feedback`'s field is now `client`.
- A4: promote and rollback report `changed`.
- A5: projects keep `defaultRegion`, and `region` means where a resource runs.
- A6: builds report `trigger`. Every use of `source`, compounds included, is listed.
- A7: the deploy report keeps `version`. Readers of formats 1 and 2 already dispatch on it, which is a real constraint, and the row records it and how it differs from `version{id}`. I accept this.
- A8: the list shape is scoped to lists of one kind of resource. Reports and Composer's `nodes` and `emulators` are named as exceptions.
- A10: ADR rule 2 is amended with the exception and its reason.
- A11: the rule is stated: a result names the parents the command resolved, up to the project. A command addressed by the resource's own id names only what it found. That explains promote against rollback and `connection rotate`, and it is a better rule than mine (a project the command never resolved would need an extra API call to report).
- A12: the branch rule is stated, and `kind`/`BranchKind` are gone.
- A14 and A15: `deferred.md` records `deploy`'s start command and build output, and that the `domain wait` exit code must land before 8.0 or never. `audit.md` withdraws the `skills list` exit code, with its reason.
- A16 and A17: `outcome` has a row, and the list now covers the results' names. `build` uses `state`, and `build logs` uses `errorLines`.
- Test strategy: `tests/helpers/printed-result.ts` fails any test that reads a printed result holding a `null`, apart from paths the test names.

### Still open

- **R1 (was A13). One named type per command's JSON result.** Not addressed, and not recorded. The shapes still come from serializers with inferred return types. `withoutNulls` still returns the recursive `WithoutNulls<T>`. `*Result` still names working types that are not what the command prints, and `*Output` still names both whole results and single items. 3c generates each schema "from the TypeScript result type", so 3c will hit this first. Suggestion: if it is 3c's work, add it to the 3c part of the spec, or to `deferred.md`, so it is planned rather than discovered.
- **R2. `auth logout`'s `workspaceIds` is a bare list of ids.** The new rule says "a reference to another resource is its object with at least `id`". So this would be `workspaces: [{id}]`, which can gain `name` later without a break. `endedCount` also counts differently from `versionsDeleted` (verb then `Count`, against noun then verb). Pick one pattern; `count` beside the list would also do.
- **R3. The parents rule says "up to and including the project", but two families also name `workspace`.** The `service domain` commands (`domainTarget` in `commands/service/output.ts`) and the `project` commands name `workspace`; `service` and `postgres` commands do not. For `project` commands the workspace is the parent, so that fits. For `domain` commands it is above the project. Either the rule says "and the workspace where the command resolved it", or the `domain` commands drop `workspace`.
- **R4 (small). `skills` has two meanings in the names table:** `init`'s skills step (`{outcome, reason, sync}`) and the skills report's list of skills. Both rows list it. Either rename `init`'s step (for example `skillsSync`), or say in the row that the field is the step object in `init` and the list in the report.
- **R5 (small, was part of A9). Credentials in Composer's database `url` are still unsettled.** Whether that `url` carries credentials is not recorded. If it does, it is `connectionString`'s concept under another name. Also, Composer's `url` row still says "its S3 endpoint followed by `/<bucket>`", while this repository now defines `endpoint` as the S3 API endpoint. "The bucket's address" would avoid suggesting they are one value.

## Round 1

- Branch: `pippi-32/results-follow-adr-0008`, range `origin/main...HEAD` (8 commits, `8856a0e9` to `b375ca8e`), no pull request yet.
- Expectations: `../spec.md` (decisions 1 part 3b, 3, 4, 5, 6, 7), `../audit.md` and its "Changed fields (3b)" section, ADR 0008 (`docs/architecture/adrs/0008-what-scripts-may-depend-on.md`) rules 1 to 8, and `docs/reference/output-names.md`.
- Also read: the Management API SDK's types (`node_modules/@prisma/management-api-sdk/dist/index.d.ts`) for its field names, and `.drive/projects/project-toolchain/deferred.md`. The repository has no `.drive/CODE-REVIEW.md`.

## What the branch does

It reshapes the `--json` result of this repository's commands to follow ADR 0008. In system terms it adds three things:

1. A result vocabulary: a "Command results" section in `output-names.md` with shaping rules (list shape, where parents go, deletes, platform text, absent values, open sets) and a table of names, plus a section for Composer's names.
2. A boundary between a command's working type and its JSON shape. Most commands now pass their working type (`DatabaseListResult`, `ServiceListResult`, …) through a serializer in `presenters/` or `commands/service/output.ts`, which renames fields and leaves out absent values. A second mechanism, `output/without-nulls.ts`, strips `null` generically for `init`, `feedback` and `skills`.
3. Data moved from events into results: `liveUrl` on promote and rollback, `versionsDeleted`, `domain.id` and `waitedMs` on `domain wait`.

The direction is right, and most of the work holds together. Lists across `postgres`, `bucket`, `branch`, `build`, `service`, `project` and `auth workspace list` now share one shape. Parents are objects with `id` and `name`. `changed` replaces two inverted booleans (`existing` and `alreadyInState`). Deletes name what they deleted. The findings below are where the vocabulary contradicts itself, or where the code and the list disagree.

## Findings

### A1. `env list`'s `context.target` and the env scope object keep the flat branch fields the rules removed everywhere else

`project env list` now passes `context.target` through unchanged (`presenters/app-env.ts`, `serializeEnvList`). Its type, `EnvListTarget` (`types/app-env.ts`), is `{source, envMap, branchName?, branchId?, branchRole?, branchExists?}`. The scope object every env command reports, `EnvScopeDescriptor`, is `{kind: "branch", branchName, branchId}`. This breaks the rules in three ways:

- The rule in `output-names.md` says a branch is the object `branch{name, id, role}`. This branch converted every other flat branch field to that object (`postgres`, `bucket`, `build`, `service`), but not these.
- `envMap` was removed from `branch list` because it repeats `role`. Here it stays.
- `source: "explicit" | "overview"` is another meaning of `source`, unrelated to the four meanings the names table lists (see A6).

The audit's line "`context.target` was a label, now the object" records the change but not that the object breaks the naming rules. Suggestion: report the scope as `{kind, role?, branch?: {id, name}}` and the target as `{branch?: {id, name, role}, exists?}`, or fold the target into `context.branch`. Remove `envMap`. Settle the target's `source` under A6.

### A2. `localPin` has three shapes, and `localBinding` names the same idea a fourth way

The link between a directory and a project appears as:

- `project create` and `link`: `localPin{path}`
- `project delete`: `localPin{cleared: boolean}`
- `project transfer`: `localPin{action: "rewritten" | "cleared" | "none"}`
- `project list`: `localBinding{status: "linked" | "not-linked" | "invalid"}`

That is one name with three shapes, and a second name for the same concept. `delete` and `transfer` encode the same fact, "the link was cleared", once as a boolean and once as a value of an enum. `transfer`'s `localPin.action` also reuses `action`, which the names table defines as "what a setup command did: `created` or `linked`". None of these names is in `output-names.md`.

Suggestion: choose one name for the link (the audit and the help text say "link", which reads better cold than "pin" or "binding"). Give it one object shape, for example `{path, status}`, with a named value for what the command did to it. Add it to the names table. `project show` dropped `localBinding` in this branch, so `project list` is now the only place it remains.

### A3. A list's `context` holds things other than parents, and `context` also means something else in `feedback`

The rule says `context` holds "the parent resources that scope it", and that "fields about the list as a whole … sit beside them". The code does not follow it:

- `auth workspace list` puts `context.scope: "local-sessions"` and `context.environmentCredentialInForce` in `context`.
- `project env list` puts `context.scope` and `context.target` there (see A1).
- `feedback` returns `context{cliVersion, runtime, platform, arch}`, which is not a list's context at all.

So `context` has two meanings, and `scope` has two too: the string `"local-sessions"`, and the env scope object.

Suggestion: either widen the rule to "what the list is of: its parents and the filter that selected it" and list `scope` with one meaning, or move the list-wide fields beside `items`. Rename `feedback`'s `context`, for example to `sent` or `client`. Spec decision 7 asked for a ruling on `feedback` `context` under rule 2 (sentences). The ruling it got, "it is data", is right, but nobody checked the clash with rule 3 (one name per concept).

### A4. "Nothing needed to change" is `changed: false` in four commands and a warning diagnostic in two

`service version start` and `stop`, `service create` and `service domain add` report `changed`. `service version promote` and `rollback`, when the version is already live, report only a `warn` diagnostic, `SERVICE.VERSION_ALREADY_LIVE`, with no `changed` field (`version-promote.ts`, lines 65–74). This is the very case spec decision 7 asked to settle with one name. A script must read a diagnostic code for two of these commands and a field for the other four.

Suggestion: add `changed` to promote and rollback. The diagnostic can stay as text for people.

### A5. `project.region` departs from the Management API's name and merges two concepts

The SDK calls a project's field `defaultRegion`, typed `string | null` (index.d.ts, around line 15030). Spec decision 4 says names come from the owning type. The branch renames it to `region`, and the names table records "A project's is its default region". But a database's `region` is where the database is. A project's default region is where new resources go unless told otherwise. One name now covers two concepts: a script reading `region` on a project will take it as where the project lives.

Suggestion: keep `defaultRegion` on projects (no break, because the field already had that name) and remove the project clause from the `region` row. If the rename stays, the names table should say why it overrides the SDK.

### A6. `source` is listed as one concept, but its meanings differ by command, and more meanings exist than the table lists

The table lists `source` for `auth whoami` (stored or environment credential), variables (the platform source), builds (what started the build) and `project transfer` (how the recipient was named). In code it also appears as `EnvListTarget.source` (explicit or overview), and as compounds: `projectSource`, `targetNameSource` and `suggestedProjectNameSource` in `project show`'s `resolution` and `setup`. The row's text, "each command's schema lists its own values", admits that learning the name tells a reader nothing about its values. That defeats the purpose ADR 0008 gives rule 3. Spec decision 7 accepted this, and following the API for builds is reasonable.

Suggestion: at the least, list every use, including the compounds, so the next command sees them. Consider calling build's field `trigger` (the doc comment already says "What started the build") and dropping `source` from env's target (A1).

### A7. `version` means two different things in `output-names.md`

In the CLI table, `version` is a service version object. In Composer's table, `version` is the deploy report's format version (`3`). The engine already names that concept `formatVersion`. This is a homonym inside the one list meant to prevent homonyms.

Suggestion: the deploy report's next version (slice 5 is already changing it) uses `formatVersion`. Record that in Composer's row now, so slice 5 builds it that way.

### A8. Lists in Composer's section do not follow the list shape that "holds for every command"

"How a result is shaped" says "These rules hold for every command" and "A list is `{ context, items, count }`". Composer's rows record `deploy list` as `nodes` and `emulator list` as `emulators`, and `skills list` in this repository returns `{projectRoot, agents, packages, skills, …}`. So the document contradicts itself, and the Composer names agreed with the Composer session violate the rule printed directly above them.

Suggestion: decide whether the list shape applies to every command named `list`, or only to lists of platform resources. Then either record `deploy list` and `emulator list` as `items` and `count` for slice 5, or scope the rule and say why reports such as `skills list` and `emulator list` differ.

### A9. `url` claims concepts that other names already hold

The `url` row says it covers "a database's `postgres://…`" and "a bucket's S3 endpoint". In this repository, the database's `postgres://` URL is `connectionString`, and `bucket key create` reports the S3 endpoint as `endpoint`, which is the SDK's name (around index.d.ts line 9203). Composer's row says a bucket entity's `url` is "its S3 endpoint followed by `/<bucket>`", which is a different value: the bucket's address, not the service endpoint. As written, a reader of the list cannot tell which name to use.

Suggestion: make the `url` row say "the address of the thing itself". Add `endpoint` (the S3 API endpoint the keys sign against) to the table. Settle with Composer whether its database entity's `url` carries credentials. If it does, it is `connectionString`'s concept under a second name.

### A10. Platform text in results amends ADR rule 2 without amending the ADR

ADR rule 2 says "Text for people goes in human output or a diagnostic". `output-names.md` adds the rule "Text the platform writes for people … is passed on, and its schema marks it as help text: not promised". The kept fields are `errorMessage`, `failureReason`, `dnsDetail` and `heldBy.message`. Keeping them is justified: they are per-item text from the platform, a per-run diagnostic cannot hold a list item's text, and dropping them would lose information a person debugging a script needs. But the ADR says it wins where documents disagree, so as written the reference document is the one in error.

Suggestion: amend the ADR's rule 2 with this exception, the same day's amendment style. Record for 3c how a schema marks a field "not promised". There is no such keyword yet, and slice 2's check needs to know about it.

### A11. Which parents a single-resource result names varies with no stated rule

- `service domain *` names `workspace`, `project`, `branch` and `service`.
- `service rollback` and `delete` name `project`, `branch` and `service`.
- `service show` and `open` name `project` and `service`.
- `service version promote`, `start`, `stop`, `show` and `delete` name only `service`.
- `postgres connection rotate` names `connection` and an optional `database`, and no `project`, though every other `postgres` result names `project`.
- `bucket key delete` gains `bucket{id}`, with no name.

The rule says "names its parents at the top level beside it" but not which parents. Promote and rollback are siblings with different parents, which a reader cannot predict.

Suggestion: state the rule, for example "the parents the command resolved, up to and including the project, and the branch where it was resolved". Then make siblings match: promote like rollback, rotate like the other `postgres` commands.

### A12. The `branch` object's fields differ from command to command

`branch` is `{name}` (service), `{name, role}` (domain), `{id?, name?}` (database, both optional), `{id}` (bucket items) and `{id, name, role}` (branch list). The names table says "`name`, and `id` or `role` where known", which the bucket's `{id}` breaks. That is acceptable when the API does not return the name, but then the row should say `name` may be absent.

Related: `ServiceDomainTarget.branch.kind` is still the field's name inside the type and is renamed to `role` only in the serializer. `BranchKind` is an alias of `BranchRole`, and `BranchWithRole` in `output.ts` is unused. All three are debt from the rename.

### A13. Two ways to leave out `null`, and `*Result` types that are no longer the result

There are two mechanisms. Most commands have a serializer with explicit shapes (`DatabaseOutput`, `VersionOutput`, `ProjectListOutput`). `init`, `feedback` and `skills` use `withoutNulls`, whose type `WithoutNulls<T>` is a recursive conditional type. Three naming problems follow:

- The `*Result` types in `types/` and `results.ts` (`DatabaseListResult` with `projectId`, `ServiceCreateResult` with `existing`) are no longer what the command prints. A reader of the code meets `*Result` and expects the result.
- The `*Output` suffix names whole results (`ProjectListOutput`) and single items (`BucketOutput`, `DatabaseOutput`, `BuildOutput`) alike.
- Many serializers return an inferred, unnamed type.

3c generates each schema "from the TypeScript result type". So it needs one named, exported type per command that is the JSON shape. A generator may also not handle `WithoutNulls<T>`.

Suggestion: before or in 3c, give each command one named type for its `--json` result. Rename the working types (for example `…Data`), and keep `*Output` or `*Result` for one meaning only. Decide whether `withoutNulls` stays, or whether those three commands get explicit shapes like the rest.

### A14. A promise in the audit was dropped without a record: `deploy`'s shell data

Audit row `deploy` proposed moving the shell's start command (`service{startCommand|staticDir, from}`) and build output kind (`buildOutput{kind}`) into the result. Today they reach a script only as `message` events, whose `text` ADR 0008 does not promise. `deferred.md` records only the settings warnings. A script that wants to know what start command a deploy chose now has no promised source for it, and nothing says when it will.

Suggestion: add the start command and build output to the `deferred.md` entry for slice 5, or say why they are not data a script needs. Leaving the settings warnings as `message` events until slice 5 is right: the result is Composer's, and the shell cannot add diagnostics to it.

### A15. The decision to declare no exit codes needs a deadline and a ruling on findings

Two cases are bundled here:

- **Failures** (`service domain wait` timing out). Engine 0.11.0 gives every failure exit 2. ADR 0008 says "changing the exit code an existing situation gives" is breaking. So once 8.0 ships with exit 2 for a timeout, a later dedicated code is a break, and the `deferred.md` entry ("Goes in the next engine change") has to land before 8.0 or be dropped. A script can already branch on `error.code`, which is promised, so dropping it is a reasonable choice. Whichever way, the entry should state the 8.0 deadline.
- **Findings** (`ok: true`). The engine already supports declared codes for these (`exitCodes` in `packages/cli-engine/src/commands.ts`). The audit proposed `skills list` report `outcome: "up-to-date" | "stale"` with a declared code. The branch did neither, and `deferred.md` does not mention it. Not declaring one is defensible: `skills list` is a listing, `upToDate` is data, and `skills sync` is the action. But the audit's proposal should be withdrawn in writing with that reason, so 3c and slice 8 do not reopen it.

### A16. `outcome` is used with three meanings but has no row in "Command results"

ADR 0008 reserves `outcome` for "a command whose job is a check". Composer's deploy report uses it for `succeeded` or `failed`, and `init` uses it for each step's result (`added`, `exists`, `skipped`, …). The events table defines it for `step-finished`. These all mean "how it ended, as a named value", which is defensible as one concept. But the "Command results" table has no `outcome` row, so the next command cannot tell whether a new use is allowed.

Suggestion: add an `outcome` row: "how something ended or what a check found; named values per command".

### A17. Names the results use but `output-names.md` does not list

Spec decision 3b and its "Done when" require the list to hold every name the results use. Missing, for example: `localPin`, `localBinding`, `setup`, `resolution`, `recipient`, `previousName`, `scope`, `target`, `file`, `variables`, `retentionDays`, `period`, `metrics`, `generatedAt`, `backupType`, `size`, `job`, `lines`, `truncated`, `errors` (in `build logs`), `commitSha`, `failingStep`, `opened`, `recentVersions`, `conditions`, `firstUnmetCondition`, `dnsRecords`, `setupUrl`, `certExpiresAt`, `ownershipExpiresAt`, `expiresAt`, `environmentCredentialInForce`, `accessKeyId`, `secretAccessKey`, `endpoint`, `state` (builds), and `skills`' and `init`'s fields. Several of the findings above (A2, A3, A9) are clashes a complete list would have exposed when they were written.

If completing the list is planned for 3c, the spec's "Done when" already covers it. Say so in the pull request, so a reviewer does not read the list as complete. Also, `build list`'s field is `state` (the SDK's name), but the shaping rule says "a … build's … `status`". The rule should say `state`.

A smaller naming point: `build logs` `errors` (the log lines the build marked as errors) reads cold like rule 8's findings. `errorLines` would not.

## Lower-weight notes

- `waitedMs` (`domain wait`) and Composer's `durationMs` (`deploy`) are close enough that one name, `durationMs`, would do. Keeping two is acceptable if waiting is treated as its own concept.
- `liveVersion` is `{id}` in `service list` and a full version in `service show`. Treating the reference as a subset of the object is a consistent pattern. Say it once in the shaping rules ("a reference to a resource is its object with at least `id`").
- The ADR edit (the example of a command that starts a child moves from Composer's `deploy` to `dev`) agrees with the row above it. The schema-file naming amendment (`orm-init-output.schema.json`) fixes a real clash between `orm init` and `db init`.

## Test strategy, at the level of design

The property this slice promises is "no `--json` result contains `null`, and every name is in the list". Per-command unit tests assert individual fields. Nothing asserts the property across all commands. 3c's schema validation will, but only if each schema leaves out `null` from its types and sets `additionalProperties` so that an unlisted name shows up. Recommend that 3c's test fails on any `null` anywhere in a result (except the two held-back commands), and that it reports names absent from `output-names.md`. That turns rule 3 from a convention into a check.

## Out of scope for this pass

Implementation correctness, test assertions against the acceptance criteria, and how breaks are recorded in `cli-breaks.json` belong to the code-review pass. Whether create-prisma's held-back `null`s are sequenced correctly is slice 6's question.
