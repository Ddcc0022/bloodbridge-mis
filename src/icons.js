/**
 * Zero-dependency PNG icon generator using Node built-in zlib.
 * Generates crisp BloodBridge app icons for PWA installation on Android, iOS, and Desktop.
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 6 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

function setPixel(buf, size, x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= size || y >= size) return;
  const idx = (y * size + x) * 4;
  buf[idx] = r;
  buf[idx + 1] = g;
  buf[idx + 2] = b;
  buf[idx + 3] = a;
}

function drawBloodBridgeIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const cornerR = size * 0.22;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      // Rounded square mask
      const dx = Math.max(0, Math.abs(x + 0.5 - cx) - (size / 2 - cornerR));
      const dy = Math.max(0, Math.abs(y + 0.5 - cy) - (size / 2 - cornerR));
      const inRoundedRect = dx * dx + dy * dy <= cornerR * cornerR;

      if (!inRoundedRect) {
        setPixel(buf, size, x, y, 0, 0, 0, 0);
        continue;
      }

      // Rich clinical crimson gradient background
      const t = (x + y) / (2 * size);
      const bgR = Math.round(220 - t * 45);
      const bgG = Math.round(38 - t * 18);
      const bgB = Math.round(38 + t * 14);
      setPixel(buf, size, x, y, bgR, bgG, bgB, 255);

      // Normalized coordinates [-1, 1]
      const nx = (x - cx) / (size * 0.36);
      const ny = (y - cy) / (size * 0.36);

      // Radar pulse ring
      const distCenter = Math.hypot(nx, ny);
      if (Math.abs(distCenter - 1.15) < 0.055) {
        setPixel(buf, size, x, y, 255, 220, 220, 170);
      }

      // White blood drop silhouette in center
      let insideDrop = false;
      const dropY = ny - 0.12;
      if (dropY >= -0.82 && dropY <= 0.65) {
        if (dropY < 0.05) {
          // Pointed upper half
          const halfW = ((dropY + 0.82) / 0.87) * 0.56;
          if (Math.abs(nx) <= halfW) insideDrop = true;
        } else {
          // Circular lower bulb
          const bulbDist = Math.hypot(nx, dropY - 0.05);
          if (bulbDist <= 0.56) insideDrop = true;
        }
      }

      if (insideDrop) {
        // Red medical plus sign / bridge pulse inside white drop
        const inPlusH = Math.abs(nx) < 0.25 && Math.abs(dropY - 0.14) < 0.08;
        const inPlusV = Math.abs(nx) < 0.08 && Math.abs(dropY - 0.14) < 0.25;
        if (inPlusH || inPlusV) {
          setPixel(buf, size, x, y, 210, 30, 40, 255);
        } else {
          setPixel(buf, size, x, y, 255, 255, 255, 255);
        }
      }
    }
  }

  return encodePNG(size, size, buf);
}

function drawLoginBanner(width, height) {
  const buf = Buffer.alloc(width * height * 4);
  const cx = width / 2;
  const cy = height * 0.42;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const t = y / height;
      const r = Math.round(22 + t * 14);
      const g = Math.round(59 + t * 22);
      const b = Math.round(96 + t * 28);
      setPixel(buf, width, x, y, r, g, b, 255);

      const dist = Math.hypot(x - cx, y - cy);
      if (Math.abs(dist - 88) < 1.8 || Math.abs(dist - 128) < 1.3 || Math.abs(dist - 166) < 1.0) {
        setPixel(buf, width, x, y, 242, 140, 40, 170);
      }

      const nx = (x - cx) / 48;
      const ny = (y - cy) / 48;
      let insideDrop = false;
      const dropY = ny - 0.1;
      if (dropY >= -0.85 && dropY <= 0.65) {
        if (dropY < 0.05) {
          const halfW = ((dropY + 0.85) / 0.9) * 0.56;
          if (Math.abs(nx) <= halfW) insideDrop = true;
        } else if (Math.hypot(nx, dropY - 0.05) <= 0.56) {
          insideDrop = true;
        }
      }

      if (insideDrop) {
        const inPlusH = Math.abs(nx) < 0.24 && Math.abs(dropY - 0.14) < 0.08;
        const inPlusV = Math.abs(nx) < 0.08 && Math.abs(dropY - 0.14) < 0.24;
        if (inPlusH || inPlusV) {
          setPixel(buf, width, x, y, 255, 255, 255, 255);
        } else {
          setPixel(buf, width, x, y, 192, 57, 43, 255);
        }
      }
    }
  }
  return encodePNG(width, height, buf);
}

function ensureIcons(iconsDir) {
  const targets = [
    { name: 'icon-192.png', size: 192 },
    { name: 'icon-512.png', size: 512 },
    { name: 'badge-72.png', size: 72 },
    { name: 'login-banner.png', width: 380, height: 480 }
  ];
  if (targets.every((item) => fs.existsSync(path.join(iconsDir, item.name)))) {
    return;
  }
  fs.mkdirSync(iconsDir, { recursive: true });
  for (const item of targets) {
    const filePath = path.join(iconsDir, item.name);
    if (!fs.existsSync(filePath)) {
      if (item.width) {
        fs.writeFileSync(filePath, drawLoginBanner(item.width, item.height));
      } else {
        fs.writeFileSync(filePath, drawBloodBridgeIcon(item.size));
      }
    }
  }
}

module.exports = { ensureIcons };
