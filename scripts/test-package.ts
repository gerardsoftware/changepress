import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Schema } from "effect";

import Metadata from "../package.json" with { type: "json" };

const [manager = "pnpm", tarball] = process.argv.slice(2);
assert(["npm", "pnpm"].includes(manager));
const Windows = process.platform === "win32";
const cwd = mkdtempSync(path.join(tmpdir(), "changepress-consumer-"));
const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1" };
delete env.GITHUB_TOKEN;
delete env.GITHUB_REPOSITORY;

const Bin = path.join("node_modules", ".bin", "changepress");

function file(name: string) {
  return path.join(cwd, name);
}

function read(name: string) {
  return readFileSync(file(name), "utf8");
}

function put(name: string, value: Schema.Json) {
  mkdirSync(path.dirname(file(name)), { recursive: true });
  writeFileSync(file(name), typeof value === "string" ? value : JSON.stringify(value));
}

function cli(args: Array<string>, input?: string) {
  return execFileSync(Bin, args, {
    cwd,
    env,
    shell: Windows,
    input,
    encoding: "utf8",
    timeout: 60_000,
  }).trim();
}

try {
  if (tarball) {
    copyFileSync(tarball, file("release.tgz"));
  } else {
    const output = file("release.tgz");
    execFileSync("pnpm", ["pack", "--out", Windows ? `"${output}"` : output], {
      env,
      shell: Windows,
      stdio: "inherit",
    });
  }
  put("package.json", {
    name: "consumer",
    type: "module",
    private: true,
    ...(manager === "pnpm"
      ? { packageManager: Metadata.packageManager }
      : { workspaces: ["packages/*"] }),
    devDependencies: {
      changepress: "file:release.tgz",
      effect: Metadata.dependencies.effect,
      ...(manager === "pnpm" ? { "@types/node": Metadata.devDependencies["@types/node"] } : null),
    },
  });
  if (manager === "pnpm") {
    put("pnpm-workspace.yaml", "packages:\n  - 'packages/*'\n");
  }
  put("packages/lib/package.json", { name: "@example/lib", version: "1.0.0" });
  put("packages/app/package.json", {
    name: "@example/app",
    version: "2.0.0",
    dependencies: { "@example/lib": manager === "pnpm" ? "workspace:1.0.0" : "1.0.0" },
  });
  const args =
    manager === "npm"
      ? ["install", "--no-audit", "--no-fund", "--ignore-scripts"]
      : ["install", "--no-frozen-lockfile", "--ignore-scripts"];
  execFileSync(manager, args, {
    cwd,
    env,
    stdio: "inherit",
    shell: Windows,
    timeout: 180_000,
  });
  cli(["init"]);
  put(
    "changepress.config.ts",
    `import { defineConfig } from "changepress";
    export default defineConfig({ history: true });`,
  );
  put(".changeset/bad.md", '---\n"@example/lib": invalid\n---\n\nBad bump.\n');
  for (const command of ["check", "ci"]) {
    const bad = spawnSync(Bin, [command, "--json"], { cwd, env, shell: Windows, encoding: "utf8" });
    assert.equal(bad.status, 1, bad.stderr);
    const diagnostics = [{ file: ".changeset/bad.md" }];
    assert.partialDeepStrictEqual(
      JSON.parse(bad.stdout),
      command === "ci" ? { diagnostics } : diagnostics,
    );
  }
  rmSync(file(".changeset/bad.md"));

  cli(
    ["add", "--interactive", "--package", "@example/lib:minor", "--category", "Improvements"],
    "New API\nOpen a file.\n",
  );
  assert.partialDeepStrictEqual(JSON.parse(cli(["version", "--dry-run", "--offline", "--json"])), [
    { path: "packages/lib/CHANGELOG.md" },
  ]);
  assert.partialDeepStrictEqual(JSON.parse(read("packages/lib/package.json")), {
    version: "1.0.0",
  });
  cli(["version", "--offline"]);
  assert.match(read("packages/lib/CHANGELOG.md"), /Open a file/);
  assert.partialDeepStrictEqual(JSON.parse(read("packages/lib/package.json")), {
    version: "1.1.0",
  });
  assert.partialDeepStrictEqual(JSON.parse(read("packages/app/package.json")), {
    dependencies: { "@example/lib": manager === "pnpm" ? "workspace:1.1.0" : "1.1.0" },
  });

  put(
    "verify.ts",
    `import assert from "node:assert/strict";
    import { history } from "changepress";
    import type { HistoricalRelease } from "changepress";
    import schema from "changepress/config.schema.json" with { type: "json" };
    import { Effect } from "effect";

    assert.equal(schema.type, "object");
    const effects = await import("changepress/effect");
    const releases: Array<HistoricalRelease> = await history();
    assert.equal(releases.length, 1);
    assert.deepEqual(await Effect.runPromise(effects.history()), releases);`,
  );
  if (manager === "pnpm") {
    const compiler = path.resolve("node_modules/.bin/tsc");
    execFileSync(
      Windows ? `"${compiler}"` : compiler,
      [
        "--noEmit",
        "--strict",
        "--module",
        "nodenext",
        "--types",
        "node",
        "verify.ts",
        "changepress.config.ts",
      ],
      { cwd, env, shell: Windows, stdio: "inherit" },
    );
  }
  execFileSync(process.execPath, ["verify.ts"], { cwd, env, stdio: "inherit" });
  process.stdout.write(
    `Passed installed package checks with ${manager} on ${process.platform} ${process.version}.\n`,
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
