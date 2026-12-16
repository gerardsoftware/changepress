import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { defaultWrittenConfig } from "@changesets/config";
import { getPackages } from "@manypkg/get-packages";

const Guide = `# Writing Changesets

Run \`changepress add\` and choose the affected packages and version bumps.
Use the generated package names and bumps in the frontmatter.

\`\`\`markdown
---
"@example/core": minor
"@example/cli": patch
---

## New Features

### Configuration Profiles

Switch profiles without editing configuration files.

Use \`--profile staging\` to select the staging profile.
\`\`\`

Give each entry a title and a paragraph describing the change for users.
Put examples, migration steps, and other details in subsequent blocks.
Use \`#### Migration\` or a paragraph starting with \`**Warning:**\` to keep the
whole entry visible in shorter outputs.

Run \`changepress check\` to validate your changeset.
Run \`changepress preview\` to review the release notes before committing.
`;

export async function init(cwd = process.cwd()) {
  const { rootDir } = await getPackages(path.resolve(cwd));
  const directory = path.join(rootDir, ".changeset");
  await mkdir(directory, { recursive: true });

  const config = { ...defaultWrittenConfig, changelog: false };
  const files = {
    "config.json": `${JSON.stringify(config, null, 2)}\n`,
    "README.md": Guide,
  };
  const created = [];
  for (const [name, contents] of Object.entries(files)) {
    try {
      await writeFile(path.join(directory, name), contents, { flag: "wx" });
      created.push(`.changeset/${name}`);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {
        throw error;
      }
    }
  }
  return created;
}
