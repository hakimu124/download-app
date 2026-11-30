const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const https = require("node:https");
const { spawn, execFile } = require("node:child_process");
const crypto = require("node:crypto");
const net = require("node:net");
const { Transform, pipeline } = require("node:stream");

const MEDIA_EXTENSIONS = new Set([
  "mp4", "m4v", "mkv", "webm", "mov", "avi", "flv", "ts",
  "mp3", "m4a", "aac", "ogg", "opus", "wav", "flac", "weba"
]);

function isPrivateOrLoopbackHost(hostname) {
  const host = (hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".local") || host === "0.0.0.0") return true;
  if (host === "::1" || host.startsWith("fe80:") || host.startsWith("fc00:") || host.startsWith("fd00:")) {
    return true;
  }
  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const parts = host.split(".").map(Number);
    if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  }
  return false;
}

function validateUrl(raw, options = {}) {
  const allowLocalhost = Boolean(options.allowLocalhost);
  if (typeof raw !== "string" || !raw.trim()) {
    return { valid: false, reason: "Paste a media link first." };
  }
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return { valid: false, reason: "Enter a valid http:// or https:// URL." };
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    return { valid: false, reason: "Only http:// and https:// URLs are supported." };
  }
  if (!allowLocalhost && isPrivateOrLoopbackHost(parsed.hostname)) {
    return { valid: false, reason: "Local and private network addresses are blocked for security." };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: "URLs containing embedded credentials are not supported." };
  }
  return { valid: true, url: parsed.href };
}

function sanitizeFilename(rawTitle, fallback = "gitaru-download") {
  const cleaned = String(rawTitle || fallback)
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^\.+|\.+$/g, "")
    .trim()
    .slice(0, 160);
  return cleaned || fallback;
}

function resolveUniquePath(folder, baseTitle, ext) {
  const safeBase = sanitizeFilename(baseTitle);
  const safeExt = String(ext || "bin").replace(/[^a-zA-Z0-9]/g, "").toLowerCase() || "bin";
  const resolvedFolder = path.resolve(folder);
  let candidate = path.join(resolvedFolder, `${safeBase}.${safeExt}`);
  let counter = 1;
  while (fs.existsSync(candidate) || fs.existsSync(`${candidate}.part`)) {
    candidate = path.join(resolvedFolder, `${safeBase} (${counter++}).${safeExt}`);
  }
  if (!candidate.startsWith(resolvedFolder + path.sep) && candidate !== resolvedFolder) {
    throw new Error("Unsafe destination file path.");
  }
  return candidate;
}

function mediaKindForExtension(ext) {
  const normalized = String(ext || "").toLowerCase();
  if (["mp3", "m4a", "aac", "ogg", "opus", "wav", "flac", "weba"].includes(normalized)) return "audio";
  if (["mp4", "m4v", "mkv", "webm", "mov", "avi", "flv", "ts"].includes(normalized)) return "video";
  return null;
}

function mediaExtensionFromMime(contentType) {
  const type = String(contentType || "").toLowerCase().split(";")[0].trim();
  const extensions = {
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/x-matroska": "mkv",
    "video/quicktime": "mov",
    "video/x-msvideo": "avi",
    "video/mpeg": "mpeg",
    "video/mp2t": "ts",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "audio/aac": "aac",
    "audio/ogg": "ogg",
    "audio/opus": "opus",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/flac": "flac",
    "audio/webm": "weba"
  };
  return extensions[type] || null;
}

