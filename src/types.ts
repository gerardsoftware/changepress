import type { Types } from "effect";

import type { Config } from "./config";

export type AttributionStyle = "collective" | "inline" | "github" | "minimal" | false;

export interface Credit {
  role: "author" | "coauthor" | "manual";
  login?: string;
  name?: string;
}

export interface Attribution {
  commit?: string;
  people?: Array<Credit>;
  issues?: Array<number>;
  thanks?: Array<{ user: string; reason: string }>;
  firstTimeContributor?: string;
  pr?: number;
  repository?: string;
  contributors: Array<string>;
}

export type AttributionConfig = Types.Mutable<Exclude<Config["attribution"], false | undefined>>;

export interface Entry {
  id: string;
  category: string;
  title: string;
  summary: string;
  details: string;
  critical?: boolean;
  footnotes?: Record<string, string>;
}

export interface ReleaseEntry extends Entry {
  packages: Array<string>;
  attribution?: Attribution;
}

export interface ReleasePackage {
  name: string;
  oldVersion: string;
  version: string;
  type: "patch" | "minor" | "major";
  changesetIds: Array<string>;
  dependencies: Record<string, string>;
}

export interface Release {
  /** Absent on stable releases. */
  channel?: string;
  /** UTC date and digest of the releasing versions in this scope, before output filters. */
  id?: string;
  date?: string;
  group?: string;
  title: string;
  version: string;
  packages: Array<ReleasePackage>;
  entries: Array<ReleaseEntry>;
  categories: ReadonlyArray<string>;
}

export type { HistoricalGroup, HistoricalRelease, ReleaseHistory } from "./history";

export interface HistoryOptions {
  channel?: string;
  cwd?: string;
  package?: string;
  group?: string;
  author?: string;
  release?: string;
  since?: string;
}

export interface Contributor {
  login?: string;
  name?: string;
  changesets: number;
  releases: number;
  firstRelease: string;
  lastRelease: string;
}

export interface RenderOptions {
  products?: ReadonlyArray<{ title: string; packages: ReadonlyArray<string> }>;
  packages: boolean;
  detail: "compact" | "standard" | "full";
  attribution: AttributionStyle;
}

export interface RendererContext {
  path: string;
  package?: string;
  renderMarkdown(overrides?: Partial<RenderOptions>): string;
}

export interface Output {
  path: string;
  content: string;
}

export interface PreOptions {
  cwd?: string;
  action?: "enter" | "exit" | "status";
  tag?: string;
  dryRun?: boolean;
}

export interface Options {
  snapshot?: string | true;
  cwd?: string;
  offline?: boolean;
}

export interface CheckOptions extends Options {
  files?: Array<string>;
}

export interface PreviewOptions extends Options {
  package?: string;
  group?: string;
  format?: "markdown" | "mdx" | "github" | "json";
}

/** Workspace-relative file contents before and after versioning. Null means absent. */
export interface FileChange {
  path: string;
  before: string | null;
  after: string | null;
}
