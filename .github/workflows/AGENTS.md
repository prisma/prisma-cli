# GitHub Workflows

- Pin all GitHub Actions to their commit SHA, not a tag. Append the tag as a comment for readability (e.g., `uses: actions/checkout@abc123... # v4.3.2`).
- Every job that publishes to npm or moves an npm dist-tag lives in `publish.yml` (or `publish-compute.yml` for `@prisma/compute`). Each package's trusted publisher names `publish.yml`, so only jobs in that file can sign in to npm, and renaming the file breaks publishing. Promotion to `latest` is a `promote-version` dispatch of `publish.yml` rather than its own workflow because a separate trusted publisher for it might expire: npm expires a new trusted publisher that does not publish within two days, and does not say whether a tag move counts. See `docs/oss/versioning.md`.
