# Releasing the ORM, Composer and `prisma` in step

Design for slice 7, part (b), of the project-toolchain plan. Status: decided. Part 1 as written; part 2, option A, built in prisma/prisma-cli#467, with the token handled per promotion (see that pull request).

## The requirement

On 2026-12-15 we decided that `prisma` keeps pinning exact ORM and Composer versions, and that an application lists `prisma` with the same kind of range as its database package (`^` for a GA database, `~` below GA). The update that moves the ORM then moves `prisma` too, if a `prisma` carrying that ORM release exists. If it doesn't, every ORM or Composer command in that application stops with `CLI.SECOND_PACKAGE_COPY`.

So: **whenever an application's update can pick up an ORM or Composer release, it can also pick up a `prisma` release carrying it.** That has two parts, and both have to hold:

1. **Numbering.** The application's range on `prisma` must reach the `prisma` that carries the ORM its other range reaches. Today it can't, for every case below.
2. **Timing.** The three releases must become installable together.

## What happens today

Read from `docs/oss/release-automation.md` and `docs/oss/versioning.md` here, the ORM's `docs/oss/releasing.md` and `publish-npm-version` skill, and Composer's `docs/oss/versioning.md` and ADR-0072.

- Each repository publishes its release under `next` when its release pull request merges. Each moves `latest` later with its own `promote.yml`, by hand, with a one-day npm token. The ORM's docs say to promote the ORM, then Composer, then `prisma`, "back to back", keeping the gap to minutes. `prisma`'s promotion refuses while the versions it pins are not yet `latest`.
- A product release reaches a `prisma` release by itself: the product sends `product-published`, `update-product-versions.yml` opens a release pull request, CI and CodeRabbit pass it, and it publishes under `next`. Measured on npm: ORM rc.26 → `prisma` rc.37 took 2 hours, rc.27 → rc.38 took 7 hours, rc.28 → rc.39 took 1 hour 14 minutes; Composer 0.42.0 and 0.43.0 took 29 and 25 minutes.
- Numbering: `prisma` has its own numbers (8.0.0-rc.43 carries ORM 8.0.0-rc.28 and Composer 0.43.0). From release 8.0 (published as 8.0.1), every ORM release is a new minor at patch 0, with no patch releases. Composer stays `0.x` until GA, ships patches (0.41.1 to 0.41.3), and its ADR-0072 tells applications to list Composer and `prisma` at exact versions.

### Does publishing under `next` keep a release away from applications?

Scenario: `latest` is 8.3.2, `next` is 8.4.0, the application's range is `^8.3.0`.

