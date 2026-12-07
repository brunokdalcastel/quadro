import { appendFileSync, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

export const nullLogger: Logger = { info() {}, warn() {}, error() {} };

export interface LoggerOptions {
  maxBytes?: number;
  files?: number;
}

/**
 * JSON-lines logger with size rotation (daemon.log, daemon.log.1, ...).
 * Callers must only pass ids and sizes — never tokens or prompt contents.
 */
export function createLogger(dir: string, opts: LoggerOptions = {}): Logger {
  const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024;
  const files = opts.files ?? 3;
  const file = join(dir, 'daemon.log');
  let size = existsSync(file) ? statSync(file).size : 0;

  function rotate(): void {
    const last = `${file}.${files - 1}`;
    if (existsSync(last)) rmSync(last);
    for (let i = files - 2; i >= 1; i--) {
      const from = `${file}.${i}`;
      if (existsSync(from)) renameSync(from, `${file}.${i + 1}`);
    }
    if (existsSync(file)) renameSync(file, `${file}.1`);
    size = 0;
  }

  function write(level: string, msg: string, fields?: Record<string, unknown>): void {
    const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...fields }) + '\n';
    const bytes = Buffer.byteLength(line);
    try {
      if (size > 0 && size + bytes > maxBytes) rotate();
      appendFileSync(file, line);
      size += bytes;
    } catch {
      // logging must never take the daemon down
    }
  }

  return {
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
  };
}
