import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import esbuild from 'esbuild';

const root = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(root, 'src');
const distDir = path.join(root, 'dist');

fs.mkdirSync(path.join(distDir, 'icons'), { recursive: true });

// Minimal pure-Node PNG generator so Chrome extension icons need no binary assets in git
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
  const r = size * 0.42;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const dist = Math.hypot(dx, dy);

      // Triangle play symbol inside circle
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
          // Coral/pink gradient
          const t = (x + y) / (2 * size);
          raw[idx] = 255;
          raw[idx + 1] = Math.round(45 + t * 62);
          raw[idx + 2] = Math.round(85 - t * 32);
          raw[idx + 3] = 255;
        }
      } else {
        // Rounded dark background
        raw[idx] = 15;
        raw[idx + 1] = 17;
        raw[idx + 2] = 24;
        raw[idx + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = zlib.deflateSync(raw);

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

for (const size of [16, 48, 128]) {
  fs.writeFileSync(path.join(distDir, 'icons', `icon${size}.png`), generateIconPng(size));
}

// Where the cloud relay (Cloudflare Worker) and the remote PWA (Vercel) live.
// Override at build time:  RELAY_URL=https://... REMOTE_URL=https://... npm run build
const RELAY_URL = process.env.RELAY_URL ?? 'http://localhost:8787';
const REMOTE_URL =
  process.env.REMOTE_URL ??
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:5173');
const define = {
  __RELAY_URL__: JSON.stringify(RELAY_URL),
  __REMOTE_URL__: JSON.stringify(REMOTE_URL)
};

// Firefox exposes the promise-based API as `browser`; alias it so the shared `chrome.*` code works.
const firefoxBanner = {
  js: "if (typeof globalThis.browser !== 'undefined') { globalThis.chrome = globalThis.browser; }"
};

function copyIcons(outDir) {
  fs.mkdirSync(path.join(outDir, 'icons'), { recursive: true });
  for (const size of [16, 48, 128]) {
    fs.copyFileSync(path.join(distDir, 'icons', `icon${size}.png`), path.join(outDir, 'icons', `icon${size}.png`));
  }
}

async function buildTarget({ outDir, firefox }) {
  fs.mkdirSync(outDir, { recursive: true });
  const common = {
    bundle: true,
    platform: 'browser',
    sourcemap: true,
    define,
    banner: firefox ? firefoxBanner : undefined
  };

  await esbuild.build({
    ...common,
    entryPoints: [path.join(srcDir, 'content-script.ts')],
    format: 'iife',
    target: firefox ? ['firefox115'] : ['chrome120'],
    outfile: path.join(outDir, 'content-script.js')
  });

  // Firefox MV2 background page: classic script (no module/service-worker semantics).
  await esbuild.build({
    ...common,
    entryPoints: [path.join(srcDir, 'background.ts')],
    format: firefox ? 'iife' : 'esm',
    target: firefox ? ['firefox115'] : ['chrome120'],
    outdir: outDir
  });

  await esbuild.build({
    ...common,
    entryPoints: [path.join(srcDir, 'popup.ts')],
    format: 'esm',
    target: firefox ? ['firefox115'] : ['chrome120'],
    outdir: outDir
  });

  for (const file of ['popup.html', 'popup.css']) {
    fs.copyFileSync(path.join(srcDir, file), path.join(outDir, file));
  }
  if (outDir !== distDir) copyIcons(outDir);
}

// Chrome / Edge / Brave / Opera (Chromium, Manifest V3)
await buildTarget({ outDir: distDir, firefox: false });
fs.copyFileSync(path.join(srcDir, 'manifest.json'), path.join(distDir, 'manifest.json'));

// Firefox: Manifest V2 with a persistent background page (MV3 event pages cannot hold a socket open).
const firefoxDir = path.join(root, 'dist-firefox');
fs.rmSync(firefoxDir, { recursive: true, force: true });
await buildTarget({ outDir: firefoxDir, firefox: true });
const mv3 = JSON.parse(fs.readFileSync(path.join(srcDir, 'manifest.json'), 'utf8'));
const mv2 = {
  manifest_version: 2,
  name: mv3.name,
  version: mv3.version,
  description: mv3.description,
  icons: mv3.icons,
  permissions: [...mv3.permissions.filter((p) => p !== 'scripting'), 'scripting', ...mv3.host_permissions],
  browser_action: {
    default_popup: mv3.action.default_popup,
    default_title: mv3.action.default_title,
    default_icon: mv3.action.default_icon
  },
  background: { scripts: ['background.js'], persistent: true },
  content_scripts: mv3.content_scripts,
  browser_specific_settings: { gecko: { id: 'yt-hub@local', strict_min_version: '115.0' } }
};
fs.writeFileSync(path.join(firefoxDir, 'manifest.json'), JSON.stringify(mv2, null, 2));

console.log(`Built @yt-hub/extension -> dist/ (Chromium) and dist-firefox/ (Firefox)\n  relay:  ${RELAY_URL}\n  remote: ${REMOTE_URL}`);
