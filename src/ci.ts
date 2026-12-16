import { prepareWrites } from "./apply";
import { validateAttributions } from "./attribution";
import { drafts } from "./outputs";
import { prepare } from "./plan";
import type { FileChange } from "./types";

export function fileSummary({ path, before, after }: FileChange) {
  return { path, action: before === null ? "create" : after === null ? "delete" : "update" };
}

export function diagnostics(error: unknown) {
  const errors: Array<unknown> = error instanceof AggregateError ? error.errors : [error];
  return errors.map((issue) => {
    const line = issue instanceof Error ? issue.message : String(issue);
    const match = /^(\.changeset\/.+?\.md):(?:(\d+):)? (.*)$/s.exec(line);
    return {
      severity: "error",
      code: "check",
      file: match?.[1],
      line: match?.[2] ? Number(match[2]) : undefined,
      message: match?.[3] ?? line,
    };
  });
}

// A PR check never needs credentials. Validate the proposed destinations and
// show a single workspace preview, regardless of how many files will ship.
export async function ci({ cwd }: { cwd?: string } = {}) {
  const project = await prepare({ cwd });
  if (project.settings.attribution) {
    validateAttributions(project.plan.changesets);
  }
  const configured = await drafts(project, { offline: true });
  const { writes } = await prepareWrites(project, configured);
  const [preview] = await drafts(project, { offline: true, format: "github" });
  return {
    packages: project.releases,
    files: writes.map(fileSummary),
    markdown: preview?.content ?? "",
  };
}

export function summary(report: Awaited<ReturnType<typeof ci>>) {
  const lines = ["## Release preview", ""];
  if (!report.files.length) {
    return lines.concat("No pending releases.").join("\n");
  }
  for (const pkg of report.packages) {
    lines.push(`- \`${pkg.name}\` ${pkg.oldVersion} → ${pkg.version} (${pkg.type})`);
  }
  if (report.markdown) {
    lines.push("", report.markdown.trimEnd());
  }
  lines.push("", "### Planned file changes", "");
  for (const file of report.files) {
    lines.push(`- ${file.action} \`${file.path}\``);
  }
  return lines.join("\n");
}
