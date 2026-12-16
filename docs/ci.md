# Review releases in CI

Run `changepress ci` on pull requests. It validates notes, renders the configured outputs, checks
the destinations and prints an offline workspace summary with proposed versions and file changes. It
leaves the checkout untouched. Use a full checkout for local Git credits. As with any build,
configuration and custom renderers can execute project code. Keep pull request checks read-only and
run them without secrets.

This example assumes the root manifest pins pnpm and the project already has a lockfile.

```yaml
name: Release preview
on: pull_request
permissions:
  contents: read
jobs:
  preview:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: pnpm/action-setup@v6
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: pnpm install --frozen-lockfile
      - run: pnpm exec changepress ci >> "$GITHUB_STEP_SUMMARY"
```

## Consume structured results

- `check --json` prints an array of diagnostics with severity, code and message. Note errors include
  a workspace-relative file and line when available. An empty array means the check passed.
- `ci --json` prints `packages`, `files`, `markdown` and `diagnostics`. On failure it prints the
  diagnostics and exits with status 1. The text preview includes each shared change once.
- `version --dry-run --json` prints file paths and actions (`create`, `update`, `delete`). Use this
  in a trusted release job to test the full versioning policy, including required GitHub lookups.
  The offline PR check skips these lookups.

## Prepare a release pull request

Add this script to your root manifest. Adjust the lockfile command for your package manager.

```json
{
  "scripts": {
    "version-packages": "changepress version && pnpm install --lockfile-only --ignore-scripts --no-frozen-lockfile"
  }
}
```

Use a separate workflow on your trusted release branch. Enable pull request creation for Actions in
the repository. The [Changesets Action](https://github.com/changesets/action) runs the version
script and maintains a release pull request. Keep the default `{ type: "changelog" }` output. The
action reads each updated package's `CHANGELOG.md` to build the pull request description. This
example leaves publishing to a separate job.

```yaml
name: Release pull request
on:
  push:
    branches: [main]
permissions:
  contents: write
  pull-requests: write
concurrency: release-${{ github.ref }}
jobs:
  release:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: pnpm/action-setup@v6
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: pnpm install --frozen-lockfile
      - uses: changesets/action@v2
        with:
          version-script: pnpm version-packages
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

Review the generated changelogs, manifests, lockfile, any configured archive and the changes to
`.changeset/` together. Keep `/.changepress-release/` in the root `.gitignore`.
