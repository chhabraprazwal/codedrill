import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const pluginRoot = resolve(__dirname, '..');
const repoRoot = resolve(pluginRoot, '../..');
const distDir = resolve(pluginRoot, 'dist');
const uiDistDir = resolve(distDir, 'ui');

mkdirSync(uiDistDir, { recursive: true });

const banner = {
  js: "import { createRequire as __cdCreateRequire } from 'node:module'; const require = __cdCreateRequire(import.meta.url);",
};

const entries = [
  {
    name: 'hook-shim',
    entryPoint: resolve(repoRoot, 'packages/hook-shim/dist/cli.js'),
    outfile: resolve(distDir, 'hook-shim.mjs'),
  },
  {
    name: 'daemon',
    entryPoint: resolve(repoRoot, 'packages/daemon/dist/cli.js'),
    outfile: resolve(distDir, 'daemon.mjs'),
  },
  {
    name: 'mcp-server',
    entryPoint: resolve(repoRoot, 'packages/mcp-server/dist/cli.js'),
    outfile: resolve(distDir, 'mcp-server.mjs'),
  },
];

for (const item of entries) {
  if (!existsSync(item.entryPoint)) {
    throw new Error(
      `Missing compiled entry point for ${item.name}: ${item.entryPoint}. Run "npm run build" first.`,
    );
  }
  await esbuild.build({
    entryPoints: [item.entryPoint],
    outfile: item.outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['node:*'],
    banner,
    minify: false,
    sourcemap: false,
  });
  console.log(`[bundle] Built ${item.outfile}`);
}

const uiSource = resolve(repoRoot, 'packages/ui-canvas/dist/index.html');
if (!existsSync(uiSource)) {
  throw new Error(
    `Missing built UI canvas HTML: ${uiSource}. Run "npm run build --workspace=@codedrill/ui-canvas" first.`,
  );
}
const uiTarget = resolve(uiDistDir, 'index.html');
copyFileSync(uiSource, uiTarget);
console.log(`[bundle] Copied ${uiTarget}`);
