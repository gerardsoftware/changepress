import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { applyReleasePlan } from "@changesets/apply-release-plan";
import type { Config, Package, Packages, ReleasePlan } from "@changesets/types";
import { Schema } from "effect";

import type { FileChange } from "./types";

const DependencyRanges = Schema.optional(Schema.Record(Schema.String, Schema.String));
const readManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      dependencies: DependencyRanges,
      peerDependencies: DependencyRanges,
      optionalDependencies: DependencyRanges,
    }),
  ),
);

// Run Changesets against copies so preview and version use the same dependency edits.
// Only the manifests Changesets can edit and the pending notes need to exist on disk.
export async function stagePlan(
  workspace: Packages,
  plan: ReleasePlan,
  config: Config,
  sources: Map<string, string>,
  snapshot?: string | true,
) {
  const changes: Array<FileChange> = [];
  const unchanged = new Map<string, FileChange>();
  const updated = new Map<string, ReturnType<typeof readManifest>>();
  if (!plan.changesets.length && !plan.releases.length && plan.preState?.mode !== "exit") {
    return { changes, updated, unchanged };
  }

  const rootDir = await mkdtemp(path.join(tmpdir(), "changepress-stage-"));
  try {
    const relocate = (pkg: Package) => {
      const relative = path.relative(workspace.rootDir, pkg.dir);
      if (relative.split(path.sep)[0] === ".." || path.isAbsolute(relative)) {
        throw new Error(`Outside workspace: ${pkg.dir}`);
      }
      return { ...pkg, dir: path.join(rootDir, relative) };
    };
    const staged = {
      ...workspace,
      rootDir,
      packages: workspace.packages.map(relocate),
      rootPackage: workspace.rootPackage && relocate(workspace.rootPackage),
    };
    const releasing = new Set(plan.releases.map(({ name }) => name));
    const manifests = new Map(workspace.packages.map((pkg) => [pkg.dir, pkg]));
    if (workspace.rootPackage) {
      manifests.set(workspace.rootPackage.dir, workspace.rootPackage);
    }

    const inputs = new Map(sources);
    for (const pkg of manifests.values()) {
      const file = path.join(pkg.dir, "package.json");
      const before = await readFile(file, "utf8");
      if (!isDeepStrictEqual(JSON.parse(before), pkg.packageJson)) {
        throw new Error(`${file} changed during release planning. Retry the release.`);
      }
      // Even a package outside this release can change the dependency graph.
      const relative = path.relative(workspace.rootDir, file);
      const destination = relative.split(path.sep).join("/");
      unchanged.set(destination, { path: destination, before, after: before });
      if (pkg === workspace.rootPackage || releasing.has(pkg.packageJson.name)) {
        inputs.set(relative, before);
      }
    }
    for (const [relative, before] of inputs) {
      const file = path.join(rootDir, relative);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, before);
    }

    const touched = await applyReleasePlan(
      plan,
      staged,
      {
        ...config,
        changelog: false,
        commit: false,
      },
      snapshot,
    );
    // Changesets consumes notes concurrently. Keep reports in a predictable order.
    for (const file of [...new Set(touched)].sort()) {
      const relative = path.relative(rootDir, file);
      const destination = relative.split(path.sep).join("/");
      // Changesets moves each new prerelease note into pre/ and deletes both
      // sets of notes at graduation. A snapshot only updates manifests.
      const moved = plan.preState?.mode === "pre" && destination.startsWith(".changeset/pre/");
      const before = inputs.get(relative) ?? null;
      if (moved ? before !== null : before === null) {
        throw new Error(`Unexpected Changesets edit: ${relative}`);
      }
      if (snapshot && sources.has(relative)) {
        continue;
      }
      const after = sources.has(relative) ? null : await readFile(file, "utf8");
      if (after !== null && !moved) {
        const manifest = readManifest(after);
        if (manifest.name && releasing.has(manifest.name)) {
          updated.set(manifest.name, manifest);
        }
      }
      if (before === after) {
        continue;
      }
      unchanged.delete(destination);
      changes.push({ path: destination, before, after });
    }
    return { changes, updated, unchanged };
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
}