| Package manager | Installs | Source |
| --- | --- | --- |
| npm | 8.3.2: uses `latest` when it satisfies the range | [npm-pick-manifest](https://github.com/npm/npm-pick-manifest) |
| pnpm | 8.3.2, same rule | [pick_package_from_meta.rs](https://github.com/pnpm/pnpm/blob/main/pnpm/crates/resolving-npm-resolver/src/pick_package_from_meta.rs) |
| Yarn 1 | 8.3.2, same rule | [npm-resolver.js](https://github.com/yarnpkg/yarn/blob/master/src/resolvers/registries/npm-resolver.js) |
| Yarn 2 and later | **8.4.0**: highest match, ignores tags | [NpmSemverResolver.ts](https://github.com/yarnpkg/berry/blob/master/packages/plugin-npm/sources/NpmSemverResolver.ts) |
| Bun | 8.3.2, same rule | [npm.rs](https://github.com/oven-sh/bun/blob/main/src/install/npm.rs) |

So for four of five package managers, a release becomes installable when `latest` moves, not when it is published. For Yarn 2+ it is installable as soon as it is published. Only a prerelease version (`8.4.0-x.1`, which `^8.3.0` never matches) hides from all five. npm cannot publish several packages atomically.

## Part 1: numbering

| Application | Its Prisma lines | What breaks today |
| --- | --- | --- |
| GA database | `^8.3.0` on the ORM, `^` on `prisma` | A `prisma` major (for its own breaking change) that carries ORM 8.4 is out of `^` reach, so the update gets ORM 8.4 and an older `prisma`. |
| Database below GA | `~8.3.0-ea.0` on the ORM, `~` on `prisma` | `~` on `prisma` freezes `prisma`'s minor, not the ORM's. Moving to ORM 8.4 means editing every line; the user has to look up which `prisma` carries 8.4. |
| Uses Composer | Composer exact (ADR-0072), ORM at the version Composer names | `^` on `prisma` moves it past the application's Composer at the next Composer release, and is refused. |

**Decided with Will on 2026-12-16: `prisma` takes the ORM's major and minor, and its patch counts its own releases. Composer stays at `0.x` until GA and then takes the same major and minor.** This was the proposal here. `prisma` 8.4.0 is the first carrying ORM 8.4.0; a `prisma`-only or Composer-only release is 8.4.1, 8.4.2. Then `^8.3.0` on both lines moves both to 8.4 together, and `~8.4.0` on both lines is what the user writes when they move a below-GA application by hand. A release check, like Angular CLI's check that its framework range is `^<major>.<minor>.0` ([source](https://github.com/angular/angular-cli/blob/main/scripts/release-checks/dependency-ranges/latest-versions-check.mts)), refuses a `prisma` release whose major and minor differ from the ORM it pins.

Its costs:

- A `prisma` feature release is a patch number, because the minor belongs to the ORM. A `prisma` breaking change to a GA command waits for an ORM major. Slice 8 decides which commands are GA, which sets how much this binds.
- A Composer application cannot use a range on `prisma` while Composer is `0.x`: it lists `prisma` exactly, as ADR-0072 already shows, and moves it with Composer. So the rule an application follows is "the same kind of range as its Prisma lines": a range only when none of them is exact.
- The first lockstep version is 8.0.1, at release 8.0. Before that, every version is `8.0.0-rc.N`, where `^8.0.0-rc.28` already matches any later `rc`, so nothing changes for the release candidates.



## Part 2: timing

### Option A: publish as today, then move `latest` on all three in one run

Keep the three publishes and the automatic `prisma` release. Replace the three hand promotions with one run that moves `latest` for the ORM's packages, Composer's, then `prisma`'s, seconds apart, after the end-to-end check of the three. It refuses unless the `prisma` release pins exactly the ORM and Composer versions being promoted. Expo's `promote-packages` command works this way ([PromotePackages.ts](https://github.com/expo/expo/blob/main/tools/src/commands/PromotePackages.ts)).

- Meets the requirement for npm, pnpm, Yarn 1 and Bun.
- Yarn 2+ users can still get a new ORM before its `prisma`, for the hours between the ORM's publish and `prisma`'s.
- Smallest change: the promotion scripts exist in all three repositories; the run can dispatch each repository's own `promote.yml` in order and wait for it, so each keeps its own checks and the ORM keeps deciding which of its packages go to `latest` (packages below GA go to their level's tag). One one-day token covering the three products' packages replaces three tokens.

### Option B: A, plus a `prisma` release in minutes

As A, and also shorten the gap between the ORM's publish and `prisma`'s: the follow workflow releases without waiting for a review, as the React Native release workflow dispatches its template's release and polls npm until it appears ([publishTemplate.js](https://github.com/facebook/react-native/blob/main/.github/workflow-scripts/publishTemplate.js)).

- Narrows the Yarn 2+ gap from hours to CI time, about 20 to 30 minutes. Does not close it.
- Releases `prisma` with no person or bot approving it, which today's `main` ruleset requires. That is a change to how this repository protects `main`.

### Option C: stage everything as a prerelease, then publish the finals together

Publish each release first as a prerelease version, test the three together, then publish the final versions of all three in one coordinated run.

- Closes the gap for every package manager, Yarn 2+ included.
- Publishes every release twice, and the final publish crosses three repositories, each with its own trusted-publishing workflow. A failure halfway leaves the finals out of step, with no tag to move back.
- Clashes with the ORM's version scheme, which already uses prerelease suffixes for maturity levels (`8.3.0-ea.0`, ADR 330).

## Recommendation

Part 1 as decided, and option A.

Option A meets the requirement for the package managers most applications use, reuses the promotion every repository already has, and keeps each repository's own checks. Option C closes the Yarn 2+ gap but costs a second publish of everything and conflicts with how the ORM writes maturity levels. Option B halves nothing that matters to npm users and weakens `main`'s protection. The Yarn 2+ gap is recorded in the versioning policy instead: such applications update Prisma packages after a release is promoted to `latest`, which `prisma orm init` and the docs can say.

Part 1 was the larger decision: without it, no timing fixes the `^` and Composer cases.

## What building it would take

- prisma-cli: `bump-version` and `update-product-versions.mjs` compute the version from the ORM pin; a release check on major and minor; a promote run for the three; docs.
- prisma/orm and prisma/composer: their `promote.yml` callable from that run; the ORM's versioning doc and `prisma orm init` write the `prisma` line (slice 7a); Composer's docs say a Composer application lists `prisma` exactly.
- prisma/web: the versioning policy page.
- Slice 7c's error advice says the same: prisma/prisma-cli#PRNUM_C.
