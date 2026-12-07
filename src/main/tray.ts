import { Menu, Tray, nativeImage, type NativeImage } from 'electron';

interface Deps {
  showWindow: () => void;
  /** Runs the "quit?" flow (dialog + optional daemon shutdown). */
  requestQuit: () => void;
}

/** Draws a small solid square icon in code (no binary asset needed). */
export function makeTrayIcon(size = 32): NativeImage {
  const buf = Buffer.alloc(size * size * 4);
  const edge = Math.floor(size / 5);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inner = x >= edge && x < size - edge && y >= edge && y < size - edge;
      const o = (y * size + x) * 4;
      // BGRA
      buf[o] = inner ? 0xff : 0xc0;
      buf[o + 1] = inner ? 0xb4 : 0x80;
      buf[o + 2] = inner ? 0x7f : 0x40;
      buf[o + 3] = 0xff;
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

export function createTray({ showWindow, requestQuit }: Deps): Tray {
  const tray = new Tray(makeTrayIcon());
  tray.setToolTip('Quadro');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Abrir', click: showWindow },
      { type: 'separator' },
      { label: 'Sair', click: requestQuit },
    ]),
  );
  tray.on('click', showWindow);
  return tray;
}

export type QuitChoice = 'all' | 'window' | 'cancel';

/** Maps the button index of the quit dialog to a choice. */
export function quitChoice(response: number): QuitChoice {
  return response === 0 ? 'all' : response === 1 ? 'window' : 'cancel';
}

export const QUIT_DIALOG = {
  type: 'question' as const,
  buttons: ['Encerrar tudo', 'Só fechar a janela', 'Cancelar'],
  defaultId: 2,
  cancelId: 2,
  title: 'Sair do Quadro',
  message: 'Encerrar também os agentes e terminais?',
  detail: '"Só fechar a janela" mantém tudo rodando em segundo plano, na bandeja.',
};
