# Prereleases and snapshots

Use a prerelease when you plan to ship a sequence of test versions followed by a stable release. Use
a snapshot to test a single build in a disposable checkout.

## Run a prerelease

Start with a configured Changesets v3 workspace. Keep the state file and moved notes under version
control so a teammate or your release job can continue the sequence.

```sh
pnpm exec changepress pre enter beta
pnpm exec changepress pre status
pnpm exec changepress plan
pnpm exec changepress version --dry-run
pnpm exec changepress version
```

The first command writes `.changeset/pre.json`. Use a tag that starts with a letter and contains
only letters, digits and hyphens. The name `stable` is reserved. Add `--dry-run` to `pre enter` or
`pre exit` to preview the state change.

Each `version` uses Changesets to calculate the next package versions and dependency updates. It
moves consumed notes into `.changeset/pre/`. The next prerelease includes only new notes. Keep the
archived files and give each new note a unique filename. Refresh the lockfile and commit the release
files after each version step.

When you are ready for stable versions, run these commands.

```sh
pnpm exec changepress pre exit
pnpm exec changepress preview --offline
pnpm exec changepress version --dry-run
pnpm exec changepress version
```

The exit command marks the next release as stable. Versioning combines the archived notes with any
new ones and removes the consumed notes and prerelease state. If you have a legacy Changesets v2
prerelease, finish its migration with Changesets v3 first.

With history enabled, use `history --channel beta` or `contributors --channel stable` to select one
channel. Unfiltered queries include both prereleases and stable releases. Prerelease records carry
the tag in `channel`. Stable records omit the field. Use `{channel}` in output paths and
`{{channel}}` in Markdown or MDX templates to separate them.

## Test a snapshot

Start from a clean, disposable checkout outside prerelease mode.

```sh
pnpm exec changepress plan --snapshot pr42
pnpm exec changepress preview --snapshot pr42 --offline
pnpm exec changepress version --snapshot pr42 --dry-run
pnpm exec changepress version --snapshot pr42
```

The final command writes only package manifests, including dependency edits. It leaves pending
notes, changelogs and release history in place. Build and test the snapshot, then discard the
checkout to avoid carrying temporary versions into your next release. No command publishes a
package.

Changesets controls the version prefix and suffix through its `snapshot.useCalculatedVersion` and
`snapshot.prereleaseTemplate` settings. Include `{tag}` when passing a tag. Commit placeholders
require a Git checkout with a commit. Time-based versions can differ between commands.

The library accepts `pre({ action: "enter", tag: "beta" })`, `pre()` and `pre({ action: "exit" })`.
Pass `{ snapshot: "pr42" }` to `plan`, `preview`, `dryRun` or `version`. For a template without a
tag, pass `{ snapshot: true }`. Snapshot versioning returns the edited manifests as outputs.