function validateMediaPrefix(buffer, contentType, expectedFormat, preferredExt) {
  const type = String(contentType || "").toLowerCase().split(";")[0].trim();
  if (/^(text\/|application\/(json|xml|javascript|xhtml))/.test(type)) {
    throw new Error("The source returned a webpage or metadata response, not a media file.");
  }
  if (buffer.length < 12) {
    throw new Error("The source ended before a complete media header was received.");
  }

  const ascii = buffer.toString("ascii", 0, Math.min(buffer.length, 16));
  let detected;
  if (buffer.length >= 8 && ascii.startsWith("ID3")) {
    detected = { kind: "audio", ext: "mp3" };
  } else if (ascii.startsWith("fLaC")) {
    detected = { kind: "audio", ext: "flac" };
  } else if (ascii.startsWith("OggS")) {
    detected = { kind: "audio", ext: preferredExt === "opus" ? "opus" : "ogg" };
  } else if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WAVE") {
    detected = { kind: "audio", ext: "wav" };
  } else if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "AVI ") {
    detected = { kind: "video", ext: "avi" };
  } else if (ascii.startsWith("FLV")) {
    detected = { kind: "video", ext: "flv" };
  } else if (buffer.length >= 8 && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    detected = {
      kind: "video",
      ext: type.includes("matroska") || preferredExt === "mkv" ? "mkv" : "webm"
    };
  } else if (buffer.length >= 8 && ["ftyp", "styp"].includes(ascii.slice(4, 8))) {
    const ext = type.startsWith("audio/") || preferredExt === "m4a" ? "m4a"
      : ["m4v", "mov", "3gp"].includes(preferredExt) ? preferredExt : "mp4";
    detected = { kind: type.startsWith("audio/") ? "audio" : "video", ext };
  } else if (buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0) {
    detected = { kind: "audio", ext: "aac" };
  } else if (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) {
    detected = { kind: "audio", ext: "mp3" };
  } else if (buffer[0] === 0x47 && (buffer.length < 189 || buffer[188] === 0x47)) {
    detected = { kind: "video", ext: "ts" };
  }

  if (!detected) {
    throw new Error("The response is not a recognized audio or video file; it was not saved.");
  }
  if (expectedFormat === "audio" && detected.kind !== "audio") {
    throw new Error("The source returned video content while an audio file was selected.");
  }
  if (expectedFormat === "video" && detected.kind !== "video") {
    throw new Error("The source returned audio content while a video file was selected.");
  }
  if (type.startsWith("audio/") && detected.kind !== "audio") {
    throw new Error("The response content type does not match the detected media file.");
  }
  if (type.startsWith("video/") && detected.kind !== "video") {
    throw new Error("The response content type does not match the detected media file.");
  }
  return detected;
}

function verifyMediaFile(filePath, expectedFormat, preferredExt) {
  const fd = fs.openSync(filePath, "r");
  try {
    const prefix = Buffer.alloc(64);
    const bytesRead = fs.readSync(fd, prefix, 0, prefix.length, 0);
    return validateMediaPrefix(prefix.subarray(0, bytesRead), "", expectedFormat, preferredExt);
  } finally {
    fs.closeSync(fd);
  }
}

function classifyError(message) {
  const msg = String(message || "");
  const lower = msg.toLowerCase();
  if (lower.includes("drm") || lower.includes("widevine") || lower.includes("playready") || lower.includes("fairplay") || lower.includes("cenc")) {
    return "This media uses DRM copy protection. Gitaru does not bypass DRM or access controls.";
  }
  if (
    lower.includes("sign in") || lower.includes("login") || lower.includes("authentication") ||
    lower.includes("cookies") || lower.includes("members-only") || lower.includes("private video") ||
    lower.includes("http 401") || lower.includes("http error 401") || lower.includes("paywall")
  ) {
    return "This source requires login or is restricted. Gitaru only downloads publicly accessible, authorized media.";
  }
  if (lower.includes("http 403") || lower.includes("http error 403") || lower.includes("forbidden")) {
    return "Access denied by the source server (HTTP 403). The link may be expired, geo-restricted, or require authorization.";
  }
  if (lower.includes("http 404") || lower.includes("http error 404") || lower.includes("http 410") || lower.includes("unavailable") || lower.includes("removed") || lower.includes("expired")) {
    return "This media is unavailable or the link has expired.";
  }
  if (lower.includes("429") || lower.includes("too many requests") || lower.includes("rate limit")) {
    return "The server rate-limited this request. Wait a moment and retry.";
  }
  const temporaryHttp = /\bhttp(?: error)?\s*(408|425|5\d{2})\b/i.exec(msg);
  if (temporaryHttp) {
    return `The source is temporarily unavailable (HTTP ${temporaryHttp[1]}). Wait a moment and retry.`;
  }
  if (lower.includes("enospc") || lower.includes("insufficient disk") || lower.includes("not enough space")) {
    return "Insufficient storage space in the destination folder.";
  }
  if (lower.includes("unsupported url")) {
    return "This URL is not a supported media source or direct media link.";
  }
  if (lower.includes("econnreset") || lower.includes("etimedout") || lower.includes("enotfound") || lower.includes("eai_again") || lower.includes("network")) {
    return "Network connection interrupted. Check your connection and retry.";
  }
  if (lower.includes("cancelled") || lower.includes("canceled")) {
    return "Download cancelled.";
  }
  return msg.trim() || "An unexpected error occurred.";
}

function isRetryableNetworkError(error) {
  return ["ECONNRESET", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "ENETUNREACH", "ECONNREFUSED"].includes(
    error?.code || error?.message
  );
}

