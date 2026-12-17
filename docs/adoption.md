# Adopt Changepress in a Changesets repository

Start at the workspace root. For a project without a Changesets configuration, run
`changepress init` first.

```sh
pnpm exec changepress doctor
pnpm exec changepress migrate --history --dry-run
pnpm exec changepress migrate --history
pnpm exec changepress preview --offline
pnpm exec changepress version --dry-run --offline
```

## Check compatibility

`doctor` checks workspace discovery, Changesets and Changepress settings, the configured history
file and pending changesets. It works offline and leaves files unchanged. It warns about custom
changelog generators, automatic commits and missing tokens for required GitHub attribution. Run
`doctor --json` to get an array of diagnostics with `severity`, `code` and `message`. Errors set
exit status 1. Warnings alone leave it at 0.

## Bootstrap the configuration

`migrate` creates `.changeset/changepress.json` with package changelogs and an editor schema
reference. It carries over a valid `repo` from `@changesets/changelog-github` or selects local Git
attribution for `@changesets/changelog-git`. Review any additional generator behavior and customize
your outputs. Migration preserves existing configuration files, scripts, changelogs and changesets.

Omit `--history` to keep JSON release history disabled. If you already have a Changepress
configuration, set `history: true` there to enable the archive.

After reviewing the dry run, switch the versioning step in your release script to
`changepress version`. Keep your lockfile update and publishing steps. Changepress writes the
changelogs itself. Run only one versioning command per release.

## Import previous releases

Import is optional and requires history to be enabled. Review the proposed feed before sharing it.
Imported Markdown can contain names, issue links and private details from the original text.

```sh
pnpm exec changepress import-history --package @acme/core --dry-run
pnpm exec changepress import-history --package @acme/core
pnpm exec changepress history --package @acme/core --json
```

- The default source is the package's `CHANGELOG.md`. For a single package you can omit `--package`.
  Use `--file docs/changes.md` for another workspace-relative source, or `--all` for every package
  with a default changelog, including private packages.
- Arrange releases newest first. Use level-two headings such as `## 1.2.3`, `## 1.2.3-beta.1` or
  `## [1.2.3] - 2026-01-15`. For undated releases, explicitly supply a fallback date with
  `--date 2026-01-15`. The archive uses this date for filtering and sorting. `## Unreleased` is
  skipped. A malformed release or duplicate version stops the entire import.
- Level-three headings become categories, including custom categories. Sections without a category
  use **Release Notes**. Plain bullet lists retain separate entries. Markdown references resolve
  within their source file. A version heading without notes imports as a maintenance release.
- The importer records one release per package version. It infers the previous version from the next
  heading, using `0.0.0` for the oldest release, and estimates the bump from the changed version
  component. Imported IDs start with `import-`. A prerelease such as `1.2.3-beta.1` belongs to the
  `beta` channel.
- Existing package versions in the archive are skipped. The source files stay untouched. Imported
  records have no inferred group membership, dependency changes or structured contributor credits.

The library exposes `migrate({ history: true, dryRun: true })`,
`importHistory({ package: "@acme/core", dryRun: true })` and `doctor()`. The first two return file
changes with full before and after contents. All three accept `cwd`.
