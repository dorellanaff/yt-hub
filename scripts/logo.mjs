// Single source of truth for the YT Hub logo. Run: node scripts/make-icons.mjs
const defs = `
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#2a1022"/>
      <stop offset="1" stop-color="#0b0c10"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.25" cy="0.15" r="0.9">
      <stop offset="0" stop-color="#ff2d55" stop-opacity="0.38"/>
      <stop offset="1" stop-color="#ff2d55" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ff2d55"/>
      <stop offset="1" stop-color="#ff7a30"/>
    </linearGradient>
  </defs>`;

// mark drawn in a 128x128 space, centred
const mark = `
  <g transform="translate(-10 0)">
    <path d="M34 36 L34 92 L82 64 Z" fill="url(#g)" stroke="url(#g)" stroke-width="12" stroke-linejoin="round"/>
    <path d="M94.1 44 A44 44 0 0 1 94.1 84" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" opacity="0.95"/>
    <path d="M106.5 31 A60 60 0 0 1 106.5 97" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" opacity="0.55"/>
  </g>`;

// rounded app icon (transparent corners)
export const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">${defs}
  <rect width="128" height="128" rx="29" fill="url(#bg)"/>
  <rect width="128" height="128" rx="29" fill="url(#glow)"/>
  ${mark}
</svg>`;

// full-bleed square, mark inside the 80% safe zone (maskable / apple-touch)
export const maskableSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">${defs}
  <rect width="128" height="128" fill="url(#bg)"/>
  <rect width="128" height="128" fill="url(#glow)"/>
  <g transform="translate(64 64) scale(0.78) translate(-64 -64)">${mark}</g>
</svg>`;

// 16/32px: heavier, no outer wave
export const smallSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">${defs}
  <rect width="128" height="128" rx="30" fill="url(#bg)"/>
  <path d="M40 32 L40 96 L96 64 Z" fill="url(#g)" stroke="url(#g)" stroke-width="14" stroke-linejoin="round"/>
</svg>`;

export const promoSvg = (w, h) => {
  const head = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${defs}
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <rect width="${w}" height="${h}" fill="url(#glow)"/>`;
  const font = 'font-family="Liberation Sans, Arial, sans-serif"';
  if (w < 800) {
    // compact tile: stacked and centred
    return `${head}
  <g transform="translate(${w / 2 - 55} 22) scale(${110 / 128})">${mark}</g>
  <text x="${w / 2}" y="186" text-anchor="middle" ${font} font-weight="700" font-size="38" fill="#fff">YT Hub</text>
  <text x="${w / 2}" y="218" text-anchor="middle" ${font} font-size="15" fill="#c9ccd6">Controla YouTube y YT Music</text>
  <text x="${w / 2}" y="240" text-anchor="middle" ${font} font-size="15" fill="#c9ccd6">desde tu celular</text>
</svg>`;
  }
  return `${head}
  <g transform="translate(${h * 0.12} ${h * 0.12}) scale(${(h * 0.76) / 128})">${mark}</g>
  <text x="${h * 0.98}" y="${h * 0.47}" ${font} font-weight="700" font-size="${h * 0.17}" fill="#fff">YT Hub</text>
  <text x="${h * 0.98}" y="${h * 0.62}" ${font} font-size="${h * 0.065}" fill="#c9ccd6">Controla YouTube y YT Music</text>
  <text x="${h * 0.98}" y="${h * 0.72}" ${font} font-size="${h * 0.065}" fill="#c9ccd6">desde tu celular, donde sea.</text>
</svg>`;
};
