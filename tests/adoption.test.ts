import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { doctor, importHistory, migrate } from "../src/adoption";
import { parseHistory, readHistory, serializeHistory } from "../src/history";
import { version } from "../src/index";

let cwd: string;
const put = (file: string, value: string) => writeFile(path.join(cwd, file), value);
const read = (file: string) => readFile(path.join(cwd, file), "utf8");
const config = JSON.stringify({
  changelog: ["@changesets/changelog-github", { repo: "acme/demo", token: "do-not-copy" }],
  commit: true,
  baseBranch: "trunk",
});
beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), "adoption-"));
  await put("package.json", JSON.stringify({ name: "docs", version: "2.0.0", type: "module" }));
  await mkdir(path.join(cwd, ".changeset"));
  await put(".changeset/config.json", config);
});
afterEach(async () => {
  await rm(cwd, { force: true, recursive: true });
});

it("migrates only supported settings without overwriting Changesets, guides or existing configuration", async () => {
  const options = { cwd, history: true };
  const draft = await migrate({ ...options, dryRun: true });
  await expect(read(".changeset/changepress.json")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await migrate(options)).toEqual(draft);
  expect(await read(".changeset/config.json")).toBe(config);
  const generated = await read(".changeset/changepress.json");
  expect(generated).not.toContain("do-not-copy");
  expect(JSON.parse(generated)).toMatchObject({
    $schema: "../node_modules/changepress/config.schema.json",
    history: true,
    attribution: { repository: "acme/demo" },
  });
  expect(await migrate(options)).toEqual([]);
  await rm(path.join(cwd, ".changeset/changepress.json"));
  await put("changepress.config.ts", "export default { attribution:false };");
  await expect(migrate(options)).rejects.toThrow("existing Changepress configuration");
  await expect(read(".changeset/changepress.json")).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["changepress.config.json", ".config/changepress.json"])(
  "prefers %s over the Changesets directory even when the config is empty",
  async (file) => {
    await mkdir(path.join(cwd, ".config"));
    await put(file, "{}");
    await put(".changeset/changepress.json", '{"history":true}');
    await expect(migrate({ cwd, history: true })).rejects.toThrow(
      "existing Changepress configuration",
    );
  },
);

it("checks config, history and pending notes together without applying changes", async () => {
  await migrate({ cwd, history: true });
  await put("releases.json", "{}");
  const pending = "---\ndocs: patch\n---\n\n## Unknown\n\n### Foo\n\nSummary.";
  await put(".changeset/test.md", pending);
  expect(await doctor({ cwd })).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: "commit", severity: "warning" }),
      expect.objectContaining({ code: "changelog-generator", severity: "warning" }),
      expect.objectContaining({ code: "history", severity: "error" }),
      expect.objectContaining({ code: "pending-notes", severity: "error" }),
    ]),
  );
  expect(await read(".changeset/test.md")).toBe(pending);
  expect(await read("releases.json")).toBe("{}");
});

it("imports distinct bullets, unfamiliar categories and references while excluding unreleased changes", async () => {
  const changelog = `# Docs

## [Unreleased]

Not yet.

## 2.1.0-beta.2 - 2025-07-01

Preview only.

## [2.0.0] - 2025-06-01

### Design

- Repeat [example].
- Repeat [example].

### Guides

Updates.

\`\`\`md
## 9.0.0
\`\`\`

## 1.2.3

First release.

[2.0.0]: https://example.com/2
[example]: https://example.com/guide
`;
  await put("CHANGELOG.md", changelog);
  await expect(importHistory({ cwd })).rejects.toThrow("Enable history");
  await migrate({ cwd, history: true });
  await expect(importHistory({ cwd })).rejects.toThrow("--date");
  const options = { cwd, date: "2025-01-01" };
  const preview = await importHistory({ ...options, dryRun: true });
  expect(await readHistory({ cwd })).toEqual([]);
  expect(await importHistory(options)).toEqual(preview);
  expect(await importHistory({ cwd })).toEqual([]);
  expect(await readHistory({ cwd, channel: "beta" })).toMatchObject([{ version: "2.1.0-beta.2" }]);
  const records = await readHistory({ cwd, channel: "stable" });
  expect(records.map((item) => item.version)).toEqual(["2.0.0", "1.2.3"]);
  expect(records[0]?.packages[0]).toMatchObject({
    name: "docs",
    oldVersion: "1.2.3",
    type: "major",
  });
  expect(records[0]?.categories).toEqual(["Design", "Guides"]);
  expect(records[0]?.entries.slice(0, 2).map((item) => item.summary)).toEqual(
    Array(2).fill("Repeat [example](https://example.com/guide)."),
  );
  expect(records[0]?.entries[0]?.id).not.toBe(records[0]?.entries[1]?.id);
  expect(records[0]?.entries[2]?.details).toContain("## 9.0.0");
  expect(JSON.stringify(records)).not.toContain("Not yet");
  expect(await read("CHANGELOG.md")).toBe(changelog);
  // Earlier imports could put older undated headings first.
  const archive = parseHistory("releases.json", await read("releases.json"));
  const [undated] = archive.splice(1, 1);
  expect.assert(undated);
  undated.date = options.date;
  archive.push(undated);
  await put("releases.json", serializeHistory(archive));
  await put("CHANGELOG.md", changelog.replace("## 1.2.3", "## 1.5.0\n\n## 1.2.3"));
  await importHistory(options);
  const recent = await readHistory({ cwd, since: "1.5.0" });
  expect(recent.at(-1)).toMatchObject({ entries: [], packages: [{ changesetIds: [] }] });
  expect(recent.map((item) => item.version)).toEqual(["2.1.0-beta.2", "2.0.0", "1.5.0"]);
});

it("requires workspace selection and validates every selected package before updating the archive", async () => {
  await put("package.json", JSON.stringify({ name: "root", private: true, workspaces: ["pkg/*"] }));
  await put("package-lock.json", '{"lockfileVersion":3}');
  const date = new Date().toISOString().slice(0, 10);
  for (const name of ["one", "two"]) {
    await mkdir(path.join(cwd, "pkg", name), { recursive: true });
    await put(`pkg/${name}/package.json`, JSON.stringify({ name, version: "1.0.0" }));
    await put(`pkg/${name}/CHANGELOG.md`, `## 1.0.0 - ${date}\n\nNew!`);
  }
  await migrate({ cwd, history: true });
  await expect(importHistory({ cwd })).rejects.toThrow("--package");
  await importHistory({ cwd, package: "one" });
  const before = await read("releases.json");
  await put("pkg/two/CHANGELOG.md", "## Not a version\n\nBroken.");
  await expect(importHistory({ cwd, all: true })).rejects.toThrow("pkg/two/CHANGELOG.md");
  expect(await read("releases.json")).toBe(before);
  await put("pkg/two/CHANGELOG.md", `## 1.0.0 - ${date}\n\nNew!`);
  await importHistory({ cwd, all: true });
  expect((await readHistory({ cwd })).map((item) => item.title)).toEqual(["one", "two"]);

  await put(".changeset/shared.md", "---\none: patch\ntwo: patch\n---\n\nShared.");
  await version({ cwd, offline: true });
  await put("pkg/one/CHANGELOG.md", "## 1.1.0\n\nNewer.\n\n## 1.0.1\n\nShared.");
  await importHistory({ cwd, package: "one", date });
  const other = await readHistory({ cwd, package: "two", since: "1.0.0" });
  expect(other.map((item) => item.version)).toEqual(["1.0.1", "1.0.0"]);
});
