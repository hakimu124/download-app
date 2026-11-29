import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const ROOT = process.cwd();
const ASSETS_DIR = path.join(ROOT, "assets");
const ANDROID_RES = path.join(ROOT, "android", "app", "src", "main", "res");

// CRC32 table for PNG chunk encoding
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, (wx * vx + wy * vy) / lenSq));
  const cx = ax + t * vx;
  const cy = ay + t * vy;
  return Math.hypot(px - cx, py - cy);
}

function sdRoundedBox(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - hw + r;
  const dy = Math.abs(py - cy) - hh + r;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

function sdArcG(px, py) {
  // Normalized 512x512 coordinates matching assets/icon.svg
  const cx = 256;
  const cy = 256;
  const r = 114;
  const halfStroke = 24;
  const dx = px - cx;
  const dy = py - cy;
  const angle = Math.atan2(dy, dx); // -PI..PI, 0 is +x (right)
  // Gap from -0.68 rad (-39 deg) to +0.18 rad (+10 deg)
  const inGap = angle > -0.68 && angle < 0.18;
  let dArc;
  if (!inGap) {
    dArc = Math.abs(Math.hypot(dx, dy) - r) - halfStroke;
  } else {
    const startX = cx + r * Math.cos(-0.68);
    const startY = cy + r * Math.sin(-0.68);
    const endX = cx + r * Math.cos(0.18);
    const endY = cy + r * Math.sin(0.18);
    dArc = Math.min(Math.hypot(px - startX, py - startY), Math.hypot(px - endX, py - endY)) - halfStroke;
  }
  // Horizontal inward bar from (364, 276) to (276, 276)
  const endX = cx + r * Math.cos(0.18);
  const endY = cy + r * Math.sin(0.18);
  const dBar = distToSegment(px, py, endX, endY, 276, 276) - halfStroke;
  return Math.min(dArc, dBar);
}

function sdArrow(px, py) {
  const halfStroke = 17;
  const dStem = distToSegment(px, py, 256, 174, 256, 294) - halfStroke;
  const dLeft = distToSegment(px, py, 210, 250, 256, 298) - halfStroke;
  const dRight = distToSegment(px, py, 302, 250, 256, 298) - halfStroke;
  return Math.min(dStem, dLeft, dRight);
}

function renderIcon(size, withPadding = true) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = size <= 64 ? 4 : 2;
  const invSs = 1 / ss;
  const scale = 512 / size;
  const boxHalf = withPadding ? 232 : 256;
  const radius = withPadding ? 112 : 0;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0, gAcc = 0, bAcc = 0, aAcc = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = (x + (sx + 0.5) * invSs) * scale;
          const py = (y + (sy + 0.5) * invSs) * scale;

          const dBg = sdRoundedBox(px, py, 256, 256, boxHalf, boxHalf, radius);
          const bgAlpha = Math.max(0, Math.min(1, 0.5 - dBg / scale));
          if (bgAlpha <= 0) continue;

          const t = Math.max(0, Math.min(1, (px + py) / 1024));
          let cr = 244 + (216 - 244) * t;
          let cg = 104 + (63 - 104) * t;
          let cb = 79 + (40 - 79) * t;

          // Subtle top inner rim highlight
          if (withPadding && dBg > -6 && dBg < 0) {
            const rim = (1 - py / 512) * 0.22;
            cr = cr + (255 - cr) * rim;
            cg = cg + (255 - cg) * rim;
            cb = cb + (255 - cb) * rim;
          }

          const dFg = Math.min(sdArcG(px, py), sdArrow(px, py));
          const fgAlpha = Math.max(0, Math.min(1, 0.5 - dFg / scale));

          cr = cr + (255 - cr) * fgAlpha;
          cg = cg + (255 - cg) * fgAlpha;
          cb = cb + (255 - cb) * fgAlpha;

          rAcc += cr * bgAlpha;
          gAcc += cg * bgAlpha;
          bAcc += cb * bgAlpha;
          aAcc += bgAlpha;
        }
      }

      const samples = ss * ss;
      const idx = (y * size + x) * 4;
      const alpha = aAcc / samples;
      if (alpha > 0.001) {
        rgba[idx] = Math.round(Math.min(255, rAcc / aAcc));
        rgba[idx + 1] = Math.round(Math.min(255, gAcc / aAcc));
        rgba[idx + 2] = Math.round(Math.min(255, bAcc / aAcc));
        rgba[idx + 3] = Math.round(Math.min(255, alpha * 255));
      }
    }
  }
  return encodePng(size, size, rgba);
}

function encodeIco(pngBuffersWithSizes) {
  const count = pngBuffersWithSizes.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // Reserved
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(count, 4);

  const entries = [];
  let offset = 6 + count * 16;
  for (const { size, buf } of pngBuffersWithSizes) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(buf.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += buf.length;
  }
  return Buffer.concat([header, ...entries, ...pngBuffersWithSizes.map((i) => i.buf)]);
}

function main() {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  const png512 = renderIcon(512, true);
  fs.writeFileSync(path.join(ASSETS_DIR, "icon.png"), png512);

  const icoSizes = [16, 24, 32, 48, 64, 128, 256];
  const icoItems = icoSizes.map((size) => ({ size, buf: renderIcon(size, true) }));
  fs.writeFileSync(path.join(ASSETS_DIR, "icon.ico"), encodeIco(icoItems));

  // Generate Android mipmap icons if android/res exists or create directory structure
  const mipmaps = [
    ["mipmap-mdpi", 48],
    ["mipmap-hdpi", 72],
    ["mipmap-xhdpi", 96],
    ["mipmap-xxhdpi", 144],
    ["mipmap-xxxhdpi", 192]
  ];
  for (const [folder, size] of mipmaps) {
    const dir = path.join(ANDROID_RES, folder);
    fs.mkdirSync(dir, { recursive: true });
    const icon = renderIcon(size, true);
    const roundIcon = renderIcon(size, true);
    fs.writeFileSync(path.join(dir, "ic_launcher.png"), icon);
    fs.writeFileSync(path.join(dir, "ic_launcher_round.png"), roundIcon);
  }
  console.log("Generated Gitaru icon.png, icon.ico, and Android mipmap icons.");
}

main();
