// The core as one file, for the packaged app: no node_modules and no TypeScript at run time.
// `dist/core/main.mjs` sits two folders under the root, like `src/api/main.ts`, so the core
// finds `config/` and `mcp-servers/` the same way in both places.
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    ssr: 'src/api/main.ts',
    outDir: 'dist/core',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rollupOptions: { output: { entryFileNames: 'main.mjs', format: 'es', inlineDynamicImports: true } },
  },
  // Everything goes into the file; only Node's own modules stay as imports.
  ssr: { noExternal: true },
});
