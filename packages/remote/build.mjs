import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { zipSync } from 'fflate';
import esbuild from 'esbuild';

const root = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(root, 'src');
const distDir = path.join(root, 'dist');

fs.mkdirSync(distDir, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function generateIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.36;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const dist = Math.hypot(dx, dy);
      const nx = dx / r;
      const ny = dy / r;
      const inPlay = nx >= -0.26 && nx <= 0.46 && Math.abs(ny) <= (0.46 - nx) * 0.62;

      if (dist <= r) {
        if (inPlay) {
          raw[idx] = 255;
          raw[idx + 1] = 255;
          raw[idx + 2] = 255;
          raw[idx + 3] = 255;
        } else {
          const t = (x + y) / (2 * size);
          raw[idx] = 255;
          raw[idx + 1] = Math.round(45 + t * 62);
          raw[idx + 2] = Math.round(85 - t * 32);
          raw[idx + 3] = 255;
        }
      } else {
        raw[idx] = 11;
        raw[idx + 1] = 12;
        raw[idx + 2] = 16;
        raw[idx + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(raw);

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

fs.writeFileSync(path.join(distDir, 'icon-192.png'), generateIconPng(192));
fs.writeFileSync(path.join(distDir, 'icon-512.png'), generateIconPng(512));

// The local bridge serves /silence.wav dynamically; on static hosting (Vercel) we ship the file.
// -90 dBFS alternating LSB keeps the iOS AVAudioSession active while remaining inaudible.
function buildSilenceWav(seconds = 10) {
  const sampleRate = 8000;
  const numSamples = sampleRate * seconds;
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) buf.writeInt16LE(i % 2 === 0 ? 1 : 0, 44 + i * 2);
  return buf;
}
fs.writeFileSync(path.join(distDir, 'silence.wav'), buildSilenceWav());

// Cloud relay base URL (e.g. https://yt-hub-relay.<account>.workers.dev).
// Empty → legacy mode that talks to the same origin (local bridge server).
const RELAY_URL = process.env.RELAY_URL ?? '';

await esbuild.build({
  entryPoints: [path.join(srcDir, 'app.ts')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['safari16', 'chrome120'],
  minify: false,
  sourcemap: true,
  define: { __RELAY_URL__: JSON.stringify(RELAY_URL) },
  outfile: path.join(distDir, 'remote.js')
});

for (const file of ['index.html', 'extension.html', '404.html', 'styles.css', 'manifest.webmanifest', 'icon.svg', 'sw.js']) {
  fs.copyFileSync(path.join(srcDir, file), path.join(distDir, file));
}

// Ship the browser extension as downloadable zips (built earlier by @yt-hub/extension).
// Sourcemaps are left out; manifest.json must sit at the zip root.
function zipDir(dir) {
  const files = {};
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full, `${prefix}${entry.name}/`);
      else if (!entry.name.endsWith('.map')) files[`${prefix}${entry.name}`] = new Uint8Array(fs.readFileSync(full));
    }
  };
  walk(dir, '');
  return Buffer.from(zipSync(files, { level: 9 }));
}

const extRoot = path.resolve(root, '../extension');
const zips = [
  ['dist', 'yt-hub-extension-chrome.zip'],
  ['dist-firefox', 'yt-hub-extension-firefox.zip']
];
for (const [folder, name] of zips) {
  const dir = path.join(extRoot, folder);
  if (fs.existsSync(path.join(dir, 'manifest.json'))) {
    fs.writeFileSync(path.join(distDir, name), zipDir(dir));
    console.log(`  + ${name}`);
  } else {
    console.log(`  (skipped ${name}: build @yt-hub/extension first)`);
  }
}

console.log(`Built @yt-hub/remote -> dist/ (relay: ${RELAY_URL || 'same-origin local bridge'})`);
