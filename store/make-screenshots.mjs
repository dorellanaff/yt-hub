// Genera store/screenshots/01..05.png (1280x800) con la PWA y el popup REALES (de los dist/ ya
// construidos) alimentados con datos de ejemplo ficticios. Sin red: WebSocket y chrome.* simulados.
//
//   npm run build   (con RELAY_URL/REMOTE_URL)  &&  node store/make-screenshots.mjs
//
// Requiere Playwright + Chromium. Variables opcionales:
//   PLAYWRIGHT_PATH  carpeta del módulo `playwright`      (defecto: ~/security-scans/node_modules/playwright)
//   CHROME_PATH      binario de Chromium                   (defecto: el de ~/.cache/ms-playwright)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'store', 'screenshots');
const pwaDir = path.join(root, 'packages', 'remote', 'dist');
const popupDir = path.join(root, 'packages', 'extension', 'dist');

const require = createRequire(import.meta.url);
const pwPath = process.env.PLAYWRIGHT_PATH ?? path.join(os.homedir(), 'security-scans/node_modules/playwright');
const { chromium } = require(fs.existsSync(pwPath) ? pwPath : 'playwright');
const chromePath =
  process.env.CHROME_PATH ??
  (() => {
    const base = path.join(os.homedir(), '.cache/ms-playwright');
    const dir = fs.existsSync(base) ? fs.readdirSync(base).find((d) => /^chromium-\d+$/.test(d)) : null;
    return dir ? path.join(base, dir, 'chrome-linux64', 'chrome') : undefined;
  })();

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

function serve(dir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p.endsWith('/')) p += 'index.html';
      const file = path.join(dir, path.normalize(p));
      if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

// ------------------------------------------------------------------ datos de ejemplo

const art = (h1, h2, h3) =>
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${h1},55%,22%)"/><stop offset=".6" stop-color="hsl(${h2},75%,58%)"/><stop offset="1" stop-color="hsl(${h3},70%,28%)"/></linearGradient></defs><rect width="300" height="300" fill="url(#g)"/><circle cx="150" cy="150" r="62" fill="hsl(${h3 + 25},90%,72%)"/><polygon points="0,300 0,205 60,170 105,205 160,140 220,200 270,175 300,200 300,300" fill="hsl(${h1},45%,12%)"/></svg>`
  );

const TRACKS = [
  ['Midnight Drive', 'Neon Harbor', 280, 330, 340],
  ['Glass Horizon', 'Neon Harbor', 200, 260, 280],
  ['Paper Satellites', 'Luma Park', 20, 340, 10],
  ['Slow Orbit', 'Aurora Fields', 160, 190, 220],
  ['Afterglow Avenue', 'Neon Harbor', 300, 20, 350],
  ['Static Bloom', 'Luma Park', 120, 160, 190],
  ['Velvet Static', 'Aurora Fields', 240, 280, 300],
  ['Last Train Home', 'Luma Park', 30, 10, 350]
];

const queue = Array.from({ length: 18 }, (_, i) => {
  const t = TRACKS[i % TRACKS.length];
  return { index: i, title: t[0], artist: t[1], duration: '3:42', thumbnail: art(t[2], t[3], t[4]), isCurrent: i === 0 };
});

const player = {
  tabId: 1,
  site: 'ytmusic',
  isPwa: true,
  title: 'Midnight Drive',
  artist: 'Neon Harbor',
  thumbnail: art(280, 330, 340),
  url: 'https://music.youtube.com/watch?v=demo',
  isPlaying: true,
  currentTime: 84,
  duration: 222,
  volume: 0.7,
  muted: false,
  likeState: 'none',
  shuffleActive: false,
  repeatActive: false,
  queue,
  updatedAt: 0 // se fija en el navegador
};

const tabs = [
  { tabId: 1, site: 'ytmusic', isPwa: true, title: 'Midnight Drive', artist: 'Neon Harbor', isPlaying: true, thumbnail: player.thumbnail, url: player.url },
  { tabId: 2, site: 'youtube', isPwa: false, title: 'Lo-fi mix', artist: 'Canal de ejemplo', isPlaying: false, thumbnail: art(200, 230, 250), url: 'https://www.youtube.com/watch?v=demo2' }
];

const searchResults = TRACKS.map((t, i) => ({
  videoId: `demoVideo${String(i).padStart(2, '0')}`.slice(0, 11),
  title: t[0],
  subtitle: `${t[1]} • ${i % 2 ? 'Night Signals' : 'Midnight Drive'} • ${3 + (i % 3)}:${String(10 + i * 7).slice(-2)}`,
  thumbnail: art(t[2], t[3], t[4])
}));

const devices = [
  { id: 'room-oficina', token: 't1', name: 'PC de la oficina' },
  { id: 'room-macbook', token: 't2', name: 'MacBook de casa' },
  { id: 'room-sala', token: 't3', name: 'Computadora sala' }
];

