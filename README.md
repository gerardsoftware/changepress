<img src="./assets/icon.svg" width="80" height="80" alt="">

# Changepress

Changepress turns a single Markdown changeset into detailed package changelogs and shorter product
announcements. Each package keeps its own version, even when several products share it.

[Changesets v3](https://changesets.dev/) calculates version bumps and dependency updates.
Changepress renders the notes. You keep your existing publishing workflow.

## Installation

Use Node.js 24.x or 26+. Run the following commands from your project's root directory.

1. Install Changepress and Changesets as development dependencies.

   ```sh
   npm install --save-dev changepress @changesets/cli@^3
   ```

2. If you already use Changesets, [check your configuration](docs/adoption.md). Otherwise,
   initialize the project.

   ```sh
   npx changepress init
   ```

3. Review the base branch and package access in `.changeset/config.json`.
4. Add `/.changepress-release/` to your root `.gitignore` to keep the recovery journal private.

## Your First Changeset

1. Run `npx changepress add`.
2. Choose a version bump for each affected package.
3. Follow the prompts for the category, title and summary.
4. Review the new Markdown file in `.changeset/`.

You can also write the file by hand or run `npx changeset add`. A plain summary works. For a
categorized entry, use a `##` category, a `###` title and a summary paragraph.

This changeset requests a minor release for the core library and a patch for the CLI. The last
paragraph adds an optional usage example.

```markdown
---
"@acme/core": minor
"@acme/cli": patch
---

## New Features

### Configuration Profiles

Switch profiles without editing configuration files.

Use `--profile staging` to select the staging profile.
```

## Release Preview

Use these commands to review the release without writing files. The preview shows only the incoming
release. The dry run checks the same destinations and runs the same renderers as versioning.

| Command                             | What to Review                                                  |
| ----------------------------------- | --------------------------------------------------------------- |
| `npx changepress check`             | Errors in package names, version bumps, categories or credits   |
| `npx changepress plan`              | Proposed versions for each package and its dependents           |
| `npx changepress preview --offline` | Release notes for each configured output without GitHub lookups |
| `npx changepress version --dry-run` | Files the release would create, update or delete                |

By default, each releasing package gets a `CHANGELOG.md`. To see a single announcement for the whole
workspace, run `npx changepress preview --format github`.

## Product Announcements

To keep package changelogs and add shorter announcements, create `changepress.config.ts` at the
workspace root. Replace the example package names with yours.

Use TypeScript that Node.js can run by stripping types. Include file extensions in relative imports.
For syntax that needs transpilation, such as enums, install `jiti` as a development dependency.

```ts
import { defineConfig } from "changepress";

export default defineConfig({
  groups: {
    sdk: { title: "SDK", packages: ["@acme/core", "@acme/sdk-*"] },
    cli: { title: "CLI", packages: ["@acme/core", "@acme/cli"] },
  },
  outputs: [
    { type: "changelog" },
    { type: "markdown", scope: "group", path: "docs/{group}/{id}.md", detail: "standard" },
  ],
});
```

Run `npx changepress preview --offline` again. The change appears once in each announcement, even
though the CLI group includes both affected packages. Only the package changelogs include the
`--profile staging` example.

## Versioning

Changepress runs Changesets on temporary copies of the manifests and notes. It validates the notes
and renders every output before writing files and removing consumed changesets.

1. Run `npx changepress version` in place of `changeset version`.
2. Refresh your package manager's lockfile.
3. Review the changelogs, manifests, lockfile and consumed changesets before committing the release.
4. Publish through your usual workflow.

If a pending note or workspace manifest changes during rendering, Changepress stops. Review the edit
before retrying.

## Library

Import from `changepress` for promises or `changepress/effect` for Effect. Both entry points support
the same release operations.

```ts
import { preview } from "changepress";

const outputs = await preview({ offline: true });
for (const output of outputs) console.log(output.content);
```

Pass `cwd` to run from another directory. Use `dryRun()` to inspect each file's workspace-relative
`path`, `before` and `after` text. New files have `before: null` and removed files have
`after: null`.

| Task                        | Functions                               |
| --------------------------- | --------------------------------------- |
| Adopt Changepress           | `doctor`, `migrate`, `importHistory`    |
| Write and review changesets | `add`, `check`, `plan`, `preview`, `ci` |
| Prepare and apply releases  | `dryRun`, `version`, `pre`, `recover`   |
| Query past releases         | `history`, `contributors`               |

## Guides

- [Authoring Changesets](docs/authoring.md) – Package detection, templates and scripted input
- [Release Groups and Outputs](docs/outputs.md) – Product versions, filters, Markdown, MDX, GitHub,
  JSON and custom renderers
- [Contributor Credits](docs/attribution.md) – Git, GitHub, co-authors and manual credits
- [Release History](docs/history.md) – Offline queries, contributor counts and JSON feeds
- [Prereleases and Snapshots](docs/lifecycle.md) – Beta releases, graduation and one-off builds
- [Continuous Integration](docs/ci.md) – Pull request previews, JSON diagnostics and automated
  versioning
- [Recovery](docs/recovery.md) – Restoring an interrupted release
- [Writing Changesets](skills/writing-changesets/SKILL.md) – Bundled skill for coding agents
