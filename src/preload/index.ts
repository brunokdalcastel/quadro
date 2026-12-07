import { ipcRenderer } from 'electron';

// The only thing the preload does: forward the MessagePort from main to the page.
// No contextBridge, no exposed APIs.
ipcRenderer.on('quadro:port', (e) => {
  window.postMessage('quadro:port', '*', e.ports);
});
