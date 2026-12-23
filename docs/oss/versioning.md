# Versioning

This page covers the **version contract** the unified Prisma CLI offers to its users, and the **mechanism** that delivers it. The first half is the policy you can rely on; the second half is the procedure maintainers follow to honour it. The model (scripts, workflow, and this document) is ported from [prisma/prisma](https://github.com/prisma/prisma) by operator ruling (2026-08-10): this repo adopts that versioning machinery *and* its version number — the unified CLI takes over the `8.0.0-rc.N` line.

## The Prisma 8 RC line

Before release 8.0, which is `8.0.1`, Prisma 8 shipped as release candidates, versioned `8.0.0-rc.1`, `8.0.0-rc.2` and so on. There is no `8.0.0`. Release candidates could include breaking changes, and had no patch releases: a fix shipped as the next `rc.N`. The next section says how versions go from release 8.0.

Versions are immutable on npm. A broken release uses up its number: skip it, and never reuse it.

For `prisma` and `@prisma/cli`, **every release publishes under `next`, and `latest` moves later**, when a maintainer promotes the version with a run of [`publish.yml`](../../.github/workflows/publish.yml) that sets `promote-version`. The ORM and Composer do the same. A CLI release usually ships beside ORM and Composer releases, and the reason for the split is to check those releases together, installed from npm by exact version, before `npm install prisma` gives them to users (December 2026; from the 2026-08-25 cutover until then, every release went straight to `latest`, and before that the RC line lived on `next`). Merging a version-bump PR publishes under `next`; promoting moves `latest`; both are a maintainer's deliberate act. `@prisma/cli-engine` is the exception: nothing installs it by tag, because every package that uses it pins an exact version, so it still publishes under `latest` at its own version bump. Existing installs are unaffected — lockfiles pin resolved versions.

## From release 8.0: the ORM's major and minor

From release 8.0, `prisma` takes the major and minor version of the ORM it carries (decided with Will on 2026-12-16). The first `prisma` that carries a new ORM minor has the ORM's version, and each later `prisma` release that carries the same minor raises the patch number. The first `prisma` that carries ORM 8.4.0 is 8.4.0. A later `prisma` release that carries the same ORM, for a change in this repository or a new Composer release, is 8.4.1, 8.4.2 and so on. Release 8.0 itself, which the ORM publishes as 8.0.1, is `prisma` 8.0.1.

The reason is how applications update. An application lists `prisma` with the same kind of range as its database package: `"prisma": "^8.3.0"` beside `^8.3.0` on a GA database package, and `"prisma": "~8.3.0"` beside `~8.3.0-ea.0` on one below GA. With the same major and minor, the range that moves the ORM to 8.4 moves `prisma` to the `prisma` that carries it, and a `~` range that holds the ORM on 8.3 holds `prisma` on a release that carries 8.3. With numbers of its own, `prisma` could leave the application's ORM behind, and every ORM command would stop with `CLI.SECOND_PACKAGE_COPY`.

What it costs: a `prisma` feature release is a patch number, and a breaking change to a GA `prisma` command waits for the ORM's next major. Composer keeps its own `0.x` numbers until it is GA (Composer ADR-0072), and then takes the same major and minor. Until then an application that uses Composer lists Composer, `prisma` and its ORM packages at exact versions, the ORM's being the version that Composer release names.

Before release 8.0, while the ORM is at `8.0.0-rc.N`, `prisma` keeps its own `8.0.0-rc.N` counter: every such version shares major and minor 8.0, and the ORM's own versioning asks applications to list each package at one exact version.

Development builds keep the form `<version>-dev.N`, such as `8.0.1-dev.12`. No range an application writes on a release accepts one, so they are installed only by the `dev` tag, as before.

To roll a release back, promote the earlier release in each repository with `allow-downgrade` on: the ORM's first, then Composer's, then `prisma`'s, each started after the one before it has finished. A rollback does not wait for the others the way a promotion does, and `pnpm promote-together` does not do rollbacks. `pnpm bump-version` refuses when the ORM pin has moved back to an earlier major or minor than `prisma`'s.

`pnpm bump-version` computes the next version from the root version at `HEAD` and the `@prisma/orm-toolchain` version `packages/prisma/package.json` pins ([`determine-version-utils.ts`](../../scripts/determine-version-utils.ts)). `pnpm check:version`, run by the pull request's `Test` job and by the publish workflow's release job, refuses a version whose major and minor differ from that pin, or one from before release 8.0 (`8.0.0-rc.N`) while the other is from after it.

**History of the bare `prisma` name.** Its `latest` served Prisma 7 (`7.9.1`) until the 2026-08-25 cutover, so the v8 RC line lived on `next` while it matured. The product-family packages (`@prisma/composer-cli`, `@prisma/orm-toolchain` and their siblings — not this repository's three) were never held back — all new names with no version-7 audience — so they always published releases straight to `latest`, pre-release versions included, and this repository followed `latest` for them (operator ruling 2026-08-17). From December 2026 they publish releases under `next` like this repository, and it follows `next`, falling back to `latest` ([release-automation.md](release-automation.md)).

The move onto the RC line was a one-time bump from the pre-8 base to `8.0.0-rc.1`, in August 2026. Until release 8.0, `pnpm bump-version` advanced that counter.

## `prisma/config` keeps working until Prisma 9

Every application's `prisma.config.ts` imports from `prisma/config`. A config file that compiles and loads with one 8.x release does so with every later 8.x release. This is about writing a config. Code that does more with the `ServiceConfig` type, such as reading a field or listing every key, may need a change when the table below allows one. The rules below bind once a release from 8.0 onwards contains the export or type; before that, it may change.

The promise covers every export (`definePrismaConfig` and `ServiceConfig`, although `ServiceConfig` comes from `@prisma/compute-sdk`, which is `0.x`), the `service` and `skills` sections, which this repository owns, and the engine's `parent` key. What the `orm` and `deploy` (formerly `composer`) sections accept is covered by the ORM's and Composer's own policies.

| Compatible | Breaking, so it waits for Prisma 9 |
| --- | --- |
| A new export | Removing or renaming an export |
| A new optional field of `ServiceConfig` (a file that already used that key with another type may stop compiling; `prisma deploy` already refused it) | Removing or renaming a field, adding a required one, or making an optional one required |
| A field accepting more values | A field accepting fewer values, such as `build` no longer accepting `null` |
| A new section, typed or not, under a name no earlier 8.x release accepted | Giving a type to a section or key an earlier 8.x release accepted |
| | A new required type parameter of `definePrismaConfig` |

The `CLI Compatibility` job runs `pnpm check:config-surface` on every pull request. It fails when:

- the built exports or their types, including those from other packages, differ from the record in [`packages/prisma/config-surface.txt`](../../packages/prisma/config-surface.txt);
- a config file in [`packages/prisma/tests/config-compat.type-test.ts`](../../packages/prisma/tests/config-compat.type-test.ts) no longer compiles, even if the record was updated.

**To make a compatible change**, or when a dependency or tool update changes the record, run `pnpm check:config-surface --update` from the repository root and commit the record in the same pull request. Add a config to the type test for anything new. Never edit or remove a config to make a change pass. The `@ts-expect-error` cases at the end only prove that the types are not `any`, so they may change when the types deliberately accept more.

**Loading is not checked here.** A reviewer compares a change to any of these with the promise: the engine's loader ([`config-loader.ts`](../../packages/cli-engine/src/config-loader.ts)), the `service` validator ([`deploy/config.ts`](../../packages/cli/src/commands/deploy/config.ts)), the `skills` validator ([`skills/config.ts`](../../packages/cli/src/commands/skills/config.ts)), and [`runtime.ts`](../../packages/cli/src/runtime.ts), which passes a `composer` section on as `deploy`, so that files using the old name still load. A new `ServiceConfig` field must also be added to the `service` validator, or `prisma deploy` refuses it; `pnpm typecheck` fails until it is.

## Lockstep across the workspace

Every lockstep workspace package — publishable, private, and the workspace root — carries the same `version`. One read of root [`package.json`](../../package.json) answers "what version is this code?" for the repository.

**Exceptions:** `@prisma/compute` versions independently, pending extraction to another repository (operator ruling 2026-08-10), and keeps its own publish workflow ([`publish-compute.yml`](../../.github/workflows/publish-compute.yml)). `@prisma/cli-engine` also versions independently ([ADR 0004](../architecture/adrs/0004-engine-version-pinning.md), operator ruling 2026-08-13): an engine version means "the engine changed", not "the CLI released", which is what keeps the exact peer pins the product CLI packages hold on it cheap — they change only when the engine actually moves. The engine follows honest pre-1.0 semver (a breaking change bumps the minor); bumping it is one command — `pnpm bump-cli-engine-version <patch|minor|X.Y.Z>` — which edits `packages/cli-engine/package.json`, the `workspace:<engine version>` pin in every consumer manifest (`packages/cli`, `packages/prisma`), and the lockfile together, landed as a reviewed commit like any other version change (run it in the PR that changes the engine). Both packages are hard-excluded in [`scripts/set-version.ts`](../../scripts/set-version.ts), which still sweeps their `workspace:` pins on lockstep siblings so those never go stale. At publish time the engine ships at its own manifest version **under `latest`**, on the first publish run that carries the bumped version — normally the merge of the PR that bumped it. That is the rule `prisma` and `@prisma/cli` followed until December 2026 — a deliberately merged version-bump PR publishes a version under `latest` — and the engine keeps it, because nothing installs the engine by tag: every package that uses it pins an exact version. `prisma` and `@prisma/cli` now publish under `next` and are promoted to `latest` separately. An already-published engine version is a no-op. The engine has no dev builds, for two reasons. First, the product CLI packages peer it at an exact release version, and so do their dev builds, so a dev-stamped engine would satisfy none of them and `npm install prisma@dev` would fail. Second, a dev build would expose nothing: CI refuses any change to the engine's published contents that does not bump its version, and that merge publishes the new version, so merged engine work is never unreleased. (Before 2026-08-26 the workflow published the engine inside the dev-build half under `--tag dev`, so a new engine version reached the registry with its `latest` tag stuck on the previous version until an operator moved it by hand — `0.2.x` and `0.3.0` shipped that way.) The engine's own line continues from `0.1.0` (after the published `0.0.x` series); the `8.0.0-rc.N` engine versions that shipped while it was still in lockstep are burned values — they exist on the registry, nothing pins them, and version numbers are never reused.

The lockstep set is: the workspace root, `packages/cli`, `packages/prisma`, `packages/cli-telemetry`, `packages/cli-conformance`, and `packages/tsconfig`. Private packages are never published (`pnpm publish` skips them), but they still version in lockstep so a contributor cloning the repo at any commit sees one consistent answer to "what version is this code?". Workspace-internal dependencies are pinned as `workspace:<version>` (e.g. `workspace:8.0.0-rc.1`); pnpm resolves them locally during development and rewrites them to the exact version at publish time, so every published package carries an exact-version pin on its siblings.

How the packages published by *other* repositories relate to the engine's version — the product CLI packages the shell mounts, and the product libraries applications install — is governed by [ADR 0004](../architecture/adrs/0004-engine-version-pinning.md): product CLI packages declare `@prisma/cli-engine` as an exact peer dependency the shell satisfies, and product libraries carry no engine relationship at all.

## Which product versions a CLI ships

**A release of the CLI depends only on released versions of the products; a dev build of the CLI depends on their dev builds** (operator ruling 2026-08-17). The two channels are kept apart by two mechanisms:

- The committed manifests hold the products' **released** versions, and [`update-product-versions.yml`](../../.github/workflows/update-product-versions.yml) keeps them current — so `main` always points at released versions, and every version change is a pull request that CI has tested. That workflow also releases the CLI, so a product release reaches npm under `next` without a maintainer ([release-automation.md](release-automation.md)). A release publish uses those pins exactly as committed, which is what keeps a release reproducible from its tag. Pointing at released versions is not the same as being ready to release: a released version can still be unusable, and what proves the difference is the conformance checks passing on the release channel.
- A **dev** publish rewrites them to each product's `dev` dist-tag in CI, ephemerally, exactly as it rewrites the CLI's own version. The build and the conformance checks run after that rewrite, in the same run, so a broken product dev build fails the dev publish instead of shipping inside it.

This is enforced, not remembered: the conformance checks refuse to publish a release whose dependencies include any `-dev.` version. `prisma@8.0.0-rc.3` shipped two of them — `@prisma/composer@0.6.0-dev.16` and `@prisma/orm-toolchain@8.0.0-rc.1-dev.40` — because nothing looked.

**Reached 2026-08-17:** the committed manifests hold `@prisma/composer-cli@0.7.0` and `@prisma/orm-toolchain@8.0.0-rc.2`, both released, both declaring `@prisma/cli-engine@0.1.1` as an exact peer. The release channel's conformance run reports nothing — no dev dependencies, one engine in the installed tree, and no recorded exceptions left. Before this the manifests held dev builds and `prisma@8.0.0-rc.3` shipped them.

## Dist-tag convention

The npm registry exposes the CLI packages under these dist-tags:

- **`latest`** — what a bare `npm install` gets: the newest promoted release, RC or stable. Only promoting a release moves it. A publish dispatch refuses `latest` as its dist-tag. From the 2026-08-25 cutover until December 2026 a merged release PR published here directly; before the cutover `latest` stayed on the pre-8 CLI and the RC line lived on `next`.
- **`next`** — every release, as soon as it publishes: a merged release PR publishes here automatically, and a publish dispatch re-run publishes here too. It is ahead of `latest` while a release waits to be checked and promoted, and names the same version once promoted. It does not go stale, because every release moves it; the exception is a rollback, after which it still names the withdrawn release until the next release moves it. History: from the 2026-08-25 cutover until December 2026 releases went straight to `latest`, nothing moved `next`, and by November it still pointed at `8.0.0-rc.10`, so `npx prisma@next` silently installed a CLI 26 releases old. It was removed on 2026-11-30 for that reason, and came back as the staging tag in December 2026. It is called `next` and not `rc` because the ORM's docs already use "RC" for the release-candidate stage of a version.
- **`beta`** — reserved for hand-cut previews ahead of significant changes, published by dispatching the workflow with that dist-tag. Routine releases do not use this tag.

- **`dev`** — every routine push to `main` publishes `<base>-dev.<run>` here automatically (operator ruling 2026-08-13, superseding the earlier "no dev channel" ruling). The suffix derives from the workflow run number and is stamped ephemerally in CI, never committed, so release versions remain exactly what a commit says. The channel exists so a product's new version reaches a working CLI without a human: every push to `main` ships a dev build. A product release goes further and cuts a real release on its own; see [release automation](./release-automation.md). Only a release for a change in this repository alone is a human act, and so is promoting any release to `latest`.

  **Every** run of the publish workflow ships a dev build, including the one that cuts a release — the release publish is an additional half, not an alternative (operator ruling 2026-08-18). When they were alternatives, the release commit was the one merge to `main` that never reached the dev channel, so `dev` named an older version than the release until an unrelated commit landed. The two halves run as separate jobs, so a failing dev build never holds back the release: the dev build takes the products' dev builds, which can disagree with each other while the versions a release pins are fine (on 2026-12-02 Composer's dev build pinned ORM 8.0.0-rc.26 while the ORM's dev build was 8.0.1-dev.42, and the dev check's failure stopped 8.0.0-rc.37 from publishing). The dev build is published as its own version rather than by moving the `dev` tag, because OIDC trusted publishing authorises `npm publish` and nothing else. The dev channel covers `@prisma/cli` and `prisma` only. The engine has no dev builds; [Lockstep across the workspace](#lockstep-across-the-workspace) gives the reasons.

The publish workflow logs in to npm through OIDC trusted publishing, for promotions as well as publishes. npm lets a trusted publisher move a dist-tag on a version already on the registry once the package's trusted publisher has "Allow npm dist-tag" ticked, so no npm token is stored anywhere; see [Procedure: promote a release to `latest`](#procedure-promote-a-release-to-latest).

PR previews go through [`pkg.pr.new`](https://pkg.pr.new) ([`preview-cli-package.yml`](../../.github/workflows/preview-cli-package.yml)); they carry the committed base version and install via per-commit URLs, not dist-tags.

## Who can publish

Publishing requires:

- **Push access to `main`** — pushing to `main` or merging a release PR is restricted to maintainers.
- **A green run of the [`Publish to npm`](../../.github/workflows/publish.yml) workflow.** The workflow uses npm OIDC trusted publishing — no long-lived `NPM_TOKEN` exists in repository secrets, so a leaked secret cannot be used to publish out-of-band. Each published tarball carries an [npm provenance attestation](https://docs.npmjs.com/generating-provenance-statements) tying it to this repository and the workflow run that produced it.
- Moving `latest` takes a run of the same workflow with `promote-version` set, from `main`, approved by a maintainer in the `npm-promote` environment; see [Procedure: promote a release to `latest`](#procedure-promote-a-release-to-latest).
- The workflow only publishes from `main`. Dry-runs are permitted from any branch (see "validate publish changes" below); every step that would mutate external state is independently guarded.

## Mechanism: how we deliver the contract

The version this repository ships is the **`version` field of the root [`package.json`](../../package.json)**. The publish workflow ([`publish.yml`](../../.github/workflows/publish.yml)) reads this value at the workflow's git ref and refuses to publish anything else. There is no `workflow_dispatch` input to override the version, no per-package `version` drift, and no separate "release manifest" file.

This is by design. The alternatives cause silent problems:

- **Querying the npm registry for the latest tag** makes the next version implicit. A yanked release, a manually-rewritten dist-tag, or registry latency all silently shift what the next CI build calls itself.
- **A separate `versions.json`** would diverge from the per-package `version` in tooling that only inspects `package.json` (npm, dependency analyzers, supply-chain scanners, downstream consumers). Keeping the source in `package.json` means there is nothing to keep in sync.

[`scripts/set-version.ts`](../../scripts/set-version.ts) is what enforces lockstep: a single invocation walks every lockstep workspace `package.json` and writes the requested version (rewriting `workspace:` dependency pins to match). It is a maintainer's tool, invoked through `pnpm bump-version`; the publish workflow does not run it.

The publish workflow is **triggered by a change to the root `version`**: a push to `main` whose root `package.json` carries a different `version` than the previous tip is recognised as a release bump and ships that version under `next` (the accompanying GitHub Release is marked pre-release on the RC line). This is what makes "merge the release PR" the publish trigger; there is no separate dispatch step. Every push publishes a `dev` build; one that changes the version publishes a release as well (operator ruling 2026-08-18). Within a publish, `@prisma/cli-engine` goes first, then `@prisma/cli` (which depends on it), then `prisma`.

**Nothing rewrites a `version` field outside a commit.** `set-version.ts` is run by `pnpm bump-version`, whose output is committed by a maintainer or by `update-product-versions.yml`; the publish workflow never invokes it. That is what makes "the version is whatever `package.json` says" true rather than aspirational — CI has no way to ship a version no commit describes. It also keeps `pnpm-lock.yaml` honest: the lockfile records the `workspace:` specifiers that `set-version.ts` rewrites, so `bump-version` refreshes it in the same breath and the bump lands as one internally consistent commit.

Before anything reaches the registry, the workflow verifies the artifact it is about to ship: the grammar-completeness check (`pnpm check:grammar`) proves the assembled command tree lost nothing, and the conformance checks (`pnpm check:conformance`, [`packages/cli/scripts/conformance.ts`](../../packages/cli/scripts/conformance.ts)) prove the built output imports only declared dependencies, every mounted config-section validator survives hostile input, and the packed tarballs survive a registry consumer's install — a clean sandbox, npm with `--ignore-scripts`, unpublished workspace siblings resolved through computed `file:` overrides, every declared bin started on plain Node, no package but esbuild with a build script in `prisma`'s installed tree (pnpm 11 and later fail an install on one nobody decided about), the `@prisma/cli-engine` pins agreeing between the shell and every mounted family, and — on a release — no dependency being a dev build. The verified tarballs upload as workflow artifacts on every publishing run and attach to the GitHub Release on releases, so the artifact a maintainer can retrieve is the one the checks verified. The dry-run dispatch runs all of this without registry writes.

[`scripts/determine-version.ts`](../../scripts/determine-version.ts) decides whether this run publishes at all, and under which dist-tag. It refuses non-canonical bases (anything other than `X.Y.Z` or `8.0.0-rc.N`), so a malformed root `version` fails the publish before anything reaches the registry. It reads; it never writes.

## Procedure: cut the next release

The release cadence is one PR per release (on the RC line: one PR per `rc.N`). A product release cuts its own CLI release ([release-automation.md](release-automation.md)). For a change in this repository alone, a maintainer:

1. **Runs the [`publish-npm-version` skill](../../skills-contrib/publish-npm-version/SKILL.md)**, which drives `pnpm bump-version` in a fresh worktree off `origin/main` and opens the release PR under real maintainer credentials (so CI runs on it normally). The script reads the root version committed at HEAD, computes the next release version from it and the ORM version `prisma` pins (`8.0.0-rc.N` → `8.0.0-rc.N+1` on the RC line; from release 8.0, the next patch, see [From release 8.0](#from-release-80-the-orms-major-and-minor)), and writes it to every lockstep `package.json`. `bump-version` refreshes `pnpm-lock.yaml` itself, because the lockfile records the `workspace:` pins it rewrites and a stale one fails every later frozen install. Commit both and open a `chore(release): bump to <version>` PR.
2. **Reviews and merges the PR.** This is the point where a human verifies the release is intended — merging the bump PR is the deliberate act that publishes. The resulting push to `main` carries the bumped root `version`, the publish workflow detects the change, publishes under `next`, and creates a matching GitHub Release (marked pre-release on the RC line).
3. **Checks the published release and promotes it.** Install the new version from npm by its exact number and check it, together with the ORM and Composer releases it ships beside. Then move `latest` to it: with `pnpm promote-together` when it carries new ORM or Composer releases, or with this repository's promotion alone when it does not, as the next two sections describe.

If the publish needs to be re-run (transient registry failure, etc.), a maintainer can dispatch the [`Publish to npm`](../../.github/workflows/publish.yml) workflow from `main` with an empty `dist-tag` (or `next`) and `dry-run=false`; the workflow re-publishes the version currently committed at HEAD under `next`, with the same release checks, and because that is the canonical tag it also creates the git tag and the GitHub Release if they are missing. This is the same path used to cut a hand-rolled `beta` (`dist-tag=beta`, no Release).

## Procedure: promote the ORM, Composer and `prisma` together

An application lists `prisma` with the same kind of range as its database package, so a release of the ORM or Composer reaches users safely only when the `prisma` that carries it reaches `latest` at the same time. `pnpm promote-together <version>` ([`scripts/promote-together.mjs`](../../scripts/promote-together.mjs)) does that. Given a `prisma` release, it reads the ORM and Composer versions that release pins from npm, dispatches each repository's own `publish.yml` with `promote-version`, all three at once, and prints the three links together. Each keeps its own checks, and the ORM still decides which of its packages go to `latest`. It is a dry run unless given `--no-dry-run`. A dry run starts the three dry runs, whose logs say which moves would wait, and for what.

Approve the three runs in any order. `latest` still moves for the ORM, then Composer, then `prisma`: after its approval, Composer's run waits until the ORM versions it pins are `latest`, and `prisma`'s until the ORM and Composer versions it pins are. Each waits up to an hour from its own approval, then fails without moving anything.

The command follows the three runs and stops at the first failure, saying what moved and what has not finished. It stops no run: one that waits for the failed one goes on waiting until its hour is over. Rerun the failed jobs of the runs that failed, or run the command again; either moves only what has not moved. A new run in a repository starts only when that repository's earlier one has finished.

A maintainer runs it on their own machine, signed in with `gh` as an account that can run workflows in all three repositories. It needs no token of its own. In a real run, each repository's run waits for approval of its `npm-promote` deployment. Each environment requires a reviewer: in prisma/orm and prisma/composer, a member of the `orm-ts-maintain` team; in this repository, the required reviewer an admin sets on its `npm-promote` environment (below). The command waits until someone approves all three, so whoever runs it needs approval rights in all three, or must have someone who has them ready. Each run is logged in its own repository.

It is a command and not a workflow because a workflow here cannot start the other two. A workflow's own `GITHUB_TOKEN` cannot start workflows in another repository, and the ORM's and Composer's packages trust only their own repository's `publish.yml` to move their tags, because that is how their trusted publishers are configured. So a workflow here would need a stored token with Actions write on prisma/orm and prisma/composer. Such a token, even in an environment limited to `main`, could start any manually started workflow in those two repositories, on any branch, including a branch copy of `publish.yml`, which can move tags without approval, and the ORM's `v7` workflow that moves tags of Prisma 7's packages. And it would exist between promotions. Until December 2026 it was the workflow `promote-together.yml`, with a token created for each promotion and revoked after. A maintainer's own `gh` login already has that access, and is used only when they run the command.

The moves come a few minutes apart. In that gap a new project installed with `npm install` can get the new ORM with the previous `prisma`, so run it when few people are installing, and approve all three together. If the ORM is approved and another run is not, the gap lasts until it is.

### Why moving `latest` together is enough, except under Yarn 2 and later

Promoting together works because, for most package managers, a release reaches applications when `latest` moves, not when it is published. Take an application with the range `^8.3.0`, while `latest` is 8.3.2 and `next` is 8.4.0:

| Package manager | Installs | Source |
| --- | --- | --- |
| npm | 8.3.2: it uses `latest` when `latest` satisfies the range | [npm-pick-manifest](https://github.com/npm/npm-pick-manifest) |
| pnpm | 8.3.2, same rule | [pick_package_from_meta.rs](https://github.com/pnpm/pnpm/blob/main/pnpm/crates/resolving-npm-resolver/src/pick_package_from_meta.rs) |
| Yarn 1 | 8.3.2, same rule | [npm-resolver.js](https://github.com/yarnpkg/yarn/blob/master/src/resolvers/registries/npm-resolver.js) |
| Yarn 2 and later | **8.4.0**: the highest match, whatever the tags say | [NpmSemverResolver.ts](https://github.com/yarnpkg/berry/blob/master/packages/plugin-npm/sources/NpmSemverResolver.ts) |
| Bun | 8.3.2, same rule | [npm.rs](https://github.com/oven-sh/bun/blob/main/src/install/npm.rs) |

So under Yarn 2 and later, a new ORM release can be installed in the hours between its publish and the publish of the `prisma` that carries it, and ORM commands then stop with `CLI.SECOND_PACKAGE_COPY`. To avoid a mismatched set, an application under Yarn 2 and later lists `prisma` and its ORM packages at exact versions, and moves them together to the versions one `prisma` release carries.

#### Alternatives not used, and why


- **Release `prisma` without review, minutes after the ORM.** This narrows the Yarn 2 window to CI time but does not close it, and releases `prisma` with no approval, which the `main` ruleset requires.
- **Publish everything as a prerelease, then publish the final versions of all three together.** This closes the window for every package manager, but publishes every release twice, a failure halfway through leaves the final versions out of step with no tag to move back, and the ORM already uses prerelease suffixes for maturity levels (`8.3.0-ea.0`).

## Procedure: promote a release to `latest`

The [`Publish to npm`](../../.github/workflows/publish.yml) workflow, dispatched by hand with `promote-version` set to the version to promote, publishes nothing and moves `latest` instead. Its `dry-run` switch is on by default, and its `allow-downgrade` switch is off. A promotion has the same shape as the ORM's, in three jobs:

1. `check` cannot sign in to npm and only reads. It checks out the release's git tag `v<version>`, which the publish workflow creates with the release, as data, confirms that the tag's commit is on `main` and, for a stable version, that its GitHub Release is published, and runs this workflow's own [`scripts/promote-release.ts`](../../scripts/promote-release.ts) on it. Nothing changes, and no approval is asked for, unless every check passes:
   - `prisma` and `@prisma/cli` are on npm at that version.
   - The move does not take `latest` back to an older version. To roll back, run with `allow-downgrade` on. A rollback leaves `next` on the withdrawn release, and the version-follow script follows `next`, so ship a fixed release soon after; for an ORM or Composer rollback, the CLI cannot be promoted until that product's fix release is followed.
   - `prisma` and `@prisma/cli` pin the same ORM and Composer versions, each is on npm, and none is older than its package's `latest`. A rollback may pin older ones, but none newer than `latest`.

   A pinned version that is not `latest` yet is not refused. The check names it in the log and in a notice on the run's page, and the next job waits for it.
2. `promote` runs only from `main` and only when `dry-run` is off, in the `npm-promote` environment. It is the only promotion job that can sign in to npm, through trusted publishing (OIDC), and it checks out no code and has no repository permissions. The runner's own npm may be too old to move a tag through trusted publishing, so it installs an exact npm version (11.21.3) outside any checkout, with no install scripts, and checks it is 11.21.0 or later on the 11 line, or 12.2.0 or later. It first waits, for up to an hour, until every ORM and Composer version the release pins is `latest`, because a `prisma` promoted ahead of its products would give `npm install prisma` users a CLI whose ORM and Composer are not `latest` yet. If the hour passes, or one of those packages gets a `latest` newer than the pin, the job fails and nothing moves. It reads all the pins, not only those the check found pending, so rerunning the job later is safe. A rollback has nothing to wait for. The job then checks each package name and version in the plan `check` produced, checks again that each version is on npm, and checks again that no move would take `latest` back to an older release, since a rerun of this job alone reuses an earlier run's plan; `allow-downgrade` lets it. It then checks that npm lets it move tags on every package in the plan, by adding and removing a throwaway tag named for the run, `promote-check-<run id>-<attempt>`, on the release's version, each tried twice. A tag new to the run means its add is a real write, and no tag anyone else uses is touched; a tag it cannot remove afterwards is only a warning, naming the command to remove it by hand. If npm refuses an add on any of them, it names them all and stops, and nothing moves. Otherwise it moves `latest` for each package not already there, and says which moved if one fails, so a second run finishes the rest.
3. `mark-latest` marks the GitHub Release as Latest when it is a stable release. The publish workflow creates every GitHub Release without that mark, so GitHub's latest release matches npm's `latest` (GitHub never lets a pre-release be Latest). It refuses to mark a release older than the current Latest one unless `allow-downgrade` is on, and stops without marking anything if reading the current Latest release fails for any reason other than there being none.

Running it twice is harmless. A dry run only does the check, and can run from any branch.

For each promotion:

1. Dispatch `publish.yml` with `promote-version` set and `dry-run` on (the default). Its log lists each package and where its `latest` would move, and the pinned versions the move would wait for.
2. Dispatch it again from `main` with `dry-run` off, and approve the run when GitHub asks.

**Once per repository,** an admin sets the `npm-promote` environment (Settings → Environments) to accept runs from `main` only (Deployment branches and tags → Selected branches → `main`), with a required reviewer, so that every real promotion waits for a maintainer's approval. The person who starts the run may approve it, so the approval is a deliberate pause before tags move, not a second person's check.

**Once per package,** a maintainer ticks "Allow npm dist-tag" on the package's trusted publisher for `publish.yml`, on npmjs.com (`https://www.npmjs.com/package/<name>/access`). Without it, npm lets that workflow publish the package but not move its tags. The `npm trust` command cannot set this permission, so it is set on the website. `prisma` and `@prisma/cli` need it; `@prisma/cli-engine` does not, since nothing promotes it. If the promotion says npm refused a tag change and npm's message says the trusted publisher cannot manage dist-tags, the box is not ticked for those packages: tick it and run the promotion again. Any other refusal, such as a network error, needs only a new run. Promoting the release that `latest` already names checks every package's permission and moves nothing, so it is a safe way to check the boxes once they are ticked.

**What the approval protects.** It protects the workflow as it is on `main`. npm checks only the workflow's file name, not the branch or the environment, and the permission applies to the whole file. So a modified copy of `publish.yml` on another branch, started by hand or by a push to that branch, could move tags without approval, and so could code that the publish jobs run, such as a build script or a dependency. Anyone who can push a branch to this repository can make such a copy. The same copy or code could already publish a new version under any tag, `latest` included, so the added exposure is small, but it is not nothing: a tag move can point `latest` back at an older real version, perhaps one with a known vulnerability, and unlike a publish it adds no version with provenance that would show what happened. We accepted that in exchange for reusing each package's existing trusted publisher. A separate trusted publisher for promotion, limited to the `npm-promote` environment, would close the gap, but npm expires a new trusted publisher that does not publish within two days, and its documentation does not say whether a tag move counts.

## Procedure: validate publish changes

The publish workflow's `dry-run` mode (the input default) can be invoked from any branch to validate that the publish pipeline still works after touching `publish.yml`, `set-version.ts`, `determine-version.ts`, or the build scripts. A dry run builds and checks both the dev build and the release, uploads the release tarballs, and skips every npm publish and the GitHub Release. Read the `dev` and `release` jobs' results separately: the run is red when either fails, and a failing dev build says nothing about the release.

The pure version-computation helpers are covered by `pnpm test:scripts` (run in CI by the PR Quality workflow), including RC-line advancement and dev-counter idempotence.

## Non-goals

- **Independent per-package versioning** (beyond the ruled exclusions: `@prisma/compute`, and `@prisma/cli-engine` per ADR 0004). Lockstep is the invariant the rest of the contract is built on for everything else.
- **A scripted `beta` cadence.** The `beta` dist-tag exists but cutting beta builds is a manual `workflow_dispatch`.
