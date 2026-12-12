// Preload: the only bridge between the shell and the page.
// It hands the page the core's address and the per-launch secret, and nothing
// else. The page gets no Node, no Electron and no other IPC.

const { contextBridge, ipcRenderer } = require('electron');

const config = ipcRenderer.sendSync('trama:config');
if (config) {
  contextBridge.exposeInMainWorld('trama', Object.freeze({ apiBase: config.apiBase, token: config.token }));
}
