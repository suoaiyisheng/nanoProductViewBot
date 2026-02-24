const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("mvp", {
  cloneRepo: (repoUrl) => ipcRenderer.invoke("clone-repo", { repoUrl }),
  detectProject: (repoPath) => ipcRenderer.invoke("detect-project", { repoPath }),
  decideProjectStart: (repoPath) => ipcRenderer.invoke("decide-project-start", { repoPath }),
  startDevServer: (repoPath, installCmd, devCmd) =>
    ipcRenderer.invoke("start-dev-server", { repoPath, installCmd, devCmd }),
  stopDevServer: () => ipcRenderer.invoke("stop-dev-server"),
  createSandbox: (repoPath) => ipcRenderer.invoke("create-sandbox", { repoPath }),
  applySandbox: () => ipcRenderer.invoke("apply-sandbox"),
  discardSandbox: () => ipcRenderer.invoke("discard-sandbox"),
  getState: () => ipcRenderer.invoke("get-state"),
  onDevLog: (handler) => {
    const listener = (_evt, msg) => handler(msg);
    ipcRenderer.on("dev-server-log", listener);
    return () => ipcRenderer.removeListener("dev-server-log", listener);
  }
});
