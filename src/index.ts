import { Effect } from "effect";

import { check, plan, history, contributors, preview, dryRun, version } from "./effect";
import type { CheckOptions, HistoryOptions, Options, PreviewOptions } from "./types";

export {
  defineConfig,
  Categories,
  Presets as presets,
  type Renderer,
  type Config,
  type OutputConfig,
} from "./config";
export { add, type AddOptions } from "./add";
export { recover, type RecoverOptions } from "./apply";
export {
  doctor,
  migrate,
  importHistory,
  type Diagnostic,
  type MigrateOptions,
  type ImportHistoryOptions,
} from "./adoption";
export { ci } from "./ci";
export { pre } from "./lifecycle";
export { parseNotes, renderMarkdown } from "./notes";
export type * from "./types";

function checkPromise(options?: CheckOptions) {
  return Effect.runPromise(check(options));
}

function planPromise(options?: Options) {
  return Effect.runPromise(plan(options));
}

function historyPromise(options?: HistoryOptions) {
  return Effect.runPromise(history(options));
}

function contributorsPromise(options?: HistoryOptions) {
  return Effect.runPromise(contributors(options));
}

function previewPromise(options?: PreviewOptions) {
  return Effect.runPromise(preview(options));
}

function dryRunPromise(options?: Options) {
  return Effect.runPromise(dryRun(options));
}

function versionPromise(options?: Options) {
  return Effect.runPromise(version(options));
}

export {
  checkPromise as check,
  planPromise as plan,
  historyPromise as history,
  contributorsPromise as contributors,
  previewPromise as preview,
  dryRunPromise as dryRun,
  versionPromise as version,
};
