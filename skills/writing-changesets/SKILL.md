---
name: writing-changesets
description:
  Write, validate and preview user-facing Markdown release notes for projects using Changepress and
  Changesets.
---

# Writing Changesets

Review pending notes for duplicate coverage. Skip internal changes that do not warrant a release.
Run the project's Changesets add command, or create a short, unique file in `.changeset/`.

Choose a bump for each affected package. Use patch for compatible fixes, minor for compatible
functionality, and major for incompatible changes. Explain how to migrate when behavior breaks. Use
a shared entry when the same change applies to every named package. Write separate files for
package-specific details.

Read any project configuration for category names. Defaults are Breaking Changes, New Features,
Improvements, Bug Fixes, Performance, Security, and Documentation. Choose categories independently
of version bumps. Use a level-two category heading and a level-three title for each entry. Explain
the user impact in the first paragraph. Put examples, lists, tables, and migration steps after it.

Use a `#### Migration` heading for required steps or a `> [!WARNING]` blockquote for important
warnings. Changepress keeps these entries in full even in abbreviated outputs that include the
category.

```markdown
---
"@acme/core": minor
"@acme/cli": patch
---

## New Features

### Configuration Profiles

Switch profiles without editing your configuration.
```

Keep commit hashes and automatic credits out of the prose. Add manual contributors in the
`_.contributors` array only when needed. Use `_.issues` for issue numbers and `_.thanks` for people
to thank by `user` and `reason`. When writing a note on another person's behalf, set
`_.attribution.automatic` to `false` and list the intended contributors explicitly. Run the
project's `changepress check` and `changepress preview --offline` commands before committing. Leave
versioning to the release process.
