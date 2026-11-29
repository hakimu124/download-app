import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SETTINGS,
  findDuplicateDownload,
  loadHistory,
  loadSettings,
  reconcileDownloadedHistory,
  saveHistory,
  saveSettings
} from "../src/lib/storage.js";

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v))
  };
}

test("settings persist and load defaults cleanly", () => {
  const mem = createMemoryStorage();
  assert.deepEqual(loadSettings(mem), DEFAULT_SETTINGS);

  const custom = { ...DEFAULT_SETTINGS, theme: "light", folder: "D:\\Videos" };
  saveSettings(custom, mem);
  assert.deepEqual(loadSettings(mem), custom);
});

test("history persists and detects duplicates", () => {
  const mem = createMemoryStorage();
  const entries = [
    { id: "1", sourceUrl: "https://example.com/a.mp4", format: "video", quality: "1080p", status: "completed" },
    { id: "2", sourceUrl: "https://example.com/b.mp4", format: "video", quality: "720p", status: "failed" }
  ];
  saveHistory(entries, mem);
  const loaded = loadHistory(mem);
  assert.equal(loaded.length, 2);

  assert.ok(findDuplicateDownload(loaded, "https://example.com/a.mp4", "video", "1080p"));
  assert.equal(findDuplicateDownload(loaded, "https://example.com/a.mp4", "audio", "mp3"), null);
  assert.equal(findDuplicateDownload(loaded, "https://example.com/b.mp4", "video", "720p"), null);
});

test("Android history is reconciled against files that still exist in Downloads", () => {
  const history = [
    { id: "saved", path: "content://downloads/saved", status: "completed", size: 10, title: "Saved" },
    { id: "missing", path: "content://downloads/missing", status: "completed", title: "Missing" },
    { id: "failed", path: null, status: "failed", title: "Failed" }
  ];
  const files = [
    {
      id: "content://downloads/saved",
      path: "content://downloads/saved",
      title: "Saved",
      size: 2048,
      ext: "mp4",
      mimeType: "video/mp4",
      format: "video",
      date: "2026-03-05T00:00:00Z"
    },
    {
      id: "content://downloads/recovered",
      path: "content://downloads/recovered",
      title: "Recovered",
      size: 4096,
      ext: "m4a",
      mimeType: "audio/mp4",
      format: "audio",
      date: "2026-03-04T00:00:00Z"
    }
  ];

  const reconciled = reconcileDownloadedHistory(history, files);
  assert.deepEqual(reconciled.map((item) => item.id), ["content://downloads/recovered", "saved", "failed"]);
  assert.equal(reconciled.find((item) => item.id === "saved").size, 2048);
  assert.equal(reconciled.find((item) => item.id === "content://downloads/recovered").status, "completed");
});
