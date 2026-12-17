import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SERVER_PORT } from '@yt-hub/shared';
import QRCode from 'qrcode';
import { WebSocketServer } from 'ws';
import { isLoopbackAddress, PairingManager } from './auth.js';
import { ensureTlsCertificates } from './certs.js';
import { HubState } from './hub-state.js';
import { buildPairingUrls } from './network.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.zip': 'application/zip',
  '.wav': 'audio/wav',
  '.ico': 'image/x-icon'
};

export interface HubServerOptions {
  port?: number;
  httpsPort?: number | null;
  host?: string;
  dataDir?: string;
  remoteDistDir?: string;
}

export interface HubServerInstance {
  port: number;
  httpsPort: number | null;
  host: string;
  pairing: PairingManager;
  hub: HubState;
  getPairingInfo: () => Promise<{
    pin: string;
    token: string;
    httpPort: number;
    httpsPort: number | null;
    primaryUrl: string;
    urls: ReturnType<typeof buildPairingUrls>['urls'];
    qrSvg: string;
  }>;
  close: () => Promise<void>;
}

function defaultRemoteDistDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, '../../remote/dist');
}

function buildSilenceWav(seconds = 10): Buffer {
  const sampleRate = 8000;
  const numSamples = sampleRate * seconds;
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  // -90 dBFS alternating LSB keeps iOS AVAudioSession active while remaining inaudible
  for (let i = 0; i < numSamples; i++) {
    buf.writeInt16LE(i % 2 === 0 ? 1 : 0, 44 + i * 2);
  }
  return buf;
}

const SILENCE_WAV = buildSilenceWav(10);

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(json);
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 16_384): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function applyLocalCors(req: http.IncomingMessage, res: http.ServerResponse): void {
  const origin = req.headers.origin;
  if (!origin) return;
  if (
    origin.startsWith('chrome-extension://') ||
    origin.startsWith('http://localhost') ||
    origin.startsWith('http://127.0.0.1')
  ) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }
}

function extractBearerToken(req: http.IncomingMessage, url: URL): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return url.searchParams.get('token');
}

