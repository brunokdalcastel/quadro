import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Data directory: %APPDATA%\Quadro (or Quadro-dev when QUADRO_DEV=1).
 * QUADRO_DATA_DIR overrides everything (used by tests).
 */
export function dataDir(): string {
  const override = process.env['QUADRO_DATA_DIR'];
  const dir =
    override && override.length > 0
      ? override
      : join(
          process.env['APPDATA'] ?? join(homedir(), '.config'),
          process.env['QUADRO_DEV'] === '1' ? 'Quadro-dev' : 'Quadro',
        );
  mkdirSync(join(dir, 'logs'), { recursive: true });
  mkdirSync(join(dir, 'run'), { recursive: true });
  return dir;
}

export const logsDir = (): string => join(dataDir(), 'logs');
export const daemonInfoPath = (): string => join(dataDir(), 'daemon.json');
export const tokenPath = (): string => join(dataDir(), 'token');
export const dbPath = (): string => join(dataDir(), 'quadro.db');
