import { app, shell } from 'electron';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { DaemonBridge } from '../daemonBridge.js';
import { AgentActivity } from './agentActivity.js';
import { runGh } from './gh.js';
import { writeAttempt } from './installAttempt.js';
import { Updater } from './updater.js';

/** `/SILENT` shows the installer's progress window, so the app vanishing is not mistaken for a crash. */
export function installerArgs(log: string): string[] {
  return ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/RELAUNCH=1', `/LOG=${log}`];
}

/** `userData/install-attempt.json`. */
export const attemptFile = (): string => join(app.getPath('userData'), 'install-attempt.json');

interface Deps {
  bridge: DaemonBridge;
  failedInstall?: { version: string; log: string } | undefined;
  /** Marks the app as quitting (so the window really closes) and quits. */
  quit: () => void;
}

/** Wires the updater to the bridge: state events, `updates.*` operations and agent activity. */
export function startUpdater({ bridge, quit, failedInstall }: Deps): Updater {
  const activity = new AgentActivity();

  const updater = new Updater({
    current: app.getVersion(),
    gh: runGh,
    downloadDir: (tag) => join(tmpdir(), 'quadro-update', tag.replace(/[^\w.-]/g, '_')),
    settingsFile: join(app.getPath('userData'), 'updates.json'),
    busyAgents: () => activity.busyCount(),
    failedInstall,
    runInstaller: async (setup, version) => {
      const log = join(dirname(setup), 'install.log');
      try {
        await bridge.call('daemon.shutdown', {}, 10_000);
      } catch {
        /* the daemon may close the socket before answering; the installer stops it anyway */
      }
      writeAttempt(attemptFile(), { version, at: Date.now(), log });
      await new Promise<void>((resolve, reject) => {
        const child = spawn(setup, installerArgs(log), { detached: true, stdio: 'ignore', windowsHide: true });
        child.once('error', reject);
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      });
      quit();
    },
  });

  const loadActivity = async (): Promise<void> => {
    try {
      const projects = (await bridge.call('projects.list', {})) as { id: string }[];
      const ids = new Set<string>();
      for (const p of projects) {
        const panes = (await bridge.call('panes.list', { projectId: p.id })) as { id: string; kind: string }[];
        for (const pane of panes) if (pane.kind === 'agent') ids.add(pane.id);
        const coord = (await bridge.call('coordinator.find', { projectId: p.id }).catch(() => undefined)) as { paneId?: string } | undefined;
        if (coord?.paneId) ids.add(coord.paneId);
      }
      const entries = await Promise.all(
        [...ids].map(async (id) => {
          const t = (await bridge.call('agent.transcript', { paneId: id, limit: 1 }).catch(() => undefined)) as { status?: string } | undefined;
          return [id, t?.status ?? 'idle'] as const;
        }),
      );
      activity.replaceAll(entries);
      updater.agentsChanged();
    } catch {
      /* rebuilt from status events and on the next connect */
    }
  };
  bridge.onConnected(() => void loadActivity());
  bridge.onFrame((text) => {
    if (activity.applyFrame(text)) updater.agentsChanged();
  });

  updater.onChange((state) => bridge.postUi({ op: 'updates.state', state }));
  bridge.onMainOp('updates.get', () => updater.get());
  bridge.onMainOp('updates.check', () => updater.check());
  bridge.onMainOp('updates.install', (args) => updater.install({ confirm: (args as { confirm?: unknown } | null)?.confirm === true }));
  bridge.onMainOp('updates.schedule', () => updater.schedule());
  bridge.onMainOp('updates.cancelSchedule', () => updater.cancelSchedule());
  bridge.onMainOp('updates.setAuto', (args) => updater.setAuto((args as { auto?: unknown } | null)?.auto === true));
  bridge.onMainOp('updates.openFolder', () => {
    const file = updater.downloadedFile();
    if (file) shell.showItemInFolder(file);
    return null;
  });

  // Dev builds (unpackaged) never update themselves.
  if (app.isPackaged) updater.start();
  return updater;
}
