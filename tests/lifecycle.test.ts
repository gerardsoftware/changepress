import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { enterPre, readPreState } from "@changesets/pre";
import { afterEach, beforeEach, expect, it } from "vitest";
import { check, dryRun, history, plan, pre, preview, version } from "../src/index";

let cwd: string;
const put = (file: string, value: string) => writeFile(path.join(cwd, file), value);
const read = (file: string) => readFile(path.join(cwd, file), "utf8");
const note = (text: string) => `---\nexample: patch\n_:\n  contributors: [Ada]\n---\n\n${text}\n`;

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), "changepress-cycle-"));
  await mkdir(path.join(cwd, ".changeset"));
  await put("package.json", '{"name":"example","version":"1.0.0","type":"module"}');
  await put(".changeset/config.json", '{"changelog":false}');
  await put("changepress.config.json", '{"history":true,"attribution":{"provider":"manual"}}');
  await put(".changeset/first.md", note("First fix."));
});
afterEach(async () => rm(cwd, { recursive: true, force: true }));

it("stages two Changesets prereleases, then graduates all their notes and pending changes", async () => {
  const options = { cwd, offline: true };
  await pre({ cwd, action: "enter", tag: "beta", dryRun: true });
  expect(await readPreState(cwd)).toBeUndefined();
  await enterPre(cwd, "beta");
  const pending = await dryRun(options);
  expect(pending).toContainEqual({
    path: ".changeset/pre/first.md",
    before: null,
    after: note("First fix."),
  });
  expect(await read(".changeset/first.md")).toBe(note("First fix."));
  await version(options);
  expect(await read(".changeset/pre/first.md")).toBe(note("First fix."));
  expect(JSON.parse(await read("package.json")).version).toBe("1.0.1-beta.0");
  expect(await dryRun(options)).toEqual([]);
  await put(".changeset/next.md", note("Second fix."));
  const [next] = await preview(options);
  expect(next!.content).toContain("Second fix.");
  expect(next!.content).not.toContain("First fix.");
  await version(options);
  expect(JSON.parse(await read("package.json")).version).toBe("1.0.1-beta.1");
  await pre({ cwd, action: "exit" });
  expect(await readPreState(cwd)).toEqual({ mode: "exit", tag: "beta" });
  await put(".changeset/config.json", '{"changelog":false,"ignore":["example"]}');
  await expect(version(options)).rejects.toThrow(".changeset/pre/first.md:2:");
  expect(await readPreState(cwd)).toEqual({ mode: "exit", tag: "beta" });
  await put(".changeset/config.json", '{"changelog":false}');
  await put(".changeset/stable.md", note("Final fix."));
  const changes = await dryRun(options);
  expect(changes.filter((item) => item.after === null).map((item) => item.path)).toEqual(
    expect.arrayContaining([
      ".changeset/pre.json",
      ".changeset/pre/first.md",
      ".changeset/pre/next.md",
      ".changeset/stable.md",
    ]),
  );
  await version(options);
  expect(await readPreState(cwd)).toBeUndefined();
  expect(await plan(options)).toEqual([]);
  const stable = await history({ cwd, channel: "stable" });
  expect(stable).toHaveLength(1);
  expect(stable[0]?.packages[0]?.version).toBe("1.0.1");
  expect(stable[0]?.entries.map((e) => e.summary).sort()).toEqual([
    "Final fix.",
    "First fix.",
    "Second fix.",
  ]);
  expect((await history({ cwd, channel: "beta" })).map((item) => item.entries.length)).toEqual([
    1, 1,
  ]);
});

