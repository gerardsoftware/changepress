import { lstat } from "node:fs/promises";
import path from "node:path";

import { readConfig } from "@changesets/config";
import { defineCommand, defineFlag } from "@crustjs/core";
import { getPackages } from "@manypkg/get-packages";
import { SUPPORTED_EXTENSIONS } from "c12";

import { apply, readOutput } from "./apply";
import { repositorySlug, validateAttributions } from "./attribution";
import { ChangesetConfigPath, configuration } from "./config";
import { parseHistory } from "./history";
import { importHistory } from "./import-history";
import type { ImportHistoryOptions } from "./import-history";
import { readProject } from "./plan";
import type { FileChange } from "./types";

export { importHistory, type ImportHistoryOptions };

export interface MigrateOptions {
  cwd?: string;
  history?: boolean;
  dryRun?: boolean;
}

export interface Diagnostic {
  severity: "error" | "warning";
  code: string;
  message: string;
}

async function configured(root: string) {
  for (const base of ["changepress.config", ".config/changepress.config", ".config/changepress"]) {
    for (const extension of ["", ...SUPPORTED_EXTENSIONS]) {
      try {
        await lstat(path.join(root, base + extension));
        return true;
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
          throw error;
        }
      }
    }
  }
  return (await readOutput(root, ChangesetConfigPath)) !== null;
}

export async function migrate(options: MigrateOptions = {}): Promise<Array<FileChange>> {
  const workspace = await getPackages(path.resolve(options.cwd ?? process.cwd()));
  const root = workspace.rootDir;
  const parsed = await readConfig(root, workspace);
  if (parsed.errors) {
    throw new Error(parsed.errors.join("\n"));
  }
  if (await configured(root)) {
    const existing = await configuration(
      root,
      workspace.packages.map((pkg) => pkg.packageJson.name),
    );
    if (options.history && !existing.history) {
      throw new Error("Set history: true in your existing Changepress configuration.");
    }
    return [];
  }
  const [generator, settings] = parsed.config.changelog || [];
  const repo = typeof settings?.repo === "string" ? repositorySlug(settings.repo) : undefined;
  const config = {
    $schema: "../node_modules/changepress/config.schema.json",
    outputs: [{ type: "changelog" }],
    attribution:
      generator === "@changesets/changelog-github" && repo
        ? { repository: repo }
        : generator === "@changesets/changelog-git"
          ? { provider: "git" }
          : undefined,
    history: options.history || undefined,
  };
  const writes = [
    {
      path: ChangesetConfigPath,
      before: null,
      after: JSON.stringify(config, null, 2) + "\n",
    },
  ];
  if (!options.dryRun) {
    await apply({ root, writes, outputs: [] });
  }
  return writes;
}

export async function doctor({ cwd = process.cwd() }: { cwd?: string } = {}): Promise<
  Array<Diagnostic>
> {
  const results: Array<Diagnostic> = [];
  function issue(code: string, error: unknown, severity: Diagnostic["severity"] = "error") {
    results.push({
      code,
      severity,
      message: error instanceof Error ? error.message : String(error),
    });
  }
  let workspace;
  try {
    workspace = await getPackages(path.resolve(cwd));
  } catch (error) {
    issue("workspace", error);
    return results;
  }
  const root = workspace.rootDir;
  try {
    const parsed = await readConfig(root, workspace);
    for (const message of parsed.warnings) {
      issue("changesets", message, "warning");
    }
    if (parsed.errors) {
      for (const message of parsed.errors) {
        issue("changesets", message);
      }
    } else {
      const { changelog, commit } = parsed.config;
      if (changelog && changelog[0] !== "@changesets/cli/changelog") {
        issue(
          "changelog-generator",
          `Changepress renders its own outputs. Review settings from ${changelog[0]} before switching.`,
          "warning",
        );
      }
      if (commit) {
        issue("commit", "Changepress leaves release commits to your workflow.", "warning");
      }
    }
  } catch (error) {
    issue("changesets", error);
  }
  try {
    const { history, attribution } = await configuration(
      root,
      workspace.packages.map((pkg) => pkg.packageJson.name),
    );
    if (
      attribution &&
      attribution.required &&
      !process.env.GITHUB_TOKEN &&
      !["manual", "git"].includes(attribution.provider ?? "auto")
    ) {
      issue(
        "github-token",
        "Required GitHub attribution needs GITHUB_TOKEN when versioning.",
        "warning",
      );
    }
    if (history) {
      try {
        parseHistory(history.path, await readOutput(root, history.path));
      } catch (error) {
        issue("history", error);
      }
    }
  } catch (error) {
    issue("changepress", error);
  }
  if (!results.some((item) => item.severity === "error" && item.code !== "history")) {
    try {
      const { settings, plan } = await readProject({ cwd: root });
      if (settings.attribution) {
        validateAttributions(plan.changesets);
      }
    } catch (error) {
      issue("pending-notes", error);
    }
  }
  return results;
}

const Cwd = defineFlag("cwd", {
  type: "string",
  description: "Run in the specified project directory",
});
const DryRun = defineFlag("dry-run", {
  type: "boolean",
  description: "Print proposed changes without writing them",
});

function report(
  writes: Array<FileChange>,
  dryRun: boolean | undefined,
  stdout: (line: string) => void,
) {
  if (!writes.length) {
    stdout("No changes needed.");
  }
  for (const change of writes) {
    stdout(`${dryRun ? (change.before === null ? "Create" : "Update") : "Wrote"} ${change.path}`);
    if (dryRun && change.after) {
      stdout(change.after.trimEnd());
    }
  }
}

export const Migrate = defineCommand(
  "migrate",
  { description: "Bootstrap Changepress from existing Changesets settings" },
  (cmd) =>
    cmd
      .flags(Cwd, DryRun, {
        name: "history",
        type: "boolean",
        description: "Enable release history in the new configuration",
      })
      .action(async ({ flags, stdout }) => {
        const writes = await migrate({ ...flags, dryRun: flags["dry-run"] });
        report(writes, flags["dry-run"], stdout);
      }),
);

export const ImportHistory = defineCommand(
  "import-history",
  { description: "Import past releases from Markdown changelogs" },
  (cmd) =>
    cmd
      .flags(
        Cwd,
        DryRun,
        { name: "package", type: "string", description: "Select one package by name" },
        { name: "all", type: "boolean", description: "Import every package with a CHANGELOG.md" },
        { name: "file", type: "string", description: "Choose a workspace-relative Markdown file" },
        {
          name: "date",
          type: "string",
          description: "Fallback date for undated releases (YYYY-MM-DD)",
        },
      )
      .action(async ({ flags, stdout }) => {
        const writes = await importHistory({ ...flags, dryRun: flags["dry-run"] });
        report(writes, flags["dry-run"], stdout);
      }),
);

export const Doctor = defineCommand(
  "doctor",
  { description: "Check workspace, configuration, history and pending notes" },
  (cmd) =>
    cmd
      .flags(Cwd, { name: "json", type: "boolean", description: "Print diagnostics as JSON" })
      .action(async ({ flags, stdout }) => {
        const results = await doctor(flags);
        if (flags.json) {
          stdout(JSON.stringify(results, null, 2));
        } else if (!results.length) {
          stdout("No compatibility issues found.");
        } else {
          for (const item of results) {
            stdout(`${item.severity} [${item.code}] ${item.message}`);
          }
        }
        if (results.some((item) => item.severity === "error")) {
          process.exitCode = 1;
        }
      }),
);
