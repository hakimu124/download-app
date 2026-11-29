import React, { useMemo, useState } from "react";
import { formatBytes, formatDuration } from "../lib/formatters.js";
import {
  IconClose,
  IconCopy,
  IconExternal,
  IconFolder,
  IconInfo,
  IconPause,
  IconPlay,
  IconRefresh,
  IconTrash
} from "./Icons.jsx";
import { Logo } from "./Logo.jsx";
import { MediaThumbnail } from "./MediaThumbnail.jsx";

const FILTERS = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "completed", label: "Completed" },
  { id: "failed", label: "Failed" },
  { id: "cancelled", label: "Cancelled" }
];

export function DownloadsPage({
  history,
  activeDownload,
  onOpenFolder,
  onOpenItem,
  onRevealItem,
  onRetryItem,
  onCopyUrl,
  onPauseToggle,
  onCancelActive,
  onDeleteHistoryItem,
  onDeleteFileAndHistory,
  onClearHistory
}) {
  const [filter, setFilter] = useState("all");
  const [detailItem, setDetailItem] = useState(null);
  const [notice, setNotice] = useState("");

  const combined = useMemo(() => {
    const list = [];
    if (activeDownload && (activeDownload.state === "downloading" || activeDownload.state === "paused")) {
      list.push({
        id: activeDownload.id,
        title: activeDownload.title,
        thumbnail: activeDownload.thumbnail,
        sourceUrl: activeDownload.sourceUrl,
        format: activeDownload.format,
        quality: activeDownload.quality,
        status: activeDownload.state === "paused" ? "paused" : "active",
        percent: activeDownload.percent ?? 0,
        received: activeDownload.received,
        total: activeDownload.total,
        speed: activeDownload.speed,
        remaining: activeDownload.remaining,
        canPause: activeDownload.canPause,
        date: new Date().toISOString(),
        isLive: true
      });
    }
    for (const item of history) {
      if (list.some((x) => x.id === item.id)) continue;
      list.push(item);
    }
    return list;
  }, [history, activeDownload]);

  const counts = useMemo(() => {
    const map = { all: combined.length, active: 0, completed: 0, failed: 0, cancelled: 0 };
    for (const item of combined) {
      if (item.status === "active" || item.status === "paused") map.active++;
      else if (map[item.status] !== undefined) map[item.status]++;
    }
    return map;
  }, [combined]);

  const filtered = useMemo(() => {
    if (filter === "all") return combined;
    if (filter === "active") return combined.filter((i) => i.status === "active" || i.status === "paused");
    return combined.filter((i) => i.status === filter);
  }, [combined, filter]);

  async function handleCopy(url) {
    await onCopyUrl(url);
    setNotice("Download URL copied to clipboard.");
    setTimeout(() => setNotice(""), 2400);
  }

  async function handleOpenItem(item) {
    try {
      await onOpenItem(item);
    } catch (err) {
      setNotice(err?.message || "Could not open the downloaded file.");
    }
  }

  async function handleRevealItem(item) {
    try {
      await onRevealItem(item);
    } catch (err) {
      setNotice(err?.message || "Could not share the downloaded file.");
    }
  }

  return (
    <section className="page-section">
      <div className="section-heading">
        <div>
          <p>Library</p>
          <h1>Downloads</h1>
        </div>
        <div className="heading-actions">
          <button type="button" className="secondary-button compact" onClick={onOpenFolder}>
            <IconFolder />
            <span>Open folder</span>
          </button>
          {history.length > 0 && (
            <button type="button" className="secondary-button compact" onClick={onClearHistory}>
              <IconTrash />
              <span>Clear history</span>
            </button>
          )}
        </div>
      </div>

      <div className="filter-tabs" role="tablist" aria-label="Download status filters">
        {FILTERS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={filter === tab.id}
            className={`filter-tab ${filter === tab.id ? "active" : ""}`}
            onClick={() => setFilter(tab.id)}
          >
            <span>{tab.label}</span>
            <span className="tab-count">{counts[tab.id]}</span>
          </button>
        ))}
      </div>

      {notice && <div className="status-banner success">{notice}</div>}

      {filtered.length === 0 ? (
        <div className="empty-state">
          <Logo small showWordmark={false} />
          <h2>{filter === "all" ? "No downloads yet" : `No ${filter} downloads`}</h2>
          <p>Authorized media you download will appear here.</p>
        </div>
      ) : (
        <div className="history-list">
          {filtered.map((item) => (
            <article className="history-row" key={item.id}>
              <MediaThumbnail src={item.thumbnail} title={item.title} className="history-thumbnail" />
              <div className={`status-dot ${item.status}`} />
              <div className="history-main">
                <h3>{item.title}</h3>
                <p>
                  <span>{item.format?.toUpperCase()}</span>
                  {item.quality ? <span> · {item.quality}</span> : null}
                  {item.size ? <span> · {formatBytes(item.size)}</span> : null}
                  <span> · {item.status}</span>
                  <span> · {new Date(item.date).toLocaleDateString()}</span>
                </p>
                {item.isLive && (
                  <div className="inline-progress">
                    <div className="progress-track small">
                      <div className="progress-fill downloading" style={{ width: `${item.percent}%` }} />
                    </div>
                    <span>
                      {item.percent}% · {item.remaining ? `${formatDuration(item.remaining)} left` : ""}
                    </span>
                  </div>
                )}
                {item.error && item.status === "failed" && (
                  <p className="history-error">{item.error}</p>
                )}
              </div>

              <div className="history-actions">
                {item.isLive ? (
                  <>
                    {item.canPause && (
                      <button
                        type="button"
                        className="icon-button small"
                        title={item.status === "paused" ? "Resume" : "Pause"}
                        onClick={onPauseToggle}
                      >
                        {item.status === "paused" ? <IconPlay /> : <IconPause />}
                      </button>
                    )}
                    <button type="button" className="icon-button small danger" title="Cancel" onClick={onCancelActive}>
                      <IconClose />
                    </button>
                  </>
                ) : (
                  <>
                    {item.status === "completed" && item.path && (
                      <>
                        <button type="button" className="text-button" onClick={() => handleOpenItem(item)}>
                          Open
                        </button>
                        <button
                          type="button"
                          className="icon-button small"
                          title="Show in folder / Share"
                          onClick={() => handleRevealItem(item)}
                        >
                          <IconExternal />
                        </button>
                      </>
                    )}
                    {(item.status === "failed" || item.status === "cancelled") && (
                      <button type="button" className="text-button" onClick={() => onRetryItem(item)}>
                        <IconRefresh />
                        <span>Retry</span>
                      </button>
                    )}
                    {item.sourceUrl && (
                      <button
                        type="button"
                        className="icon-button small"
                        title="Copy URL"
                        onClick={() => handleCopy(item.sourceUrl)}
                      >
                        <IconCopy />
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-button small"
                      title="View details"
                      onClick={() => setDetailItem(item)}
                    >
                      <IconInfo />
                    </button>
                    <button
                      type="button"
                      className="icon-button small"
                      title="Remove from history"
                      onClick={() => onDeleteHistoryItem(item.id)}
                    >
                      <IconClose />
                    </button>
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {detailItem && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Download details">
          <div className="modal-card">
            <div className="modal-header">
              <h2>Download Details</h2>
              <button type="button" className="icon-button small" onClick={() => setDetailItem(null)}>
                <IconClose />
              </button>
            </div>
            <dl className="detail-grid">
              <dt>Title</dt>
              <dd>{detailItem.title}</dd>
              <dt>Status</dt>
              <dd>{detailItem.status}</dd>
              <dt>Format & Quality</dt>
              <dd>{detailItem.format?.toUpperCase()} · {detailItem.quality || "best"}</dd>
              <dt>File Size</dt>
              <dd>{detailItem.size ? formatBytes(detailItem.size) : "Unknown"}</dd>
              <dt>Date</dt>
              <dd>{new Date(detailItem.date).toLocaleString()}</dd>
              <dt>Source URL</dt>
              <dd className="mono-break">{detailItem.sourceUrl || detailItem.url}</dd>
              {detailItem.path && (
                <>
                  <dt>Saved Location</dt>
                  <dd className="mono-break">{detailItem.path}</dd>
                </>
              )}
              {detailItem.error && (
                <>
                  <dt>Error</dt>
                  <dd className="error-text">{detailItem.error}</dd>
                </>
              )}
            </dl>
            <div className="modal-footer">
              {detailItem.path && detailItem.status === "completed" && (
                <button
                  type="button"
                  className="secondary-button compact danger-outline"
                  onClick={async () => {
                    try {
                      await onDeleteFileAndHistory(detailItem);
                      setDetailItem(null);
                      setNotice("Downloaded file deleted.");
                    } catch (err) {
                      setNotice(err?.message || "Could not delete the downloaded file.");
                    }
                  }}
                >
                  <IconTrash />
                  <span>Delete file from disk</span>
                </button>
              )}
              <button type="button" className="primary-button compact" onClick={() => setDetailItem(null)}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
