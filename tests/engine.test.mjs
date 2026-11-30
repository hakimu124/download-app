import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  DownloadManager,
  validateUrl,
  sanitizeFilename,
  resolveUniquePath,
  classifyError,
  parseYtdlpFormats
} = require("../electron/engine.cjs");

test("engine validateUrl blocks private/local hosts unless explicitly allowed", () => {
  assert.equal(validateUrl("https://example.com/a.mp4").valid, true);
  assert.equal(validateUrl("http://127.0.0.1/a.mp4").valid, false);
  assert.equal(validateUrl("http://127.0.0.1/a.mp4", { allowLocalhost: true }).valid, true);
  assert.equal(validateUrl("ftp://example.com/a.mp4").valid, false);
});

test("sanitizeFilename and resolveUniquePath guard paths and handle duplicates", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitaru-path-"));
  try {
    assert.equal(sanitizeFilename('bad<>:"/\\|?*title.mp4'), "bad_________title.mp4");
    const first = resolveUniquePath(dir, "Sample Video", "mp4");
    assert.equal(path.basename(first), "Sample Video.mp4");
    fs.writeFileSync(first, "abc");
    const second = resolveUniquePath(dir, "Sample Video", "mp4");
    assert.equal(path.basename(second), "Sample Video (1).mp4");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("classifyError explains DRM, auth, unavailable, rate-limit, and disk errors clearly", () => {
  assert.match(classifyError("This video has Widevine DRM"), /DRM/i);
  assert.match(classifyError("Sign in to confirm your age"), /login|restricted/i);
  assert.match(classifyError("HTTP Error 404: Not Found"), /unavailable|expired/i);
  assert.match(classifyError("ENOSPC: no space left on device"), /Insufficient storage/i);
  assert.match(classifyError("HTTP 429 Too Many Requests"), /rate-limited/i);
  assert.match(classifyError("HTTP 503"), /temporarily unavailable/i);
});

test("parseYtdlpFormats refuses DRM-protected media and maps real streams", () => {
  assert.throws(
    () => parseYtdlpFormats({ title: "Locked", has_drm: true, formats: [] }, "https://example.com"),
    /DRM/i
  );

  const info = parseYtdlpFormats(
    {
      title: "Creative Commons Short",
      duration: 95,
      formats: [
        { format_id: "137", url: "https://cdn.example/v.mp4", ext: "mp4", vcodec: "avc1", acodec: "none", height: 1080, filesize: 12000000 },
        { format_id: "140", url: "https://cdn.example/a.m4a", ext: "m4a", vcodec: "none", acodec: "mp4a", tbr: 128, filesize: 1500000 }
      ]
    },
    "https://example.com/watch"
  );
  assert.equal(info.formats.length, 2);
  assert.equal(info.formats[0].height, 1080);
  assert.equal(info.formats[1].audioOnly, true);
});

test("DownloadManager inspects, downloads, pauses/resumes, cancels, and handles HTTP errors against real HTTP server", async () => {
  const payloadBytes = Buffer.alloc(512 * 1024, 0x47);
  payloadBytes.write("ftyp", 4, "ascii");
  payloadBytes.write("isom", 8, "ascii");
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitaru-dl-"));
  let slowMode = false;
  let retryRequests = 0;
  let permanentFailureRequests = 0;

  const server = http.createServer((req, res) => {
    if (req.url === "/always-temporary-error.mp4") {
      permanentFailureRequests++;
      res.writeHead(503);
      res.end("Temporarily unavailable");
      return;
    }
    if (req.url === "/retry.mp4") {
      retryRequests++;
      if (retryRequests === 1) {
        res.writeHead(503, { "Retry-After": "0" });
        res.end("Temporarily unavailable");
        return;
      }
      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Content-Length", String(payloadBytes.length));
      res.writeHead(200);
      res.end(payloadBytes);
      return;
    }
    if (req.url === "/not-found.mp4") {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    if (req.url === "/html-video.mp4") {
      res.setHeader("Content-Type", "text/html");
      res.writeHead(200);
      res.end("<!doctype html><title>Not media</title>");
      return;
    }
    if (req.url === "/bad-video.mp4") {
      res.setHeader("Content-Type", "application/octet-stream");
      res.writeHead(200);
      res.end("<!doctype html><title>Not media</title>");
      return;
    }
    if (req.url === "/redirect.mp4") {
      res.writeHead(302, { Location: "/sample.mp4" });
      res.end();
      return;
    }
    if (req.url === "/sample.mp4" || req.url === "/slow.mp4") {
      const rangeHeader = req.headers.range;
      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Accept-Ranges", "bytes");
      if (req.method === "HEAD") {
        res.setHeader("Content-Length", String(payloadBytes.length));
        res.writeHead(200);
        res.end();
        return;
      }
      let start = 0;
      let end = payloadBytes.length - 1;
      if (rangeHeader) {
        const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
        if (match) {
          start = Number(match[1]);
          if (match[2]) end = Number(match[2]);
          res.setHeader("Content-Range", `bytes ${start}-${end}/${payloadBytes.length}`);
          res.setHeader("Content-Length", String(end - start + 1));
          res.writeHead(206);
        }
      } else {
        res.setHeader("Content-Length", String(payloadBytes.length));
        res.writeHead(200);
      }
      if (!slowMode && req.url === "/sample.mp4") {
        res.end(payloadBytes.subarray(start, end + 1));
        return;
      }
      // Stream slowly in chunks so pause/cancel can interrupt mid-flight
      let cursor = start;
      const timer = setInterval(() => {
        if (res.destroyed) {
          clearInterval(timer);
          return;
        }
        const chunkEnd = Math.min(cursor + 32 * 1024, end + 1);
        res.write(payloadBytes.subarray(cursor, chunkEnd));
        cursor = chunkEnd;
        if (cursor > end) {
          clearInterval(timer);
          res.end();
        }
      }, 25);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<html><body>No media</body></html>");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const progressEvents = [];
  const manager = new DownloadManager({
    onProgress: (ev) => progressEvents.push(ev)
  });

  try {
    // 1. Inspect direct media via redirect
    const media = await manager.inspectMedia(`${baseUrl}/redirect.mp4`, { allowLocalhost: true });
    assert.equal(media.title, "sample");
    assert.equal(media.engine, "direct");
    assert.equal(media.formats[0].filesize, payloadBytes.length);

    // 2. Inspect 404 returns clear error
    await assert.rejects(
      () => manager.inspectMedia(`${baseUrl}/not-found.mp4`, { allowLocalhost: true }),
      /unavailable|expired/i
    );

    await assert.rejects(
      () => manager.startDownload(
        { id: "dl-html", title: "Not Media", url: `${baseUrl}/html-video.mp4`, sourceUrl: `${baseUrl}/html-video.mp4`, ext: "mp4", format: "video" },
        { allowLocalhost: true, defaultFolder: tempDir }
      ),
      /webpage or metadata/i
    );
    await assert.rejects(
      () => manager.startDownload(
        { id: "dl-bad", title: "Bad Media", url: `${baseUrl}/bad-video.mp4`, sourceUrl: `${baseUrl}/bad-video.mp4`, ext: "mp4", format: "video" },
        { allowLocalhost: true, defaultFolder: tempDir }
      ),
      /not a recognized audio or video/i
    );
    assert.equal(fs.existsSync(path.join(tempDir, "Not Media.mp4")), false);
    assert.equal(fs.existsSync(path.join(tempDir, "Bad Media.mp4")), false);

    // 3. Full direct download + progress events + file byte integrity
    const dlResult = await manager.startDownload(
      {
        id: "dl-1",
        title: "Sample Clip",
        url: `${baseUrl}/sample.mp4`,
        sourceUrl: `${baseUrl}/sample.mp4`,
        ext: "mp4",
        engine: "direct"
      },
      { allowLocalhost: true, defaultFolder: tempDir }
    );
    assert.equal(fs.existsSync(dlResult.path), true);
    assert.equal(fs.readFileSync(dlResult.path).equals(payloadBytes), true);
    assert.equal(progressEvents.some((e) => e.id === "dl-1" && e.percent === 100), true);

    // Transient server failures are retried, but only a bounded number of times.
    const retriedResult = await manager.startDownload(
      {
        id: "dl-retry",
        title: "Retry Clip",
        url: `${baseUrl}/retry.mp4`,
        sourceUrl: `${baseUrl}/retry.mp4`,
        ext: "mp4",
        engine: "direct"
      },
      { allowLocalhost: true, defaultFolder: tempDir }
    );
    assert.equal(retryRequests, 2);
    assert.equal(fs.readFileSync(retriedResult.path).equals(payloadBytes), true);

    await assert.rejects(
      () => manager.startDownload(
        {
          id: "dl-bounded-retry",
          title: "Bounded Retry",
          url: `${baseUrl}/always-temporary-error.mp4`,
          sourceUrl: `${baseUrl}/always-temporary-error.mp4`,
          ext: "mp4",
          engine: "direct"
        },
        { allowLocalhost: true, defaultFolder: tempDir }
      ),
      /temporarily unavailable|HTTP 503/i
    );
    assert.equal(permanentFailureRequests, 3);
    assert.equal(fs.existsSync(path.join(tempDir, "Bounded Retry.mp4.part")), false);

    // Concurrent identical requests are rejected before disk checks can race.
    const duplicatePromise = manager.startDownload(
      {
        id: "dl-duplicate-one",
        title: "Duplicate Clip",
        url: `${baseUrl}/slow.mp4`,
        sourceUrl: `${baseUrl}/slow.mp4`,
        ext: "mp4",
        engine: "direct"
      },
      { allowLocalhost: true, defaultFolder: tempDir }
    );
    await assert.rejects(
      () => manager.startDownload(
        {
          id: "dl-duplicate-two",
          title: "Duplicate Clip",
          url: `${baseUrl}/slow.mp4`,
          sourceUrl: `${baseUrl}/slow.mp4`,
          ext: "mp4",
          engine: "direct"
        },
        { allowLocalhost: true, defaultFolder: tempDir }
      ),
      /already in progress/i
    );
    await duplicatePromise;

    // 4. Pause & Resume via HTTP Range 206
    const pausePromise = manager.startDownload(
      {
        id: "dl-pause",
        title: "Pausable Clip",
        url: `${baseUrl}/slow.mp4`,
        sourceUrl: `${baseUrl}/slow.mp4`,
        ext: "mp4",
        engine: "direct"
      },
      { allowLocalhost: true, defaultFolder: tempDir }
    );
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(manager.pauseDownload("dl-pause"), true);
    const pausedRes = await pausePromise;
    assert.equal(pausedRes.paused, true);
    assert.ok(pausedRes.received > 0 && pausedRes.received < payloadBytes.length);

    const resumedRes = await manager.startDownload(
      {
        id: "dl-pause",
        title: "Pausable Clip",
        url: `${baseUrl}/slow.mp4`,
        sourceUrl: `${baseUrl}/slow.mp4`,
        ext: "mp4",
        engine: "direct",
        resumePath: pausedRes.resumePath
      },
      { allowLocalhost: true, defaultFolder: tempDir }
    );
    assert.equal(fs.readFileSync(resumedRes.path).equals(payloadBytes), true);

    // 5. Cancellation cleans up .part file
    const cancelPromise = manager.startDownload(
      {
        id: "dl-cancel",
        title: "Cancelled Clip",
        url: `${baseUrl}/slow.mp4`,
        sourceUrl: `${baseUrl}/slow.mp4`,
        ext: "mp4",
        engine: "direct"
      },
      { allowLocalhost: true, defaultFolder: tempDir }
    );
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(manager.cancelDownload("dl-cancel"), true);
    await assert.rejects(() => cancelPromise, /cancelled/i);
    assert.equal(fs.existsSync(path.join(tempDir, "Cancelled Clip.mp4.part")), false);
  } finally {
    server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
