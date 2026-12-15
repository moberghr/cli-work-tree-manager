// Draws the source icon (512×512 PNG: the Dirigent mark, white on a Moberg Blue tile, the cue in coral);
// `tauri icon` turns it into icon.ico / icon.png. No image deps: raw RGBA
// rows, zlib, and the PNG chunks by hand.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const N = 512;
const px = Buffer.alloc(N * N * 4);
const set = (x, y, [r, g, b, a]) => {
  const i = (y * N + x) * 4;
  px[i] = r;
  px[i + 1] = g;
  px[i + 2] = b;
  px[i + 3] = a;
};
const inRounded = (x, y, r) => {
  const cx = Math.min(Math.max(x, r), N - 1 - r);
  const cy = Math.min(Math.max(y, r), N - 1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
// Distance from point to segment, for the chevron strokes.
const seg = (x, y, x1, y1, x2, y2) => {
  const dx = x2 - x1,
    dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
};
// The mark, in the 120-unit box docs/assets/dirigent-mark.svg is drawn in: a tilted hollow note head (the bowl of
// a d), its stem a tapered baton, the cue at its tip. Which part a point is in: 0 none, 1 white, 2 the cue.
const SCALE = (N * 0.66) / 120;
const OFFSET = (N - 120 * SCALE) / 2;
const TILT = (24 * Math.PI) / 180;
const BATON = [
  [64, 90],
  [77, 82],
  [100, 13],
  [93, 11],
];
const inBaton = (u, v) =>
  BATON.every(([x1, y1], i) => {
    const [x2, y2] = BATON[(i + 1) % BATON.length];
    return (x2 - x1) * (v - y1) - (y2 - y1) * (u - x1) <= 0;
  });
const part = (x, y) => {
  const u = (x - OFFSET) / SCALE;
  const v = (y - OFFSET) / SCALE;
  if ((u - 96.5) ** 2 + (v - 11) ** 2 <= 9.5 ** 2) return 2;
  const dx = u - 45;
  const dy = v - 83;
  const ex = dx * Math.cos(TILT) - dy * Math.sin(TILT);
  const ey = dx * Math.sin(TILT) + dy * Math.cos(TILT);
  const head = (ex / 34) ** 2 + (ey / 26) ** 2 <= 1 && (ex / 20) ** 2 + (ey / 12) ** 2 >= 1;
  return head || inBaton(u, v) ? 1 : 0;
};
const TILE = [67, 12, 218];
const INK = [TILE, [255, 255, 255], [255, 122, 92]];
const SS = 4; // samples a side, so edges are smooth
for (let y = 0; y < N; y++) {
  for (let x = 0; x < N; x++) {
    if (!inRounded(x, y, 96)) {
      set(x, y, [0, 0, 0, 0]);
      continue;
    }
    const sum = [0, 0, 0];
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const c = INK[part(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS)];
        sum[0] += c[0];
        sum[1] += c[1];
        sum[2] += c[2];
      }
    }
    set(x, y, [...sum.map((n) => Math.round(n / (SS * SS))), 255]);
  }
}
// --dev: the dev app's icon (tauri.dev.conf.json) — the same tile with an
// amber band and DEV across it, so the taskbar tells it from the installed app.
const DEV = process.argv.includes('--dev');
if (DEV) {
  const strokes = [
    // D
    [128, 398, 128, 466],
    [128, 398, 166, 398],
    [166, 398, 194, 418],
    [194, 418, 194, 446],
    [194, 446, 166, 466],
    [166, 466, 128, 466],
    // E
    [224, 398, 224, 466],
    [224, 398, 282, 398],
    [224, 432, 272, 432],
    [224, 466, 282, 466],
    // V
    [310, 398, 346, 466],
    [346, 466, 382, 398],
  ];
  for (let y = 384; y <= 480; y++) {
    for (let x = 0; x < N; x++) {
      if (!inRounded(x, y, 96)) continue;
      const ink = strokes.some(([x1, y1, x2, y2]) => seg(x, y, x1, y1, x2, y2) < 9);
      set(x, y, ink ? [30, 30, 30, 255] : [245, 166, 35, 255]);
    }
  }
}

const raw = Buffer.alloc(N * (N * 4 + 1));
for (let y = 0; y < N; y++) px.copy(raw, y * (N * 4 + 1) + 1, y * N * 4, (y + 1) * N * 4);

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(N, 0);
ihdr.writeUInt32BE(N, 4);
ihdr[8] = 8;
ihdr[9] = 6; // 8-bit RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw)),
  chunk('IEND', Buffer.alloc(0)),
]);
const out = path.join(import.meta.dirname, '..', 'src-tauri', 'icons', DEV ? 'source-dev.png' : 'source.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log('wrote', out);
