import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {
    build: {
      // The packaged asar ships no node_modules: bundle ws into the main process.
      externalizeDeps: { exclude: ['ws'] },
      rollupOptions: {
        input: { index: resolve('src/main/index.ts') },
        // node-pty must never be bundled into (or loaded by) the Electron main process.
        external: ['node-pty'],
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts') },
        // Sandboxed preload cannot load ESM, so emit CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].js' },
      },
    },
  },
  renderer: {
    root: resolve('src/renderer'),
    build: {
      rollupOptions: { input: { index: resolve('src/renderer/index.html') } },
    },
    plugins: [
      react(),
      {
        // Dev only: Vite's React Refresh preamble is an inline script and HMR uses a websocket.
        // The production build keeps the strict CSP from index.html.
        name: 'quadro-dev-csp',
        apply: 'serve',
        transformIndexHtml: (html: string) => html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'").replace("connect-src 'none'", "connect-src 'self' ws:"),
      },
    ],
  },
});
