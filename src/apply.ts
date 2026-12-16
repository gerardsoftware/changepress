import { randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";

import { getPackages } from "@manypkg/get-packages";
import { Schema } from "effect";

import type { Draft } from "./outputs";
import type { Project } from "./plan";
import type { FileChange, Output } from "./types";

async function readExisting(file: string) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function inspect(file: string) {
  return lstat(file).catch((error: unknown) => {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      throw error;
    }
    return undefined;
  });
}

export async function validateFile(root: string, file: string) {
  const relative = path.relative(root, file);
  if (!relative || relative.split(path.sep)[0] === ".." || path.isAbsolute(relative)) {
    throw new Error(`Outside workspace: ${file}`);
  }
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    const stat = await inspect(current);
    if (!stat) {
      break;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to write through symlink ${current}.`);
    }
    if (current === file ? !stat.isFile() : !stat.isDirectory()) {
      throw new Error(`Invalid release destination: ${current}`);
    }
  }
}

export async function readOutput(root: string, relative: string) {
  const file = path.join(root, relative);
  await validateFile(root, file);
  return readExisting(file);
}

async function verify(root: string, change: FileChange) {
  const file = path.join(root, change.path);
  await validateFile(root, file);
  if ((await readExisting(file)) !== change.before) {
    throw new Error(`${change.path} changed during release preparation. Retry the release.`);
  }
  return file;
}

export async function prepareWrites(project: Project, drafts: Array<Draft>) {
  const { root, changes, guards } = project;
  await available(root);
  const outputs: Array<Output> = [];
  const writes: Array<FileChange> = [];
  const paths = new Set(drafts.map((draft) => draft.path.toLowerCase()));
  for (const draft of drafts) {
    for (
      let parent = path.posix.dirname(draft.path);
      parent !== ".";
      parent = path.posix.dirname(parent)
    ) {
      if (paths.has(parent.toLowerCase())) {
        throw new Error(`Output file also used as a directory: ${parent}`);
      }
    }
    const before = await readOutput(root, draft.path);
    const after = draft.merge ? draft.merge(before) : draft.content;
    outputs.push({ path: draft.path, content: after });
    if (before !== after) {
      writes.push({ path: draft.path, before, after });
    }
  }
  for (const change of [...changes, ...guards]) {
    await verify(root, change);
  }
  // Keep pending notes until all outputs and manifests have been saved.
  writes.push(
    ...changes.filter((change) => change.after !== null),
    ...changes.filter((change) => change.after === null),
  );
  validatePaths(writes);
  return { root, writes, outputs, guards };
}

// Only a fully written journal may become the active workspace lock. Renaming a
// directory cannot replace another writer's nonempty directory.
const State = ".changepress-release";
const Busy = "Release in progress or interrupted. Once the writer exits, run changepress recover.";
const Journal = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  host: Schema.NonEmptyString,
  writes: Schema.NonEmptyArray(
    Schema.Struct({
      path: Schema.NonEmptyString,
      before: Schema.NullOr(Schema.String),
      after: Schema.NullOr(Schema.String),
      mode: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 0o777 }))),
    }),
  ),
});
type Write = FileChange & { mode?: number };

function validatePaths(writes: ReadonlyArray<FileChange>) {
  const seen = new Set<string>();
  for (const { path: file } of writes) {
    const key = file.toLowerCase();
    if (
      path.isAbsolute(file) ||
      /[\\:\0]/.test(file) ||
      seen.has(key) ||
      key.split("/").some((part) => ["", ".", "..", ".git", "node_modules", State].includes(part))
    ) {
      throw new Error(`Invalid release path: ${file}`);
    }
    seen.add(key);
  }
}

// A PID can outlive its owner in a journal. On Linux identify the process by
// boot ID and start ticks (field 22, after the parenthesized command name).
async function processStart(pid: number) {
  if (process.platform !== "linux") {
    return;
  }
  try {
    const boot = await readFile("/proc/sys/kernel/random/boot_id", "utf8");
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    if (ticks) {
      return `${boot.trim()}-${ticks}`;
    }
  } catch {
    // Without procfs, keep the conservative PID check used by older journals.
  }
}

async function owner(pid = process.pid) {
  const start = pid && (await processStart(pid));
  return `${pid}-${randomUUID()}${start ? `-${start}` : ""}.json`;
}

async function checkOwner(pid: number, start?: string) {
  if (!pid) {
    return;
  }
  const current = start && (await processStart(pid));
  if (current && current !== start) {
    return;
  }
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === "ESRCH") {
        return;
      }
      if (error.code === "EPERM") {
        throw new Error(`Cannot verify release owner PID ${pid}. Check process permissions.`, {
          cause: error,
        });
      }
    }
    throw error;
  }
  throw new Error(`Release owner PID ${pid} is running. ${Busy}`);
}

async function active(root: string) {
  const dir = path.join(root, State, "current");
  await validateFile(root, path.join(dir, "working"));
  return dir;
}

async function available(root: string) {
  const dir = await active(root);
  if (await inspect(dir)) {
    throw new Error(Busy);
  }
  return dir;
}

async function acquire(dir: string, writes: Array<Write>) {
  const journal = path.join(dir, await owner());
  await mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(path.join(path.dirname(dir), "pending-"));
  try {
    await writeFile(
      path.join(temp, path.basename(journal)),
      JSON.stringify({ schemaVersion: 1, host: hostname(), writes }),
      { mode: 0o600, flush: true },
    );
    await rename(temp, dir);
    return journal;
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    if (await inspect(dir)) {
      throw new Error(Busy, { cause: error });
    }
    throw error;
  }
}

// A recovery that stops halfway can resume. Its claim uses a fresh filename so
// two processes that saw the same dead owner cannot both take over.
async function finish(journal: string, operation?: () => Promise<void>) {
  const dir = path.dirname(journal);
  const retired = path.join(path.dirname(dir), randomUUID());
  try {
    await operation?.();
    await rename(dir, retired);
  } catch (error) {
    await rename(journal, path.join(dir, await owner(0)));
    throw error;
  }
  await rm(retired, { recursive: true, force: true });
}

async function replace(root: string, dir: string, change: Write) {
  if (change.after === null) {
    await rm(await verify(root, change));
    return;
  }
  const file = path.join(root, change.path);
  const temp = path.join(dir, "working");
  await validateFile(root, file);
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await writeFile(temp, change.after, { flag: "wx", mode: change.mode, flush: true });
    if (change.mode !== undefined) {
      await chmod(temp, change.mode);
    }
    await verify(root, change);
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

function reverse({ path, before, after, mode }: Write): Write {
  return { path, before: after, after: before, mode };
}

interface Prepared {
  root: string;
  writes: Array<FileChange>;
  outputs: Array<Output>;
  guards?: Array<FileChange>;
}

export async function apply({ root, writes, outputs, guards = [] }: Prepared) {
  const dir = await available(root);
  if (!writes.length) {
    return outputs;
  }
  validatePaths(writes);
  const records: Array<Write> = [];
  for (const change of writes) {
    const file = await verify(root, change);
    const mode = change.before === null ? undefined : (await lstat(file)).mode & 0o777;
    records.push({ ...change, mode });
  }
  const journal = await acquire(dir, records);
  const applied: Array<Write> = [];
  try {
    for (const change of [...guards, ...records]) {
      await verify(root, change);
    }
    for (const record of records) {
      await replace(root, dir, record);
      applied.push(record);
    }
  } catch (error) {
    try {
      await finish(journal, async () => {
        const failures: Array<unknown> = [];
        for (const record of applied.reverse()) {
          try {
            await replace(root, dir, reverse(record));
          } catch (error_) {
            failures.push(error_);
          }
        }
        if (failures.length) {
          throw new AggregateError(failures);
        }
      });
    } catch (error_) {
      throw new AggregateError(
        [error, error_],
        "Could not restore all files. Run changepress recover.",
        { cause: error_ },
      );
    }
    throw error;
  }
  await finish(journal);
  return outputs;
}

export interface RecoverOptions {
  cwd?: string;
  dryRun?: boolean;
}

export async function recover({
  cwd = process.cwd(),
  dryRun = false,
}: RecoverOptions = {}): Promise<Array<FileChange>> {
  const { rootDir: root } = await getPackages(path.resolve(cwd));
  const dir = await active(root);
  if (!(await inspect(dir))) {
    return [];
  }
  const files = await readdir(dir);
  const names = files.filter((file) => file !== "working");
  const file = names[0] ?? "";
  const match = /^(\d+)-[0-9a-f-]{36}(?:-([0-9a-f-]{36}-\d+))?\.json$/.exec(file);
  if (!match || names.length !== 1) {
    throw new Error("Invalid release recovery directory.");
  }
  const journal = path.join(dir, file);
  await validateFile(root, journal);
  const data = Schema.decodeUnknownSync(Journal)(JSON.parse(await readFile(journal, "utf8")));
  if (data.host !== hostname()) {
    throw new Error(`Run recovery on the release host ${data.host}.`);
  }
  await checkOwner(Number(match[1]), match[2]);
  validatePaths(data.writes);
  const undo: Array<Write> = [];
  for (const change of data.writes) {
    const text = await readOutput(root, change.path);
    if (text === change.before) {
      continue;
    }
    if (text !== change.after) {
      throw new Error(
        `${change.path} was edited. Save your edits and resolve the conflict before recovery.`,
      );
    }
    undo.push(reverse(change));
  }
  undo.reverse();
  if (!dryRun) {
    const claim = path.join(dir, await owner());
    await rename(journal, claim);
    await finish(claim, async () => {
      await rm(path.join(dir, "working"), { force: true });
      for (const change of undo) {
        await replace(root, dir, change);
      }
    });
  }
  return undo.map(({ path, before, after }) => ({ path, before, after }));
}
