import { resolve } from 'node:path';
import { builtinModules } from 'node:module';
import { defineConfig } from 'vite';

// Daemon and MCP server run on the system Node 24, bundled into single files.
// Only node-pty stays on disk (native module).
export default defineConfig({
  ssr: { noExternal: true, external: ['node-pty'] },
  build: {
    ssr: true,
    target: 'node24',
    outDir: 'out',
    emptyOutDir: false,
    minify: false,
    rollupOptions: {
      input: {
        'daemon/index': resolve('src/daemon/index.ts'),
        'mcp/index': resolve('src/mcp/index.ts'),
      },
      external: ['node-pty', ...builtinModules, ...builtinModules.map((m) => `node:${m}`), /^node:/],
      output: { format: 'es', entryFileNames: '[name].mjs' },
    },
  },
});
