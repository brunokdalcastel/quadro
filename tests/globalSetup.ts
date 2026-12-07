// Builds out/ (daemon + MCP entry) once for the whole integration run. Each file used to rebuild it in
// beforeAll, which cost one build per file and made parallel files wipe a daemon another file had started.
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

export default function setup(): () => void {
  const root = resolve(import.meta.dirname, '..');
  const started = Date.now();
  execFileSync(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '-c', 'vite.node.config.ts'], {
    cwd: root,
    stdio: 'ignore',
  });
  console.log(`[globalSetup] built out/ once in ${Date.now() - started} ms`);
  return () => {};
}
