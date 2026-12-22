# Release automation across the three repositories

The unified CLI is assembled from three repositories. This page explains how a new product version reaches a CLI release under `next` without anyone editing a file or approving a release (a maintainer then promotes it to `latest`), what the one shared secret is for, and how to repair the machinery when it stops.

| Repository | Publishes | Consumed by the CLI as |
| --- | --- | --- |
| `prisma/prisma-cli` (this one) | `@prisma/cli-engine`, `@prisma/cli`, `prisma` | — |
| `prisma/composer` | `@prisma/composer-cli` (and the `@prisma/composer` library) | a dependency of the shell |
| `prisma/prisma` | `@prisma/orm-toolchain`, plus the ORM packages named as peers along the way, listed so they move together rather than relying on another package to bring them: `@prisma/orm-framework` (named by the toolchain), `@prisma/orm-postgres` (named by Composer's Prisma Cloud target), and `@prisma/orm-family-sql` and `@prisma/orm-target-postgres` (named by `@prisma/orm-postgres`) | dependencies of the shell, always at the same version |

One more repository depends on this CLI instead of feeding it: `prisma/cloud-deploy-action`, whose test this repository runs (see [Keeping `prisma/cloud-deploy-action` working](#keeping-prismacloud-deploy-action-working)).

## The rule

A **release** of the CLI depends only on **released** versions of the products. A **dev build** of the CLI depends on the products' **dev builds** (operator ruling 2026-08-17). Nothing in between, and nothing hand-maintained.

## What happens when a product publishes

1. The product repository's publish workflow finishes and sends a `repository_dispatch` event of type `product-published` to `prisma/prisma-cli`.
2. [`update-product-versions.yml`](../../.github/workflows/update-product-versions.yml) runs [`scripts/update-product-versions.mjs`](../../scripts/update-product-versions.mjs), which asks the registry for each watched package's version at its **release** dist-tag and rewrites `packages/cli/package.json` and `packages/prisma/package.json` where they differ. The ORM and Composer publish each release under `next` and move `latest` later, once the releases are checked together, as this repository does (see [versioning.md](versioning.md)). So the script reads both `next` and `latest` and takes the newer version; the order of the candidate tags only decides a tie. A product that does not publish `next` yet is read from `latest`. Reading `next` lets a product release reach the CLI as soon as it publishes, and keeps the script from moving pins back to an older `latest` while a release waits to be promoted. `@prisma/orm-framework`, `@prisma/orm-postgres`, `@prisma/orm-family-sql` and `@prisma/orm-target-postgres` read no tag of their own: each takes the version found for `@prisma/orm-toolchain`, because they name each other as peers and a run during the ORM's publish must not pin them apart. This holds while the ORM publishes all of them together at one version. A package published apart from the toolchain, such as an Early Access package (`8.x.y-ea.N`) or a patch release of one package, would need its own entry. Each package that reads a tag of its own (`@prisma/composer-cli`, `@prisma/composer` and `@prisma/orm-toolchain`; the rest copy one of these) carries a list of candidate tags rather than one name, most-preferred first, so a product moving where it publishes does not silently freeze the CLI on an old version — and a package that publishes none of its candidates fails the run instead of looking like "nothing to update".
3. If any pin changed, or `main` holds pins the last release (its `v<version>` tag) did not ship, the workflow bumps the CLI to its next version with `pnpm bump-version`, which takes the ORM's major and minor from the new pin ([versioning.md](versioning.md#from-release-80-the-orms-major-and-minor)) and refreshes `pnpm-lock.yaml`, opens a pull request titled `Release <version>: follow the products' released versions: ...`, and arms auto-merge. Every earlier open pull request from this workflow, and every open `Bump to version` release pull request, is closed first: each bumps the same version, so only one can merge.
4. The pull request runs the full quality and conformance checks. When they pass and CodeRabbit approves it (the `main` ruleset requires one approving review), it merges, and that push to `main` changes the root version, so [`publish.yml`](../../.github/workflows/publish.yml) publishes the release under `next` with the committed product versions, plus the usual `dev` build. `latest` moves when a maintainer promotes the release with a run of the same workflow that sets `promote-version` (see [versioning.md](versioning.md)).

A product release reaches a CLI release under `next` with no person in the loop (a maintainer then checks the releases together and promotes them to `latest`), as long as CodeRabbit gives the approval the ruleset requires (see the troubleshooting table when it does not), because a CLI left on an older product version breaks every project on the newer one: `prisma@8.0.0-rc.29` pinned `@prisma/orm-toolchain` 8.0.0-rc.21 for four days after the ORM's rc.22 shipped, while its release pull request waited for a review. A release for a change in this repository alone is still cut by a maintainer (see [versioning.md](versioning.md)). Everything on `main` ships with either kind of release, so `main` must always be releasable. Any commit that changes a product pin on `main`, by hand or not, is released by the next run.

A **daily schedule** runs the same comparison, so a lost dispatch event delays an update by at most a day rather than indefinitely. `workflow_dispatch` runs it on demand.

## Keeping `prisma/cloud-deploy-action` working

[`prisma/cloud-deploy-action`](https://github.com/prisma/cloud-deploy-action) runs `prisma deploy` with arguments it builds itself. When `prisma@8.0.0-rc.30` renamed `--stage` to `--environment`, every user's preview deploy failed for a week, because nothing here ran the action's arguments. Two checks now run the action's own test against this CLI, both through [`scripts/check-cloud-deploy-action.mjs`](../../scripts/check-cloud-deploy-action.mjs):

- **The pull request check.** The required `Test` check in [`pr-quality.yml`](../../.github/workflows/pr-quality.yml) builds `prisma` from the pull request and runs the test against it. That CLI uses the products' released versions, which is what the next release ships. A CLI the released action cannot drive cannot merge, so it cannot be released.
- **The dev-build check.** [`check-dev-build-with-cloud-deploy-action.yml`](../../.github/workflows/check-dev-build-with-cloud-deploy-action.yml) runs after each publish from `main`, installs the dev build that run published, and runs the test against it. That CLI uses the products' dev builds, which is what a later release will ship. It runs at the next merge to this repository's `main` after a product publishes a dev build, not at the moment the product publishes. It never holds or fails the publish. On any failure it posts to Slack through the `SLACK_WEBHOOK_URL` secret. The message comes from the script's exit code: 1 means the action's test ran and the action cannot drive the dev build; 2, or a failure in an earlier step, means the check itself could not run. Every run checks the secret in its first step and fails if it is not set.

The pull request check is part of the `Test` job because that check is already required on `main`. It should move to its own required job the next time the `main` ruleset is changed.

### What this repository relies on in the action

- The test is `tests/prisma-cli.test.mjs`, and it needs no install: it imports only `../cli.mjs` and Node built-ins.
- The test reads the executable to test from the `PRISMA_CLI_BINS` environment variable.
- The test reads the CLI's version from the output of `prisma --version`, which must start with the version number.
- The script finds the two deploy cases by their titles (`... accepts the deploy arguments for production` and for a named environment) and exits 2 unless both ran. Without an executable the test runs no cases and passes, so a renamed variable or renamed titles would otherwise go unnoticed. Any failed case makes it exit 1. The destroy case may be skipped, because CLIs without a `destroy` command skip it.
- The test reads this CLI's error codes: `CLI.INVALID_ARGUMENTS`, `CLI.COMMAND_MOVED` or `CLI.UNKNOWN_COMMAND` for rejected arguments, and `CLI.CREDENTIALS_REQUIRED` or `CLI.CONFIG_SECTION_INVALID` as the first check after the arguments are parsed.

Both checks use the action at `v1`, its moving release tag, which is what users run. The repository variable `CLOUD_DEPLOY_ACTION_REF` replaces `v1` in both.

### Changing the `deploy` arguments on purpose

The action chooses the arguments from the CLI's version number. It does not ask the CLI. For example, `takesEnvironmentFlag` in its `cli.mjs` sends `--environment` to 8.0.0-rc.30 and later, and `--stage` to earlier versions. A dev build carries the version of the last release plus `-dev.N` (for example `8.0.0-rc.34-dev.812`), and the action's current rule treats it as that release. So the action cannot tell a dev build with changed arguments from the unchanged release with the same base version.

When a product changes the arguments:

1. The product publishes a dev build with the change. At the next merge to `main` here, the CLI's dev build picks it up, and the dev-build check fails and alerts Slack.
2. The dev-build check stays red, and alerts again on each merge to `main`, until an action release has a rule that covers those dev builds.
3. The product releases the change, and the release pull request bumps the CLI to a new version. It passes only once the action is released, and `v1` moved, with a rule that sends the new arguments to that version (for example "rc.35 and later"). Then re-run its `Test` check.

When the change is made in this repository itself, the pull request's CLI reports the last release's version, so the action sends it the old arguments and the check fails. Release the action first with a rule for the next version, and bump the version (`pnpm bump-version`) in the same pull request.

Making the action detect the arguments without relying on the version number is tracked in [prisma/cloud-deploy-action#27](https://github.com/prisma/cloud-deploy-action/issues/27).

## When a product adds, renames or removes a command

The shell mounts every product command by its path in `packages/cli/src/cli.ts`, and `check:grammar` fails when a family has a command the tree does not mount. So when a product's dev build adds a command, the CLI's dev publish fails at that check until the command is mounted. The mount cannot land on `main` before the product releases it: on the released pins the command does not exist, and the engine fails to build the command tree, so every command would fail to start.

The change therefore lands as one pull request that mounts the command and moves the pins:

1. Mount the command on a branch and check it against the product's dev build (`node scripts/update-product-versions.mjs --channel dev`, then the build, `check:grammar` and conformance with `PUBLISH_CHANNEL=dev`). Before committing, put the released pins back, restore `pnpm-lock.yaml` from `main` and run `pnpm install --lockfile-only`, so the lockfile changes only for what the branch adds. Open the pull request as a draft.
2. When every product it needs has released, run `node scripts/update-product-versions.mjs --channel release` and `pnpm bump-version` on the branch, push, and mark it ready. First check with `npm view` that the pinned Composer release names, as its peers, the ORM version the branch now pins; otherwise the install carries two copies of the ORM. Title it `Release <version>: ...`, not `Bump to version ...`: the `update-product-versions.yml` workflow closes open pull requests with that title.
3. The workflow's own `product-versions/...` pull request, opened when the product published, fails `check:grammar`. Close it once this one merges; the next run then finds nothing to change.

## Breaking what a script relies on: `cli-breaks.json`

The required `CLI Compatibility` check in [`pr-quality.yml`](../../.github/workflows/pr-quality.yml) builds `prisma` from the pull request and compares what it promises scripts (the command list from `prisma --help --json`, the engine's JSON Schemas, and each command's result schema) with the last release: the newest published `prisma` that is not a dev build and is at or below the version in the root `package.json`. The comparison runs over the assembled `prisma`, so it covers the ORM's and Composer's commands as well as this repository's. [ADR 0008](../architecture/adrs/0008-what-scripts-may-depend-on.md) says which changes break a script. The check fails on any such change unless [`packages/cli/cli-breaks.json`](../../packages/cli/cli-breaks.json) records it. Run it locally with `pnpm check:compat` after `pnpm exec turbo run build --filter=prisma`. The same job also checks `prisma/config` against its own record, which `cli-breaks.json` does not affect: see [`prisma/config` keeps working until Prisma 9](versioning.md#prismaconfig-keeps-working-until-prisma-9).

To make a break on purpose, add an entry to the record in the same pull request. When the check fails it prints the entries that would record its findings, with an empty `reason`:

```json
{
  "lastRelease": "8.0.0-rc.43",
  "breaks": [
    {
      "subject": "deploy",
      "kind": "flag-default-changed",
      "at": "--environment",
      "old": "preview",
      "new": "production",
      "reason": "a deploy with no environment named now goes to production"
    }
  ]
}
```

- `lastRelease` is the release the breaks are measured from: the last release, which the check prints.
- `subject`, `kind`, `at`, `old` and `new` are copied from the check's output. `subject` is the command path, `(shared flags)`, or an engine schema's file name. `at` is the flag, argument, exit code, event kind or place in a schema. `at`, `old` and `new` are left out when the finding shows none.
- An entry covers exactly the break it names. If the same flag's default changes again before the next release, that is a new break and needs its own entry.
- `reason` says why the break is made, for the reviewer.

A command or flag whose declared level in the last release was below GA may change in any way. The check reports those changes without failing, and they need no entry.

**Breaks in the ORM and Composer.** A product's command changes reach `prisma` when this repository moves its pin on the product: in the product-version pull request that `update-product-versions.yml` opens, or in a release pull request that moves pins. That pull request fails the check on any break in the product's commands. Whoever handles it records each break in `cli-breaks.json`, with the reason taken from the product's release notes, and pushes the entries to the pull request's branch. A break known before the product publishes can be recorded earlier, in a pull request to `main`: until the pin moves, the check lists the entry as removable and still passes, and the pin's pull request then needs no entry of its own. Such an entry stops applying if a `prisma` release comes out before the pin moves, and must then be recorded again against that release.

**Releasing.** Once a release is out, the check compares with it, and the recorded breaks are part of what it shipped. The record does not need emptying by the release pull request: the check applies the entries only while `lastRelease` names the last release. That keeps the release pull request itself passing, since it still compares with the release before it. After the release, the old entries no longer apply. The next pull request that makes a break sets `lastRelease` to the new release and replaces the entries.

**When `main` fails the check after a release.** A pull request that recorded a break passed its check against the release before. If a release is published before that pull request merges, the break reaches `main` without being in that release, and its entry names the old release, so it no longer applies. Every later pull request then fails the check on a break its author did not make. To fix it, open a pull request that sets `lastRelease` to the new release and records the break again, with the same reason. The check's output shows the entry to add.

**The first release with a command list.** A release whose `@prisma/cli-engine` is older than 0.11.0 prints no command list. Until a release with a newer engine is out, the check reports that there is nothing to compare, and passes.

## Removing an error code: `removed-error-codes.json`

A script may branch on a failure's `error.code`, so the same check also compares error codes. It reads the codes written as string literals in the published JavaScript of `prisma` and of the `@prisma/cli-engine` it resolves: for the last release from the copy it installs, for the pull request from `packages/prisma/dist` and `packages/cli-engine/dist`. A code counts wherever it appears, so a code that is only compared and never raised still counts. It reads only the namespaces this repository owns, the closed list in [`scripts/error-code-patterns.mjs`](../../scripts/error-code-patterns.mjs); a test fails when production source has a code whose namespace is not on that list, unless the test names that code with the reason it is left out. The ORM's codes are not in `prisma`'s own JavaScript, and the ORM checks them in its own repository, with `packages/9-public/removed-error-codes.json`. `DEPLOY` is on the list, so the `DEPLOY.SERVICE_*` codes this repository's `deploy` wrapper raises are checked. Composer's own codes (`CONFIG`, `DEPLOY`, `DEV`), and the `CONFIG` codes this repository raises for Composer's commands, such as `CONFIG.SECTION_TWICE`, are not checked anywhere yet: Composer's commands are Preview while Composer is not GA ([ADR 0008](../architecture/adrs/0008-what-scripts-may-depend-on.md#the-command-list-and-maturity)), so their codes are not promised. A code that moves from this repository into Composer leaves `prisma`'s own JavaScript, so the check reports it as removed.

The check fails when a code of the last release no longer appears, unless [`packages/cli/removed-error-codes.json`](../../packages/cli/removed-error-codes.json) records its removal. When it fails it prints the records that would cover each missing code, with an empty `reason`:

```json
[
  {
    "code": "SERVICE.WORKSPACE_REQUIRED",
    "lastRelease": "8.0.0-rc.45",
    "replacedBy": ["AUTH.SESSION_WORKSPACE_MISSING"],
    "reason": "the service commands raise the code every other command group already raised for the same situation"
  }
]
```

- `lastRelease` is the release the code was in: the last release, which the check prints. Each record carries its own `lastRelease`, as the ORM's file does, where `cli-breaks.json` has one for the whole file. As in `cli-breaks.json`, a record applies only while it names the last release. Once a later release is out, the check lists it as removable and passes.
- `replacedBy` lists the codes raised in its place, so a script's author knows what to match. It is empty when nothing replaces the code. Each code it names must appear in the build.
- `reason` says why the code is removed, for the reviewer.

Also list the removed code and its replacements in the error reference's section on removed codes ([`docs/reference/error-reference.md`](../reference/error-reference.md)). A record becomes removable after the next release, so the error reference is where users find the history.

The check cannot tell which command raises a code, so it does not know a command's level. Removing a code that only a Preview command raises still needs a record; its reason can say so.

Unlike `cli-breaks.json`, where an entry that matches nothing is only listed as removable, a record that matches nothing fails the check. Both `prisma` and `@prisma/cli-engine` are built in this repository, so a removal never needs recording ahead of the change that makes it. A record fails the check when its code still appears in the build, when its code was not in the last release, when its code has a second record, when a code in its `replacedBy` is not in the build, or when it names a later release than the last one. Renaming a code is a removal and an addition, so it needs a record with the new name in `replacedBy`. The check cannot see a code built from parts at run time, such as `` `${group}.USAGE_ERROR` ``; write codes out whole.

A saved baseline (`--baseline`) holds the codes only if it was saved by `--write-current` after this part of the check was added; an older one skips the comparison of codes and says so.

## The shared secret: `DEPLOY_GITHUB_TOKEN`

One fine-grained personal access token, stored under the same secret name in all three repositories.

**Why it exists.** A pull request created with the built-in `GITHUB_TOKEN` does not trigger workflows. Without CI, the required checks never report, so auto-merge would wait forever and the automation would silently do nothing. The token must therefore be a real account's, not the workflow's.

**Why it belongs to a service account, not a person.** It pushes branches and merges pull requests on a schedule, unattended. Tying that to an individual's account means the automation stops when they rotate a token or leave, and every automated commit is attributed to them.

**What it needs.** Scoped to `prisma/prisma-cli` only:

| Repository permission | Access |
| --- | --- |
| Contents | Read and write |
| Pull requests | Read and write |
| Metadata | Read-only (GitHub requires this alongside any other permission) |

Only `prisma/prisma-cli` needs to be listed even though the secret lives in three repositories. In this repository the token pushes the branch and opens the pull request. In composer and prisma/prisma it only sends the `repository_dispatch` event *to* this repository, and that endpoint needs Contents write **on the target repository** — the same permission on the same one repository.

Deliberately **not** granted: the Workflows permission. The pull request only ever touches the files `pnpm bump-version` and `update-product-versions.mjs` write, so a change under `.github/workflows/` would be rejected — a useful limit on an unattended token.

**When it expires** the workflow fails: an absent secret is reported as an error before anything else runs, and an expired one fails the first `git push` or `gh` call. The catch is *where* it fails — a scheduled run nobody is watching — so the visible symptom is stale versions rather than a red pull request, and the daily backstop cannot recover on its own until the token is replaced. Record the renewal date somewhere you will see it. To replace it, generate a new token with the table above and update the secret in all three repositories; nothing in any repository names the account, so no code changes.

## What each product repository must add

A step in the publish workflow, immediately after its publish step and keyed on that step's outcome, so a failed publish never announces itself:

```yaml
- name: Notify prisma-cli
  if: ${{ steps.publish.outcome == 'success' }}
  env:
    GH_TOKEN: ${{ secrets.DEPLOY_GITHUB_TOKEN }}
  run: |
    gh api repos/prisma/prisma-cli/dispatches \
      -f event_type=product-published \
      -f 'client_payload[package]=@prisma/composer-cli' \
      -f "client_payload[version]=$VERSION"
```

The payload is informational — this repository always re-reads the registry rather than trusting the event, so a malformed or replayed event cannot pin a version that does not exist.

A workflow step that must run should fail when its secret or token is missing, not skip with exit 0. A step that skips silently when its secret is missing can stay broken indefinitely without anyone noticing: the ORM repository's notify step skipped on every release because it read a secret name that was never configured, and nothing reported it. Check that the secret is set before the step that uses it, and make that check fail the job.

## When it stops working

| Symptom | Cause | Fix |
| --- | --- | --- |
| No pull request after a product release | Dispatch event not sent, or the token is missing or expired | The daily run will catch it up; check the product repository's notify step and the secret |
| The workflow fails with "DEPLOY_GITHUB_TOKEN is not configured" | The secret is absent from this repository | Add it (see above) |
| A pull request opens but never merges | Required checks failing | Read the checks — this is the automation working; a product release broke something |
| Two open version-update pull requests | The close-the-previous step failed | Close the older one by hand; they race each other's version and lockfile |
| Checks pass but the pull request does not merge | The `main` ruleset requires one approving review, which CodeRabbit gives; it commented or was rate-limited instead | Approve the pull request by hand |
| `main` holds product pins no release shipped | A release took the version number before the follow pull request merged | The next run (the daily schedule at the latest) compares `main`'s pins with the last release's tag and opens a release for them; dispatch the workflow to do it now |
| A `Publish to npm` run is red at "Check the dev version" | The products' dev builds disagree with each other, for example Composer's dev build pins an ORM release while the ORM's dev build is newer | The dev build and the release are separate jobs: read the "Publish the release" job, and if it passed, the release is out. The dev build stays red until the products' dev builds agree; "Re-run failed jobs" re-runs only the dev job |
| The pull request this workflow opens fails "One copy of each product package under Yarn 4", naming two versions of `@prisma/orm-toolchain` | One product has released and the other has not yet: usually the ORM is out, and the pinned Composer still depends on the ORM release before it | Do not merge it. When the other product publishes, the workflow opens a new pull request with both and closes this one |
| A published version never appears on the registry | npm accepted the publish but the version is not resolvable | The publish job waits up to fifteen minutes, for all its packages together, and then fails. When `npm view` shows the version, re-run the failed jobs of that same run: they use the release's own commit, and a version already published is treated as done. Dispatching the workflow instead tags the current tip of `main`, so do that only when a re-run is not possible and `main` has not moved, with `dry-run` off |
| A release's version is on `main`, but no run published it | The release merged while another `Publish to npm` run was running, and something else merged before the release's own run started. GitHub keeps one waiting run and a newer one replaces it, and the newer run sees no version change | Re-run the cancelled run: it uses the release's own commit. If GitHub does not offer that, dispatch `publish.yml` from `main` with an empty `dist-tag` and `dry-run` off, which releases what `main` holds now, including what merged since. To avoid it, merge a release only when no `Publish to npm` run is active, and merge nothing else until its own run has started |
| A pull request fails "prisma/cloud-deploy-action can drive this CLI" | The pull request changes the arguments `prisma deploy` accepts, and the released action does not send the new ones to this version | Release the action with a rule for this version and move its `v1` tag, then re-run the check (see [Changing the `deploy` arguments on purpose](#changing-the-deploy-arguments-on-purpose)) |
| Every pull request fails "prisma/cloud-deploy-action can drive this CLI" or "Check out prisma/cloud-deploy-action" | The action's `v1` is broken, or GitHub cannot fetch `prisma/cloud-deploy-action` | Set the repository variable `CLOUD_DEPLOY_ACTION_REF` to a known-good tag of the action and re-run; delete the variable once `v1` works again. If that does not help, an administrator can bypass the `main` ruleset to merge an urgent fix |
| The dev-build check fails at "Check that SLACK_WEBHOOK_URL is set" | The secret is absent from this repository | Add a Slack incoming-webhook URL as the `SLACK_WEBHOOK_URL` repository secret |
| A release publish fails on the dev-build check | The committed pins are dev builds — a dev stamp was committed by mistake, or a product has no usable release | Run `node scripts/update-product-versions.mjs --channel release`; if that changes nothing, the product must publish a real release |

## The state this replaced

`prisma@8.0.0-rc.3` shipped depending on `@prisma/composer@0.6.0-dev.16` and `@prisma/orm-toolchain@8.0.0-rc.1-dev.40`. Both were interim pins from earlier work that nothing moved off and no check refused.

When the dev-build check first ran it refused the release channel, because neither product had a usable released version: `@prisma/composer-cli@0.6.0` could not be installed at all (published with `npm publish` rather than `pnpm publish`, so its dependency on `@prisma/composer` was the literal string `workspace:0.6.0` and `npm install` answered `EUNSUPPORTEDPROTOCOL`), and `@prisma/orm-toolchain@8.0.0-rc.1` had no engine relationship and no command family in its `./cli` export.

Both were fixed the same day: composer published `0.7.0` and prisma/prisma published `8.0.0-rc.2`, each declaring `@prisma/cli-engine@0.1.1` as an exact peer. The release channel has reported nothing since, and the conformance checks carry no recorded exceptions.

Two lessons worth keeping:

- **Publish through the workflow.** The uninstallable `0.6.0` was published out-of-band with `npm publish`, which does not rewrite `workspace:` specifiers. The same batch's `@prisma/composer-prisma-cloud@0.6.0`, published by the workflow, was correct.
- **A repository should install its own tarball before trusting it.** Nothing in composer's repository did, which is why an uninstallable package sat on `latest`. Check 3 here does exactly that, in a clean sandbox with `npm --ignore-scripts`, and is worth porting to both product repositories.