function findExecutableOnPath(name) {
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const ext of exts) {
      const full = path.join(dir, name + ext);
      if (fs.existsSync(full)) {
        // Ignore tiny Python pip shims for yt-dlp if a standalone binary exists elsewhere
        if (name === "yt-dlp" && process.platform === "win32") {
          try {
            if (fs.statSync(full).size < 250 * 1024 && dir.toLowerCase().includes("scripts")) {
              continue;
            }
          } catch {
            // continue
          }
        }
        return full;
      }
    }
  }
  return null;
}

function resolveSidecars(extraCandidates = []) {
  const binNames = process.platform === "win32"
    ? { ytdlp: "yt-dlp.exe", ffmpeg: "ffmpeg.exe" }
    : { ytdlp: "yt-dlp", ffmpeg: "ffmpeg" };

  const searchDirs = [
    ...extraCandidates,
    path.join(process.resourcesPath || "", "resources"),
    path.join(__dirname, "..", "resources")
  ].filter(Boolean);

  let ytdlp = null;
  let ffmpeg = null;

  for (const dir of searchDirs) {
    const ytCandidate = path.join(dir, binNames.ytdlp);
    if (!ytdlp && fs.existsSync(ytCandidate)) ytdlp = ytCandidate;
    const ffCandidate = path.join(dir, binNames.ffmpeg);
    if (!ffmpeg && fs.existsSync(ffCandidate)) ffmpeg = ffCandidate;
  }

  if (!ytdlp) ytdlp = findExecutableOnPath("yt-dlp");
  if (!ffmpeg) ffmpeg = findExecutableOnPath("ffmpeg");

  // Final fallback for dev environments that only have pip-installed yt-dlp
  if (!ytdlp && process.platform === "win32") {
    const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
    for (const dir of pathDirs) {
      const full = path.join(dir, "yt-dlp.exe");
      if (fs.existsSync(full)) {
        ytdlp = full;
        break;
      }
    }
  }

  return { ytdlp, ffmpeg };
}

async function checkDiskSpace(folder, requiredBytes) {
  await fs.promises.mkdir(folder, { recursive: true });
  await fs.promises.access(folder, fs.constants.W_OK);
  if (!requiredBytes || requiredBytes <= 0 || typeof fs.promises.statfs !== "function") {
    return;
  }
  try {
    const stats = await fs.promises.statfs(folder);
    const available = Number(stats.bavail) * Number(stats.bsize);
    const buffer = 10 * 1024 * 1024;
    if (Number.isFinite(available) && available < requiredBytes + buffer) {
      throw new Error("Insufficient disk space in the destination folder.");
    }
  } catch (err) {
    if (err.message.includes("Insufficient disk space")) throw err;
  }
}

function buildDirectMediaInfo(rawUrl, headers) {
  const parsed = new URL(rawUrl);
  const contentType = String(headers["content-type"] || "").toLowerCase().split(";")[0].trim();
  const contentLength = Number(headers["content-length"] || 0) || null;
  const acceptRanges = String(headers["accept-ranges"] || "").toLowerCase() === "bytes";
  let fileName = decodeURIComponent(path.basename(parsed.pathname)) || "Gitaru media";
  const disp = headers["content-disposition"];
  if (disp) {
    const match = /filename\*?=(?:UTF-8'')?["']?([^"';\n]+)["']?/i.exec(disp);
    if (match?.[1]) fileName = decodeURIComponent(match[1].trim());
  }
  const urlExt = path.extname(fileName).replace(".", "").toLowerCase();
  const mimeExt = mediaExtensionFromMime(contentType);
  let ext = urlExt;
  const urlKind = mediaKindForExtension(urlExt);
  const mimeKind = contentType.startsWith("audio/") ? "audio" : contentType.startsWith("video/") ? "video" : null;
  if (!urlKind && mimeExt) ext = mimeExt;
  if (mimeKind && urlKind && mimeKind !== urlKind) ext = mimeExt || "";
  if (mimeKind && !mediaKindForExtension(ext)) ext = mimeExt || "";
  if (mimeKind && mimeExt && mediaKindForExtension(ext) === mimeKind) {
    const compatible = new Set(["mp4:m4v", "m4v:mp4", "ogg:opus", "opus:ogg"]);
    if (ext !== mimeExt && !compatible.has(`${ext}:${mimeExt}`)) ext = mimeExt;
  }

  if (contentType && !mimeKind && contentType !== "application/octet-stream" && !mimeExt) {
    return null;
  }
  if (contentType.startsWith("text/") || /^(application\/(json|xml|javascript|xhtml))/.test(contentType)) return null;

  const isAudio = mimeKind === "audio" || (!mimeKind && mediaKindForExtension(ext) === "audio");
  const isVideo = mimeKind === "video" || (!mimeKind && mediaKindForExtension(ext) === "video");
  const isOctetMedia = contentType === "application/octet-stream" && MEDIA_EXTENSIONS.has(ext);
  if (!isAudio && !isVideo && !isOctetMedia) {
    return null;
  }
  if (!MEDIA_EXTENSIONS.has(ext)) return null;
  const title = fileName.replace(/\.[^.]+$/, "") || "Gitaru media";
  return {
    title,
    thumbnail: null,
    duration: null,
    webpageUrl: rawUrl,
    engine: "direct",
    supportsResume: acceptRanges,
    formats: [
      {
        id: "direct",
        url: rawUrl,
        ext,
        height: null,
        fps: null,
        filesize: contentLength,
        audioOnly: isAudio,
        hasAudio: isAudio,
        hasVideo: isVideo,
        formatNote: isAudio ? "Direct Audio" : "Direct Video"
      }
    ]
  };
}

