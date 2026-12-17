import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface PairingCredentials {
  pin: string;
  token: string;
}

const MAX_PIN_ATTEMPTS = 10;
const PIN_WINDOW_MS = 60_000;

function generatePin(): string {
  const num = crypto.randomInt(0, 1_000_000);
  return String(num).padStart(6, '0');
}

function generateToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false;
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}

export class PairingManager {
  private readonly filePath: string;
  private credentials: PairingCredentials;
  private failedAttempts: Map<string, number[]> = new Map();

  constructor(dataDir?: string) {
    const baseDir = dataDir ?? path.join(os.homedir(), '.yt-hub');
    this.filePath = path.join(baseDir, 'pairing.json');
    this.credentials = this.loadOrCreate();
  }

  private loadOrCreate(): PairingCredentials {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PairingCredentials>;
      if (
        typeof parsed.pin === 'string' &&
        /^\d{6}$/.test(parsed.pin) &&
        typeof parsed.token === 'string' &&
        parsed.token.length >= 32
      ) {
        return { pin: parsed.pin, token: parsed.token };
      }
    } catch {
      // Missing or invalid file — generate fresh credentials below.
    }
    return this.persistNew();
  }

  private persistNew(): PairingCredentials {
    const next: PairingCredentials = {
      pin: generatePin(),
      token: generateToken()
    };
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(next, null, 2), { mode: 0o600 });
    return next;
  }

  getCredentials(): PairingCredentials {
    return { ...this.credentials };
  }

  resetCredentials(): PairingCredentials {
    this.credentials = this.persistNew();
    this.failedAttempts.clear();
    return this.getCredentials();
  }

  verifyToken(candidate: string | null | undefined): boolean {
    if (!candidate) return false;
    return safeEqual(candidate.trim(), this.credentials.token);
  }

  verifyPin(candidate: string | null | undefined, clientKey: string): { ok: boolean; rateLimited: boolean } {
    const now = Date.now();
    const attempts = (this.failedAttempts.get(clientKey) ?? []).filter((ts) => now - ts < PIN_WINDOW_MS);
    if (attempts.length >= MAX_PIN_ATTEMPTS) {
      this.failedAttempts.set(clientKey, attempts);
      return { ok: false, rateLimited: true };
    }

    const normalized = (candidate ?? '').trim();
    if (/^\d{6}$/.test(normalized) && safeEqual(normalized, this.credentials.pin)) {
      this.failedAttempts.delete(clientKey);
      return { ok: true, rateLimited: false };
    }

    attempts.push(now);
    this.failedAttempts.set(clientKey, attempts);
    return { ok: false, rateLimited: false };
  }
}
