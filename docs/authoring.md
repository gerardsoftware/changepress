# Authoring changesets

Run `pnpm exec changepress init` once, then `pnpm exec changepress add`. In a terminal, the command
suggests changed packages and asks for a bump for each package, a configured category, a title and a
summary. Select a bump or category by number or name. Press Enter to accept a suggestion. To select
different packages, type their names separated by commas. Review the generated file in `.changeset/`
and add any detailed Markdown below the summary.

## Use flags in scripts

```sh
pnpm exec changepress add --package @app/core:minor --package @app/cli:patch \
  --category "New Features" --title Profiles --summary "Switch profiles without editing files."
pnpm exec changepress check
pnpm exec changepress preview --offline
```

The command prints the new workspace-relative path to stdout. Passing a title, summary or template
disables prompts by default. Force prompts with `--interactive`, or pass `--no-interactive` in CI. A
package without an explicit bump uses `--bump`, defaulting to patch. The default category is
Improvements or the first configured category if Improvements is absent.

## Detect packages

Omit `--package` in a single-package project to select that package. In a workspace Changepress
looks for changes since the merge base with the Changesets base branch, falling back to the working
tree against HEAD if the base branch is unavailable. It includes staged edits, unstaged edits and
untracked files outside Git's ignore rules. Each file belongs to its closest workspace package.
Changesets' `changedFilePatterns` apply relative to that directory. Ignored packages and packages
ineligible for versioning are excluded.

Pass `--since origin/main` to require a particular Git comparison, including in a single-package
project. Use explicit `--package` flags for changes outside package directories or when Git history
is unavailable.

## Reuse Markdown templates

Store a Markdown body in a file such as `templates/migration.md`. Changepress supplies the package
frontmatter. Include any of the four placeholders below or write fixed text directly.

```markdown
## {{category}}

### {{title}}

{{summary}}

#### Migration

{{details}}
```

```sh
pnpm exec changepress add --package @app/core:major --template templates/migration.md \
  --category "Breaking Changes" --title "Configuration file" \
  --summary "Profiles now live in a single file." --details "Move profiles into profiles.toml."
```

Template paths resolve from `--cwd` or your current directory. You can include several entries in
one template. The command validates the result before writing a new file. It leaves existing notes
untouched.

## Use the library

```ts
import { add } from "changepress";

const file = await add({
  packages: ["@app/core:minor", "@app/cli:patch"],
  category: "New Features",
  title: "Profiles",
  summary: "Switch profiles without editing files.",
});
```

The library never prompts. Use `template`, `details`, `bump`, `cwd` and `since` for the same options
as the CLI.
