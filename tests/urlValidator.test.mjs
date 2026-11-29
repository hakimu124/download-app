import test from "node:test";
import assert from "node:assert/strict";
import { isPrivateHostname, validateMediaUrl } from "../src/lib/urlValidator.js";

test("validateMediaUrl accepts valid public http and https URLs", () => {
  const res1 = validateMediaUrl("https://example.com/video.mp4");
  assert.equal(res1.valid, true);
  assert.equal(res1.url, "https://example.com/video.mp4");

  const res2 = validateMediaUrl("  http://media.example.org/track.mp3?token=abc  ");
  assert.equal(res2.valid, true);
  assert.equal(res2.url, "http://media.example.org/track.mp3?token=abc");
});

test("validateMediaUrl accepts supported public social-media links pasted from clipboard", () => {
  for (const url of [
    "https://www.youtube.com/watch?v=example",
    "https://www.tiktok.com/@creator/video/123456789",
    "https://www.instagram.com/reel/example/",
    "https://www.facebook.com/watch/?v=123456"
  ]) {
    assert.equal(validateMediaUrl(url).valid, true, url);
  }
});

test("validateMediaUrl rejects empty, invalid, and non-http schemes", () => {
  assert.equal(validateMediaUrl("").valid, false);
  assert.equal(validateMediaUrl("not a url").valid, false);
  assert.equal(validateMediaUrl("file:///C:/Windows/System32/calc.exe").valid, false);
  assert.equal(validateMediaUrl("javascript:alert(1)").valid, false);
  assert.equal(validateMediaUrl("ftp://example.com/file.mp4").valid, false);
});

test("validateMediaUrl blocks loopback, private network hosts, and embedded credentials", () => {
  assert.equal(isPrivateHostname("localhost"), true);
  assert.equal(isPrivateHostname("127.0.0.1"), true);
  assert.equal(isPrivateHostname("10.0.0.5"), true);
  assert.equal(isPrivateHostname("192.168.1.10"), true);
  assert.equal(isPrivateHostname("172.16.4.2"), true);
  assert.equal(isPrivateHostname("169.254.169.254"), true);
  assert.equal(isPrivateHostname("printer.local"), true);
  assert.equal(isPrivateHostname("8.8.8.8"), false);

  assert.equal(validateMediaUrl("http://127.0.0.1:8080/video.mp4").valid, false);
  assert.equal(validateMediaUrl("https://user:pass@example.com/video.mp4").valid, false);
});