function probeHttpHeaders(rawUrl, redirects = 0) {
  if (redirects > 6) return Promise.reject(new Error("Too many redirects."));
  return new Promise((resolve, reject) => {
    const parsed = new URL(rawUrl);
    const client = parsed.protocol === "https:" ? https : http;
    const req = client.request(rawUrl, { method: "HEAD", headers: { "User-Agent": "Gitaru/1.0" }, timeout: 12000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, rawUrl).href;
        return probeHttpHeaders(nextUrl, redirects + 1).then(resolve, reject);
      }
      res.resume();
      resolve({ statusCode: res.statusCode, headers: res.headers, finalUrl: rawUrl });
    });
    req.on("timeout", () => req.destroy(new Error("ETIMEDOUT")));
    req.on("error", reject);
    req.end();
  });
}

function parseYtdlpFormats(data, rawUrl) {
  if (data.has_drm || (data.formats || []).every((f) => f.has_drm)) {
    throw new Error("This media uses DRM copy protection. Gitaru does not bypass DRM or access controls.");
  }
  const formats = (data.formats || [])
    .filter((f) => !f.has_drm && (f.url || f.manifest_url))
    .map((f) => {
      const hasVideo = f.vcodec && f.vcodec !== "none";
      const hasAudio = f.acodec && f.acodec !== "none";
      return {
        id: String(f.format_id),
        url: f.url || f.manifest_url,
        ext: f.ext || (hasVideo ? "mp4" : "m4a"),
        height: hasVideo ? (Number(f.height) || null) : null,
        width: hasVideo ? (Number(f.width) || null) : null,
        fps: f.fps ? Math.round(Number(f.fps)) : null,
        filesize: Number(f.filesize || f.filesize_approx || 0) || null,
        tbr: f.tbr ? Math.round(Number(f.tbr)) : null,
        audioOnly: !hasVideo && hasAudio,
        hasAudio: Boolean(hasAudio),
        hasVideo: Boolean(hasVideo),
        formatNote: f.format_note || null
      };
    });

  if (formats.length === 0) {
    throw new Error("No downloadable media streams were found at this URL.");
  }

  return {
    title: data.title || "Untitled media",
    uploader: data.uploader || data.channel || null,
    thumbnail: data.thumbnail || null,
    duration: Number(data.duration) || null,
    webpageUrl: data.webpage_url || rawUrl,
    engine: "ytdlp",
    supportsResume: true,
    formats
  };
}

class DownloadManager {
  constructor(options = {}) {
    this.extraSidecarDirs = options.sidecarDirs || [];
    this.onProgress = options.onProgress || (() => {});
    this.active = new Map();
    this.activeUrls = new Set();
    this.activeIds = new Set();
  }

  getCapabilities() {
    const sidecars = resolveSidecars(this.extraSidecarDirs);
    return {
      ytdlp: Boolean(sidecars.ytdlp),
      ffmpeg: Boolean(sidecars.ffmpeg),
      ytdlpPath: sidecars.ytdlp,
      ffmpegPath: sidecars.ffmpeg
    };
  }

