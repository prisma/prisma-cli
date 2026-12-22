# ADR 0008 - What a script may depend on in `prisma`, and the one set of rules every command's output follows

## Status

Accepted (2026-12-18; proposed 2026-12-15). Amends [ADR 0003](0003-structured-output-and-errors.md). Where this record and [output conventions](../../product/output-conventions.md), [error conventions](../../product/error-conventions.md) or prisma/orm's CLI Style Guide disagree, this record wins and those documents are corrected.

Amended 2026-12-15 while building the engine's part in `@prisma/cli-engine` 0.11.0, to record what that work decided and this record did not say: how a command declares that it streams or runs until stopped, how it declares that it prints a document, string data lines during the move to fields, the default maturity, and the command list's and schemas' details. Amended again the same day after the engine's design review: when a command streams and which events it promises, the form of a command's result schema, output form changes as breaking, open sets in the command list, a stopped command's result, a second signal, and how maturity relates to the ORM's scale. Amended again on 2026-12-15 while building the compatibility check: how the check treats a command or flag that declares no level, and how the check works. Amended again on 2026-12-15 while bringing this repository's results in line: rule 2 allows text a platform wrote for people about one reported item, marked not promised. Amended again on 2026-12-15: codes 4 to 99 are only for outcomes of a command that did its job, and every failure exits 2, because the engine settles every failure at 2 and `error.code` already tells failures apart. Amended again on 2026-12-16, for the next engine version: a flag may declare `printsDocument`, and a session command may declare `outputSchema`. Amended again on 2026-12-17: which commands are GA, and how this repository's commands take their level from the platform's endpoints. Amended and accepted on 2026-12-18: its rules have shipped in the engine, in this repository's commands, and in the ORM's and Composer's. The amendment records that the engine's `telemetry` commands publish their result schemas, that a server command has none, and that a command wrapping another package's command may name that package's schema. Amended again on 2026-12-18: the compatibility check also fails when an error code of the last release disappears without a record in `packages/cli/removed-error-codes.json`. Amended again on 2026-12-22: a command that runs another product's command is never above that command's level.

## Context

Scripts, CI jobs and agents call `prisma` commands and read what they print. From 8.0 the versioning policy promises that such a reader keeps working across every 8.x release. Nobody has written down what that reader may rely on, and the outputs were never designed together: each command's JSON is whatever was chosen when it was written.

