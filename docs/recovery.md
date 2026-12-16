# Recover an interrupted release

Changepress locks the workspace while it writes release files. A second writer stops if another
release is in progress. If a normal write fails, Changepress attempts to roll back the files it
already changed.

If the process stops unexpectedly, run these commands on the machine that started the release, in
the original checkout.

```sh
pnpm exec changepress recover --dry-run
pnpm exec changepress recover
```

The dry run lists files to restore. Recovery restores the previous contents of changed files,
removes outputs created by the release, and restores consumed changesets. It skips files already in
their original state. Run recovery even when the dry run lists no files to clear an interrupted
transaction, then review the working tree before retrying the release.

Recovery refuses to take over from a running process. On Linux, Changepress checks the boot ID and
process start time when available, so a reused process ID does not block recovery. If Changepress
cannot verify the owner, check the reported process ID and permissions on the original machine.

Recovery also stops if a file changed after the interruption. Back up your edits, reconcile the
affected path with its original or planned contents, then rerun recovery and reapply your edits.

The private `.changepress-release/` directory at the workspace root holds temporary files and the
recovery journal, including original file contents. Add `/.changepress-release/` to your root
`.gitignore`. Keep this directory out of commits and published artifacts. Only use recovery in a
trusted checkout. Use a single machine and filesystem for the working tree.

The Promise and Effect APIs accept `recover({ cwd, dryRun: true })` to inspect the proposed
`FileChange[]` and `recover({ cwd })` to apply it.
