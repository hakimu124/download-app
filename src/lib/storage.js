const HISTORY_KEY = "gitaru.history.v1";
const SETTINGS_KEY = "gitaru.settings.v1";

export const DEFAULT_SETTINGS = {
  theme: "dark",
  folder: "",
  autoInspect: true,
  preventDuplicates: true,
  notifications: true
};

export function loadSettings(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings, storage = globalThis.localStorage) {
  try {
    storage?.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore quota errors
  }
}

export function loadHistory(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveHistory(history, storage = globalThis.localStorage) {
  try {
    storage?.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 200)));
  } catch {
    // ignore quota errors
  }
}

export function findDuplicateDownload(history, sourceUrl, format, quality) {
  const normalized = String(sourceUrl || "").trim();
  if (!normalized) return null;
  return history.find(
    (entry) =>
      entry.sourceUrl === normalized &&
      entry.format === format &&
      entry.quality === quality &&
      (entry.status === "completed" || entry.status === "active" || entry.status === "paused")
  ) || null;
}

export function reconcileDownloadedHistory(history, downloadedFiles) {
  const filesByPath = new Map(
    downloadedFiles
      .filter((file) => file?.path)
      .map((file) => [file.path, file])
  );
  const retained = history
    .filter((entry) => entry.status !== "completed" || (entry.path && filesByPath.has(entry.path)))
    .map((entry) => {
      const file = filesByPath.get(entry.path);
      return file
        ? { ...entry, size: file.size, ext: file.ext, mimeType: file.mimeType }
        : entry;
    });
  const knownPaths = new Set(retained.map((entry) => entry.path).filter(Boolean));
  const recovered = downloadedFiles
    .filter((file) => file?.path && !knownPaths.has(file.path))
    .map((file) => ({
      ...file,
      sourceUrl: null,
      status: "completed",
      quality: "best"
    }));

  return [...recovered, ...retained].slice(0, 200);
}
