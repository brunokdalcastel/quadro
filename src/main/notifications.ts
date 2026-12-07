import { Notification, type BrowserWindow } from 'electron';
import type { DaemonBridge } from './daemonBridge.js';
import { PaneDirectory, describeEvent, parseFrame, type Toast } from './notifyModel.js';

export const APP_USER_MODEL_ID = 'dev.bruno.quadro';

interface Deps {
  bridge: DaemonBridge;
  getWindow: () => BrowserWindow | undefined;
  /** Shows and focuses the window (also when it is hidden in the tray). */
  showWindow: () => void;
}

/** True when the user is already looking at the window. */
function windowInFocus(win: BrowserWindow | undefined): boolean {
  return !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused();
}

/**
 * Observes (never alters) the daemon frames and shows a desktop notification for finished turns,
 * approval requests and `notify_user` messages while the window is not in focus.
 */
export function startNotifications({ bridge, getWindow, showWindow }: Deps): void {
  const dir = new PaneDirectory();

  const loadPanes = async (): Promise<void> => {
    try {
      const projects = (await bridge.call('projects.list', {})) as { id: string }[];
      const lists = await Promise.all(projects.map((p) => bridge.call('panes.list', { projectId: p.id })));
      dir.replaceAll(lists.flat() as unknown[]);
    } catch {
      /* the directory is rebuilt from pane.* events and on the next connect */
    }
  };
  bridge.onConnected(() => void loadPanes());

  const show = (t: Toast): void => {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: t.title, body: t.body });
    n.on('click', () => {
      showWindow();
      if (t.paneId && t.projectId) bridge.postUi({ op: 'focusPane', paneId: t.paneId, projectId: t.projectId });
    });
    n.show();
  };

  bridge.onFrame((text) => {
    const f = parseFrame(text);
    if (!f) return;
    dir.apply(f.topic, f.data);
    if (windowInFocus(getWindow())) return;
    const toast = describeEvent(f.topic, f.data, dir);
    if (toast) show(toast);
  });
}
