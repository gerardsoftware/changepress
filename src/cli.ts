#!/usr/bin/env node
import { Crust, defineCommand, defineFlag } from "@crustjs/core";
import { help, version } from "@crustjs/extensions";
import { Schema } from "effect";

import Metadata from "../package.json" with { type: "json" };

import { Add } from "./add";
import { Doctor, ImportHistory, Migrate } from "./adoption";
import { ci, summary, diagnostics, fileSummary } from "./ci";
import { Recover } from "./recover";

const Snapshot = defineFlag("snapshot", {
  type: "string",
  description: "Use a Changesets snapshot tag (manifests only when versioning)",
});
const Json = defineFlag("json", { type: "boolean", description: "Print structured JSON" });
const Cwd = defineFlag("cwd", {
  type: "string",
  description: "Run in the specified project directory",
});
const Offline = defineFlag("offline", {
  type: "boolean",
  description: "Skip GitHub attribution lookups",
});

const Init = defineCommand("init", { description: "Set up Changesets in this workspace" }, (cmd) =>
  cmd.flags(Cwd).action(async ({ flags, stdout }) => {
    const { init } = await import("./init");
    const created = await init(flags.cwd);
    for (const file of created) {
      stdout(`Created ${file}`);
    }
    if (!created.length) {
      stdout("Changesets is already configured.");
    }
  }),
);

const Pre = defineCommand("pre", { description: "Manage Changesets prerelease mode" }, (cmd) =>
  cmd
    .flags(Cwd, Json, {
      name: "dry-run",
      type: "boolean",
      description: "Preview a state transition without saving it",
    })
    .args(
      { name: "action", type: "string", choices: ["enter", "exit", "status"] },
      { name: "tag", type: "string" },
    )
    .action(async ({ args, flags, stdout }) => {
      const { pre } = await import("./lifecycle");
      if (args.tag && args.action !== "enter") {
        throw new Error("Only pre enter takes a tag.");
      }
      const state = await pre({ ...args, cwd: flags.cwd, dryRun: flags["dry-run"] });
      if (flags.json) {
        stdout(JSON.stringify(state ?? null));
      } else {
        stdout(
          state
            ? `${flags["dry-run"] ? "Planned " : ""}${state.mode} ${state.tag}`
            : "Stable release mode.",
        );
      }
    }),
);

const Check = defineCommand("check", { description: "Validate pending changesets" }, (cmd) =>
  cmd
    .flags(Cwd, Json)
    .args({
      name: "files",
      type: "string",
      variadic: true,
      description: "Validate only these changeset files",
    })
    .action(async ({ args, flags, stdout, rawArgs }) => {
      const { check } = await import("./index");
      const files = [...args.files, ...rawArgs];
      try {
        await check({ cwd: flags.cwd, files: files.length ? files : undefined });
        if (flags.json) {
          stdout("[]");
        }
      } catch (error) {
        if (!flags.json) {
          throw error;
        }
        stdout(JSON.stringify(diagnostics(error), null, 2));
        process.exitCode = 1;
      }
    }),
);

const CI = defineCommand(
  "ci",
  { description: "Validate a release and print an offline pull request summary" },
  (cmd) =>
    cmd.flags(Cwd, Json).action(async ({ flags, stdout }) => {
      try {
        const report = await ci(flags);
        stdout(
          flags.json ? JSON.stringify({ ...report, diagnostics: [] }, null, 2) : summary(report),
        );
      } catch (error) {
        if (!flags.json) {
          throw error;
        }
        stdout(JSON.stringify({ diagnostics: diagnostics(error) }, null, 2));
        process.exitCode = 1;
      }
    }),
);

const Plan = defineCommand("plan", { description: "List proposed package versions" }, (cmd) =>
  cmd.flags(Cwd, Snapshot, Json).action(async ({ flags, stdout }) => {
    const { plan } = await import("./index");
    const releases = await plan(flags);
    if (flags.json) {
      stdout(JSON.stringify(releases, null, 2));
      return;
    }
    if (!releases.length) {
      stdout("No pending releases.");
    }
    for (const pkg of releases) {
      stdout(`${pkg.name}  ${pkg.oldVersion} → ${pkg.version}  (${pkg.type})`);
    }
  }),
);

