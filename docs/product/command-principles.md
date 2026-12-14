# Prisma CLI Command Principles

## Purpose

This document defines the enduring rules for naming, grouping, and shaping commands across the Prisma CLI.

These rules apply to the current preview and to the future unified CLI.

## Core Rules

- Group commands by what developers do, not by product ownership.
- Canonical shape is `prisma <group> <action>`.
- Do not introduce `orm`, `postgres`, or `compute` namespaces.
- Prefer one obvious happy path in the MVP.
- Make defaults smart, but never surprising.

## Related Docs

Use this doc for command language and behavior.

Use the other convention docs for adjacent concerns:

- `cli-style-guide.md`: help, flags, interactivity, symbols, and TTY behavior
- `output-conventions.md`: stdout, stderr, and JSON behavior
- `error-conventions.md`: error taxonomy and envelopes

## Stable Groups

The long-term command surface grows through workflow groups such as:

- `skills`
- `auth`
- `project`
- `branch`
- `schema`
- `database`
- `db`
- `app`
- `git`
- `build`

The preview implements only `auth`, `project`, `git`, `branch`, `database`, `bucket`, `app`, `skills`, and `init`.

## Stable Nouns

The CLI should keep the meaning of these nouns stable:

- `workspace`
- `project`
- `branch`
- `schema`
- `database`
- `bucket`
- `service`
- `version` (always qualified in prose: a service version)
- `domain`
- `build` (one run that built and deployed the app from a Git commit, such as a Prisma Builds run on push; its id starts with `bld_`)

If a noun means one thing in docs and a different thing in commands or output, the model is already drifting.

## Stable Verbs

Each verb should have one clear meaning.

### `show`

Display one resource or one current context.

Examples:

- `project show`
- `app show-deploy`

### `list`

Display a collection of resources.

Examples:

- `project list`
- `branch list`
- `app list-deploys`

### `use`

Change local CLI context only.

`use` must never mutate a remote resource.

`use` changes local active context only.

No current branch command uses `use`; branch targeting follows explicit flags or source context.

### `deploy`

Build and release an app into a target branch.

`deploy` has two paths, and the repository decides which one runs:

- **Composer deploy.** A loaded `prisma.config.ts` declares a `composer` section. Composer's own `deploy` command runs, unchanged. The test is Composer's own: its section validator decides whether the section is missing.
- **Service deploy.** No loaded `prisma.config.ts` declares a `composer` section. The CLI works out the repository's own install, build and start commands and deploys them as the `deploy` section `config(name, { web: service({ install, build, start }) })` would. The CLI holds no framework rules.

A repository that shows another sign of a Composer app still takes the Composer path, and fails with the error for a missing `composer` section, as before: `--entry` names a file that exists, or a `prisma-composer.config.*` file is present. A Service deploy ignores an `--entry` that names no file, because prisma/cloud-deploy-action always passes `--entry module.ts`.

