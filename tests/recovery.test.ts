import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { apply, recover } from "../src/apply";
import type { FileChange } from "../src/types";

let cwd: string;
const read = (name: string) => readFile(path.join(cwd, name), "utf8");
const put = async (name: string, text: string) => {
  const file = path.join(cwd, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
};

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), "changepress-recover-"));
  await put("package.json", JSON.stringify({ name: "demo", version: "1.0.0" }));
});

afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

const update = { path: "CHANGELOG.md", before: "Original", after: "New release" };
const create = { path: "docs/release.md", before: null, after: "Details" };
const state = { path: ".changeset/pre.json", before: null, after: "{}" };

async function interrupt(writes: Array<FileChange>, pid = 0, start = "") {
  await put(
    `.changepress-release/current/${pid}-${randomUUID()}${start}.json`,
    JSON.stringify({
      schemaVersion: 1,
      host: hostname(),
      writes,
    }),
  );
}

it("refuses another writer and recovery while the owner is alive", async () => {
  await interrupt([create], process.pid);
  await expect(apply({ root: cwd, writes: [state], outputs: [] })).rejects.toThrow("in progress");
  await expect(recover({ cwd })).rejects.toThrow(`PID ${process.pid}`);
  await expect(read(state.path)).rejects.toMatchObject({ code: "ENOENT" });
});

it.runIf(process.platform === "linux")(
  "recovers when the PID belongs to a later boot",
  async () => {
    await interrupt([create], process.pid, `-${randomUUID()}-1`);
    await put(create.path, create.after);
    await recover({ cwd });
    await expect(read(create.path)).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it("restores a consumed note and its permissions after the writer exits mid-release", async () => {
  const note = { path: ".changeset/change.md", before: "A fix", after: null };
  await put(note.path, note.before);
  await chmod(path.join(cwd, note.path), 0o640);
  // Stop the child immediately after unlinking the note, before apply can retire its journal.
  const writer = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "--eval",
      `import fs from "node:fs/promises";
     import { syncBuiltinESMExports } from "node:module";
     import { apply } from "./src/apply.ts";
     const remove = fs.rm;
     fs.rm = async (...args) => {
       await remove(...args);
       process.exit(77);
     };
     syncBuiltinESMExports();
     await apply(JSON.parse(process.argv[1]));`,
      JSON.stringify({ root: cwd, writes: [create, note], outputs: [] }),
    ],
    { encoding: "utf8", timeout: 15_000 },
  );
  expect(writer.status, writer.stderr).toBe(77);
  await expect(read(note.path)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await read(create.path)).toBe(create.after);
  await recover({ cwd });
  expect(await read(note.path)).toBe(note.before);
  if (process.platform !== "win32") {
    expect((await stat(path.join(cwd, note.path))).mode & 0o777).toBe(0o640);
  }
  await expect(read(create.path)).rejects.toMatchObject({ code: "ENOENT" });
});

it("previews and restores a partial release including moved prerelease notes", async () => {
  const remove = { path: ".changeset/note.md", before: "A fix", after: null };
  const move = { path: ".changeset/pre/note.md", before: null, after: "A fix" };
  await interrupt([update, create, move, remove, state]);
  await put(update.path, update.after);
  await put(create.path, create.after);
  await put(move.path, move.after);
  await put(".changepress-release/current/working", "partial write");
  const planned = await recover({ cwd, dryRun: true });
  expect(planned.map((change) => change.path)).toEqual([
    remove.path,
    move.path,
    create.path,
    update.path,
  ]);
  expect(await read(update.path)).toBe(update.after);
  expect(await recover({ cwd })).toEqual(planned);
  expect(await read(update.path)).toBe(update.before);
  expect(await read(remove.path)).toBe(remove.before);
  for (const file of [move, create, state]) {
    await expect(read(file.path)).rejects.toMatchObject({ code: "ENOENT" });
  }
  expect(await recover({ cwd })).toEqual([]);
  await apply({ root: cwd, writes: [state], outputs: [] });
  expect(await read(state.path)).toBe(state.after);
});

it("keeps all files and the journal when recovery encounters an external edit", async () => {
  await interrupt([update, create]);
  await put(create.path, create.after);
  await put(update.path, "My edit");
  await expect(recover({ cwd })).rejects.toThrow("CHANGELOG.md was edited");
  expect(await read(create.path)).toBe(create.after);
  expect(await read(update.path)).toBe("My edit");
  await put(update.path, update.before);
  expect(await recover({ cwd })).toEqual([
    { path: create.path, before: create.after, after: null },
  ]);
});

it("checks stale lifecycle guards and rolls back writes on a later destination failure", async () => {
  await put(state.path, "An updated prerelease");
  await expect(
    apply({ root: cwd, writes: [create], outputs: [], guards: [{ ...state, after: null }] }),
  ).rejects.toThrow("pre.json changed");
  await expect(read(create.path)).rejects.toMatchObject({ code: "ENOENT" });
  const child = { ...create, path: create.path + "/child.md" };
  await expect(apply({ root: cwd, writes: [create, child], outputs: [] })).rejects.toThrow(
    "Invalid release destination",
  );
  await expect(read(create.path)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await recover({ cwd })).toEqual([]);
});

it("rejects paths outside the workspace in a recovery journal", async () => {
  await interrupt([{ ...create, path: "../outside.md" }]);
  await expect(recover({ cwd })).rejects.toThrow("Invalid release path");
});
