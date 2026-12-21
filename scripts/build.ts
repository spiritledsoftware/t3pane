#!/usr/bin/env bun
/**
 * Build script for `t3pane`:
 *   bun run scripts/build.ts --compile [--target <bun-target>] [--outfile <path>]
 *   bun run scripts/build.ts --npm [--outdir <path>]
 */

import solidPlugin from "@opentui/solid/bun-plugin";
import fs from "node:fs";
import path from "node:path";
import pkg from "../packages/t3pane/package.json";

const ROOT = path.resolve(import.meta.dir, "..");
const args = process.argv.slice(2);

function getFlag(name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : undefined;
}

const isCompile = args.includes("--compile");
const isNpm = args.includes("--npm");

if (!isCompile && !isNpm) {
  process.stderr.write("Usage: bun run scripts/build.ts --compile | --npm\n");
  process.exit(2);
}

const TARGET_TO_OPENTUI_PKG: Readonly<Record<string, string>> = {
  "bun-darwin-arm64": "@opentui/core-darwin-arm64",
  "bun-darwin-x64": "@opentui/core-darwin-x64",
  "bun-linux-x64": "@opentui/core-linux-x64",
  "bun-linux-x64-musl": "@opentui/core-linux-x64-musl",
  "bun-linux-arm64": "@opentui/core-linux-arm64",
  "bun-linux-arm64-musl": "@opentui/core-linux-arm64-musl",
  "bun-windows-x64": "@opentui/core-win32-x64",
};

function createOpenTuiPlatformStubPlugin(target?: string): Bun.BunPlugin {
  const hostTarget = `bun-${process.platform}-${process.arch}`;
  const activePkg = TARGET_TO_OPENTUI_PKG[target ?? hostTarget];
  return {
    name: "opentui-platform-stub",
    setup(build) {
      build.onResolve({ filter: /^@opentui\/core-(darwin|linux|win32)-/ }, (args) => {
        if (activePkg && args.path === activePkg) {
          return undefined;
        }
        return { path: args.path, namespace: "opentui-stub" };
      });
      build.onLoad({ filter: /.*/, namespace: "opentui-stub" }, (args) => ({
        contents: `export default (() => { throw new Error("Unsupported OpenTUI platform binary: ${args.path}"); })();`,
        loader: "js",
      }));
    },
  };
}

if (isCompile) {
  const target = getFlag("--target") as Bun.Build.CompileTarget | undefined;
  const outfile = path.resolve(ROOT, getFlag("--outfile") ?? "dist/t3pane");
  fs.mkdirSync(path.dirname(outfile), { recursive: true });

  const result = await Bun.build({
    entrypoints: [path.join(ROOT, "src/cli.ts")],
    plugins: [solidPlugin, createOpenTuiPlatformStubPlugin(target)],
    define: {
      __T3PANE_BUNDLED__: "true",
    },
    compile: target ? { target, outfile } : { outfile },
    sourcemap: "none",
  });

  if (!result.success) {
    for (const log of result.logs) {
      process.stderr.write(`${String(log)}\n`);
    }
    process.exit(1);
  }
  fs.chmodSync(outfile, 0o755);
  process.stdout.write(`Built standalone binary: ${outfile}\n`);
}

if (isNpm) {
  const outdir = path.resolve(ROOT, getFlag("--outdir") ?? "dist/npm");
  const binDir = path.join(outdir, "bin");
  fs.rmSync(outdir, { recursive: true, force: true });
  fs.mkdirSync(binDir, { recursive: true });

  const result = await Bun.build({
    entrypoints: [path.join(ROOT, "src/cli.ts")],
    outdir: binDir,
    naming: {
      entry: "t3pane.mjs",
      chunk: "chunks/[name]-[hash].mjs",
    },
    target: "bun",
    format: "esm",
    splitting: true,
    plugins: [solidPlugin],
    external: ["@opentui/core"],
    define: {
      __T3PANE_BUNDLED__: "true",
    },
  });

  if (!result.success) {
    for (const log of result.logs) {
      process.stderr.write(`${String(log)}\n`);
    }
    process.exit(1);
  }

  const cliOut = path.join(binDir, "t3pane.mjs");
  const rawCli = fs.readFileSync(cliOut, "utf8");
  if (!rawCli.startsWith("#!")) {
    fs.writeFileSync(cliOut, `#!/usr/bin/env bun\n${rawCli}`, "utf8");
  }
  fs.chmodSync(cliOut, 0o755);

  const publishPkg = {
    name: "t3pane",
    version: pkg.version,
    description: pkg.description,
    license: pkg.license,
    homepage: pkg.homepage,
    repository: pkg.repository,
    bugs: pkg.bugs,
    keywords: pkg.keywords,
    type: "module",
    bin: {
      t3pane: "bin/t3pane.mjs",
    },
    files: ["bin", "README.md", "LICENSE"],
    dependencies: {
      "@opentui/core": pkg.dependencies["@opentui/core"],
    },
    engines: {
      bun: ">=1.3.0",
    },
  };

  fs.writeFileSync(
    path.join(outdir, "package.json"),
    `${JSON.stringify(publishPkg, null, 2)}\n`,
    "utf8",
  );
  fs.copyFileSync(path.join(ROOT, "README.md"), path.join(outdir, "README.md"));
  fs.copyFileSync(path.join(ROOT, "LICENSE"), path.join(outdir, "LICENSE"));

  process.stdout.write(`Built npm package in: ${outdir}\n`);
}
