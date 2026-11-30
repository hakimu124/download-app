import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DownloadsPage } from "./components/DownloadsPage.jsx";
import { HomePage } from "./components/HomePage.jsx";
import { IconDownloads, IconHome, IconMoon, IconSettings, IconSun } from "./components/Icons.jsx";
import { Logo } from "./components/Logo.jsx";
import { SettingsPage } from "./components/SettingsPage.jsx";
import {
  cancelPlatformDownload,
  consumePendingSharedUrl,
  deleteDownloadedFile,
  getAppInfo,
  inspectMediaUrl,
  listDownloadedFiles,
  openDownloadedItem,
  openDownloadsFolder,
  pausePlatformDownload,
  readClipboardText,
  revealDownloadedItem,
  selectDownloadFolder,
  startPlatformDownload,
  subscribeProgress,
  writeClipboardText
} from "./lib/bridge.js";
import { deriveQualityOptions, selectMediaStream } from "./lib/formatters.js";
import {
  findDuplicateDownload,
  loadHistory,
  loadSettings,
  reconcileDownloadedHistory,
  saveHistory,
  saveSettings
} from "./lib/storage.js";
import { validateMediaUrl } from "./lib/urlValidator.js";

function mimeTypeForMedia(format, ext) {
  const normalized = String(ext || "").toLowerCase();
  const known = {
    mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm",
    mkv: "video/x-matroska", avi: "video/x-msvideo", ts: "video/mp2t",
    mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg",
    opus: "audio/ogg", wav: "audio/wav", flac: "audio/flac", weba: "audio/webm"
  };
  if (format === "audio" && normalized === "webm") return "audio/webm";
  return known[normalized] || (format === "audio" ? "audio/*" : "video/*");
}

