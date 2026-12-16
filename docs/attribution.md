# Contributor Credits

Changepress uses the commit that added a changeset to identify its author and co-authors. Every
entry in that changeset shares the same credits. Each output credits only the entries it includes.

## Credit Sources

Choose a provider in `changepress.config.ts`. This example excludes a maintainer and a release
helper. Only the GitHub announcement thanks first-time contributors.

```ts
import { defineConfig } from "changepress";

export default defineConfig({
  attribution: {
    provider: "auto",
    repository: "acme/project",
    maintainers: ["alice"],
    includeMaintainers: false,
    exclude: ["release-helper"],
  },
  outputs: [
    { type: "changelog" },
    { type: "github", attribution: "github", firstTimeContributors: true },
    { type: "json", attribution: "minimal" },
  ],
});
```

| Provider         | Source                                                                            |
| ---------------- | --------------------------------------------------------------------------------- |
| `auto` (default) | GitHub when available, with local Git records for unlinked authors and co-authors |
| `git`            | Local commit author and `Co-authored-by` trailers                                 |
| `github`         | Local Git for the commit ID, then GitHub for all automatic credits                |
| `manual`         | Changeset frontmatter alone                                                       |

Local Git recognizes GitHub noreply addresses and explicit `@login` names. For other contributors,
Changepress shows the Git display name and omits the email address.

### GitHub Lookups

Set `GITHUB_TOKEN` to look up the merged pull request author or direct commit author and recognized
co-authors. Changepress checks these sources in order for the repository name.

1. `attribution.repository` in the configuration
2. `GITHUB_REPOSITORY` in the environment
3. `repository` in the root package manifest

Use a full checkout in CI. Changepress never fetches missing history. To skip GitHub requests, pass
`--offline`.

Changepress batches up to 20 distinct commits per request. It caches successful merged pull request
lookups in memory for five minutes per repository and token. Set `cache: false` to disable reuse.

### Required Credits

Set `required: true` to stop a release when automatic credits are unavailable. The following rules
apply to versioning, dry runs and online previews.

- With `git`, each changeset needs a source commit.
- With `auto` or `github`, each changeset also needs a successful GitHub lookup.
- With `manual` or a changeset's `automatic: false` override, Changepress skips automatic lookups.

Offline previews still work with required credits. The `check` command validates metadata without
looking up contributors.

## Contributor Filters

- To omit automatic co-authors, set `coauthors: false`.
- To include bots, set `excludeBots: false`.
- To omit people listed in `maintainers`, set `includeMaintainers: false`.
- To omit other contributors, list them in `exclude`.

Names match regardless of case or a leading `@`. For offline releases, include Git display names
when they differ from GitHub logins.

## Credit Styles

Set `attribution` on each output to choose how it displays credits. To disable credits and
references everywhere, set the top-level `attribution` to `false`.

| Value          | Result                                                 |
| -------------- | ------------------------------------------------------ |
| `"collective"` | One contributor list at the end, the changelog default |
| `"inline"`     | Names beside each entry, the GitHub output default     |
| `"github"`     | GitHub references such as “by @author in #123”         |
| `"minimal"`    | Pull request and issue references only                 |
| `false`        | No credits or references                               |

### First-Time Contributors

Set `firstTimeContributors: true` under `attribution` or on an individual output. Changepress checks
the repository's merge history through the pull request's merge time. An author qualifies on their
first merged pull request, even after earlier direct commits.

Changepress omits the label for direct commits, co-authors, bots and uncertain merge histories.

### Structured Credits

JSON outputs and custom renderers receive logins in `contributors` and roles in `people`. Roles
distinguish authors, co-authors and manual contributors.

Available metadata includes the source commit, pull request, repository, issues, special thanks and
`firstTimeContributor`.

## Manual Credits

To add contributors, link issues or thank a reporter, use the `_` field in the changeset
frontmatter.

```yaml
---
"@acme/core": patch
_:
  contributors: [jo]
  issues: [123, 124]
  thanks:
    - user: pat
      reason: Reported the original issue
---
```

To replace automatic credits, set `automatic: false` under `_.attribution`. The optional `pr` field
links a pull request. Fields inside `_.attribution` override matching fields directly under `_`.

```yaml
---
"@acme/core": patch
_:
  attribution:
    automatic: false
    pr: 125
    contributors: [sam]
---
```
