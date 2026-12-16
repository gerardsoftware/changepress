# changepress

## 0.1.0

### New Features

- **Introducing Changepress** — Write a change once in Markdown and use it in package changelogs, product announcements and
  workspace release notes. Each package keeps its own version. Changesets v3 calculates version bumps
  and dependency updates.

  For example, two products that share an SDK can announce the same fix. Both announcements can show a
  short summary while the SDK changelog includes a complete code example.

  - Run `changepress add` to write a note, or use an existing changeset.
  - Preview each output with `changepress preview --offline`. Check the files that would change with
    `changepress version --dry-run`.
  - Credit authors and co-authors from Git, link GitHub pull requests or thank contributors by name.
  - Enable `history: true` to save a JSON archive and rebuild release notes offline.

### Contributors

[@gerardbalaoro](https://github.com/gerardbalaoro)
