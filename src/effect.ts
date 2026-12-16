import { Effect } from "effect";

import { add } from "./add";
import type { AddOptions } from "./add";
import { doctor, migrate, importHistory } from "./adoption";
import type { MigrateOptions, ImportHistoryOptions } from "./adoption";
import { apply, prepareWrites, recover } from "./apply";
import type { RecoverOptions } from "./apply";
import { validateAttributions } from "./attribution";
import { ci } from "./ci";
import { readHistory, summarizeContributors } from "./history";
import { pre } from "./lifecycle";
import { drafts } from "./outputs";
import { prepare, readProject } from "./plan";
import type {
  CheckOptions,
  FileChange,
  HistoryOptions,
  Options,
  Output,
  PreviewOptions,
  PreOptions,
} from "./types";

function attempt<A>(run: () => Promise<A>) {
  return Effect.tryPromise({
    try: run,
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  });
}

export function check(options: CheckOptions = {}) {
  return attempt(async () => {
    const project = await readProject(options);
    if (project.settings.attribution) {
      validateAttributions(project.plan.changesets);
    }
  });
}

function preEffect(options: PreOptions = {}) {
  return attempt(() => pre(options));
}

export function plan(options: Options = {}) {
  return attempt(() => prepare({ cwd: options.cwd, snapshot: options.snapshot })).pipe(
    Effect.map((project) => project.releases),
  );
}

export function history(options: HistoryOptions = {}) {
  return attempt(() => readHistory(options));
}

export function contributors(options: HistoryOptions = {}) {
  return history(options).pipe(Effect.map(summarizeContributors));
}

export function preview(options: PreviewOptions = {}): Effect.Effect<Array<Output>, Error> {
  return Effect.gen(function* () {
    const project = yield* attempt(() => prepare({ cwd: options.cwd, snapshot: options.snapshot }));
    const rendered = yield* attempt(() => drafts(project, options));
    return rendered.map(({ path, content }) => ({ path, content }));
  });
}

function prepareVersion(options: Options) {
  return Effect.gen(function* () {
    const { group, package: pkg, format }: PreviewOptions = options;
    if (group || pkg || format) {
      return yield* Effect.fail(new Error("Version applies to the whole workspace."));
    }
    const project = yield* attempt(() => prepare({ cwd: options.cwd, snapshot: options.snapshot }));
    if (options.snapshot) {
      const manifests = project.changes.flatMap(({ path, after }) =>
        after === null ? [] : [{ path, content: after }],
      );
      const prepared = yield* attempt(() => prepareWrites(project, []));
      return { ...prepared, outputs: manifests };
    }
    const rendered = yield* attempt(() => drafts(project, options, true));
    return yield* attempt(() => prepareWrites(project, rendered));
  });
}

export function dryRun(options: Options = {}): Effect.Effect<Array<FileChange>, Error> {
  return prepareVersion(options).pipe(Effect.map(({ writes }) => writes));
}

export function version(options: Options = {}): Effect.Effect<Array<Output>, Error> {
  return prepareVersion(options).pipe(Effect.flatMap((prepared) => attempt(() => apply(prepared))));
}

function addEffect(options: AddOptions) {
  return attempt(() => add(options));
}

function recoverEffect(options?: RecoverOptions) {
  return attempt(() => recover(options));
}

function doctorEffect(options?: { cwd?: string }) {
  return attempt(() => doctor(options));
}

function migrateEffect(options?: MigrateOptions) {
  return attempt(() => migrate(options));
}

function importHistoryEffect(options?: ImportHistoryOptions) {
  return attempt(() => importHistory(options));
}

function ciEffect(options?: { cwd?: string }) {
  return attempt(() => ci(options));
}

export {
  addEffect as add,
  ciEffect as ci,
  doctorEffect as doctor,
  importHistoryEffect as importHistory,
  migrateEffect as migrate,
  preEffect as pre,
  recoverEffect as recover,
};
