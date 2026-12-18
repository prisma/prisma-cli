# GitHub Workflows

- Pin all GitHub Actions to their commit SHA, not a tag. Append the tag as a comment for readability (e.g., `uses: actions/checkout@abc123... # v4.3.2`).
- Every job that publishes to npm or moves an npm dist-tag lives in `publish.yml` (or `publish-compute.yml` for `@prisma/compute`). npm trusts a workflow by its file name: each package's trusted publisher names `publish.yml`, so a job in another file, or a renamed file, cannot sign in to npm. That is why promotion to `latest` is a `promote-version` dispatch of `publish.yml` and not a workflow of its own; see `docs/oss/versioning.md`.
