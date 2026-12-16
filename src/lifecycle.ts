import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import type { PreState } from "@changesets/types";
import { getPackages } from "@manypkg/get-packages";
import { Schema } from "effect";

import { apply, readOutput } from "./apply";
import type { PreOptions } from "./types";

export const PreFile = ".changeset/pre.json";
const Tag = Schema.String.check(Schema.isPattern(/^(?!stable$)[a-zA-Z][a-zA-Z0-9-]*$/));
const State = Schema.Struct({ mode: Schema.Literals(["pre", "exit"]), tag: Tag });

// Changesets' readPreState migrates v2 files in place, even in a preview.
// Only accept the current v3 state and keep the exact bytes for preflight.
export async function lifecycle(root: string) {
  const before = await readOutput(root, PreFile);
  if (before === null) {
    return { before, state: undefined };
  }
  try {
    const state = Schema.decodeUnknownSync(State)(JSON.parse(before), {
      onExcessProperty: "error",
    });
    return { before, state };
  } catch (error) {
    throw new Error(
      "Invalid .changeset/pre.json. Finish migrating legacy prereleases with Changesets v3.",
      { cause: error },
    );
  }
}

export async function pre(options: PreOptions = {}): Promise<PreState | undefined> {
  const { rootDir: root } = await getPackages(path.resolve(options.cwd ?? process.cwd()));
  const { before, state } = await lifecycle(root);
  if (!options.action || options.action === "status") {
    return state;
  }
  let next: PreState;
  if (options.action === "enter") {
    if (state) {
      throw new Error("Finish the current prerelease before entering another one.");
    }
    if (!Schema.is(Tag)(options.tag)) {
      throw new Error("Choose a prerelease tag such as beta or rc.");
    }
    if ((await readOutput(root, ".changeset/config.json")) === null) {
      throw new Error("Run changepress init before starting a prerelease.");
    }
    next = { mode: "pre", tag: options.tag };
  } else {
    if (options.action !== "exit" || options.tag) {
      throw new Error("Use pre exit without a tag.");
    }
    if (state?.mode !== "pre") {
      throw new Error("No active prerelease to exit.");
    }
    next = { ...state, mode: "exit" };
  }
  const after = JSON.stringify(next, null, 2) + "\n";
  if (!options.dryRun) {
    await apply({ root, writes: [{ path: PreFile, before, after }], outputs: [] });
  }
  return next;
}

export async function snapshotParameters(
  root: string,
  snapshot: string | true,
  template?: string | null,
) {
  const tag = snapshot === true ? undefined : snapshot;
  if (
    tag !== undefined &&
    (typeof tag !== "string" || !/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*$/.test(tag))
  ) {
    throw new Error("Invalid snapshot tag.");
  }
  if (!/\{commit(-short)?\}/.test(template ?? "")) {
    return { tag };
  }
  const { stdout } = await promisify(execFile)("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: root,
  });
  return { tag, commit: stdout.trim() };
}

// Changesets expands user templates verbatim. Reject unresolved placeholders,
// empty identifiers and numeric prerelease identifiers with leading zeroes.
export function validSnapshot(version: string) {
  const suffix = /^\d+\.\d+\.\d+-(.+)$/.exec(version)?.[1];
  return (
    suffix &&
    suffix.split(".").every((part) => /^[a-zA-Z0-9-]+$/.test(part) && !/^0\d+$/.test(part))
  );
}
