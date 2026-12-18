import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { iconSvg, maskableSvg, smallSvg, promoSvg } from './logo.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const png = (svg, w) => new Resvg(svg, { fitTo: { mode: 'width', value: w }, font: { loadSystemFonts: true } }).render().asPng();
const out = (rel, buf) => {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, buf);
};

// Extension (Chrome Web Store needs 128; 16/32/48 for toolbar + management page)
for (const s of [16, 32, 48, 128]) out(`packages/extension/src/icons/icon${s}.png`, png(s <= 32 ? smallSvg : iconSvg, s));

// PWA
const remote = 'packages/remote/src';
out(`${remote}/icon.svg`, iconSvg);
out(`${remote}/icon-192.png`, png(iconSvg, 192));
out(`${remote}/icon-512.png`, png(iconSvg, 512));
out(`${remote}/icon-maskable-512.png`, png(maskableSvg, 512));
out(`${remote}/apple-touch-icon.png`, png(maskableSvg, 180)); // iOS applies its own rounding
out(`${remote}/favicon-32.png`, png(smallSvg, 32));

// Store listing assets
out('store/logo-128.png', png(iconSvg, 128));
out('store/promo-small-440x280.png', png(promoSvg(440, 280), 440));
out('store/promo-marquee-1400x560.png', png(promoSvg(1400, 560), 1400));
console.log('icons generated');
