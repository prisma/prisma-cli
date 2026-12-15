# System design review: slice 1, engine and conventions

Branch `lovelace-53/interface-design`, range `origin/main...HEAD` (head `32371d25`), no pull request yet. Architect pass of `/drive-code-review`.

Read for this pass: the slice spec (`.drive/projects/project-toolchain/slices/1-engine/spec.md`), the project plan and deferred list, ADR 0008 in full with its amendments since the first draft, ADRs 0003, 0004 and 0007, `docs/product/output-conventions.md` (JSON sections), `docs/product/error-conventions.md` (diff), `docs/reference/output-names.md`, and the engine source the slice changed (`commands.ts`, `args.ts`, `events.ts`, `presentation.ts`, `protocol.ts`, `command-list.ts`, `schemas.ts`, `exports/*`, `execution/engine.ts`, `execution/settlement.ts`, `execution/reporting.ts`, `execution/command-list.ts`, `execution/help.ts`, `execution/command-context.ts`, `testing.ts`). Because the design asks things of the ORM, I also read prisma/orm on `origin/main`: `docs/oss/versioning.md`, ADR 330 (maturity levels), and the `init-output` entrypoint that ADR 0008 cites as the model for result schemas. There is no `.drive/CODE-REVIEW.md` in this repository.

## What the slice does, in system terms

The engine already wrapped every command's output. This slice changes what that wrapper promises:

- **Output form becomes a declared property of a command.** A result command prints one envelope under `--json`. It streams only if its definition says `streams: true` or `runsUntilStopped: true`; a session command always streams; a server command refuses `--json`. The engine decides the form from the routed command before parsing, so a failure before the handler uses the same form.
- **The envelope becomes a versioned public shape.** `formatVersion: 1` and `exitCode` on both envelopes, a fixed key order, `result` always an object. A stream starts with a `start` event carrying `formatVersion`.
- **New declarations on definitions:** `streams`, `runsUntilStopped`, `printsDocument`, `outputSchema`, and `maturity` on commands and flags.
- **Data lines move from strings to fields**, with the engine escaping. Strings stay accepted during migration.
- **The command tree becomes data** (`--help --json`), and the engine's shapes become JSON Schemas (`@prisma/cli-engine/schemas`), generated from arktype types that a type test holds equal to the TypeScript interfaces.

These are the right things to own in the engine. ADR 0008's split is sound: what every command shares is kept once in the engine; each command's own result is checked per command. Deciding the output form from the definition, not at run time, gives a reader of one command one form, which is the property scripts need.

## What looks solid

- **One place decides the form.** `RunState.streams` is set once from the routed command, and every write goes through `emitEnvelope` or the stream writer. Settlement functions no longer build stream frames themselves. This removes the duplication of five near-identical `emitFrame({kind: "result", ...})` blocks.
- **The exit code is in the envelope by construction.** `emitErrored` now takes the exit code and sets `settledExitCode` itself, so the envelope's `exitCode` and the process's cannot disagree.
- **The command list normalises.** It reports `streams` and `runsUntilStopped` as true for a session command, so a reader learns both from those two fields without knowing what a session command is.
- **Defensive reads for older definitions** (`def.maturity ?? "ga"`, `def.streams === true`) match ADR 0004's dev-channel window, during which product commands built by engine 0.10.4 run under 0.11.0.
- **The schemas module imports nothing from the engine at run time**, and its tests validate real runs against the schemas and pin the emitted JSON Schemas as snapshots. That is the right test of the architectural property: what the engine prints is what it publishes.
- **ADR 0008 is amended in place** for every decision the build made, as the spec required, and the plan and deferred list record the one consequence for slice 3 (data reported only in events).

## Findings

### S01. A command's "result schema" has no defined form, so `outputSchema` names something a reader cannot use

ADR 0008 says each command "exports its result's schema … under a `cli/<command>-output` entrypoint, as `@prisma/orm-toolchain/cli/init-output` does today", and the command list publishes that module specifier as `outputSchema`. The engine's own shapes are published as JSON Schema. The model the ADR points to is not: the ORM's `init-output` exports an arktype value named `InitOutputSchema` and a TypeScript type. So:

- The record does not say what the entrypoint exports (arktype, JSON Schema, both), under what export name, or whether a non-JavaScript reader can get it.
- `outputSchema` is a free string. Nothing checks that it resolves, or that it follows the `cli/<command>-output` pattern.
- The compatibility check (slice 2) is meant to compare "the command list and every schema" with the last release. It cannot compare per-command schemas until their form is fixed.
- Slices 3, 4 and 5 will each export result schemas across three repositories. Without a fixed form they will produce three forms.

This is the largest thing the design asks of the ORM and Composer, and the record leaves it open. Recommendation: add one paragraph to ADR 0008 fixing the form before slice 3 starts. For example: the entrypoint's default export (or a named export `outputSchema`) is a JSON Schema (draft 2020-12) object, produced the same way the engine produces its own from arktype; the package may also export the arktype type. Slice 2's check then imports the specifier and reads one known export.

### S02. Changing a command's output form is not listed as a breaking change

The output form of a command is now a declaration (`streams`, `runsUntilStopped`, the command's `kind`), and a reader must parse a bare envelope and a stream differently. ADR 0008's "What is compatible" paragraph lists breaking changes to fields, sets and exit codes, but not a change of form. This slice already changed the form of `auth login` and `git connect` by declaring `streams: true`. Before 8.0 that is allowed; after, a later release doing the same breaks every script that read one envelope.

Recommendation: add to the breaking list in ADR 0008: changing whether a command streams or runs until stopped, changing its kind, and moving it from `printsDocument` to data lines or back. The command list already carries these fields, so slice 2's check can enforce it with no new data.

### S03. The stream's reason to exist has no promise behind it

`auth login` and `git connect` now stream so that "a script without a browser" can read the URL while the command waits (`endpoint` event for `auth login`). ADR 0008 says of streams: promised are the fields, the `result` event, and the shape of each event; "not promised: which events appear, how many, or in what order". So the one thing these commands stream for, that an `endpoint` event with the URL appears before the command finishes, is outside the promise. A later release may drop it without breaking any stated rule.

Separately, the deferred list states a criterion for when a command streams ("commands whose events carry something a person must act on while they wait declare `streams: true`"), but ADR 0008 does not. Its only stated rule is that event-only data moves into the result.

Recommendation: in ADR 0008, (a) state when a command streams: when a reader needs something before the command ends; and (b) let a command promise specific events, for example by naming in its result schema module (or its definition) the event kinds it guarantees. A smaller alternative: promise that a command that streams reports every address a person must visit as an `endpoint` event before it waits. Either way the promise should exist where the dependency exists.

### S04. Maturity is a second scale beside the ORM's, and the record does not reconcile them

prisma/orm ADR 330 defines one maturity scale for Prisma 8 (Early Access, Preview, Release Candidate, GA) and says a user reads a level from two places only: a package's version and the start of a function's name (`preview_search`). It also says there are no feature flags. ADR 0008 adds a third place, help text and the command list, and rejects the name prefix for flags. That may well be right for a CLI, but:

- ADR 0008 does not cite ADR 330, so it reads as an independent scale using the same four words. Its rejection of `--preview-foo` gives "commands state their level only in help" as a reason, which restates the decision rather than explaining it against ADR 330's reasoning (the level is visible where it is used).
- The two scales can disagree. `@prisma/orm-toolchain` has a package level of its own under ADR 330. Its commands default to `"ga"` under ADR 0008. A command in an Early Access package would then report GA in the command list.
- The help sentence for every level below GA is "this command may change in a minor release". The four levels get the same sentence, so for a script there is no difference between `ea`, `preview` and `rc`. What each level promises is defined by the versioning policy that ADR 330 links to, not by the engine. The engine is writing a promise that belongs to the policy.

Recommendation: ADR 0008 names ADR 330's scale as the one it uses and says why a command or flag carries its level in help and the command list rather than in its name. It says that a command's level cannot be above its package's level. The help text points at the policy's meaning of the level (or says only the level's name) rather than inventing a promise.

### S05. The default of `"ga"` makes every undeclared command promised

A command or flag that declares no maturity is GA. Slice 2's check will read the command list and fail on breaking changes. Until slice 8 decides which commands are GA, the list therefore says all 91 commands and every flag are GA, and the check will hold them all to the 8.x promise. That is the opposite of what the plan records: "which are frozen as GA at 8.0 is decided later, possibly only the ORM's". The safe failure for a promise is to not make it by omission.

Recommendation: either the check (slice 2) does not enforce until slice 8 has set levels, and ADR 0008 says so; or the default is below GA during 8.0's run-up and becomes GA by an explicit decision. I prefer the first, because it keeps the engine's default simple and puts the temporary rule in the check, where it can be removed. Record it in ADR 0008 either way.

### S06. The command list uses `id` for the concept every other shape calls `commandId`

ADR 0008 rule 3: one concept has one name in every command that reports it. The envelope and every stream event call the dotted command path `commandId`. The command list calls it `id`, and `output-names.md` has to explain it as "the command's `commandId`". A reader joining the command list to envelopes now needs two names for one concept, in the document that exists to prevent that.

Recommendation: rename the command list field to `commandId`. The list is new in this slice, so nothing reads it yet.

Smaller related points in the same list, each a name used for two concepts (rule 3 again): `path` is a command path in the command list but a file path in the `artifact` event and in a diagnostic's `where`; `kind` is a closed set of command kinds in the command list but an open set for events and next actions. `kind` is defensible because the openness is per shape and stated in the schema. `path` is worth changing to `commandPath` in the command list for the same reason as `id`, or the output-names list should state the two meanings explicitly.

### S07. The command list's closed sets will make ordinary engine growth a breaking change

Under rule 6, a set of fixed values is closed unless its schema marks it open, and adding a value to a closed set is breaking. In `commandListType`, `kind` (`result | session | server`), flag `type` (`string | number | boolean | enum | statement`), positional `type` (only `string`) and `maturity` are closed. A new flag type in the engine (a path flag, a duration flag) or a new command kind would then be a breaking change to the command list, even though no existing reader's command changed.

Recommendation: decide the openness of each command-list set in ADR 0008. My view: flag `type` and command `kind` should be open, because the engine will grow them and a reader can fall back to treating an unknown flag type as a string; `maturity` can stay closed, since its scale is fixed by policy. Positional `type`, a field with one possible value, could be dropped until there is a second.

### S08. A command that runs until stopped can report two different results for the same stop

For a `runsUntilStopped` result command (Composer's `dev`), what the envelope's `result` holds after SIGINT depends on how the handler was written: if the handler throws the abort, the engine settles `{}` (`settleAborted` to `settleStopped`); if it catches the signal and returns, the engine prints the handler's own result. ADR 0008 rule 7 says one command has one result type, and the command's published schema describes it. If that schema has required fields, `{}` fails it.

Recommendation: in ADR 0008, say what a stopped command's result is. Either the engine always settles `{}` for a stop, ignoring a returned result, and the command's schema must accept `{}`; or the command's result schema must make every field optional. The first is simpler and matches session commands. This matters to Composer, which builds `dev` in slice 5.

### S09. The schemas subpath makes arktype values part of the engine's public surface

`@prisma/cli-engine/schemas` exports the JSON Schemas and also `envelopeType`, `streamEventType`, `diagnosticType` and `commandListType`, which are arktype values. Once exported, a reader can depend on them, and an arktype major release, or a change in how these types are composed, becomes a change to the engine's public surface. ADR 0008 only promises JSON Schema. The spec says the schemas are "generated from arktype definitions", which describes how they are built, not what is published.

Recommendation: export only the JSON Schemas (and the TypeScript types already exported from the main entry), or state in ADR 0008 that the arktype values are published and covered by the engine's versioning. Exporting the arktype values only for tests is not a reason to publish them; tests can import from `src`.

Related: the schemas exist only as values computed when the module is imported. A reader in another language, or a CI job that wants to compare two releases' schemas, has to install the package and run Node. Shipping the generated files in the package (they are already generated as test snapshots) would make them usable without running code. This is a consideration for slice 2, not a defect here.

### S10. `CliStructuredError.toEnvelope()` no longer returns what the record calls an envelope

After this slice "envelope" means the object with `formatVersion`, `ok`, `commandId`, `exitCode`. `toEnvelope()` returns `{ ok: false, ...diagnostic }`, which is neither an envelope nor a diagnostic. The spec keeps the method, correctly, because it is how one engine copy reads an error built by another, so renaming it breaks cross-copy recognition. But the name now says something the system does not mean.

Recommendation: keep `toEnvelope()` as the cross-copy protocol, add `toDiagnostic()` for new callers, and record the rename for the next engine release that may break cross-copy reading (a major, after 8.0) in the deferred list. No change in this slice beyond the note.

### S11. `commandId` for a run that reaches no command

For an unknown command, `settleUnhandled` sets `commandId` to the words typed joined by dots, so `prisma foo bar --json` reports `commandId: "foo.bar"`, a command that does not exist. `help` and `version` are also used as command IDs without being reserved against a real command of that name. A reader that dispatches on `commandId` (the ADR calls it "the schema-dispatch key") can receive IDs that name no command.

Recommendation: in `output-names.md`, say that `commandId` on an envelope whose run reached no command is the words given, not a command, and list `help` and `version` as reserved. Optionally, have the engine refuse a mounted command named `help` or `version` at assembly.

## ADR 0008's reasoning

The record is clear, keeps to plain language, and explains its main choice (one envelope for a result command) against the stream-only alternative with comparable tools. The amendments are well marked. Points on its reasoning, beyond the findings above:

- **Its scope is broader than the engine.** It states rules for three repositories, and slices 3 to 5 depend on them. That is appropriate, since the promise is to the whole `prisma` command, but it raises the cost of leaving S01, S02, S03 and S07 open: each will be decided three times otherwise.
- **The format version and the engine's own version.** `FORMAT_VERSION` lives in the engine, which ADR 0004 versions independently of the CLI, while the record says the format "changes only in a major release" of the CLI. That holds only while engine releases that change it are tied to CLI majors. A sentence saying that the compatibility check fails on any change of `formatVersion` within 8.x would close it.
- **The data-line migration** (strings accepted until every command returns fields, then refused) is sound and avoids double escaping. The record names the end state; the deferred list should carry the engine release that refuses strings so it is not forgotten after slice 5.
- **Session command versus `runsUntilStopped`.** The record now has two ways to say "runs until stopped": the session kind and a declaration on a result command. The difference is that a session command has no result. That is a real difference, and the command list makes the overlap harmless by reporting `runsUntilStopped` for both. No change needed; S08 is the one place the overlap leaks.

## What the design asks of the ORM and Composer

Collected so the later slices can plan for it:

- Raise the engine peer to 0.11.0 and release, which lifts the dev-channel exceptions recorded in `packages/cli/scripts/conformance.ts`. A CLI release is refused until both have.
- Declare `runsUntilStopped: true` on Composer's `dev`, and `streams: true` on any command a reader must read from while it runs. Move data reported only in events into results.
- Return data lines as field arrays and drop their own `dataLine` helpers; declare `printsDocument` where they print a document (`contract print`).
- Export each command's result schema, in a form ADR 0008 does not yet fix (S01), and declare it as `outputSchema`.
- Declare maturity on commands and flags, consistent with their package's level under ADR 330 (S04, S05).
- Rely on `CliStructuredError.toEnvelope()` staying, since their errors are read across engine copies.

## Test strategy at the architectural level

The properties that matter are: a reader of one command always gets one form; the envelope's exit code is the process's; what the engine prints validates against what it publishes; and the published schemas change only on purpose. The tests cover each: `output-forms.test.ts` for forms by declaration and before-handler failures, `schemas.test.ts` validating real runs against the schemas and pinning the emitted JSON Schemas as snapshots, and `schemas.type-test.ts` holding the arktype types equal to the interfaces. The test files are organised by these properties (output forms, data lines and maturity, command list, schemas), which matches the system's own partition.

Missing at this level: no test asserts that a command's declared form survives into the command list for definitions built by an older engine (the defensive reads), which is the case the dev-channel window creates. That belongs to the code-review pass to weigh.

## Out of scope for this pass

- Correctness of signal handling, escaping, and settlement ordering: code-review pass.
- Whether help text and the conventions documents teach a new reader well: a devrel concern, not reviewed here.
- Whether all 91 commands should be brought in line before 8.0: settled in the plan, not reviewed here.