A survey of all 91 commands (23 from Prisma ORM, 6 from Composer, 62 of the tool's own) found 21 problems. Four show the kind:

- `prisma db verify --json` can report `"ok": true` in the envelope around a result whose own `"ok"` is `false`.
- `migration plan` calls a migration's hash `migrationHash`; `migration list` calls it `hash`.
- `--json` prints a stream of event lines ending in a result line, and `--quiet` changes which lines appear, while the ORM's CLI Style Guide, its README and the `prisma-8` skill say it prints one object.
- Every document that describes the JSON error shows a flat `{ "ok": false, "code": … }`. The engine nests the error in an envelope, inside a result line.

One reader has already broken this way. create-prisma reads `failure.code` from the report `prisma deploy --report` writes, and accepted only format `1`. When the report moved to format `2`, telemetry lost the code with no error and no failing test, because create-prisma's tests used hand-written reports.

Every command's output passes through `@prisma/cli-engine`, which wraps it, renders it and sets the exit code. So most rules below are kept by the engine once, for every command. Each command's own result document is checked per command.

## Decision

### What a script may depend on

A command's promise is:

- its path (`prisma db verify`), its flags with their values and defaults, and its positional arguments;
- its exit codes and what each means;
- its JSON output, as its published schema describes it;
- its data lines: what it prints on stdout in human format for a pipe, as [output conventions](../../product/output-conventions.md#data-lines) defines them;
- the parts of its Markdown output named under "Markdown" below;
- any file it writes for a program to read, such as the run report (the file `deploy --report` writes).

Not promised: text written for people, wherever it appears. That covers human output on stderr, a diagnostic's `summary` and `why`, and a next action's `label`.

### How each kind of command prints JSON

The engine defines commands of three kinds, and a result command may also start a child process.

| Kind | Examples | Under `--json` |
| --- | --- | --- |
| Result command (`defineCommand`) | `migration status`, `project list`, `orm init` | One envelope on stdout, nothing else |
| Result command that streams | `deploy` | One event per line, ending in a `result` event that holds the envelope. A command declares that it streams in its definition, with `streams: true` |
| Session command (`defineSessionCommand`), or a result command declared with `runsUntilStopped: true` | `studio`, `service logs`, Composer's `dev` without `--detach` | Streams, as above. Being stopped by SIGINT or SIGTERM is its normal end, so the envelope says `ok: true` and the exit code is 130 or 143. Composer's `dev` is built as a result command today; it declares `runsUntilStopped: true` and follows this row. A session command always streams and runs until stopped, with no declaration |
| Server command (`defineServerCommand`) | `lsp` | Speaks its own protocol on stdio, such as the Language Server Protocol. Its flags are promised. It does not take `--json`; passing it is a usage error, exit 2 |
| Result command that starts a child (`maySpawn`) | Composer's `dev`, which starts the project's services; it also runs until stopped, so it streams | One envelope, or a stream if it declares one. The child's output goes to stderr. When the child fails, the error is `CLI.CHILD_PROCESS_FAILED`, and the exit code is the child's |

A command that returns one result printing one object is what [output conventions](../../product/output-conventions.md) records for non-streaming commands, and what Terraform does (`terraform show -json` prints one document, `terraform apply -json` streams), as do `gh` and `kubectl -o json`. The engine today wraps every command's output as a stream. That changes before 8.0, and it breaks readers of the wrapper: a reader that took the last line and read `.envelope.result` reads `.result` instead. create-prisma already accepts a bare envelope. The documents that describe the wrapper for every command (output conventions' JSON examples and its "Delegated child processes" section, and the ORM's CLI Style Guide) are corrected.

`--quiet` and `--verbose` change human output only, never JSON.

Data a command reports only in events today, such as an `artifact` or `endpoint` event, moves into its result, because a result command no longer prints events.

A command streams for one of two reasons: it runs until stopped, or a reader needs something from it before it ends. `auth login` and `git connect` stream for the second reason: while they wait for the user to finish in a browser, they report the address to visit as an `endpoint` event, so a script without a browser can hand it on. Such a command declares the event kinds it promises to print before it ends in its definition, as `promisedEvents`, and the command list reports them; `auth login` and `git connect` declare `["endpoint"]`. Which other events appear stays unpromised.

### The envelope

```json
{
  "formatVersion": 1,
  "ok": true,
  "commandId": "db.verify",
  "exitCode": 4,
  "result": { "outcome": "drift", "spaces": [] },
  "diagnostics": [],
  "nextActions": []
}
```

- `formatVersion` is in every envelope. It is the version of the envelope, event and diagnostic shapes, starts at 1 in 8.0, and changes only in a major release.
- `ok: true` means the command did its job and `result` holds its answer. `ok: false` means it could not; `result` is absent and `error` holds one diagnostic.
- `exitCode` is in both, and is the process's exit code.
- A finding the command exists to report is part of its answer. `db verify` that finds drift has done its job: `ok` is `true`, `result.outcome` names what it found, and it exits with the code it declares for that finding. A command whose job is a check reports its finding in a field named `outcome`, with named values. Results have no `ok` of their own.
- A result is always an object. A command with nothing to report returns `{}`.
- A stream's `result` event keeps the key `envelope`. Every event has `kind`, `commandId` and `timestamp`. The first event is `start` and carries `formatVersion`, so a reader of a long stream can check the format before reading on. Promised: those fields, the `result` event, and the shape of each kind of event. Not promised: which events appear, how many, or in what order, because that follows how the command is built inside, except the kinds a command lists in `promisedEvents` (see above). A second SIGINT or SIGTERM with no child process running ends the run at once: no envelope and no `result` event is printed, and the exit code is 130 or 143.

### Rules for every result

These are checked per command.

1. **A result is an object**, never a bare array, string or `null`, so it can gain a field.
2. **A result holds data, not sentences.** Text for people goes in human output or a diagnostic. One exception: text a platform wrote for people about one of the things a result reports, such as a build's `errorMessage` or a domain's `failureReason`, `dnsDetail` and `heldBy.message`, may appear in the result as it came, and the field's schema marks it as not promised. It belongs to the item it describes, which a diagnostic for the whole run cannot hold, and a person debugging a script needs it. A result does not repeat the input it was given, except to say what the command resolved it to, such as the migration a reference named.
3. **One concept has one name** in every command that reports it. The names are listed in [output names](../../reference/output-names.md), one list for all three repositories, kept in this repository. A name is taken from the type in the code that owns the concept; a command adding a new concept adds it to the list in the same change, and a clash is settled there.
4. **A field holds one kind of value.** A field that can hold a short database name or a package name is two fields.
5. **An absent value is left out; `null` is not used.** An empty collection that was computed is `[]`; one that was not computed is left out. Where a reader needs to know why a value is absent (unknown, or not applicable), a field with named values says so. This also covers files a command writes: the run report (the file `deploy --report` writes) moves to a version that follows it. Output conventions' "missing values should be `null`" and the documented `null` values (`auth` user fields, `usageBlocked`, `orm init`'s `script`) change before 8.0.
6. **A set of fixed values is a documented set of strings, closed unless its schema marks it open.** Adding a value to a closed set is breaking. Open sets, which a reader must expect to grow: diagnostic `code`, `NextAction.kind`, event `kind`, and in the command list a command's `kind` and a flag's and a positional's `type`, because the engine will gain kinds of command and types of flag; a reader treats an unknown flag type as a string. A command may mark a set of its own open. In a schema, a closed set is an `enum` (or a `const`); an open set is a string with no `enum`, its known values listed in its description. The compatibility check reads them that way.
7. **One command has one result type.** A flag may add fields or narrow what is listed (paging, filters); it may not swap the result for a different type. Where a flag does that today (`db verify --schema-only`, `db migrate --show`), the variant becomes its own command or the result gains a field saying which variant it is.
8. **Findings go in the envelope's `diagnostics`**, in the engine's diagnostic shape, never in a second shape inside the result.

**What is compatible.** A release may add a field to a result, a value to an open set, a new event kind, a new command, a new optional flag, and a new exit code for a situation that did not exist before. A reader must ignore fields it does not know. Breaking: removing or renaming a field, changing its type or meaning, making an optional field required or a required one optional, adding a value to a closed set, changing the exit code an existing situation gives, removing a kind from a command's `promisedEvents`, and changing a command's output form: whether it streams, whether it runs until stopped, whether it prints a document, or its kind. A reader parses one envelope and a stream differently, so a command that moves from one to the other breaks it.

**Schemas.** Each command's result schema is a JSON Schema file (draft 2020-12) that the package owning the command exports, under a `cli/<command path>-output.schema.json` entrypoint, the command's whole path with its words joined by hyphens, such as `@prisma/orm-toolchain/cli/orm-init-output.schema.json` (the whole path, because `orm init` and `db init` would otherwise share a name). The command declares it in its definition as `outputSchema`, and the command list names it. A server command, such as `lsp`, prints no envelope, so it has no result schema. A command that wraps another package's command and prints that command's result unchanged may name that package's schema, as `deploy` names `@prisma/composer-cli/cli/deploy-output.schema.json`: one schema then describes the result, and a release of that package can change the wrapper's result, which the compatibility check reports like any other change. A file, not a JavaScript value, so a reader in any language, and the compatibility check, can read it without running code. The engine publishes its own shapes the same way: `@prisma/cli-engine/schemas/envelope.schema.json`, `stream-event.schema.json`, `diagnostic.schema.json` and `command-list.schema.json`, with the same four documents as values from `@prisma/cli-engine/schemas`. The engine's own `telemetry` commands are no exception: their result schemas are `@prisma/cli-engine/cli/telemetry-status-output.schema.json`, `telemetry-enable-output.schema.json` and `telemetry-disable-output.schema.json`. A command that runs until stopped reports the result `{}` when a stop ends its handler with the abort, so its result schema must accept `{}`. The run report gets one. `CliErrorEnvelope`, a flat error type that nothing writes, is removed from `@prisma/cli-engine/protocol`.

### Errors and exit codes

The error is the envelope's `error`, in the diagnostic shape [error conventions](../../product/error-conventions.md) describes: a stable `code`, `severity`, `summary` and `nextActions` (always present, empty when there are none), and optionally `why`, `where`, `meta` and `docsUrl`. Every document that shows the flat shape is corrected. A file a command writes reports a failure in the same shape: the run report's `failure` carries the diagnostic, not only a message.

| Code | Meaning |
| --- | --- |
| 0 | The command did its job, with or without warnings |
| 1 | An internal error: a bug in Prisma |
| 2 | The command could not do its job: bad usage, bad config, a refusal, an error from a database or service |
| 3 | A prompt was cancelled |
| 4 to 99 | An outcome the command declares, of a command that did its job (`ok: true`): a check's finding, such as `db verify` finding drift, or a job done with a part a script must know about, such as Composer's `deploy` succeeding but failing to write its `--report` file |
| 130, 143 | Stopped by SIGINT or SIGTERM. For a command that runs until stopped this is its normal end (`ok: true`); if it fails while shutting down, it reports `ok: false` with its own error, and the code is still 130 or 143. Any other command stopped this way reports `ok: false` with `CLI.ABORTED`, whatever its handler did afterwards; a failure it reported after the signal goes in `diagnostics` |
| the child's code | A command that starts a child and the child fails: `CLI.CHILD_PROCESS_FAILED`, with the child's status in `error.meta`. The child's code can be any number, so this table does not apply to it. What is promised is the error code `CLI.CHILD_PROCESS_FAILED`, and a reader branches on it |

A failure (`ok: false`) always exits 2, whatever its cause; a script tells failures apart by `error.code`, which is promised. A command declares its codes from 4 to 99 in its definition's `exitCodes`, the one place they are declared; the command list shows them. A package may export them as constants for its tests and readers. A diagnostic of severity `error` always comes with a non-zero exit code. A command asked to write a file, such as `deploy --report`, says so when it cannot write it: with a diagnostic and a declared code if the command's job itself succeeded (Composer's `deploy` exits 4), otherwise as a failure. This replaces error conventions' exit-code list and the CLI Style Guide's requirement of an exported exit-code module per command.

`docsUrl` points at the error reference of the product that raised the error, on `https://www.prisma.io/docs/`, with a page or anchor for each code. The engine writes the code as the last path segment, for example `https://www.prisma.io/docs/cli/error-reference/CLI.ABORTED`. The ORM's links, which point at `docs.prisma.io` today, change to it, and every code a command can raise has an entry there.

### Data lines

The rules in [output conventions](../../product/output-conventions.md#data-lines) stand. The engine, not each command, escapes tab, newline, carriage return and backslash in every field: a command gives each line as a list of fields, and the engine escapes each and joins them with tabs. A line given as one string is written unchanged until every command returns fields, because the ORM and Composer already escape their strings with their own helpers and escaping them again would corrupt them; once every command returns fields, the engine refuses string lines from a command that does not print a document. A document is text in a format of its own, which the command writes exactly as it is, with no escaping, such as the contract `contract print` prints, the log lines of `build logs`, or the dotenv block of `bucket key create`. A command that prints a document declares `printsDocument: true` in its definition; its lines are strings, written as they are. A command that prints a document only when a flag is given, such as `migration graph --dot`, which otherwise prints data lines, declares `printsDocument: true` on that boolean flag instead, and the command list shows it on the flag. Changing it breaks readers, as changing a command's does. Every result command prints data lines, prints a document, or says why it prints neither, Composer's `dev` included.

### Markdown

`--format markdown` is the human output as Markdown, for an agent reading text. Promised: that an error starts with a line `[error] CODE: summary`, and the headings `### Next` and `### Diagnostics`. The rest is human text and may change; a reader that needs fields uses `--json`. Everything goes to stdout, notices included.

### The command list and maturity

`prisma --help --json` prints one envelope, with `commandId` `help`, whose result lists commands as data: each command's path, kind, flags with values and defaults, positional arguments, declared exit codes, whether it streams or starts a child, its result schema's entrypoint, and its maturity level. Run on a group or a command (`prisma db --help --json`), it lists only that part. The flags every command but a server command takes are listed once, as `sharedFlags`, and each command says whether it takes them (`takesSharedFlags`, false for a server command). A command declares its result schema file in its definition as `outputSchema` (see Schemas above). Summaries and briefs may be included; they are help text and not promised. It is the input to the compatibility check, and it lets an agent find flags without reading help text.

The levels are the ORM's: prisma/orm's ADR 330 (a maturity level is written in a package's version and an API's name) and the Prisma versioning and support policy (`https://www.prisma.io/docs/versioning-and-support`) define GA, Release Candidate, Preview and Early Access. Under that policy a GA command keeps working within a major version; a Release Candidate is considered finished and no breaking change is expected, but one is still possible before it becomes GA; Preview and Early Access may break in any release. Help on a command below GA says that, in those terms. A user reads a library API's level from its package's version and the start of its name. A command has no name prefix to carry it, so the engine gets a maturity field for commands and for flags (`ga`, `rc`, `preview`, `ea`), and help and the command list state it. Help states the level when it is below GA. A flag states its level the same way a command does, not in its name. A command's or flag's level can be no higher than its package's level, and may be lower. The policy page says today that a command has its package's level and that the CLI's own commands have none; it changes to match this record when the list of GA commands is decided.

A command or flag that does not declare a level is GA. The compatibility check treats a command or flag that declares no level as GA, so a break made before 8.0 fails the check unless it is recorded. The check uses only the level each command and flag declares, not its package's level.

Which commands are GA was decided on 2026-12-17. The ORM's commands have the level of `@prisma/orm-toolchain`, GA at 8.0. Composer's have Composer's, below GA while it is `0.x`. A command of this repository is GA unless an operation its result comes from is marked `x-prisma-stability: experimental` in the management API's OpenAPI spec; then it is Preview. The platform serves one live API to every installed `prisma`, so it can change an experimental endpoint under a command that promised not to change. An operation used only to look something up, such as resolving an address to an id, does not count. A command of this repository that runs another product's command and passes on its flags, exit codes or result is never above that command's level, whatever its operations: `deploy` runs Composer's `deploy`, so it is Preview while Composer's is, and rises with it. `packages/cli/tests/command-levels.test.ts` checks each command's level against the SDK generated from that spec, so the update that marks an endpoint stable also raises its commands to GA. The test's list of each command's operations is kept by hand, because the code does not declare which operations a command calls. A command may keep a level that differs from its operations', listed in the test with its reason. That is how a GA command stays GA if the platform marks one of its endpoints experimental after 8.0: lowering it would break scripts within 8.x, so the platform's change is treated as the platform's break, to be undone there.

### Files and environment

The files `prisma` keeps for itself (`.prisma/local.json`, `.prisma/skills.json`, and `auth.json` and `config.json` in the user's config folder) are internal and may change in any release. Passing `PRISMA_SERVICE_TOKEN` and `PRISMA_WORKSPACE_ID` to a child process is promised.

A Prisma 7 command path that today stops with a redirect error may become a command in an 8.x release. That is compatible, because the path only ever failed.

### The check

A CI job compares the command list and every schema with those of the last release, and fails on any change this record calls breaking. The comparison lives in this repository and runs over the assembled `prisma`, so it covers every product's commands.

It works as follows. The last release is the newest published `prisma` that is not a dev build and is at or below the version being built, as the ORM's own check defines it. The check installs it and reads its `--help --json`, the engine's four schema files, and the result schema each command names, and reads the same from the pull request's build. A command or flag whose declared level in the last release was below GA may change in any way: the check reports the change and does not fail. A break made on purpose is listed in `packages/cli/cli-breaks.json` with its subject (the command), the kind of break, where it is, its old and new values, and the reason. A listed break passes only while it is exactly that break, and an entry that matches no break is reported as removable. The record names the release its breaks are measured from, and its entries stop applying once a later release is out, so a release needs no change to it. A schema change the check cannot compare, such as a changed `pattern`, fails it as a change for a person to check, and is listed in the same way once checked. A release whose engine is older than 0.11.0 prints no command list, so until a release with one is out the check reports that there is nothing to compare and passes. [Release automation](../../oss/release-automation.md) describes the record's format.

The same check compares error codes, because a script branches on `error.code`. It reads the codes of this repository's namespaces from the published JavaScript of `prisma` and its `@prisma/cli-engine`, in the last release and in the build, and fails when a code of the last release no longer appears, unless `packages/cli/removed-error-codes.json` records the removal with the codes raised in its place and the reason. A record applies only while it names the last release, as in `cli-breaks.json`. It reads published code, not source, so it compares what users install. It cannot tell which command raises a code, so removing a code that only a Preview command raises still needs a record, whose reason can say so. The ORM's codes are checked in the ORM's repository. This repository's `DEPLOY.SERVICE_*` codes are checked. Composer's own codes, and the `CONFIG` codes this repository raises for Composer's commands, are not checked: those commands are Preview while Composer is not GA, so their codes are not promised. A code that moves from this repository into Composer leaves `prisma`'s own JavaScript and is reported as removed.

Readers we maintain test against the published schemas, not hand-written documents: create-prisma's `--json` readers and its deploy-report reader, and the `prisma-8` skill's examples.

## Consequences

- Every command is brought in line before 8.0, in three repositories: the engine and the tool's own commands here, the ORM's in prisma/orm, Composer's in `@prisma/composer-cli`. These are breaking changes for today's readers, made before 8.0 because a shape cannot change after it. The `db verify` example: a script that read `result.ok` reads `result.outcome` or the exit code.
- Which commands are GA at 8.0 is decided separately. A command below GA follows the same rules and states its level.
- New documents: [output names](../../reference/output-names.md), and the JSON Schemas. Corrected: output conventions, error conventions, the ORM's CLI Style Guide and README, and the `prisma-8` skill.

## Alternatives considered

- **Every command streams under `--json`, with a promise on the last line only.** It is what the engine does today and needs no change for readers of the wrapper. Rejected: a reader of a command that returns one answer has to pick it out of a stream, and the recorded conventions and comparable tools print one document for such a command.
- **Keep the stream wrapper, but print only the result line for result commands.** No reader of `.envelope` breaks. Rejected: it keeps a wrapper that carries nothing for these commands, and the break costs little before 8.0.
- **Mark a flag's level in its name (`--preview-foo`).** A reader sees the level wherever the flag is written. This is how ADR 330 marks a library API. Rejected for flags: under the policy a promoted name keeps the old one working, deprecated, until the next major version, so a prefixed flag that reaches GA leaves two names for one flag until then. Commands state their level in help and the command list, so one form for both is simpler to learn and check.
- **Promise the Markdown output in full.** Rejected: it is the human output, and freezing it would freeze every wording change.
- **Version each command's result.** Rejected: within a major release a result changes only compatibly, so its version would never move; the envelope's version covers the shared shapes.
