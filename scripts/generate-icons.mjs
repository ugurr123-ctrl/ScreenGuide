import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZES = [16, 32, 48, 128];
const OUT_DIR = path.resolve(process.cwd(), 'public', 'icons');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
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

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return (
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
    Math.min(Math.max(qx, qy), 0) -
    r
  );
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const aa = 1.25 / size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Normalized coordinates [-1, 1]
      const nx = ((x + 0.5) / size) * 2 - 1;
      const ny = ((y + 0.5) / size) * 2 - 1;

      // Outer rounded square (Tavriqelo purple)
      const outerDist = sdRoundedBox(nx, ny, 0.88, 0.88, 0.36);
      const outerAlpha = 1 - smoothstep(-aa, aa, outerDist);

      if (outerAlpha <= 0) {
        continue;
      }

      // Subtle vertical gradient: #7C3AED (top) -> #5B21B6 (bottom)
      const gradT = clamp((ny + 1) * 0.5, 0, 1);
      let r = 124 * (1 - gradT) + 91 * gradT;
      let g = 58 * (1 - gradT) + 33 * gradT;
      let b = 237 * (1 - gradT) + 182 * gradT;

      // Inner guide frame stroke (white rounded rectangle)
      const frameOuter = sdRoundedBox(nx, ny, 0.52, 0.44, 0.14);
      const frameInner = sdRoundedBox(nx, ny, 0.38, 0.30, 0.06);
      const frameDist = Math.max(frameOuter, -frameInner);
      const frameMask = 1 - smoothstep(-aa, aa, frameDist);

      // Click target reticle ring & center dot in lower-right inside frame
      const cx = nx - 0.18;
      const cy = ny - 0.12;
      const dotDist = Math.hypot(cx, cy) - 0.14;
      const dotMask = 1 - smoothstep(-aa, aa, dotDist);

      // Step list bar on top-left inside frame
      const bar1 = sdRoundedBox(nx + 0.14, ny + 0.14, 0.18, 0.055, 0.04);
      const bar2 = sdRoundedBox(nx + 0.18, ny - 0.04, 0.14, 0.055, 0.04);
      const barMask = Math.max(
        1 - smoothstep(-aa, aa, bar1),
        1 - smoothstep(-aa, aa, bar2)
      );

      // Blend white foreground elements
      const fgMask = clamp(Math.max(frameMask * 0.95, barMask * 0.92), 0, 1);
      r = r * (1 - fgMask) + 255 * fgMask;
      g = g * (1 - fgMask) + 255 * fgMask;
      b = b * (1 - fgMask) + 255 * fgMask;

      // Highlight click dot with crisp soft lavender-white + dark navy center
      if (dotMask > 0) {
        r = r * (1 - dotMask) + 255 * dotMask;
        g = g * (1 - dotMask) + 255 * dotMask;
        b = b * (1 - dotMask) + 255 * dotMask;
      }
      const innerDot = 1 - smoothstep(-aa, aa, Math.hypot(cx, cy) - 0.065);
      if (innerDot > 0) {
        r = r * (1 - innerDot) + 19 * innerDot;
        g = g * (1 - innerDot) + 26 * innerDot;
        b = b * (1 - innerDot) + 54 * innerDot;
      }

      const idx = (y * size + x) * 4;
      rgba[idx] = Math.round(clamp(r, 0, 255));
      rgba[idx + 1] = Math.round(clamp(g, 0, 255));
      rgba[idx + 2] = Math.round(clamp(b, 0, 255));
      rgba[idx + 3] = Math.round(clamp(outerAlpha * 255, 0, 255));
    }
  }

  return encodePng(size, size, rgba);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const png = renderIcon(size);
  fs.writeFileSync(path.join(OUT_DIR, `icon-${size}.png`), png);
}
console.log(`Generated Tavriqelo ScreenGuide icons (${SIZES.join(', ')} px) in ${OUT_DIR}`);
