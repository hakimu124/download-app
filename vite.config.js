import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { DownloadManager, validateUrl } = require("./electron/engine.cjs");

function localMediaInspector() {
  const manager = new DownloadManager();
  const maxBodyLength = 16 * 1024;

  return {
    name: "gitaru-local-media-inspector",
    configureServer(server) {
      server.middlewares.use("/__gitaru/inspect-media", (req, res, next) => {
        if (req.method !== "POST") return next();

        const requestHost = req.headers.host || "";
        let hostName = "";
        try {
          hostName = new URL(`http://${requestHost}`).hostname;
        } catch {
          return sendJson(res, 403, { error: "Local media inspection is only available from this device." });
        }
        if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostName)) {
          return sendJson(res, 403, { error: "Local media inspection is only available from this device." });
        }

        const origin = req.headers.origin;
        let originHost = "";
        try {
          originHost = origin ? new URL(origin).host : "";
        } catch {
          originHost = "";
        }
        if (!originHost || originHost !== requestHost) {
          return sendJson(res, 403, { error: "Media inspection requests must come from this Gitaru page." });
        }
        if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
          return sendJson(res, 415, { error: "Media inspection requests must use JSON." });
        }

        let body = "";
        let settled = false;
        req.setEncoding("utf8");
        req.on("data", (chunk) => {
          if (settled) return;
          body += chunk;
          if (body.length > maxBodyLength) {
            settled = true;
            sendJson(res, 413, { error: "The inspection request is too large." });
            req.resume();
          }
        });
        req.on("end", async () => {
          if (settled) return;
          settled = true;
          try {
            const payload = JSON.parse(body);
            const validation = validateUrl(payload?.url);
            if (!validation.valid) {
              return sendJson(res, 400, { error: validation.reason });
            }
            const media = await manager.inspectMedia(validation.url);
            sendJson(res, 200, media);
          } catch (error) {
            sendJson(res, 422, { error: error?.message || "Could not inspect this media link." });
          }
        });
        req.on("error", (error) => {
          if (!settled) {
            settled = true;
            sendJson(res, 400, { error: error.message || "Invalid inspection request." });
          }
        });
      });
    }
  };
}

function sendJson(res, status, value) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(value));
}

export default defineConfig({
  plugins: [react(), localMediaInspector()],
  base: "./",
  build: {
    outDir: "dist-web"
  },
  server: {
    watch: {
      ignored: [
        "**/dist/**",
        "**/dist-web/**",
        "**/dist-android/**",
        "**/android/.gradle/**",
        "**/android/app/build/**",
        "**/resources/_ffmpeg_tmp/**"
      ]
    }
  }
});
