import { Capacitor, registerPlugin } from "@capacitor/core";
import { Clipboard } from "@capacitor/clipboard";
import { validateMediaUrl } from "./urlValidator.js";

const GitaruNative = registerPlugin("GitaruNative");

export function getPlatformKind() {
  if (typeof window !== "undefined" && window.gitaru?.desktop) return "desktop";
  if (Capacitor.isNativePlatform()) return "android";
  return "web";
}

export async function getAppInfo() {
  const kind = getPlatformKind();
  if (kind === "desktop") {
    return await window.gitaru.getAppInfo();
  }
  if (kind === "android") {
    try {
      const info = await GitaruNative.getCapabilities();
      return {
        version: info.version || "1.0.0",
        platform: "android",
        defaultFolder: info.defaultFolder || "Downloads/Gitaru",
        capabilities: { ytdlp: true, ffmpeg: true, nativeAndroid: true }
      };
    } catch {
      return {
        version: "1.0.0",
        platform: "android",
        defaultFolder: "Downloads/Gitaru",
        capabilities: { ytdlp: true, ffmpeg: true, nativeAndroid: true }
      };
    }
  }
  return {
    version: "1.0.0",
    platform: "web",
    defaultFolder: "Browser Downloads",
    capabilities: { ytdlp: false, ffmpeg: false }
  };
}

export async function readClipboardText() {
  const kind = getPlatformKind();
  if (kind === "android") {
    const res = await Clipboard.read();
    return (res?.value || "").trim();
  }
  if (navigator.clipboard?.readText) {
    const text = await navigator.clipboard.readText();
    return (text || "").trim();
  }
  throw new Error("Clipboard access is unavailable. Paste directly into the input box.");
}

export async function writeClipboardText(text) {
  const kind = getPlatformKind();
  if (kind === "android") {
    await Clipboard.write({ string: text });
    return;
  }
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
  }
}

export async function inspectMediaUrl(rawUrl) {
  const check = validateMediaUrl(rawUrl);
  if (!check.valid) throw new Error(check.reason);

  const kind = getPlatformKind();
  if (kind === "desktop") {
    return await window.gitaru.inspectMedia(check.url);
  }
  if (kind === "android") {
    return await GitaruNative.inspectMedia({ url: check.url });
  }

  // Browser inspection is limited by CORS, so recognize known direct media links locally.
  const parsed = new URL(check.url);
  const name = decodeURIComponent(parsed.pathname.split("/").pop() || "Gitaru media");
  const requestedExt = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  const audioExts = new Set(["mp3", "m4a", "aac", "ogg", "opus", "wav", "flac", "weba"]);
  const videoExts = new Set(["mp4", "m4v", "mkv", "webm", "mov", "avi", "flv", "ts"]);
  const ext = requestedExt || "mp4";
  const isAudio = audioExts.has(requestedExt);
  const isVideo = videoExts.has(requestedExt);

  if (isAudio || isVideo) {
    return {
      title: name.replace(/\.[^.]+$/, "") || "Gitaru media",
      thumbnail: null,
      duration: null,
      webpageUrl: check.url,
      engine: "direct",
      supportsResume: true,
      formats: [{
        id: "direct",
        url: check.url,
        ext,
        height: null,
        filesize: null,
        audioOnly: isAudio,
        hasAudio: true,
        hasVideo: isVideo
      }]
    };
  }

  if (import.meta.env.DEV) {
    const response = await fetch("/__gitaru/inspect-media", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: check.url })
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result?.error || "Could not inspect this media link.");
    }
    return result;
  }

  throw new Error("Media-page inspection requires the local development server or installed Windows/Android app. Browser preview supports direct media-file links only.");
}

export async function startPlatformDownload(payload) {
  const kind = getPlatformKind();
  if (kind === "desktop") {
    return await window.gitaru.startDownload(payload);
  }
  if (kind === "android") {
    return await GitaruNative.startDownload(payload);
  }
  throw new Error("Verified downloads are available in the installed Windows or Android app, not browser preview.");
}

export async function pausePlatformDownload(id) {
  const kind = getPlatformKind();
  if (kind === "desktop") return await window.gitaru.pauseDownload(id);
  if (kind === "android") return await GitaruNative.pauseDownload({ id });
  return false;
}

export async function cancelPlatformDownload(id) {
  const kind = getPlatformKind();
  if (kind === "desktop") return await window.gitaru.cancelDownload(id);
  if (kind === "android") return await GitaruNative.cancelDownload({ id });
  return false;
}

export async function selectDownloadFolder() {
  const kind = getPlatformKind();
  if (kind === "desktop") return await window.gitaru.selectFolder();
  return null;
}

export async function openDownloadsFolder(folder) {
  const kind = getPlatformKind();
  if (kind === "desktop") return await window.gitaru.openFolder(folder || "");
  if (kind === "android") return await GitaruNative.openDownloadsFolder();
  return null;
}

export async function openDownloadedItem(item) {
  const kind = getPlatformKind();
  if (kind === "desktop") {
    if (item?.path) return await window.gitaru.openPath(item.path);
  } else if (kind === "android") {
    if (item?.path) return await GitaruNative.openFile({ uri: item.path, mimeType: item.mimeType || "" });
  }
  return null;
}

export async function revealDownloadedItem(item) {
  const kind = getPlatformKind();
  if (kind === "desktop" && item?.path) {
    return await window.gitaru.showItem(item.path);
  }
  if (kind === "android" && item?.path) {
    return await GitaruNative.shareFile({
      uri: item.path,
      title: item.title || "Gitaru media",
      mimeType: item.mimeType || "*/*"
    });
  }
  return false;
}

export async function listDownloadedFiles() {
  if (getPlatformKind() !== "android") return [];
  const result = await GitaruNative.listDownloads();
  if (result?.supported === false) return null;
  return Array.isArray(result?.files) ? result.files : [];
}

export async function deleteDownloadedFile(item) {
  const kind = getPlatformKind();
  if (kind === "desktop" && item?.path) {
    return await window.gitaru.deleteFile(item.path);
  }
  if (kind === "android" && item?.path) {
    return await GitaruNative.deleteFile({ uri: item.path });
  }
  return { deleted: false };
}

export function subscribeProgress(callback) {
  const kind = getPlatformKind();
  if (kind === "desktop") {
    return window.gitaru.onProgress(callback);
  }
  if (kind === "android") {
    let handlePromise = GitaruNative.addListener("downloadProgress", callback);
    return () => {
      handlePromise.then((h) => h.remove()).catch(() => {});
    };
  }
  return () => {};
}

export async function consumePendingSharedUrl(onShare) {
  if (getPlatformKind() !== "android") return () => {};
  try {
    const res = await GitaruNative.getPendingSharedUrl();
    if (res?.url) onShare(res.url);
  } catch {
    // ignore
  }
  const handlePromise = GitaruNative.addListener("sharedUrlReceived", (data) => {
    if (data?.url) onShare(data.url);
  });
  return () => {
    handlePromise.then((h) => h.remove()).catch(() => {});
  };
}
