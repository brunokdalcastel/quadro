import { app, BrowserWindow, Menu, dialog, screen } from 'electron';
import { join } from 'node:path';
import { loadWindowState, saveWindowState } from './windowState.js';
import { DaemonBridge } from './daemonBridge.js';
import { DaemonStartError, ensureDaemon } from './daemonLauncher.js';
import { APP_USER_MODEL_ID, startNotifications } from './notifications.js';
import { hardenSession } from './security.js';
import { QUIT_DIALOG, createTray, quitChoice } from './tray.js';
import { createWindow } from './window.js';
import { attemptFile, startUpdater } from './updater/index.js';
import { classifyAttempt, clearAttempt, readAttempt } from './updater/installAttempt.js';

app.setAppUserModelId(APP_USER_MODEL_ID); // required for toasts on Windows

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let win: BrowserWindow | undefined;
  let bridge: DaemonBridge | undefined;
  let quitting = false;

  const showWindow = (): void => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };

  /** Tray "Sair": asks whether to stop the agents and terminals too. */
  const requestQuit = async (): Promise<void> => {
    const opts = { ...QUIT_DIALOG, buttons: [...QUIT_DIALOG.buttons] };
    const parent = win && !win.isDestroyed() && win.isVisible() ? win : undefined;
    const r = parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
    const choice = quitChoice(r.response);
    if (choice === 'cancel') return;
    if (choice === 'window') {
      win?.hide();
      return;
    }
    try {
      await bridge?.call('daemon.shutdown', {}, 10_000);
    } catch {
      /* the daemon may close the socket before answering */
    }
    quitting = true;
    app.quit();
  };

  app.on('second-instance', showWindow);
  app.on('before-quit', () => {
    quitting = true; // also covers the Windows session ending
  });

  void app.whenReady().then(async () => {
    // Opened by hand while the in-app installer is still replacing files: holding them would make it fail.
    const attempt = classifyAttempt(readAttempt(attemptFile()), app.getVersion(), Date.now());
    if (attempt.kind === 'in-progress') {
      await dialog.showMessageBox({
        type: 'info',
        title: 'Quadro',
        message: `O Quadro está sendo atualizado para a ${attempt.attempt.version}.`,
        detail: 'Ele abre sozinho quando a instalação terminar, em menos de um minuto.',
      });
      quitting = true;
      app.quit();
      return;
    }
    if (attempt.kind !== 'none') clearAttempt(attemptFile());
    const failedInstall = attempt.kind === 'failed' ? { version: attempt.attempt.version, log: attempt.attempt.log } : undefined;
    hardenSession();
    try {
      const endpoint = await ensureDaemon(app.isPackaged);
      bridge = new DaemonBridge(endpoint, () => win);
    } catch (e) {
      dialog.showErrorBox('Quadro', e instanceof DaemonStartError ? e.message : 'Não foi possível iniciar o daemon.');
      app.quit();
      return;
    }
    // No app menu: the renderer draws the title bar. The few shortcuts it gave are handled below.
    Menu.setApplicationMenu(null);
    const stateFile = join(app.getPath('userData'), 'window-state.json');
    win = createWindow(loadWindowState(stateFile, screen.getAllDisplays().map((d) => d.workArea)));
    const w = win;
    const persist = (): void => {
      if (w.isDestroyed() || w.isMinimized()) return;
      const maximized = w.isMaximized();
      const b = maximized ? w.getNormalBounds() : w.getBounds();
      saveWindowState(stateFile, { x: b.x, y: b.y, width: b.width, height: b.height, maximized });
    };
    let persistTimer: NodeJS.Timeout | undefined;
    const persistSoon = (): void => {
      clearTimeout(persistTimer);
      persistTimer = setTimeout(persist, 400);
    };
    w.on('resize', persistSoon);
    w.on('move', persistSoon);
    const sendWindowState = (): void => bridge?.postUi({ op: 'window-state', maximized: w.isMaximized() });
    const onMaximizeChange = (): void => {
      sendWindowState();
      persistSoon();
    };
    w.on('maximize', onMaximizeChange);
    w.on('unmaximize', onMaximizeChange);
    bridge.onMainOp('app-info', () => ({ version: app.getVersion() }));
    bridge.onMainOp('window', (args) => {
      const action = (args as { action?: unknown } | null)?.action;
      if (action === 'minimize') w.minimize();
      else if (action === 'toggleMaximize') {
        if (w.isMaximized()) w.unmaximize();
        else w.maximize();
      } else if (action === 'close') w.close();
      else if (action !== 'state') throw new Error('unknown window action');
      return { maximized: w.isMaximized() };
    });
    const dev = process.env['ELECTRON_RENDERER_URL'] !== undefined;
    w.webContents.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown' || !dev) return;
      const key = input.key.toLowerCase();
      if (input.control && input.shift && key === 'i') {
        w.webContents.toggleDevTools();
        e.preventDefault();
      } else if (input.control && !input.shift && key === 'r') {
        w.webContents.reload();
        e.preventDefault();
      }
    });
    // Every (re)load of the page gets a fresh MessagePort.
    win.webContents.on('did-finish-load', () => {
      if (win) bridge?.attachRenderer(win);
      sendWindowState();
    });
    // Closing the window hides it in the tray; the daemon and its agents keep running.
    win.on('close', (e) => {
      persist();
      if (quitting) return;
      e.preventDefault();
      win?.hide();
    });
    win.on('closed', () => {
      win = undefined;
    });
    createTray({ showWindow, requestQuit: () => void requestQuit() });
    startNotifications({ bridge, getWindow: () => win, showWindow });
    startUpdater({
      bridge,
      failedInstall,
      quit: () => {
        quitting = true;
        app.quit();
      },
    });
    bridge.start();
  });

  // The window only hides, so there is no window-all-closed quit; the tray menu is the way out.
  app.on('window-all-closed', () => {
    if (quitting) bridge?.close();
  });
  app.on('quit', () => bridge?.close());
}
