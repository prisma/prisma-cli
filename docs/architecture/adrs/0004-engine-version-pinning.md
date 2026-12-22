# ADR 0004 - One engine per install: peers on product CLI packages, engine-free libraries

## Status

Accepted (operator, 2026-08-13). The engine-versioning sub-decision was ruled the same day: the engine versions independently.

## Context

The unified CLI is assembled from packages published by three repositories: this repo publishes the shell (`@prisma/cli`) and the engine (`@prisma/cli-engine`); the composer and prisma/prisma repos each publish a command-family package the shell mounts. The engine must exist exactly once in any installed tree that runs the CLI: families construct their command objects with the engine they resolve, the shell executes them with the engine it resolves, and while structured errors deliberately survive two copies (`Symbol.for` markers, test-pinned), execution and signal behaviour across copies is unsupported by ruling.

Under the original arrangement — every family carrying the engine in `dependencies` with an exact pin — that invariant held only when every published pin agreed exactly. It failed in practice: at the time of this decision, installing `@prisma/cli` resolved **three** engine copies (the shell's, plus one each dragged in by `@prisma/composer` and `@prisma/orm-toolchain`, both pinning an older engine). The conformance checker (S6) reports this at publish time, but pins can only detect the problem in trees we publish; nothing prevents npm from assembling a duplicated tree from versions that individually looked fine. Two further costs: every engine release forced a four-repo republish train (engine → composer → prisma/prisma → shell) even for releases that did not change the engine, and applications depending on `@prisma/composer` as a *library* installed an engine copy their code never imports, because the library and the command family shared one manifest.

## Decision

The dependency tree the strategy targets:

```text
app
├── prisma CLI (@prisma/cli)          the one binary users run
│   ├── @prisma/cli-engine            dependencies, exact — the single real engine
│   ├── @prisma/composer-cli          dependencies, exact
│   │   └── @prisma/cli-engine       peerDependencies, exact
│   └── @prisma/orm-toolchain         dependencies, exact
│       └── @prisma/cli-engine       peerDependencies, exact
├── @prisma/composer                  library; NO engine relationship
└── @prisma/orm-postgres              library; NO engine relationship
```

Per edge:

1. **app → CLI**: a range the user writes, of the same kind as their database package's line, because `prisma` takes the ORM's major and minor version from release 8.0 ([ADR 0007](0007-no-second-copy-of-a-product.md), Consequences). The CLI is an application: a given CLI version fixes the versions of its product packages, so `npx prisma@<v>` always runs the same product code. Its other dependencies can move within their ranges.
2. **shell → product CLI packages**: exact pins in `dependencies`. A range here would let the CLI's behaviour change on the registry without a shell release. This covers the packages whose code runs the commands. It does not cover `@prisma/management-api-sdk`, which the shell lists with a caret (amended below).
3. **product CLI packages → engine**: an **exact `peerDependency`** (plus a `devDependency` at the same version for the package's own tests). The shell supplies the one engine that satisfies every peer. Peers resolve against the ancestor, so exactly one engine exists in any tree shape npm can assemble, and a version conflict is an **install-time error** rather than a silent second copy.
4. **product libraries**: no engine relationship of any kind. Applications depend on libraries; only the CLI depends on product CLI packages; product CLI packages reach applications only transitively through the CLI.

**Consequence for packaging:** a product may not mix its application-facing library and its command family in one published package, because a peer on the combined package would be auto-installed for every library consumer. The ORM already conforms (`@prisma/orm-toolchain` is dev/CLI-only; applications reach its vite plugin through `@prisma/orm-postgres`'s forwarded export). Composer splits: `@prisma/composer-cli` takes the family, the testing surface and the bin; `@prisma/composer` keeps the library exports and drops the engine entirely. The import graphs were verified disjoint before the split was scheduled, so it is a packaging change, not an untangling.

**Amended 2026-11-30.** The ORM half of this paragraph, and edge 4's "product CLI packages reach applications only transitively through the CLI", no longer hold for the ORM. Since prisma/orm ADR 329 (2026-11-24) an application lists `@prisma/orm-toolchain` and `@prisma/orm-framework` in its own `package.json`, because its config, its migration files and the vite plugin use them. The toolchain still names the engine as an exact peer and the application still does not list the engine. But the toolchain is now also installed for the application, so when the application's toolchain and the CLI's are different releases, the installed tree can hold two engines, one for each. Edge 3's "exactly one engine exists in any tree" therefore holds for the CLI's own tree, not for every application's; what holds for an application is one engine for the product code a command runs, because ADR 0007 makes the CLI run only the toolchain copy the project has. A project's config file is an exception that is harmless today: it imports `definePrismaConfig` from `prisma/config`, which resolves to the project's own `prisma` and its engine, so a global `prisma` reading that config loads a second engine copy for that one function. The config marker it stamps is a plain value, read by shape. What happens when the application's copy and the CLI's copy are separate installs is decided in [ADR 0007](0007-no-second-copy-of-a-product.md).

**Amended 2026-12-22: the shell lists `@prisma/management-api-sdk` with a caret.** The SDK is a peer of the engine and of `@prisma/compute-sdk`, and Composer's packages depend on it with a caret, so the shell and Composer have to resolve one version. When they do not, Yarn installs the packages that have it as a peer, directly or through the engine, once per version, and the project and `prisma` get separate copies of `@prisma/orm-toolchain` ([ADR 0007](0007-no-second-copy-of-a-product.md)). An exact version guarantees that mismatch as soon as the SDK publishes again, which it does several times a week. The reason for exact pins hardly applies to it: the SDK is a small HTTP client plus types generated from the management API, and its published JavaScript is identical in 1.80.0, 1.110.0, 1.119.0 and 1.126.0. What a command does is decided by the API, which serves every installed `prisma` the same way. The cost is that a user's `prisma` can run an SDK newer than the one it was tested with. List the same range as the pinned Composer release where possible: Yarn's lockfile holds one version per range as written, so two different ranges can stay on two versions in a project that updates, until it runs `yarn dedupe @prisma/management-api-sdk`. Nothing keeps the two ranges equal today, and the Yarn check below does not notice when they differ, because it starts without a lockfile.

**Exact now, range later.** During the rc line the engine breaks its consumers deliberately, slice by slice, so a version range would be fiction. Post-GA, the recorded destination is widening the peers to a range under a written engine compatibility contract, so a non-breaking engine release ships in the next shell release with zero family republishes. Widening is a deliberate future decision against that contract, not a drift.

**Engine versioning — RULED (operator, 2026-08-13): the engine versions independently.** Under the shell lockstep it previously shared, every CLI release manufactured a new engine version — and obliged every product to publish a new peer version — whether or not the engine changed. Decoupled, an engine version means "the engine changed", the exact peers stay valid between real engine changes, and the products only have to move when there is a real change to move to. Mechanically: the engine is excluded from `set-version.ts`'s lockstep (alongside `@prisma/compute`), follows honest pre-1.0 semver (breaking bumps the minor), and publishes at its own manifest version, with an already-published version treated as a no-op by the publish workflow.

## Enforcement

The conformance checkers in both publishing repos are the mechanism, evolved from pin-equality to this strategy:

- **Peer satisfaction**: the shell's engine version must satisfy every mounted family's engine peer. Replaces pairwise pin comparison.
- **Singleton install**: the packed shell tarball, installed into a clean sandbox, resolves exactly one engine copy — with **no exception list**. Under peers a mismatch fails at install, so the S6-era recorded exceptions are deleted the moment the first tandem release lands the peers.
- **One copy of each product package under Yarn** (added 2026-12-22): npm and Yarn place packages with peers differently, so in pull request CI `scripts/check-yarn-install.mjs` installs the packed `prisma` with Yarn 4, runs `prisma orm init` and `prisma contract emit`, and requires exactly one installed copy each of `@prisma/orm-toolchain`, `@prisma/orm-framework` and `@prisma/composer`.
- **Engine-free libraries**: a library package's packed output names the engine in no import and in no consumer-installed dependency field.

**While the products catch up to a new engine version** (added 2026-11-23). Every merge to `main` publishes the engine, so an engine change has to merge before any product can require it. The pull request that bumps the engine records one exception per product, and per older engine version that product's release or development build may still require, in `packages/cli/scripts/conformance.ts`, limited to the `dev` channel. Pull request CI and the development build pass; a release of the CLI is still checked without the exceptions and is refused until every product requires the engine version the shell ships. During that window a development build installs two engine copies, the shell's and the one the products require. The pull request that pins the products' new releases removes the exceptions, and it must pin every product at once: a release pull request that pins only one passes its own checks and is then refused at publish.

## Cases considered

- *User installs the CLI alone* (global, `npx`, devDependency): peers guarantee one engine regardless of how the package manager arranges the tree.
- *App depends on a product library and the CLI*: the library carries no engine, so no duplication is possible through that route. This case was unsolvable under `dependencies` pinning and is the reason peers plus the split were chosen.
- *Release skew between the component repos*: an unsatisfied exact peer fails at install/publish-check time instead of shipping a duplicated tree; with the engine versioned independently, skew windows open only when the engine actually changes.
- *Two CLI versions in one monorepo*: nested and isolated; each tree satisfies its own peers.
- *CLI ↔ library version skew* (the app's `@prisma/composer` vs the CLI's `composer-cli`): explicitly **not** a duplication problem and not addressed here; it is a compatibility-policy question (support floor or runtime detection) that needs its own owner. Since 2026-11-30 the shell detects it at run time and refuses the command ([ADR 0007](0007-no-second-copy-of-a-product.md)); the policy is recorded in ADR 0007's Consequences and in [versioning](../../oss/versioning.md).

## Alternatives considered

- **Exact pins in `dependencies` everywhere (status quo ante).** Detects duplication only in published combinations; silent duplication in assembled trees; maximal republish train; forces an engine install on library consumers. Rejected on the library case alone, which no amount of pin discipline can fix.
- **Range peers immediately.** Removes the train now, but promises compatibility the rc-line engine deliberately does not offer; a family built against engine N running against engine M is exactly the untested-across-copies behaviour the invariant exists to avoid. Deferred, not rejected.
- **npm `overrides` guidance for affected users.** Overrides work only at the application root and shift the burden to every consumer. Not a strategy.