  async inspectMedia(rawUrl, options = {}) {
    const validation = validateUrl(rawUrl, options);
    if (!validation.valid) throw new Error(validation.reason);
    const targetUrl = validation.url;

    // 1. Fast path: check direct media file via HTTP HEAD
    try {
      const probe = await probeHttpHeaders(targetUrl);
      if (probe.statusCode >= 400 && probe.statusCode !== 405) {
        if (probe.statusCode === 401 || probe.statusCode === 403 || probe.statusCode === 404 || probe.statusCode === 410 || probe.statusCode === 429) {
          throw new Error(classifyError(`HTTP ${probe.statusCode}`));
        }
      }
      if (probe.statusCode >= 200 && probe.statusCode < 300) {
        const direct = buildDirectMediaInfo(probe.finalUrl, probe.headers);
        if (direct) return direct;
      }
    } catch (err) {
      if (err.message.includes("Gitaru") || err.message.includes("unavailable") || err.message.includes("rate-limited") || err.message.includes("Access denied")) {
        throw err;
      }
    }

    // 2. yt-dlp inspection for supported media platforms
    const { ytdlp } = resolveSidecars(this.extraSidecarDirs);
    if (ytdlp) {
      return await new Promise((resolve, reject) => {
        const args = [
          "--dump-single-json",
          "--no-warnings",
          "--no-playlist",
          "--socket-timeout", "15",
          targetUrl
        ];
        const child = spawn(ytdlp, args, { windowsHide: true });
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => {
          killProcessTree(child);
          reject(new Error("Timed out while inspecting the media link."));
        }, 35000);

        child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
        child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
        child.on("error", (err) => {
          clearTimeout(timer);
          reject(new Error(classifyError(err.message)));
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          if (code !== 0) {
            return reject(new Error(classifyError(stderr || "This source could not be inspected.")));
          }
          try {
            const parsed = JSON.parse(stdout);
            resolve(parseYtdlpFormats(parsed, targetUrl));
          } catch (err) {
            reject(new Error(err.message.includes("DRM") ? err.message : classifyError(err.message)));
          }
        });
      });
    }

