import React from "react";
import { formatBytes, formatDuration, formatSpeed, resolutionLabel } from "../lib/formatters.js";
import { IconClose, IconDownloads, IconLink, IconPaste, IconPause, IconPlay, IconRefresh } from "./Icons.jsx";
import { Logo } from "./Logo.jsx";
import { MediaThumbnail } from "./MediaThumbnail.jsx";

function getSourceLabel(media, url) {
  if (media?.uploader) return media.uploader;
  try {
    const host = new URL(media?.webpageUrl || url).hostname.replace(/^www\./, "");
    const labels = {
      "youtu.be": "YouTube",
      "youtube.com": "YouTube",
      "vimeo.com": "Vimeo",
      "tiktok.com": "TikTok",
      "soundcloud.com": "SoundCloud"
    };
    const matchedHost = Object.keys(labels).find((domain) => host === domain || host.endsWith(`.${domain}`));
    return matchedHost ? labels[matchedHost] : host;
  } catch {
    return "";
  }
}

export function HomePage({
  url,
  onUrlChange,
  onPaste,
  onInspect,
  onDownload,
  onPauseToggle,
  onCancel,
  onRetryActive,
  format,
  onFormatChange,
  quality,
  onQualityChange,
  qualityOptions,
  media,
  selectedStream,
  inspecting,
  activeDownload,
  status,
  statusType
}) {
  const isBusy = inspecting || ["preparing", "downloading", "processing"].includes(activeDownload?.state);

  return (
    <section className="home">
      <div className="hero-copy">
        <h1>
          Paste. Choose Quality.
          <br />
          <span>Download.</span>
        </h1>
        <p>Save authorized video and audio locally on your device.</p>
      </div>

      <div className="download-card">
        <div className="url-row">
          <span className="link-icon"><IconLink /></span>
          <input
            type="url"
            value={url}
            onChange={(e) => onUrlChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isBusy) onDownload();
            }}
            placeholder="Paste video or audio link here..."
            aria-label="Media URL"
            autoComplete="off"
            spellCheck={false}
          />
          {url && (
            <>
              <button
                type="button"
                className="icon-inline"
                title="Inspect media options"
                onClick={() => onInspect(url)}
                disabled={inspecting}
              >
                <IconRefresh />
              </button>
              <button
                type="button"
                className="icon-inline"
                title="Clear link"
                onClick={() => onUrlChange("")}
              >
                <IconClose />
              </button>
            </>
          )}
        </div>

        <div className="action-row">
          <button type="button" className="secondary-button" onClick={onPaste}>
            <IconPaste />
            <span>Paste</span>
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={onDownload}
            disabled={isBusy}
          >
            <IconDownloads />
            <span>
              {inspecting
                ? "Inspecting..."
                : activeDownload?.state === "preparing"
                  ? "Preparing..."
                  : activeDownload?.state === "processing"
                    ? "Processing..."
                    : activeDownload?.state === "downloading"
                      ? "Downloading..."
                      : "Download"}
            </span>
          </button>
        </div>

        <div className="selectors">
          <label>
            <span>Format</span>
            <select value={format} onChange={(e) => onFormatChange(e.target.value)}>
              <option value="video">Video</option>
              <option value="audio">Audio</option>
            </select>
          </label>
          <label>
            <span>Quality</span>
            <select value={quality} onChange={(e) => onQualityChange(e.target.value)}>
              {qualityOptions.map((opt) => (
                <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {status && (
          <div className={`status-banner ${statusType || "info"}`} role="status" aria-live="polite">
            {status}
          </div>
        )}
      </div>

      {media && (
        <article className="media-card">
          <MediaThumbnail src={media.thumbnail} title={media.title} />
          <div className="media-details">
            <h2>{media.title}</h2>
            <p className="media-uploader">{getSourceLabel(media, url)}</p>
            <div className="meta">
              {media.duration ? <span>{formatDuration(media.duration)}</span> : null}
              {format === "video" && selectedStream?.height ? (
                <span>{resolutionLabel(selectedStream.height)}</span>
              ) : null}
              <span>
                {format === "audio" && quality !== "original"
                  ? quality.toUpperCase()
                  : (selectedStream?.ext || "media").toUpperCase()}
              </span>
              {selectedStream?.filesize ? (
                <span>~{formatBytes(selectedStream.filesize)}</span>
              ) : null}
            </div>
          </div>
        </article>
      )}

      {activeDownload && (
        <article className="progress-card" aria-label="Download progress">
          <div className="progress-heading">
            <div className="progress-title-wrap">
              <strong>{activeDownload.title || "Downloading"}</strong>
              <span className={`pill pill-${activeDownload.state}`}>
                {activeDownload.state === "preparing"
                  ? "Preparing download..."
                  : activeDownload.state === "processing"
                    ? "Processing media..."
                    : activeDownload.state === "downloading"
                  ? `Downloading: ${activeDownload.percent ?? 0}%`
                  : activeDownload.state === "paused"
                    ? `Paused: ${activeDownload.percent ?? 0}%`
                    : activeDownload.state === "completed"
                      ? "Completed"
                      : activeDownload.state === "cancelled"
                        ? "Cancelled"
                        : "Failed"}
              </span>
            </div>
          </div>

          <div className="progress-track">
            <div
              className={`progress-fill ${activeDownload.state}`}
              style={{ width: `${activeDownload.percent ?? 0}%` }}
            />
          </div>

          <div className="progress-meta">
            <span>
              {formatBytes(activeDownload.received)}
              {activeDownload.total ? ` / ${formatBytes(activeDownload.total)}` : ""}
            </span>
            <span>
              {activeDownload.state === "downloading"
                ? `Speed: ${formatSpeed(activeDownload.speed)} · ${
                    Number.isFinite(activeDownload.remaining)
                      ? `${formatDuration(activeDownload.remaining)} left`
                      : "--"
                  }`
                : activeDownload.error || ""}
            </span>
          </div>

          <div className="progress-actions">
            {(activeDownload.state === "downloading" || activeDownload.state === "paused") &&
              activeDownload.canPause && (
                <button type="button" className="text-button" onClick={onPauseToggle}>
                  {activeDownload.state === "paused" ? <IconPlay /> : <IconPause />}
                  <span>{activeDownload.state === "paused" ? "Resume" : "Pause"}</span>
                </button>
              )}
            {(["downloading", "processing", "paused"].includes(activeDownload.state)) && (
              <button type="button" className="text-button danger" onClick={onCancel}>
                <IconClose />
                <span>Cancel</span>
              </button>
            )}
            {(activeDownload.state === "failed" || activeDownload.state === "cancelled") && (
              <button type="button" className="text-button" onClick={onRetryActive}>
                <IconRefresh />
                <span>Retry</span>
              </button>
            )}
          </div>
        </article>
      )}

      {!media && !activeDownload && (
        <div className="quick-hints">
          <div className="hint-chip">
            <Logo small showWordmark={false} />
            <div>
              <strong>Local-first & Private</strong>
              <span>No account, no cloud queue. Downloads save directly to your device.</span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
