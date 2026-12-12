// Preload: the only bridge between the shell and the page.
// It hands the page the core's address, the per-launch secret, and four
// requests: "ask the person whether to add this MCP server" (decided in the
// shell, in a native box), "show this notice", and reading and setting "open
// at login". The page gets no Node, no Electron and no other IPC.

const { contextBridge, ipcRenderer } = require('electron');

const config = ipcRenderer.sendSync('trama:config');
if (config) {
  contextBridge.exposeInMainWorld(
    'trama',
    Object.freeze({
      apiBase: config.apiBase,
      token: config.token,
      addMcpServer: (input, lang) => ipcRenderer.invoke('trama:add-mcp-server', input, lang),
      notify: (notice) => ipcRenderer.invoke('trama:notify', notice),
      getOpenAtLogin: () => ipcRenderer.invoke('trama:get-open-at-login'),
      setOpenAtLogin: (enabled) => ipcRenderer.invoke('trama:set-open-at-login', enabled),
    }),
  );
}
