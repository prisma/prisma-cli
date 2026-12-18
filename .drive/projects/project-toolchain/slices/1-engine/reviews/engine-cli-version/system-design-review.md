# System-design review: `ctx.cli` (engine 0.12.3)

Range: `origin/main...HEAD` on `claude/engine-cli-version` (one commit, `aef34b4d`). Spec: `spec.md` in this directory (inferred). Lens: architect.

Read: `AGENTS.md`, `packages/cli-engine/AGENTS.md`, ADR 0001, ADR 0004, ADR 0008 (maturity and engine sections), `docs/oss/versioning.md`, `docs/reference/glossary.md`. There is no `.drive/CODE-REVIEW.md` in this repository.

## What the change adds

A new field on the handler context, `ctx.cli: { name, version }`, filled from the `name` and `version` the shell passes to `createCli`. The motivating consumer is the ORM's `init`, which must install the exact `prisma` that is running instead of `prisma@latest`. The engine is bumped 0.12.2 to 0.12.3, consumer manifests follow, and the dev-channel conformance exceptions are rewritten so the products (which still peer 0.12.2) can be installed beside the shell's 0.12.3.

## Subsystem fit

- The fact belongs to the engine. The engine already holds the name and version (`createCli` spec) and already uses them for `--version`, telemetry and `{bin}` substitution. Handing them to commands through the context is the established way commands learn about their world (`cwd`, `env`, `host`), and it keeps commands from reading `process` or their own `package.json`.
- Placement beside `ctx.host` is right, and the split is clean: `host` describes the machine, `cli` describes the product running. The shape `{ name, version }` mirrors `Host.runtime`, so the two read as siblings.
- Dependency direction is unchanged: families read a field from the engine they peer.
- Versioning follows ADR 0004 and `versioning.md`: the change is additive to the handler contract, so a patch under the engine's pre-1.0 rule (breaking bumps the minor). I checked that no family or test outside the engine constructs a `CommandContext` by hand, so the new required field breaks no implementer.
- Conformance exceptions follow ADR 0004's "while the products catch up" section: one `dev`-only exception per product, with a `removeWhen`. The installed `@prisma/orm-toolchain@8.0.0-rc.29` and `@prisma/composer-cli@0.45.0` both peer `@prisma/cli-engine` 0.12.2, which matches the new `familyPin`s; the stale 0.10.4 and 0.12.1 entries are gone.
- The test sits beside the `ctx.host` test and sets the values through `createTestCli`, whose new `name`/`version` options mirror `createCli`'s. Symmetric and at the right level (engine contract, through the public test harness).

## Findings

### S01 — `ctx.cli.name` is the binary name, but the field is documented as the thing a command installs

- **Location:** `packages/cli-engine/src/context.ts` lines 138–144 (doc on `cli`); `packages/cli-engine/src/execution/engine.ts` line 250 (`cliName` is "the name of the binary the user ran, substituted for `{bin}`").
- **Issue:** `createCli`'s `name` is the command name used for help and `{bin}` substitution (`CLI_NAME = "prisma"`). It is not a package name. Two packages run this shell, `prisma` and `@prisma/cli`, and both pass `name: "prisma"`. The new doc says a command "that installs or names its own CLI, such as `init` adding `prisma` to a project, takes the version from here". Read cold, a consumer will write `` `${ctx.cli.name}@${ctx.cli.version}` `` as the npm specifier. That works today only because the binary and the package happen to share the name `prisma`, and because `prisma` and `@prisma/cli` publish in lockstep at the same versions (`versioning.md`). The field's meaning ("the command users type") and its advertised use ("what to install") are two different concepts carried by one name.
- **Suggestion:** Say in the doc what each part is: `name` is the command users type (the value `{bin}` becomes in help), and `version` is the running CLI's version, which is also the version `prisma` is published at. If the engine should not promise a package name, say that a command that installs the CLI names the package itself and takes only the version from here. Alternatively, if no consumer needs `name`, drop it and expose `ctx.cli.version` alone, which is the one fact the motivating case needs. Either is fine; the problem is leaving the binary name looking like a package name.

### S02 — `Invocation` carries the CLI's identity as two loose fields

- **Location:** `packages/cli-engine/src/execution/engine.ts` lines 248–252 and 449–450; `packages/cli-engine/src/execution/command-context.ts` line 205.
- **Issue:** `Invocation` gains `cliVersion` beside `cliName`, and `makeContext` reassembles them into `{ name, version }`. The concept now exists as one object on the context and as two parallel fields internally. Small, internal, and not wrong, but it is the kind of drift that grows (the next fact about the CLI becomes a third `cli*` field).
- **Suggestion:** Optional. Hold `readonly cli: { name; version }` on `Invocation` and pass it through, with `{bin}` substitution reading `invocation.cli.name`. If that rename touches too many internal call sites for this change, leave it.

## Out of scope for this pass

- Whether `prisma@<version>` resolves on npm for dev builds and PR previews (the version of a dev build is `-dev.N`; pkg.pr.new previews are not on npm). That is a failure-mode question for the code-review pass and for the ORM's `init` change.
- `config-loader.ts` already builds `prisma@${cliVersion}` for its install hint through a separate parameter. Moving it onto the same source is a reasonable follow-up, not part of this change.
