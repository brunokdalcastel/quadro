import { execFile } from 'node:child_process';

/** Kills a process and all its descendants (`taskkill /T /F`). A missing process is not an error. */
export function killTree(pid: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!Number.isInteger(pid) || pid <= 0) {
      resolve();
      return;
    }
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, (err, stdout, stderr) => {
      if (!err) {
        resolve();
        return;
      }
      const text = `${stdout}${stderr}`.toLowerCase();
      // Exit code 128 = process not found; the message text depends on the OS language.
      const code = (err as { code?: number | string }).code;
      if (code === 128 || text.includes('not found') || text.includes('não foi encontrado')) {
        resolve();
        return;
      }
      reject(err);
    });
  });
}
