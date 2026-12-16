# Contributing to Changepress

## Local Setup

Use Node.js 24.11 or later in the 24.x series, or Node.js 26+. You also need Git 2.32+ and the pnpm
version pinned in [package.json](package.json).

Run these commands from the repository root. The `agentsrc` step syncs the project skills listed in
[.agents/agents.toml](.agents/agents.toml).

```sh
pnpm install --frozen-lockfile
pnpm dlx agentsrc@latest sync --yes
pnpm dev --help
```

Installation enables the Vite+ pre-commit hook. It runs `vp staged` to format staged files and apply
safe lint fixes. Check the hook with `pnpm exec vp hooks status`.

## Preparing a Change

- For a bug fix, add or extend a test that reproduces the failure. To run one file, pass its path to
  `pnpm test`, as in `pnpm test tests/notes.test.ts`.
- If you change configuration options, run `pnpm schema`. Include the updated
  [config.schema.json](config.schema.json) in your change.
- For user-facing changes, run `pnpm dev add` to write a [changeset](.changeset/README.md). Review
  the release notes with `pnpm dev preview --offline`. Commit the changeset with your changes.

## Before Submitting

| Command                                        | Purpose                                             |
| ---------------------------------------------- | --------------------------------------------------- |
| `pnpm schema --check`                          | Check the schema without rewriting it.              |
| `pnpm check --continue-on-error`               | Check formatting, lint rules and types with Vite+.  |
| `pnpm exec tsc --noEmit`                       | Run the TypeScript compiler without emitting files. |
| `pnpm test`                                    | Run the full test suite.                            |
| `pnpm dev check`                               | Validate pending changesets.                        |
| `pnpm build`                                   | Build the CLI and both library entry points.        |
| `node dist/cli.js version --dry-run --offline` | Preview file changes with the built CLI.            |

Run `pnpm check --fix` to apply safe fixes. For formatting alone, run `pnpm exec vp fmt`.

[CI](.github/workflows/check.yml) installs the built package in temporary workspaces to verify the
CLI, public APIs, TypeScript declarations and release workflow.

## Publishing Changepress

When changesets reach `main`, `gerardlabs[bot]` opens or updates the **chore: release changepress**
pull request. Changesets runs `pnpm version-packages` to apply the version bumps and generate the
changelog with Changepress.

1. Review the version, changelog, lockfile and removed changesets in the pull request.
2. To rehearse the release, run
   [Publish](https://github.com/gerardsoftware/changepress/actions/workflows/publish.yml) on `main`.
   Enter the proposed version without a leading `v`. Manual runs never publish.
3. Merge the pull request when you're ready to publish.

After the merge, CI checks the release and installs the Changesets package with pnpm and npm.
Changesets publishes that same package through
[npm trusted publishing](https://docs.npmjs.com/trusted-publishers/), tags the merge commit and
creates a GitHub release from the changelog.