// ------------------------------------------------------------------ mocks en el navegador

function pwaInit({ player, tabs, results, devices, paired }) {
  const T = Date.now();
  Date.now = () => T;
  player.updatedAt = T;
  if (paired) {
    localStorage.setItem('yt_hub_token', 't2');
    localStorage.setItem('yt_hub_room', 'room-macbook');
    localStorage.setItem('yt_hub_devices', JSON.stringify(devices));
  } else {
    localStorage.clear();
  }
  const snapshot = { extensionConnected: true, activeTabId: 1, tabs, player, serverTime: T };
  window.WebSocket = class {
    constructor() {
      this.readyState = 0;
      setTimeout(() => {
        this.readyState = 1;
        this.onopen && this.onopen({});
      }, 30);
    }
    emit(obj) {
      setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(obj) }), 20);
    }
    send(data) {
      if (data === 'ping') return setTimeout(() => this.onmessage && this.onmessage({ data: 'pong' }), 5);
      let m;
      try { m = JSON.parse(data); } catch { return; }
      if (m.type === 'remote:requestSnapshot') this.emit({ type: 'remote:snapshot', snapshot });
      if (m.type === 'command' && m.action === 'search') {
        this.emit({ type: 'remote:searchResults', payload: { query: m.query, site: m.site, results } });
      }
    }
    close() {}
  };
  Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
}

function popupInit({ snapshot }) {
  const T = Date.now();
  Date.now = () => T;
  snapshot.player.updatedAt = T;
  snapshot.serverTime = T;
  const handlers = {
    'popup:getSnapshot': () => ({ snapshot, serverConnected: true, serverUrl: '', mode: 'cloud', paired: true }),
    'popup:getCloudConfig': () => ({ mode: 'cloud', relayUrl: '', remoteUrl: 'https://yt-hub-remote.vercel.app', paired: true }),
    'popup:cloudStatus': () => ({ status: { deviceCount: 2, remoteCount: 1 }, paired: true }),
    'popup:cloudCode': () => ({ ok: true, code: 'K7M2-9XQP', expiresAt: T + 281_000, remoteUrl: 'https://yt-hub-remote.vercel.app' }),
    'popup:command': () => ({ snapshot })
  };
  window.chrome = {
    runtime: {
      sendMessage: async (msg) => (handlers[msg?.type] ? handlers[msg.type]() : {}),
      onMessage: { addListener() {} },
      getURL: (p) => p
    },
    tabs: { create() {}, query: async () => [] },
    storage: { local: { get: async () => ({}), set: async () => {} } },
    i18n: { getMessage: () => '' }
  };
}

// ------------------------------------------------------------------ composición

const BG = `radial-gradient(circle at 12% -5%, #5a1a2c 0, transparent 46%), radial-gradient(circle at 100% 105%, #3a1f16 0, transparent 42%), #0a0a0f`;