export function App() {
  const [url, setUrl] = useState("");
  const [format, setFormat] = useState("video");
  const [quality, setQuality] = useState("best");
  const [media, setMedia] = useState(null);
  const [inspecting, setInspecting] = useState(false);
  const [activeDownload, setActiveDownload] = useState(null);
  const [status, setStatus] = useState("");
  const [statusType, setStatusType] = useState("info");
  const [page, setPage] = useState("home");
  const [settings, setSettings] = useState(() => loadSettings());
  const [history, setHistory] = useState(() => loadHistory());
  const [appInfo, setAppInfo] = useState({
    version: "1.0.0",
    platform: "web",
    defaultFolder: "",
    capabilities: { ytdlp: false, ffmpeg: false }
  });

  const duplicateBypassRef = useRef("");
  const lastInspectedUrlRef = useRef("");
  const activePayloadRef = useRef(null);
  const inspectSequenceRef = useRef(0);
  const inspectInFlightRef = useRef(null);
  const pasteInFlightRef = useRef(false);
  const downloadInFlightRef = useRef(false);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", settings.theme === "dark" ? "#0b0d10" : "#f3f4f6");
  }, [settings.theme]);

  useEffect(() => {
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    saveHistory(history);
  }, [history]);

  useEffect(() => {
    getAppInfo().then(setAppInfo).catch((err) => {
      setStatus(err?.message || "Could not read application capabilities.");
      setStatusType("error");
    });
  }, []);

  useEffect(() => {
    if (appInfo.platform !== "android") return undefined;
    let active = true;
    listDownloadedFiles()
      .then((files) => {
        if (active && Array.isArray(files)) {
          setHistory((previous) => reconcileDownloadedHistory(previous, files));
        }
      })
      .catch((err) => {
        if (!active) return;
        setStatus(err?.message || "Could not check downloaded files on this device.");
        setStatusType("error");
      });
    return () => {
      active = false;
    };
  }, [appInfo.platform]);

  useEffect(() => {
    return subscribeProgress((data) => {
      setActiveDownload((prev) => {
        if (!prev || (data.id && prev.id !== data.id)) return prev;
        return {
          ...prev,
          received: data.received ?? prev.received,
          total: data.total || prev.total,
          percent: data.percent ?? prev.percent,
          speed: data.speed ?? prev.speed,
          remaining: data.remaining ?? prev.remaining,
          canPause: data.canPause ?? prev.canPause,
          resumePath: data.partPath || prev.resumePath,
          state: data.state === "paused"
            ? "paused"
            : data.state === "completed"
              ? "completed"
              : data.state === "processing"
                ? "processing"
                : prev.state === "paused"
                  ? "paused"
                  : "downloading"
        };
      });
    });
  }, []);

  const runInspect = useCallback(async (targetUrl) => {
    const trimmed = String(targetUrl || "").trim();
    const check = validateMediaUrl(trimmed);
    if (!check.valid) {
      setStatus(check.reason);
      setStatusType("error");
      return null;
    }

    const currentRequest = inspectInFlightRef.current;
    if (currentRequest?.url === check.url && currentRequest.sequence === inspectSequenceRef.current) {
      return currentRequest.promise;
    }

    const sequence = ++inspectSequenceRef.current;
    setInspecting(true);
    setStatus("Fetching media information...");
    setStatusType("info");
    const promise = (async () => {
      try {
        const info = await inspectMediaUrl(check.url);
        if (sequence !== inspectSequenceRef.current) return null;
        lastInspectedUrlRef.current = check.url;
        setMedia(info);
        setStatus("");
        return info;
      } catch (err) {
        if (sequence !== inspectSequenceRef.current) return null;
        setMedia(null);
        setStatus(err?.message || "Could not inspect this media link.");
        setStatusType("error");
        return null;
      } finally {
        if (sequence === inspectSequenceRef.current) setInspecting(false);
        if (inspectInFlightRef.current?.sequence === sequence) inspectInFlightRef.current = null;
      }
    })();
    inspectInFlightRef.current = { url: check.url, sequence, promise };
    return promise;
  }, []);

  useEffect(() => {
    let cleanup = () => {};
    consumePendingSharedUrl((shared) => {
      setPage("home");
      setUrl(shared);
      runInspect(shared);
    }).then((fn) => {
      if (typeof fn === "function") cleanup = fn;
    });
    return () => cleanup();
  }, [runInspect]);

  const qualityOptions = useMemo(
    () => deriveQualityOptions(media, format, appInfo.capabilities),
    [media, format, appInfo.capabilities]
  );

  useEffect(() => {
    if (!qualityOptions.some((q) => q.value === quality)) {
      setQuality(qualityOptions[0]?.value || "best");
    }
  }, [qualityOptions, quality]);

  const selectedStream = useMemo(
    () => selectMediaStream(media, format, quality),
    [media, format, quality]
  );

  function handleUrlChange(nextUrl) {
    if (String(nextUrl || "").trim() !== url.trim()) {
      inspectSequenceRef.current += 1;
      setInspecting(false);
      setStatus("");
    }
    setUrl(nextUrl);
    duplicateBypassRef.current = "";
    if (!nextUrl.trim() || nextUrl.trim() !== lastInspectedUrlRef.current) {
      setMedia(null);
      lastInspectedUrlRef.current = "";
    }
    if (!nextUrl.trim()) {
      setStatus("");
    }
  }

  useEffect(() => {
    if (!settings.autoInspect) return undefined;
    const trimmed = url.trim();
    if (!trimmed || trimmed === lastInspectedUrlRef.current) return undefined;
    const check = validateMediaUrl(trimmed);
    if (!check.valid) return undefined;

    const timer = setTimeout(() => {
      runInspect(trimmed);
    }, 550);
    return () => clearTimeout(timer);
  }, [url, settings.autoInspect, runInspect]);

  async function handlePaste() {
    if (pasteInFlightRef.current) return;
    pasteInFlightRef.current = true;
    try {
      const text = await readClipboardText();
      if (!text) {
        setStatus("Clipboard is empty.");
        setStatusType("error");
        return;
      }
      const check = validateMediaUrl(text);
      if (!check.valid) {
        setStatus(`Clipboard does not contain a valid media link: ${check.reason}`);
        setStatusType("error");
        return;
      }
      handleUrlChange(check.url);
      await runInspect(check.url);
    } catch (err) {
      setStatus(err?.message || "Could not read clipboard.");
      setStatusType("error");
    } finally {
      pasteInFlightRef.current = false;
    }
  }

  async function executeDownload(overridePayload = null) {
    if (downloadInFlightRef.current) return;
    downloadInFlightRef.current = true;
    try {
      await executeDownloadTask(overridePayload);
    } finally {
      downloadInFlightRef.current = false;
    }
  }

  async function executeDownloadTask(overridePayload = null) {
    let currentMedia = overridePayload?.media || media;
    const sourceUrl = overridePayload?.sourceUrl || url.trim();
    const chosenFormat = overridePayload?.format || format;
    const chosenQuality = overridePayload?.quality || quality;

    const check = validateMediaUrl(sourceUrl);
    if (!check.valid) {
      setStatus(check.reason);
      setStatusType("error");
      return;
    }
    setStatus("Validating media URL...");
    setStatusType("info");

    if (!currentMedia) {
      currentMedia = await runInspect(check.url);
      if (!currentMedia) return;
    }
    setStatus("Preparing download...");
    setStatusType("info");

    const dedupeSig = `${check.url}::${chosenFormat}::${chosenQuality}`;
    if (settings.preventDuplicates && duplicateBypassRef.current !== dedupeSig && !overridePayload?.resumePath) {
      const existing = findDuplicateDownload(history, check.url, chosenFormat, chosenQuality);
      if (existing) {
        duplicateBypassRef.current = dedupeSig;
        setStatus("You already downloaded this media in the same format. Click Download again to save another copy.");
        setStatusType("info");
        return;
      }
    }
    duplicateBypassRef.current = "";

    const effectiveOptions = deriveQualityOptions(currentMedia, chosenFormat, appInfo.capabilities);
    const effectiveQuality = effectiveOptions.some((o) => o.value === chosenQuality)
      ? chosenQuality
      : effectiveOptions[0]?.value || "best";
    if (effectiveQuality === "unavailable") {
      setStatus("The selected source does not provide a downloadable stream for this format.");
      setStatusType("error");
      return;
    }
    const stream = selectMediaStream(currentMedia, chosenFormat, effectiveQuality);
    if (!stream?.url && currentMedia.engine !== "ytdlp") {
      setStatus("No downloadable stream found for the chosen format.");
      setStatusType("error");
      return;
    }

    const id = overridePayload?.id || crypto.randomUUID();
    const title = currentMedia.title || "Gitaru download";
    const ext =
      chosenFormat === "audio"
        ? effectiveQuality === "mp3"
          ? "mp3"
          : effectiveQuality === "m4a"
            ? "m4a"
            : stream?.ext || "m4a"
        : stream?.ext || "mp4";

    const payload = {
      id,
      title,
      url: stream?.url || check.url,
      sourceUrl: check.url,
      engine: currentMedia.engine || "direct",
      format: chosenFormat,
      quality: effectiveQuality,
      ext,
      expectedSize: stream?.filesize || null,
      folder: settings.folder || null,
      notify: settings.notifications,
      resumePath: overridePayload?.resumePath || null
    };
    activePayloadRef.current = { ...payload, media: currentMedia };

    setActiveDownload({
      id,
      title,
      thumbnail: currentMedia.thumbnail || null,
      sourceUrl: check.url,
      format: chosenFormat,
      quality: effectiveQuality,
      received: overridePayload?.received || 0,
      total: stream?.filesize || 0,
      percent: overridePayload?.percent || 0,
      speed: 0,
      remaining: null,
      canPause: currentMedia.engine === "direct" && currentMedia.supportsResume !== false,
      resumePath: overridePayload?.resumePath || null,
      state: "preparing",
      error: null
    });
    const downloadPromise = startPlatformDownload(payload);
    setActiveDownload((prev) =>
      prev && prev.id === id ? { ...prev, state: "downloading" } : prev
    );
    setStatus("");

    try {
      const result = await downloadPromise;
      if (result?.paused) {
        setActiveDownload((prev) =>
          prev && prev.id === id
            ? { ...prev, state: "paused", speed: 0, resumePath: result.resumePath, received: result.received }
            : prev
        );
        return;
      }
      const verifiedSize = Number(result?.size);
      if (!result?.path || !Number.isFinite(verifiedSize) || verifiedSize <= 0) {
        throw new Error("The download did not produce a verified local media file.");
      }

      setActiveDownload((prev) =>
        prev && prev.id === id ? { ...prev, state: "completed", percent: 100, speed: 0, remaining: 0 } : prev
      );
      setStatus("Download complete.");
      setStatusType("success");
      setHistory((prev) => [
        {
          id,
          title,
          thumbnail: currentMedia.thumbnail || null,
          uploader: currentMedia.uploader || null,
          url: payload.url,
          sourceUrl: check.url,
          status: "completed",
          path: result?.path || "",
          mimeType: result?.mimeType || mimeTypeForMedia(chosenFormat, result?.ext || ext),
          date: new Date().toISOString(),
          format: chosenFormat,
          ext: result?.ext || ext,
          quality: effectiveQuality,
          size: verifiedSize
        },
        ...prev.filter((item) => item.id !== id)
      ]);
    } catch (err) {
      const msg = err?.message || "Download failed.";
      const isCancelled = msg.toLowerCase().includes("cancel");
      const finalState = isCancelled ? "cancelled" : "failed";
      setActiveDownload((prev) =>
        prev && prev.id === id ? { ...prev, state: finalState, speed: 0, error: isCancelled ? null : msg } : prev
      );
      setStatus(msg);
      setStatusType(isCancelled ? "info" : "error");
      setHistory((prev) => [
        {
          id,
          title,
          thumbnail: currentMedia.thumbnail || null,
          uploader: currentMedia.uploader || null,
          url: payload.url,
          sourceUrl: check.url,
          status: finalState,
          path: null,
          date: new Date().toISOString(),
          format: chosenFormat,
          quality: effectiveQuality,
          size: stream?.filesize || null,
          error: isCancelled ? null : msg
        },
        ...prev.filter((item) => item.id !== id)
      ]);
    }
  }

  async function handlePauseToggle() {
    if (!activeDownload) return;
    if (activeDownload.state === "downloading") {
      await pausePlatformDownload(activeDownload.id);
    } else if (activeDownload.state === "paused" && activePayloadRef.current) {
      await executeDownload({
        ...activePayloadRef.current,
        id: activeDownload.id,
        resumePath: activeDownload.resumePath,
        received: activeDownload.received,
        percent: activeDownload.percent
      });
    }
  }

  async function handleCancel() {
    if (!activeDownload) return;
    const targetId = activeDownload.id;
    await cancelPlatformDownload(targetId);
    if (activeDownload.state === "paused") {
      setActiveDownload((prev) => (prev ? { ...prev, state: "cancelled", speed: 0 } : null));
      setStatus("Download cancelled.");
      setStatusType("info");
    }
  }

  async function handleRetryItem(item) {
    setPage("home");
    setUrl(item.sourceUrl || item.url);
    setFormat(item.format || "video");
    if (item.quality) setQuality(item.quality);
    const inspected = await runInspect(item.sourceUrl || item.url);
    if (inspected) {
      await executeDownload({
        media: inspected,
        sourceUrl: item.sourceUrl || item.url,
        format: item.format || "video",
        quality: item.quality || "best"
      });
    }
  }

  async function handleDeleteFileAndHistory(item) {
    const result = await deleteDownloadedFile(item);
    if (!result?.deleted) throw new Error("Could not delete the downloaded file.");
    setHistory((prev) => prev.filter((entry) => entry.id !== item.id));
  }

  async function handleChooseFolder() {
    const folder = await selectDownloadFolder();
    if (folder) setSettings((prev) => ({ ...prev, folder }));
  }

  const activeCount = activeDownload && ["preparing", "downloading", "processing", "paused"].includes(activeDownload.state) ? 1 : 0;

  return (
    <div className="app-shell">
      <header className="topbar">
        <Logo />
        <button
          type="button"
          className="icon-button"
          title={settings.theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          aria-label="Toggle theme"
          onClick={() =>
            setSettings((prev) => ({ ...prev, theme: prev.theme === "dark" ? "light" : "dark" }))
          }
        >
          {settings.theme === "dark" ? <IconSun /> : <IconMoon />}
        </button>
      </header>

      <main>
        {page === "home" && (
          <HomePage
            url={url}
            onUrlChange={handleUrlChange}
            onPaste={handlePaste}
            onInspect={runInspect}
            onDownload={() => executeDownload()}
            onPauseToggle={handlePauseToggle}
            onCancel={handleCancel}
            onRetryActive={() => activePayloadRef.current && executeDownload(activePayloadRef.current)}
            format={format}
            onFormatChange={setFormat}
            quality={quality}
            onQualityChange={setQuality}
            qualityOptions={qualityOptions}
            media={media}
            selectedStream={selectedStream}
            inspecting={inspecting}
            activeDownload={activeDownload}
            status={status}
            statusType={statusType}
          />
        )}

        {page === "downloads" && (
          <DownloadsPage
            history={history}
            activeDownload={activeDownload}
            onOpenFolder={() => openDownloadsFolder(settings.folder)}
            onOpenItem={openDownloadedItem}
            onRevealItem={revealDownloadedItem}
            onRetryItem={handleRetryItem}
            onCopyUrl={writeClipboardText}
            onPauseToggle={handlePauseToggle}
            onCancelActive={handleCancel}
            onDeleteHistoryItem={(id) => setHistory((prev) => prev.filter((entry) => entry.id !== id))}
            onDeleteFileAndHistory={handleDeleteFileAndHistory}
            onClearHistory={() => setHistory([])}
          />
        )}

        {page === "settings" && (
          <SettingsPage
            settings={settings}
            onUpdateSettings={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
            appInfo={appInfo}
            onChooseFolder={handleChooseFolder}
            onOpenFolder={() => openDownloadsFolder(settings.folder)}
          />
        )}
      </main>

      <nav className="bottom-nav" aria-label="Main navigation">
        <button type="button" className={page === "home" ? "active" : ""} onClick={() => setPage("home")}>
          <IconHome />
          <span>Home</span>
        </button>
        <button
          type="button"
          className={page === "downloads" ? "active" : ""}
          onClick={() => setPage("downloads")}
        >
          <span className="nav-icon-wrap">
            <IconDownloads />
            {activeCount > 0 && <i className="nav-badge">{activeCount}</i>}
          </span>
          <span>Downloads</span>
        </button>
        <button
          type="button"
          className={page === "settings" ? "active" : ""}
          onClick={() => setPage("settings")}
        >
          <IconSettings />
          <span>Settings</span>
        </button>
      </nav>
    </div>
  );
}
