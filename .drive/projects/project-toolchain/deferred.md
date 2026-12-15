# Deferred

- A compatibility policy for the `prisma` CLI and Composer: https://github.com/prisma/prisma-cli/issues/416

## Found while building slice 1 (for slice 3)

Since engine 0.11.0 a result command prints no event lines under `--json`. These commands reported something only in events, which slice 3 must move into their results: `service domain wait` (each state the domain passed through), `service version promote` (the live URL and a promotion failure reported only as a warning message), `service delete`, `rollback`, `start` and `stop` (step and progress events). Commands whose events carry something a person must act on while they wait (`auth login`'s sign-in URL) declare `streams: true` instead.
