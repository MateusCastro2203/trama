// Preload: the only bridge between the shell and the page.
// It hands the page the core's address, the per-launch secret, and one
// request: "ask the person whether to add this MCP server". The answer to that
// request is decided in the shell, in a native box. The page gets no Node, no
// Electron and no other IPC.

const { contextBridge, ipcRenderer } = require('electron');

const config = ipcRenderer.sendSync('trama:config');
if (config) {
  contextBridge.exposeInMainWorld(
    'trama',
    Object.freeze({
      apiBase: config.apiBase,
      token: config.token,
      addMcpServer: (input, lang) => ipcRenderer.invoke('trama:add-mcp-server', input, lang),
    }),
  );
}
