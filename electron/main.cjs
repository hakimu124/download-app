const { app, BrowserWindow, ipcMain, shell, dialog, Notification } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { DownloadManager, validateUrl } = require("./engine.cjs");

let mainWindow = null;
let manager = null;

function initManager() {
  manager = new DownloadManager({
    sidecarDirs: [
      path.join(process.resourcesPath || "", "resources"),
      path.join(app.getAppPath(), "resources")
    ],
    onProgress: (data) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send("download-progress", data);
      if (data.state === "downloading" && typeof data.percent === "number") {
        mainWindow.setProgressBar(Math.max(0.01, Math.min(0.99, data.percent / 100)));
      } else {
        mainWindow.setProgressBar(-1);
      }
    }
  });
}

function createWindow() {
  const iconPath = path.join(__dirname, "..", "assets", process.platform === "win32" ? "icon.ico" : "icon.png");
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 400,
    minHeight: 620,
    title: "Gitaru",
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: "#0b0d10",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
  });

  const startUrl = process.env.ELECTRON_START_URL;
  if (startUrl) {
    mainWindow.loadURL(startUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "dist-web", "index.html"));
  }
}

app.setAppUserModelId("com.gitaru.app");

app.whenReady().then(() => {
  initManager();
  createWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

ipcMain.handle("get-app-info", async () => ({
  version: app.getVersion(),
  platform: process.platform,
  defaultFolder: app.getPath("downloads"),
  capabilities: manager.getCapabilities()
}));

ipcMain.handle("validate-url", async (_event, raw) => validateUrl(raw));

ipcMain.handle("select-folder", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Select Downloads Folder",
    defaultPath: app.getPath("downloads"),
    properties: ["openDirectory", "createDirectory"]
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle("open-path", async (_event, target) => {
  if (!target || !fs.existsSync(target)) return "File not found on disk.";
  return shell.openPath(target);
});

ipcMain.handle("open-folder", async (_event, folder) => {
  const target = folder && fs.existsSync(folder) ? folder : app.getPath("downloads");
  return shell.openPath(target);
});

ipcMain.handle("show-item", async (_event, filePath) => {
  if (!filePath || !fs.existsSync(filePath)) return false;
  shell.showItemInFolder(filePath);
  return true;
});

ipcMain.handle("delete-file", async (_event, filePath) => {
  if (!filePath || typeof filePath !== "string") return { deleted: false, reason: "Invalid file path." };
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) return { deleted: false, reason: "File already removed from disk." };
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) return { deleted: false, reason: "Target is not a file." };
  await fs.promises.unlink(resolved);
  return { deleted: true };
});

ipcMain.handle("inspect-media", async (_event, raw) => manager.inspectMedia(raw));

ipcMain.handle("start-download", async (_event, payload) => {
  try {
    const result = await manager.startDownload(payload, {
      defaultFolder: app.getPath("downloads")
    });
    if (result && !result.paused && payload.notify !== false && Notification.isSupported()) {
      new Notification({
        title: "Gitaru download complete",
        body: path.basename(result.path)
      }).show();
    }
    return result;
  } finally {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setProgressBar(-1);
    }
  }
});

ipcMain.handle("pause-download", async (_event, id) => manager.pauseDownload(id));

ipcMain.handle("cancel-download", async (_event, id) => {
  const ok = manager.cancelDownload(id);
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setProgressBar(-1);
  return ok;
});