function composeHtml({ pwaPort, popupPort, title, sub, items }) {
  const phone = (id, extra = '') => `
    <div class="phone" ${extra}><div class="screen"><iframe id="${id}" src="http://127.0.0.1:${pwaPort}/index.html"></iframe></div></div>`;
  const popup = (id) => `
    <div class="popup"><iframe id="${id}" src="http://127.0.0.1:${popupPort}/popup.html"></iframe></div>`;
  const right = items
    .map((it) => (it.kind === 'popup' ? popup(it.id) : phone(it.id, it.style ?? '')))
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0}
    html,body{width:1280px;height:800px;overflow:hidden;background:${BG};font-family:Inter,"Liberation Sans",Arimo,Arial,Helvetica,sans-serif;color:#fff}
    .left{position:absolute;left:84px;top:0;bottom:0;width:470px;display:flex;flex-direction:column;justify-content:center;gap:18px}
    .logo{width:64px;height:64px;border-radius:16px;box-shadow:0 0 38px rgba(255,60,90,.35)}
    h1{font-size:54px;line-height:1.05;font-weight:800;letter-spacing:-1px}
    p{font-size:22px;line-height:1.5;color:#c4c4cc}
    .right{position:absolute;right:20px;top:0;bottom:0;display:flex;align-items:center;gap:30px}
    .phone{width:336px;height:700px;padding:12px;border-radius:48px;background:#15161d;border:2px solid #2c2d3a;box-shadow:0 30px 80px rgba(0,0,0,.6)}
    .screen{width:100%;height:100%;border-radius:38px;overflow:hidden;background:#0b0c10;position:relative}
    .screen iframe{position:absolute;left:0;top:0;width:390px;height:844px;border:0;transform:scale(.7846);transform-origin:0 0}
    .popup{width:306px;height:502px;border-radius:16px;overflow:hidden;border:1px solid #2a2b36;box-shadow:0 24px 60px rgba(0,0,0,.55);position:relative;align-self:center}
    .popup iframe{position:absolute;left:0;top:0;width:360px;height:590px;border:0;transform:scale(.85);transform-origin:0 0}
  </style></head><body>
    <div class="left"><img class="logo" src="http://127.0.0.1:${pwaPort}/icon-192.png"><h1>${title}</h1><p>${sub}</p></div>
    <div class="right">${right}</div>
  </body></html>`;
}

const SCENES = [
  {
    file: '01.png',
    title: 'Tu YouTube, en el control de tu celular',
    sub: 'Reproduce, pausa, cambia de canción y ajusta el volumen de tu computadora desde donde estés.',
    items: [{ kind: 'popup', id: 'popup' }, { kind: 'phone', id: 'phone' }],
    paired: true,
    run: async () => {}
  },
  {
    file: '02.png',
    title: 'Busca y reproduce desde el celular',
    sub: 'Escribe una canción o un video, elige un resultado y suena en tu computadora al instante.',
    items: [{ kind: 'phone', id: 'phone' }],
    paired: true,
    run: async ({ frames }) => {
      const f = frames.phone;
      await f.click('#search-btn');
      await f.fill('#search-input', 'neon harbor');
      await f.press('#search-input', 'Enter');
      await f.waitForSelector('#search-results .sheet-item');
    }
  },
  {
    file: '03.png',
    title: 'Empareja con un código de un solo uso',
    sub: 'Escanea el QR o escribe el código. Válido 5 minutos, sin cuentas ni contraseñas.',
    items: [{ kind: 'popup', id: 'popup' }, { kind: 'phone', id: 'phone' }],
    paired: false,
    run: async ({ frames }) => {
      const p = frames.popup;
      await p.click('#nav-phone');
      await p.click('#gen-code-btn');
      await p.waitForSelector('#cloud-code:not(.hidden)');
      await frames.phone.fill('#pin-input', 'K7M2-9XQP');
      // El popup se desplaza solo al mostrar el QR: volver al origen.
      await p.evaluate(() => {
        document.querySelectorAll('*').forEach((el) => {
          el.scrollTop = 0;
          el.scrollLeft = 0;
        });
      });
    }
  },
  {
    file: '04.png',
    title: 'Varias computadoras, un solo control',
    sub: 'Empareja tu PC, tu Mac y la de la oficina, y cambia entre ellas con un toque.',
    items: [{ kind: 'phone', id: 'phone' }, { kind: 'phone', id: 'phone2' }],
    paired: true,
    run: async ({ frames }) => {
      await frames.phone.click('#devices-btn');
      await frames.phone.waitForSelector('#devices-list > *');
    }
  },
  {
    file: '05.png',
    title: 'Control total, incluso con la pantalla bloqueada',
    sub: 'Portada, cola, me gusta, progreso y volumen. Desliza la portada para cambiar de canción.',
    items: [{ kind: 'phone', id: 'phone' }],
    paired: true,
    run: async () => {}
  }
];

// ------------------------------------------------------------------ ejecución

const pwa = await serve(pwaDir);
const popup = await serve(popupDir);
let currentHtml = '';
const compose = await new Promise((resolve) => {
  const server = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(currentHtml));
  server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
});
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ executablePath: chromePath, args: ['--no-sandbox'] });

for (const scene of SCENES) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, serviceWorkers: 'block', locale: 'es-EC' });
  // El relay no existe en la captura: la sesión siempre es válida.
  await ctx.route(/\/api\/rooms\/[^/]+\/session/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  const snapshot = { extensionConnected: true, activeTabId: 1, tabs, player: structuredClone(player) };
  // addInitScript con funciones serializadas: se pasan como texto para poder cerrar sobre los datos.
  await ctx.addInitScript(`(() => {
    const port = location.port;
    const pwaInit = ${pwaInit.toString()};
    const popupInit = ${popupInit.toString()};
    if (port === '${pwa.port}') pwaInit(${JSON.stringify({ player: structuredClone(player), tabs, results: searchResults, devices, paired: scene.paired })});
    if (port === '${popup.port}') popupInit(${JSON.stringify({ snapshot })});
  })();`);

  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.warn('  pageerror:', e.message));
  page.on('console', (m) => process.env.DEBUG_SHOTS && console.log('  console:', m.type(), m.text()));
  currentHtml = composeHtml({ pwaPort: pwa.port, popupPort: popup.port, title: scene.title, sub: scene.sub, items: scene.items });
  await page.goto(`http://127.0.0.1:${compose.port}/`);
  await page.waitForLoadState('load');
  const frames = {};
  for (const it of scene.items) frames[it.id] = await (await page.$(`#${it.id}`)).contentFrame();
  await page.waitForTimeout(1500);
  await scene.run({ frames });
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(outDir, scene.file) });
  console.log('ok', scene.file);
  await ctx.close();
}

await browser.close();
pwa.server.close();
popup.server.close();
compose.server.close();
