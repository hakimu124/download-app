export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "Unknown";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec) {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "--";
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "--";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function resolutionLabel(height) {
  if (!height) return "Best available";
  if (height >= 2160) return `${height}p 4K`;
  if (height >= 1440) return `${height}p QHD`;
  if (height >= 1080) return `${height}p Full HD`;
  if (height >= 720) return `${height}p HD`;
  return `${height}p`;
}

/**
 * Derive real, non-faked quality choices from an inspected media object.
 */
export function deriveQualityOptions(media, format, capabilities = { ytdlp: false, ffmpeg: false }) {
  if (!media?.formats?.length) {
    if (format === "audio") {
      return capabilities.ffmpeg
        ? [
            { value: "mp3", label: "MP3" },
            { value: "m4a", label: "M4A" },
            { value: "original", label: "Original Audio" }
          ]
        : [{ value: "original", label: "Original Audio" }];
    }
    return [{ value: "best", label: "Best available" }];
  }

  if (format === "audio") {
    const audioStreams = media.engine === "ytdlp"
      ? media.formats.filter((f) => f.audioOnly || f.hasAudio)
      : media.formats.filter((f) => f.audioOnly);
    if (audioStreams.length === 0) {
      return [{ value: "unavailable", label: "No audio stream available", disabled: true }];
    }
    const hasM4a = audioStreams.some((f) => f.ext === "m4a");
    const hasMp3 = audioStreams.some((f) => f.ext === "mp3");
    const bestAudio = [...audioStreams].sort((a, b) => (b.tbr || 0) - (a.tbr || 0))[0];
    const origExt = (bestAudio?.ext || "audio").toUpperCase();

    if (media.engine === "ytdlp" && capabilities.ffmpeg) {
      return [
        { value: "mp3", label: "MP3 (Converted)" },
        { value: "m4a", label: "M4A (AAC)" },
        { value: "original", label: `Original (${origExt})` }
      ];
    }
    const opts = [];
    if (hasMp3) opts.push({ value: "mp3", label: "MP3" });
    if (hasM4a) opts.push({ value: "m4a", label: "M4A" });
    opts.push({ value: "original", label: `Original (${origExt})` });
    // Deduplicate by value
    return opts.filter((item, idx, arr) => arr.findIndex((o) => o.value === item.value) === idx);
  }

  // Video qualities derived strictly from inspected formats
  let videoStreams = media.formats.filter((f) => !f.audioOnly && (f.hasVideo !== false));
  if (media.engine === "ytdlp" && !capabilities.ffmpeg) {
    videoStreams = videoStreams.filter((f) => f.hasAudio);
  }
  const heights = Array.from(
    new Set(
      videoStreams
        .map((f) => Number(f.height))
        .filter((h) => Number.isFinite(h) && h > 0)
    )
  ).sort((a, b) => b - a);

  if (heights.length === 0) {
    const directVideo = videoStreams[0];
    if (media.engine === "ytdlp" && !capabilities.ffmpeg && !directVideo) {
      return [{ value: "unavailable", label: "No combined video format available", disabled: true }];
    }
    return [
      {
        value: "best",
        label: directVideo?.ext ? `Original (${directVideo.ext.toUpperCase()})` : "Best available"
      }
    ];
  }

  const maxHeight = heights[0];
  const options = [{ value: "best", label: `Best available (${resolutionLabel(maxHeight)})` }];
  for (const h of heights) {
    options.push({ value: `${h}p`, label: resolutionLabel(h) });
  }
  return options;
}

/**
 * Pick the representative stream for metadata preview & size estimation.
 */
export function selectMediaStream(media, format, quality) {
  if (!media?.formats?.length) return null;
  if (format === "audio") {
    const audioStreams = media.engine === "ytdlp"
      ? media.formats.filter((f) => f.audioOnly || f.hasAudio)
      : media.formats.filter((f) => f.audioOnly);
    const pool = audioStreams;
    if (!pool.length) return null;
    const sorted = [...pool].sort((a, b) => (b.tbr || b.filesize || 0) - (a.tbr || a.filesize || 0));
    if (quality === "m4a") {
      return sorted.find((f) => f.ext === "m4a") || sorted[0] || media.formats[0];
    }
    return sorted[0] || media.formats[0];
  }

  const videoPool = media.formats.filter((f) => !f.audioOnly && (f.hasVideo !== false));
  if (!videoPool.length) return media.formats[0];

  const sorted = [...videoPool].sort((a, b) => {
    const hDiff = (b.height || 0) - (a.height || 0);
    if (hDiff !== 0) return hDiff;
    return (b.tbr || b.filesize || 0) - (a.tbr || a.filesize || 0);
  });

  if (!quality || quality === "best") return sorted[0];
  const targetHeight = Number(String(quality).replace("p", ""));
  if (!Number.isFinite(targetHeight)) return sorted[0];

  return (
    sorted.find((f) => f.height === targetHeight) ||
    sorted.find((f) => f.height && f.height <= targetHeight) ||
    sorted[0]
  );
}