export async function createHubServer(options: HubServerOptions = {}): Promise<HubServerInstance> {
  const requestedHttpPort = options.port ?? DEFAULT_SERVER_PORT;
  const requestedHttpsPort =
    options.httpsPort === undefined ? Number(process.env.HTTPS_PORT ?? DEFAULT_SERVER_PORT + 1) : options.httpsPort;
  const host = options.host ?? '0.0.0.0';
  const pairing = new PairingManager(options.dataDir);
  const hub = new HubState();
  const remoteDistDir = path.resolve(options.remoteDistDir ?? defaultRemoteDistDir());

  let boundHttpPort = requestedHttpPort;
  let boundHttpsPort: number | null = requestedHttpsPort;

  const tlsBundle = requestedHttpsPort !== null ? ensureTlsCertificates(options.dataDir) : null;

  const getPairingInfo = async () => {
    const creds = pairing.getCredentials();
    const { primaryUrl, urls } = buildPairingUrls(boundHttpPort, boundHttpsPort, creds.token);
    const qrSvg = await QRCode.toString(primaryUrl, {
      type: 'svg',
      margin: 1,
      width: 240,
      color: { dark: '#0f172a', light: '#ffffff' }
    });
    return {
      pin: creds.pin,
      token: creds.token,
      httpPort: boundHttpPort,
      httpsPort: boundHttpsPort,
      primaryUrl,
      urls,
      qrSvg
    };
  };

  const requestHandler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    applyLocalCors(req, res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (url.pathname === '/health' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, httpPort: boundHttpPort, httpsPort: boundHttpsPort, ...hub.getStats() });
      return;
    }

    if (url.pathname === '/api/info' && req.method === 'GET') {
      sendJson(res, 200, { httpPort: boundHttpPort, httpsPort: boundHttpsPort });
      return;
    }

    if (url.pathname === '/ca.crt' && req.method === 'GET') {
      if (!tlsBundle) {
        res.writeHead(404);
        res.end('HTTPS not enabled');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/x-x509-ca-cert',
        'Content-Disposition': 'attachment; filename="yt-hub-ca.crt"',
        'Cache-Control': 'no-store'
      });
      res.end(tlsBundle.caCertPem);
      return;
    }

    if (url.pathname === '/silence.wav' && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Content-Length': String(SILENCE_WAV.length),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=3600'
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(SILENCE_WAV);
      }
      return;
    }

    if (url.pathname === '/api/pairing' && req.method === 'GET') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        sendJson(res, 403, { error: 'Pairing details are only accessible from localhost' });
        return;
      }
      sendJson(res, 200, await getPairingInfo());
      return;
    }

    if (url.pathname === '/api/pairing/reset' && req.method === 'POST') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        sendJson(res, 403, { error: 'Pairing reset is only accessible from localhost' });
        return;
      }
      pairing.resetCredentials();
      hub.disconnectAllRemotes('Pairing credentials reset');
      sendJson(res, 200, await getPairingInfo());
      return;
    }

    if (url.pathname === '/api/pair' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const pin = typeof body.pin === 'string' ? body.pin : '';
        const clientKey = req.socket.remoteAddress ?? 'unknown';
        const result = pairing.verifyPin(pin, clientKey);
        if (result.rateLimited) {
          sendJson(res, 429, { error: 'Demasiados intentos. Espera un minuto.' });
          return;
        }
        if (!result.ok) {
          sendJson(res, 401, { error: 'PIN incorrecto' });
          return;
        }
        sendJson(res, 200, { ok: true, token: pairing.getCredentials().token });
      } catch {
        sendJson(res, 400, { error: 'Invalid request body' });
      }
      return;
    }

    if (url.pathname === '/api/session' && req.method === 'GET') {
      const token = extractBearerToken(req, url);
      if (!pairing.verifyToken(token)) {
        sendJson(res, 401, { ok: false });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    // Serve static files for the iPhone Remote PWA
    if (req.method === 'GET' || req.method === 'HEAD') {
      const reqPath = url.pathname === '/' ? '/index.html' : url.pathname;
      const safeRelPath = path.normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, '');
      let targetPath = path.resolve(remoteDistDir, `.${safeRelPath.startsWith('/') ? '' : '/'}${safeRelPath}`);

      if (!targetPath.startsWith(remoteDistDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
        const notFoundPage = path.join(remoteDistDir, '404.html');
        if (fs.existsSync(notFoundPage)) {
          res.writeHead(404, { 'Content-Type': MIME_TYPES['.html'], 'Cache-Control': 'no-cache' });
          res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(notFoundPage));
          return;
        }
        if (path.extname(targetPath)) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        targetPath = path.join(remoteDistDir, 'index.html');
      }

      if (!fs.existsSync(targetPath)) {
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Remote UI not built yet. Run "npm run build" first.');
        return;
      }

      const ext = path.extname(targetPath).toLowerCase();
      const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
      const data = fs.readFileSync(targetPath);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600'
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(data);
      }
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  };

  const httpServer = http.createServer(requestHandler);
  const httpsServer = tlsBundle
    ? https.createServer({ key: tlsBundle.keyPem, cert: tlsBundle.certPem }, requestHandler)
    : null;

  const wss = new WebSocketServer({ noServer: true });

  const attachUpgrade = (srv: http.Server | https.Server) => {
    srv.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname !== '/ws') {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      const role = url.searchParams.get('role');
      if (role === 'extension') {
        if (!isLoopbackAddress(req.socket.remoteAddress)) {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          hub.attachExtension(ws);
        });
        return;
      }

      if (role === 'remote') {
        const token = url.searchParams.get('token');
        if (!pairing.verifyToken(token)) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          hub.attachRemote(ws);
        });
        return;
      }

      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
    });
  };

  attachUpgrade(httpServer);
  if (httpsServer) attachUpgrade(httpsServer);

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(requestedHttpPort, host, () => {
      httpServer.removeListener('error', reject);
      const addr = httpServer.address();
      if (addr && typeof addr === 'object') {
        boundHttpPort = addr.port;
      }
      resolve();
    });
  });

  if (httpsServer && requestedHttpsPort !== null) {
    await new Promise<void>((resolve, reject) => {
      httpsServer.once('error', reject);
      httpsServer.listen(requestedHttpsPort, host, () => {
        httpsServer.removeListener('error', reject);
        const addr = httpsServer.address();
        if (addr && typeof addr === 'object') {
          boundHttpsPort = addr.port;
        }
        resolve();
      });
    });
  } else {
    boundHttpsPort = null;
  }

  return {
    port: boundHttpPort,
    httpsPort: boundHttpsPort,
    host,
    pairing,
    hub,
    getPairingInfo,
    close: async () => {
      hub.destroy();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      if (httpsServer) {
        await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
      }
    }
  };
}
