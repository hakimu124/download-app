import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import { execFileSync } from "node:child_process";

const ROOT = process.cwd();
const RESOURCES_DIR = path.join(ROOT, "resources");
const YTDLP_URL = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
const FFMPEG_RELEASE_API = "https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/latest";

function downloadToFile(url, dest, redirects = 0) {
  if (redirects > 8) return Promise.reject(new Error("Too many redirects"));
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { "User-Agent": "Gitaru-Build/1.0" } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, url).href;
        return downloadToFile(nextUrl, dest, redirects + 1).then(resolve, reject);
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} downloading ${url}`));
      }
      const tmp = `${dest}.tmp`;
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on("finish", () => {
        out.close(() => {
          fs.renameSync(tmp, dest);
          resolve();
        });
      });
      out.on("error", (err) => {
        fs.rmSync(tmp, { force: true });
        reject(err);
      });
    });
    req.on("error", reject);
  });
}

function getJson(url, redirects = 0) {
  if (redirects > 8) return Promise.reject(new Error("Too many redirects"));
  return new Promise((resolve, reject) => {
    https.get(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "Gitaru-Build/1.0"
      }
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, url).href;
        return getJson(nextUrl, redirects + 1).then(resolve, reject);
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} fetching ${url}`));
      }
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (error) {
          reject(new Error(`Invalid JSON from ${url}: ${error.message}`));
        }
      });
    }).on("error", reject);
  });
}

async function main() {
  if (process.platform !== "win32") {
    console.log("Skipping Windows sidecar preparation on non-Windows host.");
    return;
  }
  fs.mkdirSync(RESOURCES_DIR, { recursive: true });

  const ytDest = path.join(RESOURCES_DIR, "yt-dlp.exe");
  if (!fs.existsSync(ytDest) || fs.statSync(ytDest).size < 5 * 1024 * 1024) {
    console.log("Downloading standalone yt-dlp.exe...");
    await downloadToFile(YTDLP_URL, ytDest);
    console.log(`Saved yt-dlp.exe (${(fs.statSync(ytDest).size / 1024 / 1024).toFixed(1)} MB)`);
  } else {
    console.log("yt-dlp.exe already present in resources/.");
  }

  const ffDest = path.join(RESOURCES_DIR, "ffmpeg.exe");
  if (!fs.existsSync(ffDest) || fs.statSync(ffDest).size < 10 * 1024 * 1024) {
    console.log("Downloading FFmpeg LGPL win64 build...");
    const zipPath = path.join(RESOURCES_DIR, "ffmpeg-win64.zip");
    const release = await getJson(FFMPEG_RELEASE_API);
    const ffmpegAsset = release.assets?.find((asset) =>
      /^ffmpeg-N-.*-win64-lgpl\.zip$/i.test(asset.name)
    ) || release.assets?.find((asset) =>
      /-win64-lgpl.*\.zip$/i.test(asset.name) && !/-shared\.zip$/i.test(asset.name)
    );
    if (!ffmpegAsset?.browser_download_url) {
      throw new Error("No Windows x64 LGPL FFmpeg asset found in the latest release.");
    }
    await downloadToFile(ffmpegAsset.browser_download_url, zipPath);
    const extractDir = path.join(RESOURCES_DIR, "_ffmpeg_tmp");
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.mkdirSync(extractDir, { recursive: true });
    let found = false;
    try {
      execFileSync("tar.exe", ["-xf", zipPath, "-C", extractDir], { stdio: "inherit" });
      const stack = [extractDir];
      while (stack.length > 0 && !found) {
        const cur = stack.pop();
        for (const item of fs.readdirSync(cur, { withFileTypes: true })) {
          const full = path.join(cur, item.name);
          if (item.isDirectory()) stack.push(full);
          else if (item.name.toLowerCase() === "ffmpeg.exe") {
            fs.copyFileSync(full, ffDest);
            found = true;
            break;
          }
        }
      }
    } finally {
      fs.rmSync(extractDir, { recursive: true, force: true });
      fs.rmSync(zipPath, { force: true });
    }
    if (!found) throw new Error("ffmpeg.exe not found in downloaded archive.");
    console.log(`Saved ffmpeg.exe (${(fs.statSync(ffDest).size / 1024 / 1024).toFixed(1)} MB)`);
  } else {
    console.log("ffmpeg.exe already present in resources/.");
  }
}

main().catch((err) => {
  console.error("Failed to prepare Windows sidecars:", err.message);
  process.exit(1);
});
