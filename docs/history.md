# Release History

Enable history to rebuild past release notes, count contributors or publish a JSON feed. For the
current release alone, use a [JSON output](outputs.md#output-paths). Changepress writes neither file
by default.

## Archive Setup

**Review the archive before sharing it.** Each record includes full Markdown details and credits for
every releasing package. Shorter outputs and output-specific credit filters leave the archive
unchanged.

1. Set `history: true` in `changepress.config.ts` to save releases in `releases.json`.
2. Run `pnpm exec changepress preview` to inspect the incoming record.
3. Run `pnpm exec changepress version --dry-run` to validate the archive and review the planned
   changes.
4. After [versioning](../README.md#versioning), commit the archive with the package updates.

History starts with the next release. Existing Markdown changelogs stay in place. To include older
releases, [import previous releases](adoption.md#import-previous-releases).

### Archive Settings

To change the archive location, choose a fixed workspace-relative JSON path. Keep it separate from
the current release output.

```ts
import { defineConfig } from "changepress";

export default defineConfig({
  history: { path: "docs/releases.json" },
});
```

To omit credits from new records, set `history: { attribution: false }`. Global credit settings also
apply. Changes to these settings leave earlier records intact.

### Release Checks

Keep every releasing package and authored entry in at least one regular output. The `version`
command prepends the new record when it writes those outputs.

An unreadable archive, unsupported schema or duplicate release ID stops the release before
Changepress consumes any changesets.

## Offline Queries

The `history` and `contributors` commands use the recorded versions, group membership, categories
and credits. Changes to pending notes or group definitions leave past releases unchanged.

```sh
pnpm exec changepress history
pnpm exec changepress history --package @acme/core --release 1.2.0 --format github
pnpm exec changepress history --channel stable
pnpm exec changepress history --group sdk --json > sdk-feed.json
pnpm exec changepress history --author alice --since 2026-01-01
pnpm exec changepress contributors --since 1.0.0
pnpm exec changepress contributors --package @acme/core --json
```

The `history` command renders full Markdown by default. To rebuild a GitHub announcement with inline
credits, select one release with `--format github`. Custom templates and comparison links apply only
to configured outputs.

### Release Filters

| Option                   | Selection                                                                |
| ------------------------ | ------------------------------------------------------------------------ |
| `--package` or `--group` | One package or group, with shared entries listed once                    |
| `--release`              | One workspace release ID, version or recorded group ID for a group query |
| `--channel`              | Releases on a channel such as `stable` or `beta`                         |
| `--since`                | The specified release or UTC date (`YYYY-MM-DD`) and all newer releases  |
| `--author`               | A login with or without `@`, or a full Git name, regardless of case      |

If a version matches multiple releases, narrow the query to a package or group. Version ranges
follow archive order. A workspace release ID sets the cutoff even when the selected package or group
skipped that release.

### Contributor Counts

The `contributors` command counts each changeset once per person per release, even across multiple
entries, packages or groups. Authors, co-authors and manual contributors count. Special thanks alone
do not count.

Each JSON result includes `login` or `name`, `changesets` and `releases`. The `firstRelease` and
`lastRelease` fields identify the first and last workspace releases in the selection.

## JSON Feed

The archive and `history --json` share the `ReleaseHistory` format. It contains `schemaVersion: 1`
and a `releases` array in newest-first order.

- Each release has a stable workspace `id`, UTC `date`, `title`, `version`, `categories`, `groups`,
  `packages` and `entries`.
- Each group records its configuration key, ID, title, version and participating packages.
- Each authored entry includes its source `changesetId`, package names, Markdown and optional
  credits.

Use the release ID and entry ID together as the key for a website or app. Different changesets can
have identical text.

## Library Queries

Use `history({ group: "sdk" })` to retrieve a product's releases as `HistoricalRelease[]`. Use
`contributors({ since: "1.0.0" })` to retrieve contributor counts as `Contributor[]`.
