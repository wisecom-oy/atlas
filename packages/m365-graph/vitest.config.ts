import { existsSync, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root_dir = dirname(fileURLToPath(import.meta.url));
const types_src = resolve(root_dir, '../types/src');
const core_src = resolve(root_dir, '../core/src');

export default defineConfig({
  // Match the CLI's importer-scoped resolver: each workspace package owns its `@/`.
  plugins: [
    {
      name: 'atlas-vitest-workspace-at-alias',
      enforce: 'pre',
      resolveId(id, importer) {
        if (!id.startsWith('@/') || !importer) return null;
        const from_file = importer.replace(/^file:\/\//, '');
        const package_name = from_file.match(/\/packages\/([^/]+)\/(?:src|tests)\//)?.[1];
        if (!package_name) return null;
        const base = resolve(root_dir, '..', package_name, 'src', id.slice(2));
        const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}/index.ts`];
        return candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
      },
    },
  ],
  resolve: {
    alias: [
      { find: /^@wisecom\/atlas-types\/(.+)$/, replacement: `${types_src}/$1` },
      { find: '@wisecom/atlas-types', replacement: resolve(types_src, 'index.ts') },
      { find: /^@wisecom\/atlas-core\/(.+)$/, replacement: `${core_src}/$1` },
      { find: '@wisecom/atlas-core', replacement: resolve(core_src, 'index.ts') },
    ],
  },
  test: {
    globals: true,
    root: root_dir,
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'html', 'json-summary'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/index.ts'],
    },
  },
});
