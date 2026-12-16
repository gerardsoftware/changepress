import { defineCommand } from "@crustjs/core";

export const Recover = defineCommand(
  "recover",
  { description: "Roll back an interrupted release" },
  (cmd) =>
    cmd
      .flags(
        { name: "cwd", type: "string", description: "Run in the specified project directory" },
        {
          name: "dry-run",
          type: "boolean",
          description: "List files to restore without writing them",
        },
      )
      .action(async ({ flags, stdout }) => {
        const { recover } = await import("./apply");
        const dryRun = flags["dry-run"];
        const changes = await recover({ cwd: flags.cwd, dryRun });
        if (!changes.length) {
          stdout("No files to restore.");
        }
        for (const change of changes) {
          stdout(`${dryRun ? "Would restore" : "Restored"} ${change.path}`);
        }
      }),
);
