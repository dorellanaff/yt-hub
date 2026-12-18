import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
import esbuild from 'esbuild';

const root = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(root, 'src');
const distDir = path.join(root, 'dist');

fs.mkdirSync(distDir, { recursive: true });



// The local bridge serves /silence.wav dynamically; on static hosting (Vercel) we ship the file.
// -90 dBFS alternating LSB keeps the iOS AVAudioSession active while remaining inaudible.
function buildSilenceWav(seconds = 2) {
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

for (const file of [
  'index.html', 'extension.html', '404.html', 'privacy.html', 'vp-test.html', 'styles.css', 'manifest.webmanifest', 'sw.js',
  'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png', 'favicon-32.png'
]) {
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
