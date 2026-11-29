const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("gitaru", {
  desktop: true,
  getAppInfo: () => ipcRenderer.invoke("get-app-info"),
  validateUrl: (url) => ipcRenderer.invoke("validate-url", url),
  inspectMedia: (url) => ipcRenderer.invoke("inspect-media", url),
  selectFolder: () => ipcRenderer.invoke("select-folder"),
  startDownload: (payload) => ipcRenderer.invoke("start-download", payload),
  pauseDownload: (id) => ipcRenderer.invoke("pause-download", id),
  cancelDownload: (id) => ipcRenderer.invoke("cancel-download", id),
  openPath: (target) => ipcRenderer.invoke("open-path", target),
  openFolder: (folder) => ipcRenderer.invoke("open-folder", folder),
  showItem: (filePath) => ipcRenderer.invoke("show-item", filePath),
  deleteFile: (filePath) => ipcRenderer.invoke("delete-file", filePath),
  onProgress: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on("download-progress", listener);
    return () => ipcRenderer.removeListener("download-progress", listener);
  }
});