it("guards legacy state, archived filenames and mixed release modes without moving notes", async () => {
  const legacy = '{"mode":"pre","tag":"beta","changesets":["first"]}';
  await put(".changeset/pre.json", legacy);
  await expect(check({ cwd })).rejects.toThrow("legacy");
  expect(await read(".changeset/pre.json")).toBe(legacy);
  expect(await read(".changeset/first.md")).toBe(note("First fix."));
  await rm(path.join(cwd, ".changeset/pre.json"));
  await pre({ cwd, action: "enter", tag: "rc" });
  await expect(version({ cwd, snapshot: "pr" })).rejects.toThrow("prerelease");
  await version({ cwd });
  await put(".changeset/first.md", note("Unrelated."));
  await expect(version({ cwd })).rejects.toThrow("already used");
  expect(await read(".changeset/pre/first.md")).toBe(note("First fix."));
  expect(await read(".changeset/first.md")).toBe(note("Unrelated."));
});

it("versions snapshots with Changesets templates and leaves notes and history alone", async () => {
  await put(
    ".changeset/config.json",
    JSON.stringify({
      changelog: false,
      snapshot: { useCalculatedVersion: true, prereleaseTemplate: "{tag}.42" },
    }),
  );
  const options = { cwd, snapshot: "pr" };
  expect(await plan(options)).toMatchObject([{ version: "1.0.1-pr.42" }]);
  const pending = await dryRun(options);
  expect(pending.map((x) => x.path)).toEqual(["package.json"]);
  expect(await read(".changeset/first.md")).toBe(note("First fix."));
  expect((await preview({ ...options, format: "json" }))[0]?.content).toContain("1.0.1-pr.42");
  await version(options);
  expect(await read("package.json")).toBe(pending[0]?.after);
  expect(await read(".changeset/first.md")).toBe(note("First fix."));
  await put(
    ".changeset/config.json",
    JSON.stringify({ changelog: false, snapshot: { prereleaseTemplate: "{tag}" } }),
  );
  await version(options);
  expect(await dryRun(options)).toEqual([]);
  expect(await history({ cwd })).toEqual([]);
  await expect(read("CHANGELOG.md")).rejects.toMatchObject({ code: "ENOENT" });
});

it("exits an unused prerelease without synthesizing a release", async () => {
  await rm(path.join(cwd, ".changeset/first.md"));
  await pre({ cwd, action: "enter", tag: "next" });
  await pre({ cwd, action: "exit" });
  expect((await dryRun({ cwd })).map((x) => x.path)).toEqual([".changeset/pre.json"]);
  await version({ cwd });
  expect(await pre({ cwd })).toBeUndefined();
});

it("rejects invalid or scoped snapshot writes before touching manifests or notes", async () => {
  const original = await read("package.json");
  const scoped = { cwd, snapshot: "pr", package: "example" };
  await expect(version(scoped)).rejects.toThrow("whole workspace");
  // A malformed option from JavaScript must never turn a snapshot into a stable release.
  // @ts-expect-error Test the runtime contract.
  await expect(version({ cwd, snapshot: false })).rejects.toThrow("snapshot tag");
  await put(
    ".changeset/config.json",
    JSON.stringify({ changelog: false, snapshot: { prereleaseTemplate: "{tag}.01" } }),
  );
  await expect(version({ cwd, snapshot: "pr" })).rejects.toThrow("Invalid snapshot version");
  expect(await read("package.json")).toBe(original);
  expect(await read(".changeset/first.md")).toBe(note("First fix."));
});

it("uses release channels for templates and paths without mixing channels in queries", async () => {
  await put(
    "changepress.config.json",
    JSON.stringify({
      history: true,
      outputs: [
        { type: "markdown", path: "news/{channel}.md", template: "{{channel}}\n\n{{content}}" },
      ],
    }),
  );
  await pre({ cwd, action: "enter", tag: "rc" });
  await version({ cwd, offline: true });
  await pre({ cwd, action: "exit" });
  await version({ cwd, offline: true });
  expect(await read("news/rc.md")).toMatch(/^rc\n/);
  expect(await read("news/stable.md")).toMatch(/^stable\n/);
  expect(await history({ cwd, channel: "beta" })).toEqual([]);
  expect(await history({ cwd, channel: "rc" })).toHaveLength(1);
});
