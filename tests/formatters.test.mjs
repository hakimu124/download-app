import test from "node:test";
import assert from "node:assert/strict";
import {
  deriveQualityOptions,
  formatBytes,
  formatDuration,
  formatSpeed,
  selectMediaStream
} from "../src/lib/formatters.js";

test("formatters format bytes, speed, and duration accurately", () => {
  assert.equal(formatBytes(0), "Unknown");
  assert.equal(formatBytes(1024), "1.00 KB");
  assert.equal(formatBytes(5.5 * 1024 * 1024), "5.50 MB");
  assert.equal(formatSpeed(4.2 * 1024 * 1024), "4.20 MB/s");
  assert.equal(formatDuration(65), "1:05");
  assert.equal(formatDuration(3661), "1:01:01");
});

test("deriveQualityOptions returns only real available resolutions from inspected media", () => {
  const media = {
    engine: "ytdlp",
    formats: [
      { id: "18", ext: "mp4", height: 360, hasVideo: true, hasAudio: true, audioOnly: false },
      { id: "136", ext: "mp4", height: 720, hasVideo: true, hasAudio: false, audioOnly: false },
      { id: "299", ext: "mp4", height: 1080, hasVideo: true, hasAudio: false, audioOnly: false },
      { id: "313", ext: "webm", height: 2160, hasVideo: true, hasAudio: false, audioOnly: false },
      { id: "140", ext: "m4a", height: null, hasVideo: false, hasAudio: true, audioOnly: true, tbr: 128 }
    ]
  };

  const videoOpts = deriveQualityOptions(media, "video", { ytdlp: true, ffmpeg: true });
  assert.deepEqual(
    videoOpts.map((o) => o.value),
    ["best", "2160p", "1080p", "720p", "360p"]
  );
  // Notice 480p and 1440p are NOT faked because they are not in media.formats
  assert.equal(videoOpts.some((o) => o.value === "480p"), false);

  const audioOpts = deriveQualityOptions(media, "audio", { ytdlp: true, ffmpeg: true });
  assert.deepEqual(
    audioOpts.map((o) => o.value),
    ["mp3", "m4a", "original"]
  );
});

test("deriveQualityOptions does not fake resolutions for direct single-file downloads", () => {
  const directMedia = {
    engine: "direct",
    formats: [
      { id: "direct", url: "https://cdn.example.com/clip.mp4", ext: "mp4", height: null, hasVideo: true, hasAudio: true, audioOnly: false }
    ]
  };
  const opts = deriveQualityOptions(directMedia, "video", { ytdlp: false, ffmpeg: false });
  assert.deepEqual(opts, [{ value: "best", label: "Original (MP4)" }]);
});

test("quality options hide split video-only resolutions when FFmpeg is unavailable", () => {
  const media = {
    engine: "ytdlp",
    formats: [
      { id: "18", ext: "mp4", height: 360, hasVideo: true, hasAudio: true, audioOnly: false },
      { id: "136", ext: "mp4", height: 720, hasVideo: true, hasAudio: false, audioOnly: false },
      { id: "140", ext: "m4a", hasVideo: false, hasAudio: true, audioOnly: true }
    ]
  };
  assert.deepEqual(
    deriveQualityOptions(media, "video", { ytdlp: true, ffmpeg: false }).map((option) => option.value),
    ["best", "360p"]
  );
});

test("selectMediaStream selects requested height or audio stream", () => {
  const media = {
    formats: [
      { id: "v360", height: 360, ext: "mp4", audioOnly: false, hasVideo: true, tbr: 500 },
      { id: "v1080", height: 1080, ext: "mp4", audioOnly: false, hasVideo: true, tbr: 4500 },
      { id: "a128", height: null, ext: "m4a", audioOnly: true, hasAudio: true, tbr: 128 }
    ]
  };
  assert.equal(selectMediaStream(media, "video", "best").id, "v1080");
  assert.equal(selectMediaStream(media, "video", "360p").id, "v360");
  assert.equal(selectMediaStream(media, "audio", "m4a").id, "a128");
});
