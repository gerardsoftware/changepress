# Release Groups and Outputs

Changepress writes a changelog for each releasing package by default. Choose a preset or specify an
explicit list of outputs.

Changepress uses the first configuration file it finds, in this order.

1. `changepress.config.*` at the workspace root
2. `.config/changepress.*` or `.config/changepress.config.*`
3. `.changeset/changepress.json`

Output paths remain relative to the workspace root.

## Presets

For editor suggestions, reference the bundled schema in `.changeset/changepress.json`.

```json
{
  "$schema": "../node_modules/changepress/config.schema.json",
  "preset": "github"
}
```

| Preset               | Files                                                               |
| -------------------- | ------------------------------------------------------------------- |
| `packages` (default) | Each releasing package's `CHANGELOG.md`                             |
| `github`             | Package changelogs and a workspace `release.md` with GitHub credits |
| `docs`               | Package changelogs and a workspace page at `docs/releases/{id}.md`  |

An explicit `outputs` list replaces the defaults. To extend a preset in TypeScript,
[spread it into the output list](#custom-renderers).

## Product Groups

A group selects packages for a product announcement. A package can belong to several groups. Group
labels affect only the release notes, so each package keeps its own version.

This `changepress.config.ts` keeps package changelogs and adds a workspace announcement, a page for
each product and a short list of highlights.

```ts
import { defineConfig } from "changepress";

export default defineConfig({
  groups: {
    sdk: {
      title: "SDK",
      packages: ["@acme/core", "@acme/sdk-*"],
      release: { strategy: "package", package: "@acme/core" },
    },
    cli: {
      title: "CLI",
      packages: ["@acme/core", "@acme/cli"],
      release: { strategy: "custom", id: "Winter 2026" },
    },
  },
  attribution: { repository: "acme/project" },
  outputs: [
    { type: "changelog" },
    { type: "github", path: "announcement.md", groupBy: "product", compare: true },
    {
      type: "mdx",
      scope: "group",
      path: "docs/{group}/{id}.mdx",
      template: "<ReleaseNotes>\n\n{{content}}\n\n</ReleaseNotes>",
      frontmatter: { product: "{{group}}", title: "{{title}} {{version}}", draft: false },
      detail: "standard",
      attribution: false,
    },
    {
      type: "markdown",
      path: "highlights.md",
      packages: ["@acme/*", "!@acme/internal"],
      categories: ["New Features", "Improvements"],
      detail: "compact",
    },
  ],
});
```

Use `scope: "group"` for every matching group or `group: "sdk"` for one group. Each group must match
at least one workspace package.

### Product Versions

| Group setting                                             | Display version                                                         |
| --------------------------------------------------------- | ----------------------------------------------------------------------- |
| Omit `release`                                            | UTC date and a digest of the releasing package names and versions       |
| `release: { strategy: "date" }`                           | UTC date                                                                |
| `release: { strategy: "package", package: "@acme/core" }` | The lead package's new version, or the default label if it did not ship |
| `release: { strategy: "custom", id: "Winter 2026" }`      | The supplied label                                                      |

The lead package must belong to the group.

Start a custom label with a letter or digit. Use letters, digits, spaces, dots, underscores, plus
signs or hyphens. Omit trailing spaces and dots.

### Workspace Announcements

Set `groupBy: "product"` on a workspace Markdown, MDX, GitHub or changelog output. In the example, a
shared change appears once under **SDK + CLI** and on both product pages. Changes outside the groups
appear under **Other packages**.

For comparison links, [configure the repository](attribution.md#github-lookups). Set `compare: true`
on the GitHub output. The links work offline.

Changepress uses tags like `v1.2.0` for standalone packages and `@acme/core@1.2.0` for monorepos.
For other tag conventions, supply a pattern such as `compare: "{package}/v{version}"`. Include
`{version}` in every pattern.

## Output Paths

A `changelog` inserts each release after the existing preamble. Its default scope is `package`. For
a workspace changelog, use `{ type: "changelog", scope: "workspace", path: "docs/CHANGELOG.md" }`.

The `markdown`, `mdx`, `github` and `json` formats write the current release. Their default scope is
`workspace`. A fixed path such as `latest.md` replaces the previous output on each matching release.

Give each output a unique path, especially when the root package also releases. For a product's
latest JSON feed, use `{ type: "json", group: "sdk", path: "docs/sdk/latest.json" }`.

| Path field                  | Value                                                                           |
| --------------------------- | ------------------------------------------------------------------------------- |
| `{packageDir}`, `{package}` | Package directory or name for a package output                                  |
| `{group}`                   | Group key for a group output                                                    |
| `{version}`                 | Package version, product label or workspace release ID                          |
| `{date}`, `{channel}`       | UTC date or release channel, such as `stable` or `beta`                         |
| `{id}`                      | UTC date and a digest of the releasing package names and versions in this scope |

Output filters leave the ID unchanged. Use `docs/{group}/{id}.md` to keep releases separate when
display versions repeat.

## Filters and Detail

The default order is **Breaking Changes**, **New Features**, **Improvements**, **Bug Fixes**,
**Performance**, **Security** and **Documentation**.

Set the top-level `categories` list to replace the defaults. Unknown category headings fail
validation. Plain summaries appear under **Improvements** or the first configured category if
**Improvements** is absent.

- Use `packages` to match package names with the same patterns as groups. Prefix exclusions with
  `!`.
- Use an output's `categories` to select configured categories or generated `Dependencies` and
  `Maintenance` notices. Changepress keeps the global category order.
- Set `detail` to `compact` for titles, `standard` for titles and summaries, or `full` for all
  details. The default is `full`. Entries without titles keep their summaries.

Keep an unfiltered changelog alongside highlights. Every releasing package and authored entry must
appear in at least one configured output. Changepress skips empty outputs and credits only the
selected entries.

Shorter outputs keep complete **Breaking Changes** and **Security** entries within the selected
categories. To keep critical instructions together elsewhere, use a `#### Migration` heading or a
paragraph starting with `**Warning:**`. GitHub `[!WARNING]`, `[!IMPORTANT]` and `[!CAUTION]`
blockquotes also preserve the full entry.

## Documentation Pages

Use `template: "docs"` for a Markdown page with YAML frontmatter and no duplicate title heading. MDX
uses this layout by default.

1. Include `{{content}}` exactly once in a custom page template.
2. Use `{{title}}`, `{{version}}`, `{{date}}`, `{{channel}}` and `{{id}}` in templates and
   frontmatter strings. Group pages also accept `{{group}}`. Package pages accept `{{package}}`.
3. If you wrap the notes in JSX, provide the components in your MDX site. Changepress treats the
   notes as Markdown and keeps code examples literal.

Set `frontmatter: true` to include the title, version and UTC date. Supply a map of strings, numbers
and booleans to add or replace fields. Set `frontmatter: false` to omit the header.

## Custom Renderers

Provide a path and a `render` function that returns text or a promise of text. Keep renderers free
of side effects because previews and dry runs also call them.

```ts
import { defineConfig, presets } from "changepress";

export default defineConfig({
  outputs: [
    ...presets.packages,
    {
      type: "custom",
      path: "announcements/{channel}/{id}.md",
      render(release, context) {
        const body = context.renderMarkdown({ detail: "standard" });
        return `# ${release.title} — ${release.date}\n\n${body}\n`;
      },
    },
  ],
});
```

Each renderer receives its own copy of the release. The context includes the resolved `path` and,
for package outputs, the `package` name. The `renderMarkdown` helper inherits the output settings.

## Preview Commands

Use `pnpm exec changepress preview` to review all configured outputs. The `render` alias runs the
same command. For a one-off preview with default formatting, select a package, group or format.

```sh
pnpm exec changepress preview --package @acme/core
pnpm exec changepress preview --group sdk --format mdx
pnpm exec changepress preview --format json
```

Use `pnpm exec changepress plan --json` for version data alone. To validate specific files in a
staged-file hook, pass their paths to `pnpm exec changepress check`.