Composer releases that rename the section to `deploy` ([prisma/composer#491](https://github.com/prisma/composer/pull/491)) need the `deploy` key, and only with such a release installed does the CLI accept it. The CLI then reads both keys, and hands Composer a `composer` key as `deploy`. A file that sets both keys is refused with `CONFIG.SECTION_TWICE`, because using one would silently ignore the other. With an earlier Composer, `prisma dev` reads the file itself and knows only `composer`, so the CLI leaves `deploy` an unknown section.

A Service deploy works like this:

- **Commands.** `resolveServiceBuildSettings` from `@prisma/compute-sdk/service` works out the install, build and start commands from the repository's files and the Service config. The rules live in the SDK; the CLI adds none.
- **Deploy section.** The CLI deploys what this `deploy` section deploys, with the commands it worked out written in:

  ```ts
  deploy: config(name, { web: service({ install, build, start }) })
  ```

  `config` and `service` come from `@prisma/composer-prisma-cloud/control`. The section goes through Composer's own section validator, and Composer's own `deploy` command runs on it, in the same process, in the Service folder. Composer builds the Service with the commands as written, and uploads what that build gives. A `port` in the Service config becomes the `port` of `service()`.
- **What the user is told.** Before Composer runs, one line per command gives the command and where it came from: `Install command: npm ci (from lockfile)`, `Build command: npm run build (from package.json)`, `Start command: npm run start (from package.json)`. A note of the SDK, such as a `start` script that runs a development server, is printed as a warning first.
- **A start that only the build shows.** When no `start` script or Service config decides the start, only the build output can: a server file or a static site that the build wrote, as Nuxt writes `.output/server/index.mjs`. The CLI then runs `buildService` once to find the start, and states it in the section. Composer builds the Service again. The build output of the first build is not uploaded, and the CLI removes it.
- **Address.** The Service's key is `web`, so its address is `<name>.web`, the address the generated Composer files of earlier releases gave it. A Service deployed by an earlier release keeps its Service, its App and its URL. The build changes from Composer's `node` build to its `commands` build, so the first deploy creates a new Deployment. The section also gives every Service the project variable `WEB_URL`, which holds the Service's URL. Composer does not overwrite a variable of that name that the user set; it stops and says how to delete it.
- **Earlier files.** `.prisma/deploy/`, where earlier releases wrote their Composer files and a copy of the build output, is removed.
- **Service config.** The `service` section of `prisma.config.ts`: `install`, `build`, `start`, `static`, `port`. Every field is optional and replaces the rule for that setting. An unknown field is an error.
- **Build failures.** A failed install, a failed build, a missing start and a server that imports files from outside the Service folder stop the deploy before anything is created, each with its own code: `DEPLOY.SERVICE_INSTALL_FAILED`, `DEPLOY.SERVICE_BUILD_FAILED`, `DEPLOY.SERVICE_NO_START`, `DEPLOY.SERVICE_FILES_OUTSIDE_FOLDER`. When Composer runs the build and it fails, Composer reports it.
- **Name.** `--name`, else the `name` in `package.json` made valid for Composer (no scope; letters, digits, `-` and `_`), else the folder name. Composer finds or creates the Project by this name.
- **Environment.** `--environment` is passed to Composer unchanged.
- **Report.** Composer writes the run report (`--report`, `PRISMA_COMPOSER_REPORT_FILE`) as for any Composer app. A relative report path is resolved against the Service folder.
- **Region.** The first deploy of a name creates its Project, which needs a region. It comes from the `PRISMA_REGION` environment variable.

#### Services the deploy section cannot describe yet

`service()` in the installed Composer release needs an install, a build and a start command. Four kinds of Service do not have all three, and the CLI still builds and uploads them itself:

- a static site (`static` in the Service config, or a static site that the build wrote), which needs `service({ static })`;
- a Service with no build step (no `build` script, or `build: null` in the Service config), which needs `service({ build: null })`;
- a Service with no dependencies, which has no install command;
- a Next.js app with no `start` script, whose start is the server file of the standalone output that only the SDK's own build stages.

The first two move to the deploy section when a Composer release has those options. For these four:

- **Build.** `buildService` from `@prisma/compute-sdk/service` runs install and build and decides the start. The commands and their output are streamed. The result is a build output: a folder, and the Launcher file that Compute starts in it.
- **What the build output holds.** The SDK decides it, and `output.kind` names it. A static site is the folder of static files that the build wrote. A traced server is `.prisma/output` in the Service folder: the source files and the trace, which is the files of `node_modules` that the server loads. A standalone output is `.prisma/output` with the standalone output of a framework's build, today Next.js. A whole folder is the Service folder with all of `node_modules`, when the server could not be traced.
- **What the user is told.** After the build, one line gives the start: `Start command: node server.js (from package.json)` or `Static files: dist (from build output)`. For a traced server, a second line gives the file count, the size and the entrypoints that the trace started from, then the bins and the optional peer dependencies when there are some: `Build output: 312 files, 4.2 MB, traced from server.js (bins: tsx)`. For a standalone output, the second line names the framework: `Build output: the standalone output of Next.js`. For a whole folder, the SDK's note says why, and the CLI prints the note as a warning. The `step-finished` event of the build step carries the build output in `data.output`, for every kind.
- **Clean copy.** The CLI copies the build output without `.git` and dotenv files (`.env`, `.env.*`), at every depth. `excludedFromBuildOutput` from the SDK names what is left out. Composer uploads the whole folder it is given, so it is given this copy. When the build output is the Service folder, the copy also leaves out `.prisma/deploy`, which holds the copy itself.
- **Composer files.** The CLI writes `module.ts` and `service.ts`: a Composer app with one Compute service, `web`, whose build is the clean copy. It links its own `@prisma/composer` and `@prisma/composer-prisma-cloud` packages next to them.
- **Where the files go.** `.prisma/deploy/` in the Service folder holds the two files and the clean copy. The folder has its own `.gitignore` with `*`, so git ignores it and no tracked file changes. The paths are the same on every deploy of one checkout: Composer uploads the path of `service.ts` and of the copy, so a path that changed would make a new version on every deploy. The folder lies inside the checkout so that Composer finds the commit and the branch to record the deploy under. Composer's `deploy` command runs on that folder.
- **Port.** A `port` in the Service config becomes the port of the Composer service. Without one, Composer's default applies, and the Service gets it as `PORT`.

### `init`

Prepare the current repository for Prisma development, entirely locally: add the `postinstall` script that keeps the Prisma agent skills in sync (`prisma skills sync || exit 0`), add `prisma` to `devDependencies` at the CLI's exact version when no dependency field declares it, scaffold a `prisma.config.ts` recording which agents get skills, then sync the skills once now.

The scaffolded config imports `definePrismaConfig` from `prisma/config` and spells out `skills: { agents: [...] }`. The agents come from the `--skills` flag (`--skills=claude,cursor`, validated against the known agent names), or the default set when the flag is absent. `--skills=none` records the choice rather than merely skipping: the scaffold is written with `skills: { agents: [] }` — the committed record that no agent skills are wanted — and the sync is skipped on that run; with `agents: []` in place, later syncs, `skills list`, and the staleness notice all treat the project as having no skills to manage. There is no harness detection: the config is the only authority on which agents a project uses.

`init` does not suggest products in its output or provision resources. Database and hosting guidance lives in the platform skill it copies.

`init` calls no platform API, never prompts, and never edits a file the user already owns: a `postinstall` script the user wrote and an existing `prisma.config.ts` are both left alone and reported as diagnostics — the config diagnostic shows the exact `skills: { agents: [...] }` snippet to add by hand. A `prisma` declaration in any dependency field, at any version or range, is likewise left alone; only a project that declares it nowhere gets the dev dependency added. The hook lands in the current directory's `package.json` and the config beside it. The skill copies land in the agent directories under the skills anchor, which is the current directory except inside a workspace member, where it is the workspace root (see the agent skills section of `output-conventions.md`). Rerunning is safe; each step reports what is already done and the command exits 0.

`init` acts on the directory it runs in, with no special-casing of the scaffold: init at the repository root makes the root config, init in a package directory makes the package config, and config discovery wires them together. When the discovered config chain already holds a file in another directory — an ancestor `prisma.config.ts`, or one an explicit `parent` names — init writes only the config scaffold: the postinstall hook, the `prisma` dev dependency, and the skills sync belong at the repository root, so each is skipped and reported with that reason (`reason: "governing-config"` in the JSON reports). `--postinstall` opts the manifest edits back in and `--skills` opts the sync back in. Init inside a workspace member (a package that a `pnpm-workspace.yaml` or a `package.json` `workspaces` field lists) follows its own rules instead, whether or not an ancestor `prisma.config.ts` also governs it, and reports `reason: "workspace-member"` in both cases, so the JSON names the rules that applied. The workspace root's `prisma` runs the skills hook and keeps the skill copies at the workspace root for every package, so init skips the hook and the sync, and the skipped postinstall line says to run `init` at the root. A member needs its own `prisma` only to run `prisma` commands from inside it, which `prisma orm init` adds, so plain init skips the dev dependency too and `--postinstall` adds only that dependency to the member's `package.json`. Init never writes a member's hook and never puts it in the JSON `script` field: the `postinstall` report keeps `outcome: "skipped"`, `script: null` and the reason, with `dependency` saying what happened to the dev dependency (`"declared"` when the member already declares `prisma`, which plain init then reports without offering `--postinstall`), and the member's own `postinstall` script, whatever it is, does not stop the dependency being added. When that script runs `skills sync`, init (with or without `--postinstall`) reports it as `SKILLS.MEMBER_LEFTOVER`, as `skills sync` and `skills list` there do, because one hook in the workspace root's `package.json` is enough. Its config scaffold carries no `skills` section, because the workspace root's config decides the agents for the whole workspace. `--skills` there turns the sync on: it syncs into the workspace root the agents the root's config names. Init reads the root's config only when the sync runs, so a broken root config fails `init --skills` in a member, before anything is written, but never a plain `init` there. When the flag names other agents, init removes nothing and reports `INIT.CONFIG_KEPT` with the snippet to add to the root's `prisma.config.ts`, which it never edits. Init at the root of a workspace, or outside any workspace, in a directory with no governing config is unchanged.

### `logs`

Show the logs of one resource. `service logs` resolves a service version and shows or streams what it printed while running. `build logs` shows the CI job log of one build, the newest one when no build id is given. Build logs are a separate group because a build is not owned by one service: one build can deploy several.

### `delete` and `remove`

`delete` destroys a resource; `remove` detaches one thing from another without destroying it. A command that permanently destroys what it targets is spelled `delete` (`project delete`, `service delete`, `postgres delete`); `remove` is reserved for detachment.

### Subjects are positional

A command that operates on a subject resource takes that resource's identifier as its first positional argument (`service show my-api`, `postgres delete db_123`, `service version promote cpv_123`) — the established convention across CLIs. Flags never name the subject; they scope or qualify it (`--project`, `--branch`, `--role`). The argument primarily targets the stable platform id, with the display name as a secondary fallback: an id match always wins, and a resource named like another resource's id can never shadow it. Environment variables never target a subject. When the subject's identifier is globally unique — a service version id, a bucket id — the id alone is the complete target, and the command asks for no redundant parent scope.

A Project, service, database or bucket that Prisma Composer deployed can also be named by its address: the name the app gave it, such as `shop.api`. The address is the row's `logicalId`, and its first `.`-separated part is the app, which is the Project's `logicalId`. On the command line the subject is `@`, then an optional environment and `:`, then the address: `@pr-42:shop.api`. The environment is the one the app was deployed to: the git name of one of the Project's Branches. Leaving it out, or writing `production`, means the Project's default Branch (the Branch with `isDefault` set), so `@shop.api` is production. This is the default Branch, not the Branch whose role is `production`, and not a Branch whose git name is `production`; a non-default Branch with that git name cannot be named by address. A Project's address is the app name alone, with no environment (`@shop`), because a Project spans every Branch. With an address, a destructive command's `--confirm` takes the address as typed (`postgres delete @pr-42:shop.db --confirm @pr-42:shop.db`), and its question names the row id, the environment and the Branch, saying plainly when that is production. `--project` and `--branch` cannot be combined with an address, because the address already names both.

A `service` command without `--branch` uses the Project's default Branch, the Branch with `isDefault` set, never a Branch guessed from its git name. A Project with no Branches yet gets the git name `main`, which `service create` creates as its first Branch. A Project that has Branches but none marked default stops with `SERVICE.DEFAULT_BRANCH_MISSING`, asking for `--branch`. A `service` command that deletes or changes what serves traffic (`service delete`, `service version rollback`, `service domain delete`) names the Branch in its confirmation question, and when that Branch is the default Branch it says production, as the address form does: `Delete Service "api" (svc_1) in production (branch main) and every version it owns?`. With `--branch`, the CLI looks the name up in the Project's Branches and takes the Branch's role and default mark from the listing, so `--branch main` says production when `main` is the default Branch; a name the Project does not list stops the command with `SERVICE.BRANCH_NOT_FOUND`, except in `service create`, which uses the name as typed and creates the Branch.

### `wait`

Block until a remote resource reaches a terminal state. A wait may ask the platform to look again at something it does not watch on its own, as `service domain wait` does for DNS, but it does not retry work that failed: that stays with the user.

Example:

- `service domain wait`

### `promote`

Take a validated source and release it into a more trusted branch.

In the MVP, that means preview source plus production rebuild.

### `rollback`

Return traffic to a previous healthy service version without rebuilding.

In the MVP, that means production rollback only.

## Compound Actions

The canonical grammar stays `prisma <group> <action>`.

When a group acts on a subordinate resource, the action may be a compound verb phrase such as:

- `app list-deploys`
- `app show-deploy`

That is still one action in the command grammar. It is preferable to inventing a temporary top-level `deployment` group for the MVP.

## Custom domains

`service domain` commands manage hostnames for the service on the selected branch. Without `--branch` they use the project's default branch, the same way the other `service` commands do; `--branch <name>` selects another branch. Lookup, retry, waiting, and deletion stay within that service.

A hostname can be added before its DNS exists and before the service has a live version. `add` succeeds and prints the DNS records to publish: a TXT record that proves the workspace owns the domain, and a CNAME that routes the hostname. Each hostname reports a `status` (`pending` until it has gone live, then `active`) and a `state` that says what it does now. The state `active` means the hostname serves the service; every other state names what is still missing, and the CLI turns it into a "waiting on" or "failure" line and, when the API says what the user has to do, a fix. How a failure is worded follows [Errors From The Systems Below The API](error-conventions.md#errors-from-the-systems-below-the-api).

The platform looks DNS up when a hostname is added or checked, not on a timer. So `retry` asks for a check, which also has the platform try a failed update again, and `wait` asks for one periodically while the hostname waits for records the user publishes. A check also retries a failed TLS certificate, which counts against the workspace's hourly limit of new certificates; `wait` therefore stops at a failed certificate and leaves the retry to the user.

A hostname on a service is one thing to the CLI, although the API accepts the same hostname on a service more than once. So `add` first looks for the hostname and shows the existing entry; `show`, `retry` and `wait` follow the entry that holds the hostname, which is the one that serves it or will; and `delete` removes every entry the service lists for it. Adding a hostname also creates the workspace's domain ownership for it, which no CLI command shows or removes.

## Shared Flag Conventions

Shared CLI flag rules:

- long flags use kebab-case
- boolean negation uses `--no-<flag>`
- short aliases exist only for high-frequency flags
- flag meaning should stay stable across commands

Convenience aliases may exist later, but they are not canonical design.

That applies to command groups too:

- do not replace canonical long-form groups with product- or slice-specific shorthand
- for example, `database` may later gain a short alias, but `db` must not replace `database` as the canonical group name

## Context Must Be Predictable

Commands that act on a target must resolve that target predictably.

MVP rule:

1. explicit command targeting wins
2. local active context is next
3. safe command defaults come last

Commands may act on remote state, but they must not silently mutate local context.

## Production Must Be Intentionally Harder

Production is never the accidental path.

The CLI should make production feel deliberate by:

- defaulting first remote deploy to preview
- warning when production becomes active context
- preferring `app promote` as the normal release path
- keeping rollback fast and production-focused

Direct production deploys may exist, but only through explicit targeting.

## Progressive Disclosure

The common path should stay short.

Users should not need to learn:

- project lifecycle details
- app creation mechanics
- branch orchestration details
- platform internals

before their first successful deploy.

The CLI may use those concepts internally, but it should surface them only when they matter.

## Human and Agent Use

The CLI must work well for both humans and agents.

That means:

- default output is concise, human-readable, and calm
- structured output is explicit enough for agents to make safe choices
- human output and JSON output describe the same truth, but may render it differently
- targeting rules are deterministic
- risky actions are surfaced clearly
- nouns and verbs stay stable across help, docs, and output
- shared UX rules stay centralized rather than reinvented per command group
- local metadata may suggest defaults, but must not be presented as target selection
- missing context ends with clear next actions, not implicit resolution

## No Dead Ends

Commands should not stop at status.

They should also make the next useful step obvious, especially after:

- successful deploy
- failed deploy
- missing context
- blocked production action

## Anti-Patterns

Avoid:

- product-branded silos like `prisma compute deploy`
- temporary grammar for the MVP
- hidden targeting
- verb overload
- several equal paths with no canonical default

## Evaluation Check

Before adding a command, ask:

1. Is it grouped by workflow?
2. Does it preserve the long-term resource model?
3. Are its noun and verb already stable elsewhere in the CLI?
4. Is its target resolution predictable?
5. Is it safe around production?
6. Is there a clearer single happy path?
