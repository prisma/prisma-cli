# Versioning

This page covers the **version contract** the unified Prisma CLI offers to its users, and the **mechanism** that delivers it. The first half is the policy you can rely on; the second half is the procedure maintainers follow to honour it. The model (scripts, workflow, and this document) is ported from [prisma/prisma](https://github.com/prisma/prisma) by operator ruling (2026-08-10): this repo adopts that versioning machinery *and* its version number — the unified CLI takes over the `8.0.0-rc.N` line.

## The Prisma 8 RC line

Prisma 8 ships as a release-candidate line ahead of `8.0.0` final: releases are versioned `8.0.0-rc.1`, `8.0.0-rc.2`, … with the counter advancing on every release publish. "The Prisma 8 RC" is the product name; the version number underneath iterates freely, and there is no promise that the final RC is literally numbered `rc.1`. Versions are immutable on npm — a botched publish burns a counter value, which is fine; skip it and never reuse a number.

RC respins may include breaking changes until `8.0.0` final ships. There are no patch releases on the RC line — a fix ships as the next `rc.N`.

For `prisma` and `@prisma/cli`, **every release publishes under `next`, and `latest` moves later**, when a maintainer promotes the version with [`promote.yml`](../../.github/workflows/promote.yml). The ORM and Composer do the same. A CLI release usually ships beside ORM and Composer releases, and the reason for the split is to check those releases together, installed from npm by exact version, before `npm install prisma` gives them to users (December 2026; from the 2026-08-25 cutover until then, every release went straight to `latest`, and before that the RC line lived on `next`). Merging a version-bump PR publishes under `next`; promoting moves `latest`; both are a maintainer's deliberate act. `@prisma/cli-engine` is the exception: nothing installs it by tag, because every package that uses it pins an exact version, so it still publishes under `latest` at its own version bump. Existing installs are unaffected — lockfiles pin resolved versions.

## From release 8.0: the ORM's major and minor

From release 8.0, `prisma` takes the major and minor version of the ORM it carries (decided with Will on 2026-12-16). The first `prisma` that carries a new ORM minor has the ORM's version, and each later `prisma` release that carries the same minor raises the patch number. The first `prisma` that carries ORM 8.4.0 is 8.4.0. A later `prisma` release that carries the same ORM, for a change in this repository or a new Composer release, is 8.4.1, 8.4.2 and so on. Release 8.0 itself, which the ORM publishes as 8.0.1, is `prisma` 8.0.1.

The reason is how applications update. An application lists `prisma` with the same kind of range as its database package: `"prisma": "^8.3.0"` beside `^8.3.0` on a GA database package, and `"prisma": "~8.3.0"` beside `~8.3.0-ea.0` on one below GA. With the same major and minor, the range that moves the ORM to 8.4 moves `prisma` to the `prisma` that carries it, and a `~` range that holds the ORM on 8.3 holds `prisma` on a release that carries 8.3. With numbers of its own, `prisma` could leave the application's ORM behind, and every ORM command would stop with `CLI.SECOND_PACKAGE_COPY`.

What it costs: a `prisma` feature release is a patch number, and a breaking change to a GA `prisma` command waits for the ORM's next major. Composer keeps its own `0.x` numbers until it is GA (Composer ADR-0072), and then takes the same major and minor. Until then an application that uses Composer lists Composer, `prisma` and its ORM packages at exact versions, the ORM's being the version that Composer release names.

Before release 8.0, while the ORM is at `8.0.0-rc.N`, `prisma` keeps its own `8.0.0-rc.N` counter: every such version shares major and minor 8.0, and the ORM's own versioning asks applications to list each package at one exact version.

Development builds keep the form `<version>-dev.N`, such as `8.0.1-dev.12`. No range an application writes on a release accepts one, so they are installed only by the `dev` tag, as before.

To roll a release back, run each repository's `promote.yml` with `allow-downgrade`, the ORM's and Composer's first. `pnpm bump-version` refuses when the ORM pin has moved back to an earlier major or minor than `prisma`'s.

`pnpm bump-version` computes the next version from the root version at `HEAD` and the `@prisma/orm-toolchain` version `packages/prisma/package.json` pins ([`determine-version-utils.ts`](../../scripts/determine-version-utils.ts)). `pnpm check:version`, run by the pull request's `Test` job and by the publish workflow's release job, refuses a version whose major and minor differ from that pin, or one from before release 8.0 (`8.0.0-rc.N`) while the other is from after it.

**History of the bare `prisma` name.** Its `latest` served Prisma 7 (`7.9.1`) until the 2026-08-25 cutover, so the v8 RC line lived on `next` while it matured. The product-family packages (`@prisma/composer-cli`, `@prisma/orm-toolchain` and their siblings — not this repository's three) were never held back — all new names with no version-7 audience — so they always published releases straight to `latest`, pre-release versions included, and this repository followed `latest` for them (operator ruling 2026-08-17). From December 2026 they publish releases under `next` like this repository, and it follows `next`, falling back to `latest` ([release-automation.md](release-automation.md)).

The move onto the RC line was a one-time bump from the pre-8 base to `8.0.0-rc.1`, in August 2026. `pnpm bump-version` now advances the counter of an `8.0.0-rc.N` base, until release 8.0.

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

The publish workflow logs in to npm through OIDC trusted publishing, which can set a tag only on the version it is publishing, never on one already on the registry, and a stored token that could re-point a tag would also be able to publish. That is why promotion uses a token added for one run; see [Procedure: promote a release to `latest`](#procedure-promote-a-release-to-latest).

PR previews go through [`pkg.pr.new`](https://pkg.pr.new) ([`preview-cli-package.yml`](../../.github/workflows/preview-cli-package.yml)); they carry the committed base version and install via per-commit URLs, not dist-tags.

## Who can publish

Publishing requires:

- **Push access to `main`** — pushing to `main` or merging a release PR is restricted to maintainers.
- **A green run of the [`Publish to npm`](../../.github/workflows/publish.yml) workflow.** The workflow uses npm OIDC trusted publishing — no long-lived `NPM_TOKEN` exists in repository secrets, so a leaked secret cannot be used to publish out-of-band. Each published tarball carries an [npm provenance attestation](https://docs.npmjs.com/generating-provenance-statements) tying it to this repository and the workflow run that produced it.
- Moving `latest` takes an npm token that a maintainer adds for one run of [`promote.yml`](../../.github/workflows/promote.yml) and deletes after; see [Procedure: promote a release to `latest`](#procedure-promote-a-release-to-latest).
- The workflow only publishes from `main`. Dry-runs are permitted from any branch (see "validate publish changes" below); every step that would mutate external state is independently guarded.

## Mechanism: how we deliver the contract

The version this repository ships is the **`version` field of the root [`package.json`](../../package.json)**. The publish workflow ([`publish.yml`](../../.github/workflows/publish.yml)) reads this value at the workflow's git ref and refuses to publish anything else. There is no `workflow_dispatch` input to override the version, no per-package `version` drift, and no separate "release manifest" file.

This is by design. The alternatives cause silent problems:

- **Querying the npm registry for the latest tag** makes the next version implicit. A yanked release, a manually-rewritten dist-tag, or registry latency all silently shift what the next CI build calls itself.
- **A separate `versions.json`** would diverge from the per-package `version` in tooling that only inspects `package.json` (npm, dependency analyzers, supply-chain scanners, downstream consumers). Keeping the source in `package.json` means there is nothing to keep in sync.

[`scripts/set-version.ts`](../../scripts/set-version.ts) is what enforces lockstep: a single invocation walks every lockstep workspace `package.json` and writes the requested version (rewriting `workspace:` dependency pins to match). It is a maintainer's tool, invoked through `pnpm bump-version`; the publish workflow does not run it.

The publish workflow is **triggered by a change to the root `version`**: a push to `main` whose root `package.json` carries a different `version` than the previous tip is recognised as a release bump and ships that version under `next` (the accompanying GitHub Release is marked pre-release on the RC line). This is what makes "merge the release PR" the publish trigger; there is no separate dispatch step. Every push publishes a `dev` build; one that changes the version publishes a release as well (operator ruling 2026-08-18). Within a publish, `@prisma/cli-engine` goes first, then `@prisma/cli` (which depends on it), then `prisma`.

**Nothing rewrites a `version` field outside a commit.** `set-version.ts` is run by `pnpm bump-version`, whose output is committed by a maintainer or by `update-product-versions.yml`; the publish workflow never invokes it. That is what makes "the version is whatever `package.json` says" true rather than aspirational — CI has no way to ship a version no commit describes. It also keeps `pnpm-lock.yaml` honest: the lockfile records the `workspace:` specifiers that `set-version.ts` rewrites, so `bump-version` refreshes it in the same breath and the bump lands as one internally consistent commit.

Before anything reaches the registry, the workflow verifies the artifact it is about to ship: the grammar-completeness check (`pnpm check:grammar`) proves the assembled command tree lost nothing, and the conformance checks (`pnpm check:conformance`, [`packages/cli/scripts/conformance.ts`](../../packages/cli/scripts/conformance.ts)) prove the built output imports only declared dependencies, every mounted config-section validator survives hostile input, and the packed tarballs survive a registry consumer's install — a clean sandbox, npm with `--ignore-scripts`, unpublished workspace siblings resolved through computed `file:` overrides, every declared bin started on plain Node, the `@prisma/cli-engine` pins agreeing between the shell and every mounted family, and — on a release — no dependency being a dev build. The verified tarballs upload as workflow artifacts on every publishing run and attach to the GitHub Release on releases, so the artifact a maintainer can retrieve is the one the checks verified. The dry-run dispatch runs all of this without registry writes.

[`scripts/determine-version.ts`](../../scripts/determine-version.ts) decides whether this run publishes at all, and under which dist-tag. It refuses non-canonical bases (anything other than `X.Y.Z` or `8.0.0-rc.N`), so a malformed root `version` fails the publish before anything reaches the registry. It reads; it never writes.

## Procedure: cut the next release

The release cadence is one PR per release (on the RC line: one PR per `rc.N`). A product release cuts its own CLI release ([release-automation.md](release-automation.md)). For a change in this repository alone, a maintainer:

1. **Runs the [`publish-npm-version` skill](../../skills-contrib/publish-npm-version/SKILL.md)**, which drives `pnpm bump-version` in a fresh worktree off `origin/main` and opens the release PR under real maintainer credentials (so CI runs on it normally). The script reads the root version committed at HEAD, computes the next release version from it and the ORM version `prisma` pins (`8.0.0-rc.N` → `8.0.0-rc.N+1` on the RC line; from release 8.0, the next patch, see [From release 8.0](#from-release-80-the-orms-major-and-minor)), and writes it to every lockstep `package.json`. `bump-version` refreshes `pnpm-lock.yaml` itself, because the lockfile records the `workspace:` pins it rewrites and a stale one fails every later frozen install. Commit both and open a `chore(release): bump to <version>` PR.
2. **Reviews and merges the PR.** This is the point where a human verifies the release is intended — merging the bump PR is the deliberate act that publishes. The resulting push to `main` carries the bumped root `version`, the publish workflow detects the change, publishes under `next`, and creates a matching GitHub Release (marked pre-release on the RC line).
3. **Checks the published release and promotes it.** Install the new version from npm by its exact number and check it, together with the ORM and Composer releases it ships beside. Then move `latest` to it with [`promote.yml`](../../.github/workflows/promote.yml), as the next section describes.

If the publish needs to be re-run (transient registry failure, etc.), a maintainer can dispatch the [`Publish to npm`](../../.github/workflows/publish.yml) workflow from `main` with an empty `dist-tag` (or `next`) and `dry-run=false`; the workflow re-publishes the version currently committed at HEAD under `next`, with the same release checks, and because that is the canonical tag it also creates the git tag and the GitHub Release if they are missing. This is the same path used to cut a hand-rolled `beta` (`dist-tag=beta`, no Release).

## Procedure: promote the ORM, Composer and `prisma` together

An application lists `prisma` with the same kind of range as its database package, so a release of the ORM or Composer reaches users safely only when the `prisma` that carries it reaches `latest` at the same time. [`promote-together.yml`](../../.github/workflows/promote-together.yml) does that in one run. Given a `prisma` release, it reads the ORM and Composer versions that release pins from npm, and starts each repository's own `promote.yml` in turn, waiting for each: the ORM, then Composer, then `prisma`. Each keeps its own checks, and the ORM still decides which of its packages go to `latest`. A failure stops the run and names what already moved; running it again moves the rest. A dry run (the default) runs the ORM's and Composer's dry runs. It does not run `prisma`'s, which refuses until the ORM and Composer releases are at `latest`.

The moves come a few minutes apart, one `promote.yml` run each. In that gap a new project installed with `npm install` can get the new ORM with the previous `prisma`, so run it when few people are installing.

Each repository's `promote.yml` still needs its one-day npm token in its own `npm-promote` environment (below). The run needs one more token, handled the same way.

**Once, by an admin:** create the GitHub environment `product-promote` in this repository, limited to `main` (Deployment branches and tags → Selected branches → `main`).

**For each promotion:** create a fine-grained personal access token with resource owner `prisma`, repositories `prisma/orm` and `prisma/composer` only, repository permission Actions: Read and write, and an expiry of one day. Add it as the secret `PRODUCT_PROMOTE_TOKEN` of `product-promote`, run the promotion, then delete the secret and revoke the token. Without it the run fails at once, saying so.

Why it does not stay: Actions write lets the holder start any manually started workflow in those two repositories, on any branch, including their `publish.yml`, and in the ORM a workflow on the `v7` branch that moves npm tags of Prisma 7's packages with a stored token. It cannot push code or read secrets. It is separate from `DEPLOY_GITHUB_TOKEN`, so that token's reach does not grow.

## Procedure: promote a release to `latest`

[`promote.yml`](../../.github/workflows/promote.yml) is dispatched by hand with the version to promote. It has the same shape as the ORM's (prisma/orm#31329), in three jobs:

1. `check` holds no token and only reads. It checks out the release's git tag `v<version>`, which the publish workflow creates with the release, as data, confirms that the tag's commit is on `main` and, for a stable version, that its GitHub Release is published, and runs this workflow's own [`scripts/promote-release.ts`](../../scripts/promote-release.ts) on it. Nothing changes unless every check passes:
   - `prisma` and `@prisma/cli` are on npm at that version.
   - The move does not take `latest` back to an older version. To roll back, run with `allow-downgrade` on. A rollback leaves `next` on the withdrawn release, and the version-follow script follows `next`, so ship a fixed release soon after; for an ORM or Composer rollback, the CLI cannot be promoted until that product's fix release is followed.
   - Every ORM and Composer version that `prisma` and `@prisma/cli` pin at that version is exactly `latest`, and the two pin the same versions. A CLI promoted ahead of its products would give `npm install prisma` users a CLI whose ORM and Composer are not `latest` yet, so promote the ORM and Composer releases first. A CLI that pins older products than `latest` is refused too, except in a rollback.
2. `promote` runs only from `main` and only when `dry-run` is off. It is the only job in the `npm-promote` environment and the only one that reads the token; it checks out no code and has no repository permissions. It checks the plan `check` produced, moves `latest` for each package not already there, and says which moved if one fails, so a second run finishes the rest.
3. `mark-latest` marks the GitHub Release as Latest when it is a stable release. The publish workflow creates every GitHub Release without that mark, so GitHub's latest release matches npm's `latest` (GitHub never lets a pre-release be Latest).

Running it twice is harmless. A dry run (the default) only does the check, needs no token, and can run from any branch.

Trusted publishing, which the publish workflow uses, can set a tag only on the version it is publishing, so moving `latest` on a published version needs an npm token. The repository holds none between promotions, because a stored token that can move a tag can also publish.

Once per repository, an admin creates the GitHub environment `npm-promote` (Settings → Environments) and limits it to `main` (Deployment branches and tags → Selected branches → `main`). The branch check in `promote.yml` does not protect the token on its own: a workflow on another branch can be edited to name the environment, and only the environment's branch rule stops it reading the secret.

For each promotion:

1. Dispatch `promote.yml` with the version and `dry-run` on (the default). It needs no token, and shows whether the checks pass.
2. Create a granular npm access token with read and write access to `prisma` and `@prisma/cli` only, expiring in one day, with "Bypass two-factor authentication" ticked: moving a tag is a write, and npm asks a token without that option for a one-time code it cannot give. This works while each package's publishing access setting is npm's default, "Require two-factor authentication or a granular access token with bypass 2FA enabled". Do not loosen that setting for a promotion; under "disallow tokens" the run fails, and the fix is a person running `npm dist-tag add` with their own two-factor code instead.
3. Add the token as the secret `NPM_PROMOTE_TOKEN` of the `npm-promote` environment.
4. Dispatch `promote.yml` again with `dry-run` off.
5. Delete the secret from the environment and revoke the token on npm.

The token is not a dispatch input, because dispatch inputs on a public repository are not treated as secrets. Only the `promote` job reads it: one step checks it is there and masks it in the log, and the next moves the tags.

## Procedure: validate publish changes

The publish workflow's `dry-run` mode (the input default) can be invoked from any branch to validate that the publish pipeline still works after touching `publish.yml`, `set-version.ts`, `determine-version.ts`, or the build scripts. A dry run builds and checks both the dev build and the release, uploads the release tarballs, and skips every npm publish and the GitHub Release. Read the `dev` and `release` jobs' results separately: the run is red when either fails, and a failing dev build says nothing about the release.

The pure version-computation helpers are covered by `pnpm test:scripts` (run in CI by the PR Quality workflow), including RC-line advancement and dev-counter idempotence.

## Non-goals

- **Independent per-package versioning** (beyond the ruled exclusions: `@prisma/compute`, and `@prisma/cli-engine` per ADR 0004). Lockstep is the invariant the rest of the contract is built on for everything else.
- **A scripted `beta` cadence.** The `beta` dist-tag exists but cutting beta builds is a manual `workflow_dispatch`. (The RC cadence, by contrast, *is* the routine scripted path.)
- **Patch releases on the RC line.** A fix ships as the next `rc.N`.
