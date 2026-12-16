import { existsSync, readdirSync, readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import { defineConfig } from "vite-plus";

function licenseNotice(manifest: string) {
  const dir = path.dirname(manifest);
  const license = readdirSync(dir).find((name) => /^licen[cs]e(\.|$)/i.test(name));
  if (!license) {
    throw new Error(`Missing license for ${dir}`);
  }
  const pkg: unknown = JSON.parse(readFileSync(manifest, "utf8"));
  if (!pkg || typeof pkg !== "object" || !("name" in pkg) || !("version" in pkg)) {
    throw new Error(`Missing package information in ${manifest}`);
  }
  const notices = [readFileSync(path.join(dir, license), "utf8").trim()];
  // c12 and its parsers ship additional notices for code they bundle themselves.
  const extra = path.join(dir, "dist", "THIRD-PARTY-LICENSES.md");
  if (existsSync(extra)) {
    notices.push(readFileSync(extra, "utf8").trim());
  } else if (existsSync(`${extra}.gz`)) {
    notices.push(
      gunzipSync(readFileSync(`${extra}.gz`))
        .toString("utf8")
        .trim(),
    );
  }
  return `${pkg.name}@${pkg.version}\n\n${notices.join("\n\n")}\n`;
}

export default defineConfig({
  fmt: {
    printWidth: 100,
    proseWrap: "always",
    ignorePatterns: ["CHANGELOG.md", ".agents/skills/**"],
  },
  lint: {
    extends: [cloudflare],
    env: cloudflare.env,
    ignorePatterns: cloudflare.ignorePatterns,
    options: { typeAware: true, typeCheck: true },
  },
  staged: { "*": "vp check --fix" },
  test: { include: ["tests/**/*.test.ts"] },
  pack: {
    // Keep c12's optional integrations out of the bundle even when installed locally.
    deps: { neverBundle: ["dotenv", "giget", "jiti", "magicast"] },
    plugins: [
      {
        name: "bundled-licenses",
        generateBundle(_, bundle) {
          const manifests = new Set<string>();
          for (const chunk of Object.values(bundle)) {
            if (chunk.type !== "chunk") {
              continue;
            }
            for (const id of chunk.moduleIds) {
              if (path.isAbsolute(id) && /[/\\]node_modules[/\\]/.test(id)) {
                const manifest = findPackageJSON(pathToFileURL(id));
                if (manifest) {
                  manifests.add(manifest);
                }
              }
            }
          }
          if (!manifests.size) {
            throw new Error("No bundled dependencies found for third-party notices.");
          }
          this.emitFile({
            type: "asset",
            fileName: "THIRD-PARTY-NOTICES.txt",
            source: [...manifests].map(licenseNotice).sort().join("\n"),
          });
        },
      },
    ],
    entry: ["src/index.ts", "src/effect.ts", "src/cli.ts"],
    dts: { generator: "tsrs" },
    fixedExtension: false,
    format: "esm",
    platform: "node",
    target: "node24",
  },
});
