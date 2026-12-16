import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { parseChangesetFile } from "@changesets/parse";
import { beforeEach, expect, it } from "vitest";

import { add } from "../src/add";
import { version } from "../src/index";
import { init } from "../src/init";

let cwd: string;
const put = (file: string, contents: string) => writeFile(path.join(cwd, file), contents);
const read = (file: string) => readFile(path.join(cwd, file), "utf8");
const note = { title: "Profiles", summary: "Switch profiles." };

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), "changepress-add-"));
  await put(
    "package.json",
    JSON.stringify({ name: "root", type: "module", private: true, workspaces: ["packages/*"] }),
  );
  await put("package-lock.json", '{"lockfileVersion":3}');
  for (const name of ["core", "cli", "private"]) {
    await mkdir(path.join(cwd, "packages", name), { recursive: true });
    await put(
      `packages/${name}/package.json`,
      JSON.stringify({ name: `@app/${name}`, version: "1.0.0", private: name === "private" }),
    );
  }
  await init(cwd);
  await put(
    ".changeset/config.json",
    JSON.stringify({ privatePackages: false, changedFilePatterns: ["**/*.ts"] }),
  );
  return () => rm(cwd, { recursive: true, force: true });
});

it("creates distinct notes with configured headings, per-package bumps and Markdown details", async () => {
  await put("changepress.config.ts", 'export default {categories:["API *Preview*","Changes"]}');
  await put(
    "migration.md",
    "## {{category}}\n\n### {{title}}\n\n{{summary}}\n\n#### Migration\n\n{{details}}",
  );
  const options = {
    cwd,
    ...note,
    packages: ["@app/core:minor", "@app/cli"],
    template: "migration.md",
    details: "Run `app import`.",
  };
  const first = await add(options);
  const second = await add(options);
  expect(first).not.toBe(second);
  expect(await read(first)).toBe(await read(second));
  expect(parseChangesetFile(await read(first))).toMatchObject({
    releases: [
      { name: "@app/core", type: "minor" },
      { name: "@app/cli", type: "patch" },
    ],
    summary:
      "## API \\*Preview\\*\n\n### Profiles\n\nSwitch profiles.\n\n#### Migration\n\nRun `app import`.",
  });
});

it("detects committed and untracked work from a subdirectory and respects Changesets filters", async () => {
  const git = (...args: Array<string>) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", ...args], {
      cwd,
    });
  git("init", "--template=", "-q");
  git("add", ".");
  git("commit", "--no-gpg-sign", "-qm", "initial");
  git("tag", "start");
  await put("packages/core/entry.ts", "// new");
  git("add", ".");
  git("commit", "--no-gpg-sign", "-qm", "core");
  await put("packages/cli/notes.md", "unrelated");
  await put("packages/private/entry.ts", "// private");
  const options = { cwd: path.join(cwd, "packages", "cli"), ...note, since: "start" };
  const releases = async () =>
    parseChangesetFile(await read(await add(options))).releases.map((item) => item.name);
  expect(await releases()).toEqual(["@app/core"]);
  await put("packages/cli/an entry.ts", "// untracked");
  expect(await releases()).toEqual(["@app/cli", "@app/core"]);
  await expect(add({ ...options, since: "missing" })).rejects.toThrow("common Git ancestor");
});

it("rejects invalid targets and malformed notes without creating any changesets", async () => {
  const original = await readdir(path.join(cwd, ".changeset"));
  const options = { cwd, ...note, packages: ["@app/core"] };
  await expect(add({ ...options, packages: ["@app/private"] })).rejects.toThrow("skipped");
  await expect(
    add({ ...options, packages: ["@app/core:patch", "@app/core:minor"] }),
  ).rejects.toThrow("Duplicate");
  await expect(add({ ...options, category: "Missing" })).rejects.toThrow("category");
  await expect(add({ ...options, summary: "## Heading" })).rejects.toThrow("summary paragraph");
  expect(await readdir(path.join(cwd, ".changeset"))).toEqual(original);
});

it("keeps skipped changesets pending and consumes empty markers with reasons", async () => {
  const skipped = '---\n"@app/private": patch\n---\n\nPending.';
  await put(".changeset/deferred.md", skipped.replace("patch", 'patch\n"@app/cli": patch'));
  const options = { cwd, offline: true };
  await expect(version(options)).rejects.toThrow(/mixed changeset/i);
  await put(".changeset/deferred.md", skipped);
  await put(".changeset/empty.md", "---\n---\n\nCI-only change.");
  await add({ cwd, ...note, packages: ["@app/core"] });
  await version(options);
  expect(await read("packages/core/CHANGELOG.md")).toContain(note.summary);
  expect(await read(".changeset/deferred.md")).toBe(skipped);
  await expect(read(".changeset/empty.md")).rejects.toMatchObject({ code: "ENOENT" });
});