const Preview = defineCommand(
  "preview",
  { aliases: ["render"], description: "Print release notes without changing files" },
  (cmd) =>
    cmd
      .flags(
        Cwd,
        Offline,
        Snapshot,
        { name: "package", type: "string", description: "Select one package by name" },
        { name: "group", type: "string", description: "Select a configured release group" },
        {
          name: "format",
          type: "string",
          choices: ["markdown", "mdx", "github", "json"],
          description: "Choose an output format",
        },
      )
      .action(async ({ flags, stdout, stderr }) => {
        const { preview } = await import("./index");
        const outputs = await preview(flags);
        if (flags.format === "json" && outputs.length !== 1) {
          const readJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
          stdout(
            JSON.stringify(
              outputs.map(({ content }) => readJson(content)),
              null,
              2,
            ),
          );
          return;
        }
        if (!outputs.length) {
          stderr("No pending releases.");
        }
        for (const output of outputs) {
          if (outputs.length > 1) {
            stderr(output.path);
          }
          stdout(output.content.replace(/\n$/, ""));
        }
      }),
);

const HistoryFlags = [
  Cwd,
  defineFlag("package", { type: "string", description: "Select one package by name" }),
  defineFlag("group", {
    type: "string",
    description: "Select a group as recorded at release time",
  }),
  defineFlag("author", {
    type: "string",
    description: "Select changes by contributor login or name",
  }),
  defineFlag("channel", {
    type: "string",
    description: "Select stable releases or one prerelease tag",
  }),
  defineFlag("release", { type: "string", description: "Select one release ID or version" }),
  defineFlag("since", {
    type: "string",
    description: "Start at a date, release ID or version (inclusive)",
  }),
  defineFlag("json", { type: "boolean", description: "Print structured JSON" }),
] as const;

const History = defineCommand(
  "history",
  { description: "Render recorded releases, newest first" },
  (cmd) =>
    cmd
      .flags(...HistoryFlags, {
        name: "format",
        type: "string",
        choices: ["markdown", "github", "json"],
        description: "Choose an output format",
      })
      .action(async ({ flags, stdout, stderr }) => {
        const { history, renderMarkdown } = await import("./index");
        const { serializeHistory } = await import("./history");
        const releases = await history(flags);
        if (flags.json || flags.format === "json") {
          stdout(serializeHistory(releases).trimEnd());
          return;
        }
        if (!releases.length) {
          stderr("No matching releases.");
        }
        const github = flags.format === "github";
        const notes = releases.map((release) => {
          const body = renderMarkdown(release, {
            packages: !flags.package,
            detail: "full",
            attribution: github ? "inline" : "collective",
          });
          if (github && releases.length === 1) {
            return body;
          }
          return `## ${release.title} ${release.version}\n\n${body}`;
        });
        if (notes.length) {
          stdout(notes.join("\n\n"));
        }
      }),
);

const Contributors = defineCommand(
  "contributors",
  { description: "List contributors to recorded releases" },
  (cmd) =>
    cmd.flags(...HistoryFlags).action(async ({ flags, stdout, stderr }) => {
      const { contributors } = await import("./index");
      const records = await contributors(flags);
      if (flags.json) {
        stdout(JSON.stringify(records, null, 2));
        return;
      }
      if (!records.length) {
        stderr("No matching contributors.");
      }
      for (const { login, name, changesets, releases } of records) {
        stdout(
          `${login ? "@" + login : name}  ${changesets} changeset${changesets === 1 ? "" : "s"}  ${releases} release${releases === 1 ? "" : "s"}`,
        );
      }
    }),
);

const Version = defineCommand(
  "version",
  { description: "Apply all version bumps and write release notes" },
  (cmd) =>
    cmd
      .flags(Cwd, Offline, Snapshot, Json, {
        name: "dry-run",
        type: "boolean",
        description: "List all file changes without writing them",
      })
      .action(async ({ flags, rawArgs, stdout }) => {
        if (rawArgs.length) {
          throw new Error("Version applies to all packages. Remove trailing arguments.");
        }
        const { version, dryRun } = await import("./index");
        if (flags["dry-run"]) {
          const changes = await dryRun(flags);
          if (flags.json) {
            stdout(JSON.stringify(changes.map(fileSummary), null, 2));
            return;
          }
          if (!changes.length) {
            stdout("No pending releases.");
          }
          for (const change of changes) {
            const action =
              change.before === null ? "Create" : change.after === null ? "Delete" : "Update";
            stdout(`${action} ${change.path}`);
          }
          return;
        }
        const outputs = await version(flags);
        if (flags.json) {
          stdout(
            JSON.stringify(
              outputs.map((output) => output.path),
              null,
              2,
            ),
          );
          return;
        }
        if (!outputs.length) {
          stdout("No pending releases.");
        }
        for (const output of outputs) {
          stdout(`Wrote ${output.path}`);
        }
      }),
);

await new Crust(Metadata.name, { description: Metadata.description, version: Metadata.version })
  .extend(version(), help())
  .add(
    Init,
    Add,
    Check,
    CI,
    Plan,
    Preview,
    Pre,
    Version,
    History,
    Contributors,
    Doctor,
    Migrate,
    ImportHistory,
    Recover,
  )
  .execute();