    throw new Error("This URL does not point directly to a downloadable media file, and the yt-dlp engine is unavailable.");
  }

  async startDownload(payload, options = {}) {
    const id = payload.id || crypto.randomUUID();
    const sourceUrl = payload.sourceUrl || payload.url;
    const validation = validateUrl(sourceUrl, options);
    if (!validation.valid) throw new Error(validation.reason);

    const dedupeKey = `${validation.url}::${payload.format || "video"}::${payload.quality || "best"}`;
    if (this.activeIds.has(id)) {
      throw new Error("A download with this identifier is already in progress.");
    }
    if (this.activeUrls.has(dedupeKey)) {
      throw new Error("This exact media download is already in progress.");
    }

    const folder = path.resolve(payload.folder || options.defaultFolder || ".");
    this.activeIds.add(id);
    this.activeUrls.add(dedupeKey);

    try {
      await checkDiskSpace(folder, payload.expectedSize || 0);
      const useYtdlp = payload.engine === "ytdlp" && Boolean(resolveSidecars(this.extraSidecarDirs).ytdlp);
      if (useYtdlp) {
        return await this._downloadWithYtdlp({ id, payload, folder, dedupeKey });
      }
      return await this._downloadDirectHttp({ id, payload, folder, dedupeKey, options });
    } finally {
      this.activeUrls.delete(dedupeKey);
      this.activeIds.delete(id);
      this.active.delete(id);
    }
  }

  _downloadWithYtdlp({ id, payload, folder }) {
    const { ytdlp, ffmpeg } = resolveSidecars(this.extraSidecarDirs);
    if (!ytdlp) throw new Error("yt-dlp sidecar binary not found.");

    const safeTitle = sanitizeFilename(payload.title || "gitaru-download");
    const isAudio = payload.format === "audio";
    const quality = String(payload.quality || "best").toLowerCase();

    let targetExt = "mp4";
    const args = [
      "--no-playlist",
      "--newline",
      "--progress",
      "--retries", "3",
      "--fragment-retries", "3",
      "--no-overwrites",
      "--progress-template",
      "download:%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress._percent_str)s"
    ];

    if (ffmpeg) {
      args.push("--ffmpeg-location", path.dirname(ffmpeg));
    }

    if (isAudio) {
      if (quality === "mp3" && ffmpeg) {
        targetExt = "mp3";
        args.push("-f", "bestaudio/best", "-x", "--audio-format", "mp3", "--audio-quality", "0");
      } else if (quality === "m4a" && ffmpeg) {
        targetExt = "m4a";
        args.push("-f", "bestaudio[ext=m4a]/bestaudio/best", "-x", "--audio-format", "m4a");
      } else {
        targetExt = payload.ext || "m4a";
        args.push("-f", ffmpeg ? "bestaudio/best" : "bestaudio");
        if (ffmpeg) args.push("-x");
      }
    } else {
      const heightMatch = /^(\d+)p$/.exec(quality);
      if (heightMatch) {
        const h = Number(heightMatch[1]);
        if (ffmpeg) {
          args.push("-f", `bestvideo[height<=${h}]+bestaudio/best[height<=${h}]`);
        } else {
          args.push("-f", `best[height<=${h}][acodec!=none]`);
        }
      } else {
        if (ffmpeg) {
          args.push("-f", "bestvideo+bestaudio/best");
        } else {
          args.push("-f", "best[acodec!=none]/best");
        }
      }
    }

    const predictedDest = resolveUniquePath(folder, safeTitle, targetExt);
    const stemWithoutExt = predictedDest.slice(0, predictedDest.length - path.extname(predictedDest).length);
    const outputTemplate = `${stemWithoutExt}.%(ext)s`;
    args.push("-o", outputTemplate, "--print", "after_move:filepath", payload.sourceUrl || payload.url);

    return new Promise((resolve, reject) => {
      const child = spawn(ytdlp, args, { windowsHide: true });
      let stderr = "";
      let finalFile = null;
      let cancelled = false;

      this.active.set(id, {
        type: "ytdlp",
        cancel: () => {
          cancelled = true;
          killProcessTree(child);
        }
      });

      const handleLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        if (trimmed.startsWith("download:")) {
          const parts = trimmed.slice("download:".length).split("|");
          const received = Number(parts[0]) || 0;
          const total = Number(parts[1]) || Number(parts[2]) || payload.expectedSize || 0;
          const speed = Number(parts[3]) || 0;
          const eta = parts[4] && parts[4] !== "NA" ? Number(parts[4]) : null;
          let percent = null;
          if (total > 0) percent = Math.min(99, Math.round((received / total) * 100));
          else if (parts[5]) {
            const p = parseFloat(parts[5].replace("%", ""));
            if (Number.isFinite(p)) percent = Math.min(99, Math.round(p));
          }
          this.onProgress({
            id,
            received,
            total,
            percent: percent ?? 0,
            speed,
            remaining: eta,
            state: "downloading"
          });
        } else if (path.isAbsolute(trimmed) && fs.existsSync(trimmed)) {
          finalFile = trimmed;
        }
      };

      let lineBuffer = "";
      child.stdout.on("data", (chunk) => {
        lineBuffer += chunk.toString("utf8");
        const lines = lineBuffer.split(/\r?\n/);
        lineBuffer = lines.pop() || "";
        for (const l of lines) handleLine(l);
      });
      child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
      child.on("error", (err) => reject(new Error(classifyError(err.message))));
      child.on("close", (code) => {
        if (lineBuffer) handleLine(lineBuffer);
        if (cancelled) {
          cleanupPartFiles(stemWithoutExt);
          return reject(new Error("Download cancelled."));
        }
        if (code !== 0) {
          cleanupPartFiles(stemWithoutExt);
          return reject(new Error(classifyError(stderr || `yt-dlp exited with code ${code}`)));
        }
        if (!finalFile) {
          const candidates = fs.readdirSync(folder)
            .filter((name) => name.startsWith(path.basename(stemWithoutExt) + ".") && !name.endsWith(".part") && !name.endsWith(".ytdl"));
          if (candidates[0]) finalFile = path.join(folder, candidates[0]);
        }
        if (!finalFile || !fs.existsSync(finalFile)) {
          return reject(new Error("Download finished, but the output file could not be located."));
        }
        try {
          const currentExt = path.extname(finalFile).slice(1).toLowerCase();
          const detected = verifyMediaFile(finalFile, payload.format, currentExt);
          if (currentExt !== detected.ext) {
            const verifiedPath = resolveUniquePath(folder, path.basename(finalFile, path.extname(finalFile)), detected.ext);
            fs.renameSync(finalFile, verifiedPath);
            finalFile = verifiedPath;
          }
        } catch (error) {
          fs.rmSync(finalFile, { force: true });
          return reject(error);
        }
        const size = fs.statSync(finalFile).size;
        this.onProgress({ id, received: size, total: size, percent: 100, speed: 0, remaining: 0, state: "completed" });
        resolve({ id, path: finalFile, size, ext: path.extname(finalFile).slice(1).toLowerCase() });
      });
    });
  }

  async _downloadDirectHttp({ id, payload, folder, options }) {
    const rawUrl = payload.url || payload.sourceUrl;
    const validation = validateUrl(rawUrl, options);
    if (!validation.valid) throw new Error(validation.reason);

    let destination = payload.resumePath || resolveUniquePath(folder, payload.title || "gitaru-download", payload.ext || "mp4");
    let partPath = `${destination}.part`;
    let existingBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
    if (existingBytes > 0) {
      try {
        verifyMediaFile(partPath, payload.format, path.extname(destination).slice(1));
      } catch {
        fs.rmSync(partPath, { force: true });
        existingBytes = 0;
      }
    }

    let controller = {
      type: "http",
      paused: false,
      cancelled: false,
      req: null,
      pause: () => {
        controller.paused = true;
        if (controller.req) controller.req.destroy();
      },
      cancel: () => {
        controller.cancelled = true;
        if (controller.req) controller.req.destroy();
      }
    };
    this.active.set(id, controller);

    const attempt = (targetUrl, redirects = 0, retries = 0) => new Promise((resolve, reject) => {
      if (redirects > 6) return reject(new Error("Too many redirects."));
      const parsed = new URL(targetUrl);
      const client = parsed.protocol === "https:" ? https : http;
      const headers = { "User-Agent": "Gitaru/1.0" };
      if (existingBytes > 0) headers.Range = `bytes=${existingBytes}-`;

      let settled = false;
      const settleResolve = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const settleReject = (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      const retry = (error, resume, retryAfterMs = 0) => {
        if (settled) return;
        if (retries >= 2) {
          fs.rmSync(partPath, { force: true });
          return settleReject(new Error(classifyError(error.message)));
        }
        existingBytes = resume && fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
        if (!resume) fs.rmSync(partPath, { force: true });
        settled = true;
        const delay = Math.min(5000, Math.max(retryAfterMs, 250 * (2 ** retries)));
        setTimeout(() => {
          attempt(targetUrl, redirects, retries + 1).then(resolve, reject);
        }, delay);
      };

      const req = client.get(targetUrl, { headers, timeout: 25000 }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, targetUrl).href;
          const nextValidation = validateUrl(nextUrl, options);
          if (!nextValidation.valid) {
            return settleReject(new Error(nextValidation.reason));
          }
          return attempt(nextValidation.url, redirects + 1, retries).then(resolve, reject);
        }
        if (res.statusCode === 416 && existingBytes > 0) {
          res.resume();
          existingBytes = 0;
          fs.rmSync(partPath, { force: true });
          return attempt(targetUrl, redirects, retries).then(resolve, reject);
        }
        if ([408, 425, 429].includes(res.statusCode) || (res.statusCode >= 500 && res.statusCode <= 599)) {
          const retryAfter = String(res.headers["retry-after"] || "");
          const retryAfterMs = Number.isFinite(Number(retryAfter))
            ? Number(retryAfter) * 1000
            : Math.max(0, Date.parse(retryAfter) - Date.now()) || 0;
          res.resume();
          return retry(new Error(`HTTP ${res.statusCode}`), false, retryAfterMs);
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return settleReject(new Error(classifyError(`HTTP ${res.statusCode}`)));
        }
        const contentType = String(res.headers["content-type"] || "").toLowerCase().split(";")[0].trim();
        if (/^(text\/|application\/(json|xml|javascript|xhtml))/.test(contentType)) {
          res.resume();
          return settleReject(new Error("The source returned a webpage or metadata response, not a media file."));
        }

        const isRange = res.statusCode === 206;
        if (!isRange && existingBytes > 0) {
          existingBytes = 0;
        }
        const contentLen = Number(res.headers["content-length"] || 0);
        const total = contentLen ? existingBytes + contentLen : (payload.expectedSize || 0);
        let received = existingBytes;
        const started = Date.now();
        let lastEmit = 0;

        const fileStream = fs.createWriteStream(partPath, { flags: isRange ? "a" : "w" });
        const expectedFormat = payload.format || "video";
        const preferredExt = path.extname(destination).slice(1).toLowerCase();
        let mediaPrefix = Buffer.alloc(0);
        let prefixChunks = [];
        let verified = existingBytes > 0;
        const mediaValidator = new Transform({
          transform(chunk, _encoding, callback) {
            if (verified) return callback(null, chunk);
            prefixChunks.push(chunk);
            mediaPrefix = Buffer.concat([mediaPrefix, chunk.subarray(0, Math.max(0, 64 - mediaPrefix.length))]);
            if (mediaPrefix.length < 12) return callback();
            try {
              validateMediaPrefix(mediaPrefix, contentType, expectedFormat, preferredExt);
              verified = true;
              this.push(Buffer.concat(prefixChunks));
              prefixChunks = [];
              callback();
            } catch (error) {
              callback(error);
            }
          },
          flush(callback) {
            if (verified) return callback();
            try {
              validateMediaPrefix(mediaPrefix, contentType, expectedFormat, preferredExt);
              this.push(Buffer.concat(prefixChunks));
              prefixChunks = [];
              verified = true;
              callback();
            } catch (error) {
              callback(error);
            }
          }
        });
        res.on("data", (chunk) => {
          received += chunk.length;
          const now = Date.now();
          if (now - lastEmit >= 120 || (total && received >= total)) {
            lastEmit = now;
            const elapsed = Math.max((now - started) / 1000, 0.05);
            const sessionBytes = received - existingBytes;
            const speed = sessionBytes / elapsed;
            this.onProgress({
              id,
              received,
              total,
              percent: total ? Math.min(100, Math.round((received / total) * 100)) : 0,
              speed,
              remaining: total && speed > 0 ? Math.max(0, (total - received) / speed) : null,
              state: "downloading",
              canPause: true,
              partPath: destination
            });
          }
        });
        pipeline(res, mediaValidator, fileStream, (error) => {
          if (controller.cancelled) {
            fs.rmSync(partPath, { force: true });
            return settleReject(new Error("Download cancelled."));
          }
          if (controller.paused) {
            const partialSize = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
            if (partialSize === 0) {
              fs.rmSync(partPath, { force: true });
              return settleReject(new Error("Download paused before media data was validated. Retry the download."));
            }
            return settleResolve({ id, paused: true, resumePath: destination, received: partialSize });
          }
          if (error) {
            if (error.message.includes("not a recognized") || error.message.includes("webpage or metadata") || error.message.includes("content type does not match") || error.message.includes("selected")) {
              fs.rmSync(partPath, { force: true });
              return settleReject(error);
            }
            if (retries < 2 && isRetryableNetworkError(error)) {
              return retry(error, true);
            }
            fs.rmSync(partPath, { force: true });
            return settleReject(new Error(classifyError(error.message)));
          }
          try {
            const detected = verifyMediaFile(partPath, expectedFormat, preferredExt);
            const actualExt = detected.ext;
            const actualDestination = actualExt === preferredExt
              ? destination
              : resolveUniquePath(folder, payload.title || "gitaru-download", actualExt);
            fs.renameSync(partPath, actualDestination);
            destination = actualDestination;
            const size = fs.statSync(destination).size;
            this.onProgress({ id, received: size, total: size, percent: 100, speed: 0, remaining: 0, state: "completed" });
            settleResolve({ id, path: destination, size, ext: actualExt });
          } catch (validationError) {
            fs.rmSync(partPath, { force: true });
            settleReject(validationError);
          }
        });
      });

      controller.req = req;
      req.on("timeout", () => req.destroy(new Error("ETIMEDOUT")));
      req.on("error", (err) => {
        if (settled) return;
        if (controller.cancelled) {
          fs.rmSync(partPath, { force: true });
          return settleReject(new Error("Download cancelled."));
        }
        if (controller.paused) {
          const curBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : existingBytes;
          if (!curBytes) return settleReject(new Error("Download paused before media data was received."));
          return settleResolve({ id, paused: true, resumePath: destination, received: curBytes });
        }
        if (retries < 2 && isRetryableNetworkError(err)) {
          return retry(err, true);
        }
        settleReject(new Error(classifyError(err.message)));
      });
    });

    return attempt(validation.url);
  }

  pauseDownload(id) {
    const entry = this.active.get(id);
    if (entry && typeof entry.pause === "function") {
      entry.pause();
      return true;
    }
    return false;
  }

  cancelDownload(id) {
    const entry = this.active.get(id);
    if (entry && typeof entry.cancel === "function") {
      entry.cancel();
      return true;
    }
    return false;
  }
}

function cleanupPartFiles(stemWithoutExt) {
  try {
    const dir = path.dirname(stemWithoutExt);
    const base = path.basename(stemWithoutExt);
    for (const file of fs.readdirSync(dir)) {
      if (file.startsWith(base) && (file.endsWith(".part") || file.endsWith(".ytdl") || file.endsWith(".temp"))) {
        fs.rmSync(path.join(dir, file), { force: true });
      }
    }
  } catch {
    // ignore cleanup error
  }
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === "win32") {
    execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
  } else {
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore
    }
  }
}

module.exports = {
  DownloadManager,
  validateUrl,
  sanitizeFilename,
  resolveUniquePath,
  classifyError,
  buildDirectMediaInfo,
  parseYtdlpFormats,
  resolveSidecars,
  checkDiskSpace
};
